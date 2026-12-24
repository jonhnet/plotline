//! Display-only rasterization of Plotline's generated logical.svg and pen.svg.
//! Never fed uploaded artwork. Keep the review viewBox (including negative
//! margins), paint order and ink groups from pdf_driver.py and src/output.rs.
use crate::storage;
use anyhow::{Context, Result, bail, ensure};
use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use tiny_skia::{
    BlendMode, Color, FillRule, LineCap, LineJoin, Mask, Paint, PathBuilder, PathSegment, Pixmap,
    Point, Rect, Stroke, StrokeDash, Transform,
};

const DENSE_BYTES: u64 = 2 * 1024 * 1024;
const OVERVIEW_EDGE: f32 = 1600.;
const DETAIL_EDGE: f32 = 1920.;
const SCENE_BUDGET: usize = 48 * 1024 * 1024;

pub fn dense(file: &Path) -> bool {
    if let Ok(info) = fs::metadata(file) {
        return info.len() >= DENSE_BYTES;
    }
    // The collector writes a single gzip member. ISIZE lets us make the
    // same decision after compression without decompressing for a listing.
    let Ok(mut gz) = File::open(storage::archive(file)) else {
        return false;
    };
    let mut size = [0; 4];
    gz.metadata().is_ok_and(|m| m.len() >= DENSE_BYTES)
        || gz.seek(SeekFrom::End(-4)).is_ok()
            && gz.read_exact(&mut size).is_ok()
            && u64::from(u32::from_le_bytes(size)) >= DENSE_BYTES
}

fn view_box(reader: &mut Reader<impl BufRead>) -> Result<Rect> {
    let mut buf = Vec::new();
    let Event::Start(root) = reader.read_event_into(&mut buf)? else {
        bail!("Missing review SVG")
    };
    ensure!(root.name().as_ref() == b"svg", "Invalid review SVG");
    let [x, y, w, h] = numbers(attr(&root, "viewBox")?.split_ascii_whitespace())?;
    Rect::from_xywh(x, y, w, h).context("Invalid preview bounds")
}

/// Fit to the exact shared SVG viewBox, not rounded PNG dimensions. A
/// half-pixel difference can shift the loss overlay substantially at 100×.
pub fn aspect(file: &Path) -> Result<f32> {
    let mut reader = Reader::from_reader(BufReader::new(storage::open(file)?.take(512)));
    let page = view_box(&mut reader)?;
    Ok(page.width() / page.height())
}

/// Fractions of the original review viewBox in millionths, left/top/right/bottom.
/// Neither image dimensions nor a transform can be supplied by the client.
#[derive(Clone, Copy)]
pub struct Crop([u32; 4]);

impl Crop {
    pub fn parse(value: &str) -> Result<Self> {
        let [l, t, r, b]: [u32; 4] = numbers(value.split(','))?;
        ensure!(
            r <= 1_000_000
                && b <= 1_000_000
                && r.saturating_sub(l) >= 5000
                && b.saturating_sub(t) >= 5000,
            "Invalid preview crop"
        );
        Ok(Self([l, t, r, b]))
    }
    fn rect(self, page: Rect) -> Result<Rect> {
        let [l, t, r, b] = self.0.map(|v| v as f32 / 1_000_000.);
        Rect::from_xywh(
            page.x() + page.width() * l,
            page.y() + page.height() * t,
            page.width() * (r - l),
            page.height() * (b - t),
        )
        .context("Empty preview crop")
    }
}

#[derive(Default)]
pub struct Cache {
    recent: Option<(PathBuf, Rect, Vec<Operation>)>,
}

impl Cache {
    pub fn render(&mut self, file: &Path, crop: Option<Crop>) -> Result<Vec<u8>> {
        let canvas = if let Some((key, page, ops)) = &self.recent
            && key == file
        {
            let mut canvas = Canvas::new(*page, crop)?;
            for op in ops {
                canvas.draw(op)?;
            }
            canvas
        } else {
            self.recent = None;
            let mut reader = Reader::from_reader(BufReader::new(storage::open(file)?));
            let page = view_box(&mut reader)?;
            let mut canvas = Canvas::new(page, crop)?;
            // Stream straight to the canvas. Keep only one bounded display
            // list to accelerate subsequent crops; huge pages still render.
            let mut ops = Vec::new();
            let mut used = 0;
            parse(&mut reader, |op| {
                canvas.draw(&op)?;
                if used <= SCENE_BUDGET {
                    used += op.size();
                    if used > SCENE_BUDGET {
                        ops = Vec::new();
                    } else {
                        ops.push(op);
                    }
                }
                Ok(())
            })?;
            if used <= SCENE_BUDGET {
                self.recent = Some((file.into(), page, ops));
            }
            canvas
        };
        // The generated sheet and its surrounding margin are opaque. Avoid
        // copying/demultiplying alpha and compress quickly during interaction.
        let paper = canvas.paper;
        let rgb: Vec<_> = paper
            .data()
            .chunks_exact(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        let mut data = Vec::new();
        let mut png = png::Encoder::new(&mut data, paper.width(), paper.height());
        png.set_color(png::ColorType::Rgb);
        // Dither screens repeat whole ink colors. Compress those RGB
        // triples directly without converting them to neighbor differences.
        png.set_deflate_compression(png::DeflateCompression::Level(1));
        png.set_filter(png::Filter::NoFilter);
        png.write_header()?.write_image_data(&rgb)?;
        Ok(data)
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Style {
    fill: Option<Color>,
    stroke: Option<Color>,
    width: f32,
    round: bool,
    dash: Option<[f32; 2]>,
}
enum Operation {
    StartInk,
    EndInk(Color),
    Shape(Style, tiny_skia::Path),
}

impl Operation {
    fn size(&self) -> usize {
        // Allow for spare capacity in the operation list. A tiny-skia path
        // grows two separate vectors. Round each allocation up to its next
        // power of two instead of charging every path twice its length.
        size_of::<Self>() * 2
            + match self {
                Self::Shape(_, path) => {
                    size_of_val(path.verbs()).next_power_of_two()
                        + size_of_val(path.points()).next_power_of_two()
                        + 64
                }
                _ => 0,
            }
    }
}

struct Canvas {
    paper: Pixmap,
    ink: Option<Vec<u16>>,
    view: Rect,
    transform: Transform,
}

impl Canvas {
    fn new(page: Rect, crop: Option<Crop>) -> Result<Self> {
        let (view, edge) = match crop {
            Some(c) => (c.rect(page)?, DETAIL_EDGE),
            None => (page, OVERVIEW_EDGE),
        };
        let scale = edge / view.width().max(view.height());
        let w = (view.width() * scale).round().max(1.);
        let h = (view.height() * scale).round().max(1.);
        let sx = w / view.width();
        let sy = h / view.height();
        Ok(Self {
            paper: Pixmap::new(w as u32, h as u32).context("Invalid preview size")?,
            ink: None,
            view,
            transform: Transform::from_row(sx, 0., 0., sy, -view.x() * sx, -view.y() * sy),
        })
    }

    fn draw(&mut self, op: &Operation) -> Result<()> {
        match op {
            Operation::StartInk => {
                ensure!(self.ink.is_none(), "Nested ink group");
                self.ink = Some(vec![0; self.paper.pixels().len()]);
            }
            Operation::EndInk(color) => {
                // Multiply the union of a single material exactly once.
                let coverage = self.ink.take().context("Missing ink group")?;
                let mut layer = Mask::new(self.paper.width(), self.paper.height())
                    .context("Invalid ink size")?;
                for (pixel, bits) in layer.data_mut().iter_mut().zip(coverage) {
                    *pixel = ((bits.count_ones() * 255 + 8) / 16) as u8;
                }
                let mut paint = Paint {
                    blend_mode: BlendMode::Multiply,
                    anti_alias: false,
                    ..Default::default()
                };
                paint.set_color(*color);
                self.paper
                    .fill_rect(self.view, &paint, self.transform, Some(&layer));
            }
            Operation::Shape(style, path) => {
                let bounds = path.bounds();
                let pad = style.width / 2. + 2. / self.transform.sx.min(self.transform.sy);
                if bounds.right() + pad < self.view.left()
                    || bounds.left() - pad > self.view.right()
                    || bounds.bottom() + pad < self.view.top()
                    || bounds.top() - pad > self.view.bottom()
                {
                    return Ok(());
                }
                if let Some(mask) = &mut self.ink {
                    ink_path(
                        mask,
                        self.paper.width() as usize,
                        path,
                        style.width,
                        self.transform,
                    );
                    return Ok(());
                }
                let target = &mut self.paper;
                let mut paint = Paint::default();
                if let Some(fill) = style.fill {
                    paint.set_color(fill);
                    target.fill_path(path, &paint, FillRule::EvenOdd, self.transform, None);
                }
                if let Some(color) = style.stroke {
                    paint.set_color(color);
                    let mut stroke = Stroke {
                        width: style.width,
                        dash: style.dash.and_then(|d| StrokeDash::new(d.to_vec(), 0.)),
                        ..Default::default()
                    };
                    if style.round {
                        stroke.line_cap = LineCap::Round;
                        stroke.line_join = LineJoin::Round;
                    }
                    target.stroke_path(path, &paint, &stroke, self.transform, None);
                }
            }
        }
        Ok(())
    }
}

// Round joins and caps make each raster ink the union of the pen swept
// along individual segments. Visit only pixels within reach of the tip.
// This also culls short off-screen moves inside very long dither paths.
fn ink_path(data: &mut [u16], w: usize, path: &tiny_skia::Path, width: f32, transform: Transform) {
    let radius = width * transform.sx / 2.;
    // Farthest subsample from a pixel center is sqrt(2) * 3/8.
    const SAMPLE_RADIUS: f32 = std::f32::consts::SQRT_2 * 0.375;
    let reach = radius + SAMPLE_RADIUS;
    let inside = (radius - SAMPLE_RADIUS).max(0.);
    let h = data.len() / w;
    let mut a = Point::default();
    for segment in path.segments() {
        let mut b = match segment {
            PathSegment::MoveTo(mut p) => {
                transform.map_point(&mut p);
                a = p;
                continue;
            }
            PathSegment::LineTo(p) => p,
            _ => continue,
        };
        transform.map_point(&mut b);
        let x0 = (a.x.min(b.x) - reach) as usize;
        let y0 = (a.y.min(b.y) - reach) as usize;
        let x1 = ((a.x.max(b.x) + reach).ceil() as usize).min(w);
        let y1 = ((a.y.max(b.y) + reach).ceil() as usize).min(h);
        if x0 < x1 && y0 < y1 {
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let inv = 1. / (dx * dx + dy * dy).max(f32::EPSILON);
            for y in y0..y1 {
                let py = y as f32 + 0.5 - a.y;
                let row = &mut data[y * w..(y + 1) * w];
                // Each bit represents one 4×4 subsample. Union those under
                // the round tip, including through bends and retraces.
                for (i, bits) in row[x0..x1].iter_mut().enumerate() {
                    if *bits == u16::MAX {
                        continue;
                    }
                    let px = (x0 + i) as f32 + 0.5 - a.x;
                    let distance2 = |px: f32, py: f32| {
                        let t = ((px * dx + py * dy) * inv).clamp(0., 1.);
                        let ex = px - t * dx;
                        let ey = py - t * dy;
                        ex * ex + ey * ey
                    };
                    let d = distance2(px, py);
                    if d > reach * reach {
                        continue;
                    }
                    if d < inside * inside {
                        *bits = u16::MAX;
                    } else {
                        for sy in 0..4 {
                            for sx in 0..4 {
                                let sample = distance2(
                                    px - 0.375 + 0.25 * sx as f32,
                                    py - 0.375 + 0.25 * sy as f32,
                                );
                                *bits |= u16::from(sample <= radius * radius) << (sy * 4 + sx);
                            }
                        }
                    }
                }
            }
        }
        a = b;
    }
}

// Only the flat, absolute M/L/Z vocabulary emitted by our two review writers.
// No external references, embedded images, user CSS or general SVG execution.
fn numbers<'a, T: std::str::FromStr, const N: usize>(
    mut parts: impl Iterator<Item = &'a str>,
) -> Result<[T; N]> {
    let values = std::array::from_fn::<_, N, _>(|_| parts.next().and_then(|p| p.parse().ok()));
    ensure!(
        values.iter().all(Option::is_some) && parts.next().is_none(),
        "Invalid preview coordinates"
    );
    Ok(values.map(Option::unwrap))
}
fn attr<'a>(tag: &'a BytesStart<'_>, name: &str) -> Result<&'a str> {
    let value = tag
        .try_get_attribute(name)?
        .context("Missing preview attribute")?;
    Ok(std::str::from_utf8(match value.value {
        std::borrow::Cow::Borrowed(raw) => raw,
        _ => bail!("Invalid preview attribute"),
    })?)
}
fn color(value: &str) -> Result<Option<Color>> {
    let [r, g, b] = match value {
        "none" => return Ok(None),
        "white" => [255; 3],
        s if s.len() == 7 && s.starts_with('#') => {
            let [_, r, g, b] = u32::from_str_radix(&s[1..], 16)?.to_be_bytes();
            [r, g, b]
        }
        s => numbers(
            s.strip_prefix("rgb(")
                .and_then(|v| v.strip_suffix(')'))
                .context("Invalid preview color")?
                .split(','),
        )?,
    };
    Ok(Some(Color::from_rgba8(r, g, b, 255)))
}
fn style(tag: &BytesStart<'_>) -> Result<Style> {
    let mut s = Style::default();
    for a in tag.attributes().with_checks(false) {
        let a = a?;
        let value = std::str::from_utf8(&a.value)?;
        match a.key.as_ref() {
            b"fill" => s.fill = color(value)?,
            b"stroke" => s.stroke = color(value)?,
            b"stroke-width" => s.width = value.parse()?,
            b"stroke-linecap" if value == "round" => s.round = true,
            b"stroke-dasharray" => s.dash = Some(numbers(value.split_ascii_whitespace())?),
            b"stroke-linejoin" if value == "round" => (),
            b"fill-rule" if value == "evenodd" => (),
            b"style" if value == "mix-blend-mode:multiply" => (),
            b"x" | b"y" | b"width" | b"height" | b"d" | b"points" => (),
            _ => bail!("Unsupported preview attribute"),
        }
    }
    Ok(s)
}

fn path_data(path: &mut PathBuilder, data: &str) -> Result<()> {
    let mut words = data.split_ascii_whitespace();
    while let Some(mut command) = words.next() {
        // Adjacent closed polygon rings are emitted as "... ZM ...".
        if let Some(tail) = command.strip_prefix('Z') {
            path.close();
            if tail.is_empty() {
                continue;
            }
            command = tail;
        }
        let x = words.next().context("Missing x")?.parse()?;
        let y = words.next().context("Missing y")?.parse()?;
        match command {
            "M" => path.move_to(x, y),
            "L" => path.line_to(x, y),
            _ => bail!("Unsupported preview path"),
        }
    }
    Ok(())
}

fn parse(
    reader: &mut Reader<impl BufRead>,
    mut draw: impl FnMut(Operation) -> Result<()>,
) -> Result<()> {
    let mut buf = Vec::new();
    let mut group = None;
    let mut batch = PathBuilder::new();
    let mut previous = Style::default();
    loop {
        buf.clear();
        let event = reader.read_event_into(&mut buf)?;
        if let Event::Empty(tag) = &event
            && tag.name().as_ref() == b"path"
        {
            let s = match group {
                Some(style) => style,
                None => style(tag)?,
            };
            // Combine adjacent same-pen strokes as separate subpaths. Bound
            // each batch for culling on zoom. Never combine even-odd fills.
            if (previous != s || batch.len() >= 256 || s.fill.is_some())
                && let Some(path) = std::mem::take(&mut batch).finish()
            {
                draw(Operation::Shape(previous, path))?;
            }
            previous = s;
            path_data(&mut batch, attr(tag, "d")?)?;
            continue;
        }
        if let Event::Text(text) = &event
            && text.iter().all(u8::is_ascii_whitespace)
        {
            continue;
        }
        if let Some(path) = std::mem::take(&mut batch).finish() {
            draw(Operation::Shape(previous, path))?;
        }
        match event {
            Event::Start(tag)
                if tag.name().as_ref() == b"g"
                    && attr(&tag, "style")? == "mix-blend-mode:multiply" =>
            {
                group = Some(style(&tag)?);
                draw(Operation::StartInk)?;
            }
            Event::End(tag) if tag.name().as_ref() == b"g" => {
                let color = group
                    .take()
                    .and_then(|s| s.stroke)
                    .context("Missing ink color")?;
                draw(Operation::EndInk(color))?;
            }
            Event::Empty(tag) if tag.name().as_ref() == b"rect" => {
                let x = attr(&tag, "x").unwrap_or("0").parse()?;
                let y = attr(&tag, "y").unwrap_or("0").parse()?;
                let w = attr(&tag, "width")?.parse()?;
                let h = attr(&tag, "height")?.parse()?;
                let rect = Rect::from_xywh(x, y, w, h).context("Invalid review rectangle")?;
                draw(Operation::Shape(style(&tag)?, PathBuilder::from_rect(rect)))?;
            }
            Event::Empty(tag) if tag.name().as_ref() == b"polygon" => {
                let mut polygon = PathBuilder::new();
                for (i, pair) in attr(&tag, "points")?.split_ascii_whitespace().enumerate() {
                    let [x, y] = numbers(pair.split(','))?;
                    if i == 0 {
                        polygon.move_to(x, y)
                    } else {
                        polygon.line_to(x, y)
                    }
                }
                polygon.close();
                draw(Operation::Shape(
                    style(&tag)?,
                    polygon.finish().context("Empty preview polygon")?,
                ))?;
            }
            Event::End(tag) if tag.name().as_ref() == b"svg" && group.is_none() => return Ok(()),
            _ => bail!("Unsupported or incomplete review SVG"),
        }
    }
}

#[cfg(test)]
mod tests;
