use super::*;
use flate2::{Compression, write::GzEncoder};
use std::io::Write;

fn archive(file: &Path, data: &[u8]) {
    let mut out = GzEncoder::new(
        File::create(storage::archive(file)).unwrap(),
        Compression::fast(),
    );
    out.write_all(data).unwrap();
    out.finish().unwrap();
}

fn rgb(page: &Pixmap, x: u32, y: u32) -> [u8; 3] {
    let p = page.pixel(x, y).unwrap();
    [p.red(), p.green(), p.blue()]
}

#[test]
fn reviews_preserve_origin_holes_caps_and_separate_ink_layers() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("logical.svg");
    let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 100 80">
        <rect x="-10" y="-10" width="100" height="80" fill="#e2e8ed"/>
        <rect width="80" height="60" fill="white" stroke="#56616c" stroke-width="1"/>
        <path fill="rgb(0,0,255)" fill-rule="evenodd" d="M 10 10 L 40 10 L 40 40 L 10 40 ZM 15 15 L 35 15 L 35 35 L 15 35 Z"/>
        <path fill="rgb(255,0,0)" fill-rule="evenodd" d=""/>
        <path fill="none" stroke="rgb(10,20,30)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M 45 10 L 50 10 "/>
        <g fill="none" stroke="rgb(128,255,255)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="mix-blend-mode:multiply">
          <path d="M 45 35 L 65 35 L 45 35 "/><path d="M 65 35 L 70 40 "/>
        </g>
        <g fill="none" stroke="rgb(255,128,255)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="mix-blend-mode:multiply">
          <path d="M 55 25 L 55 45 "/>
        </g>
        <rect x="2" y="2" width="76" height="56" fill="none" stroke="#5b6fd8" stroke-width="1.2" stroke-dasharray="5 4"/>
        <polygon points="4,4 76,4 76,56 4,56" fill="none" stroke="#56616c" stroke-width="1" stroke-dasharray="2 3"/>
        </svg>"##;
    archive(&file, svg);
    let mut cache = Cache::default();
    let page = Pixmap::decode_png(&cache.render(&file, None).unwrap()).unwrap();
    assert_eq!((page.width(), page.height()), (1600, 1280));
    let at = |x, y| rgb(&page, (x + 10u32) * 16, (y + 10u32) * 16);
    assert_eq!(rgb(&page, 10, 10), [226, 232, 237]);
    assert_eq!(at(4, 2), [91, 111, 216]);
    assert_eq!(at(5, 4), [86, 97, 108]);
    assert_eq!(at(12, 12), [0, 0, 255]);
    assert_eq!(at(25, 25), [255; 3]);
    assert_eq!(rgb(&page, 54 * 16 + 8, 20 * 16), [10, 20, 30]); // round end
    assert_eq!(rgb(&page, 54 * 16 + 1, 19 * 16 + 1), [255; 3]); // outside the round tip
    assert_eq!(at(50, 35), [128, 255, 255]); // retracing the same ink
    assert_eq!(at(55, 35), [128, 128, 255]); // two materials
    assert_eq!(at(55, 43), [255, 128, 255]);
    assert_eq!(at(54, 34), [128, 128, 255]);
    assert_eq!(at(53, 33), [255; 3]);

    let crop = Crop::parse("500000,500000,750000,750000").unwrap();
    let bytes = cache.render(&file, Some(crop)).unwrap();
    let view = Pixmap::decode_png(&bytes).unwrap();
    assert_eq!((view.width(), view.height()), (1920, 1536));
    assert_eq!(rgb(&view, 1152, 384), [128, 128, 255]);
    assert_eq!(rgb(&view, 1152, 80), [255, 128, 255]);
    assert_eq!(rgb(&view, 700, 384), [128, 255, 255]);
    assert_eq!(rgb(&view, 700, 480), [255; 3]);
    assert_eq!(Cache::default().render(&file, Some(crop)).unwrap(), bytes);
}

#[test]
fn screen_with_three_million_points_fits_the_crop_cache() {
    // A representative long wave, including spare capacity in the path's
    // point and verb buffers. Check the budget without allocating 2,000 copies.
    let mut path = PathBuilder::new();
    path.move_to(0., 0.);
    for i in 1..1536 {
        path.line_to(i as f32, (i % 2) as f32);
    }
    let wave = Operation::Shape(Style::default(), path.finish().unwrap());
    assert!(2000 * wave.size() <= SCENE_BUDGET);
    assert!(4000 * wave.size() > SCENE_BUDGET);
}

#[test]
fn density_is_independent_of_archival_and_high_compression() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pen.svg");
    let mut data = vec![b' '; DENSE_BYTES as usize];
    fs::write(&path, &data).unwrap();
    assert!(dense(&path));
    archive(&path, &data);
    fs::remove_file(&path).unwrap();
    assert!(dense(&path));
    data.pop();
    archive(&path, &data);
    assert!(!dense(&path));
}

#[test]
fn invalid_crops_and_unknown_artwork_are_rejected() {
    for invalid in [
        "",
        "0,0,20000",
        "0,0,5000,4999",
        "10,10,20,1000001",
        "10,10,9,999999",
        "0,0,20000,20000,20000",
        "1,e,10,10",
        "0,0,99999,99999999999",
    ] {
        assert!(Crop::parse(invalid).is_err(), "{invalid}");
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pen.svg");
    for invalid in [
        "<image href=\"anything\"/>",
        "<path d=\"M 0 0 Q 2 2 3 3\"/>",
        "<g>",
        "<rect/>",
    ] {
        fs::write(
            &path,
            format!(r#"<svg viewBox="0 0 100 100">{invalid}</svg>"#),
        )
        .unwrap();
        assert!(Cache::default().render(&path, None).is_err());
    }
}
