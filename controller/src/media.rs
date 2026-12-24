//! Shared paper model for IPP, PDF defaults and device registration.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::LazyLock;

// HP 5953-9724, p. 11. The right pinch wheel has two disjoint bands on
// the 7585B. The sheet dimension along feed is checked separately.
pub const SHEETS_JSON: &str = include_str!("../../shared/web/hp7585b-sheets.json");

#[derive(Deserialize)]
struct Sheet {
    id: String,
    size_mm: [f64; 2],
    pwg: String,
}
#[derive(Deserialize)]
struct Catalog {
    platen_ranges_mm: Vec<[f64; 2]>,
    feed_range_mm: [f64; 2],
    sheets: Vec<Sheet>,
}
static CATALOG: LazyLock<Catalog> =
    LazyLock::new(|| serde_json::from_str(SHEETS_JSON).expect("HP 7585B sheet catalog"));

fn in_range(mm: f64, [min, max]: [f64; 2]) -> bool {
    (min - 1e-6..=max + 1e-6).contains(&mm)
}

fn fits_platen(width: f64) -> bool {
    CATALOG
        .platen_ranges_mm
        .iter()
        .any(|&band| in_range(width, band))
}

fn fits_loading([w, h]: [f64; 2], angle: u16) -> bool {
    let (feed, across) = if angle.is_multiple_of(180) {
        (w, h)
    } else {
        (h, w)
    };
    fits_platen(across) && in_range(feed, CATALOG.feed_range_mm)
}

pub fn profile(size: [f64; 2]) -> Result<Value> {
    let [w, h] = size;
    ensure!(
        size.iter().all(|n| n.is_finite() && *n > 0. && *n <= 5080.),
        "Paper must be positive and at most 200 inches per side"
    );
    if (w - 431.8).abs() < 0.01 && (h - 279.4).abs() < 0.01 {
        return Ok(serde_json::from_str(include_str!(
            "../../contracts/v1/examples/hp7585-tabloid-landscape.json"
        ))?);
    }
    let letter = ((w.min(h) - 215.9).abs() < 0.01) && ((w.max(h) - 279.4).abs() < 0.01);
    let tabloid = (w - 279.4).abs() < 0.01 && (h - 431.8).abs() < 0.01;
    let (back, front, left, right) = if letter {
        (39., 15., 15., 15.)
    } else if tabloid {
        (39.425, 15.425, 14.8, 11.)
    } else {
        (39., 15., 14.8, 11.)
    };
    let (l, t, r, b) = if w >= h {
        (back, right, front, left)
    } else {
        (left, back, right, front)
    };
    ensure!(
        w > l + r + 2. && h > t + b + 2.,
        "This sheet is smaller than the HP7585 margins; choose a larger target paper in PDF studio"
    );
    Ok(
        json!({"schema":"plotline.media-profile/1","id":format!("hp7585-{}-{}",(w*100.).round() as u32,(h*100.).round() as u32),"revision":1,
        "label":format!("HP7585 / {:.1} × {:.1} in{}",w/25.4,h/25.4,if letter || tabloid { "" } else { " · nominal margins" }),
        "sheet_size_mm":size,"printable_rect_mm":[l,t,w-l-r,h-t-b],"content_inset_mm":1}),
    )
}

pub fn catalog() -> Result<Value> {
    let mut profiles = vec![];
    let mut ipp = vec![];
    for sheet in &CATALOG.sheets {
        let [short, long] = sheet.size_mm;
        // IPP always names the short edge first. Studio keeps the landscape
        // Letter default and the original calibrated Tabloid profile.
        let portrait = review_profile(sheet.size_mm)?;
        profiles.push(match sheet.id.as_str() {
            "letter" => review_profile([long, short])?,
            "tabloid" => profile([long, short])?,
            _ => portrait.clone(),
        });
        ipp.push(json!({"name":sheet.pwg,"profile":portrait}));
    }
    Ok(json!({"media_profiles":profiles,"ipp_media":ipp,"custom_range_mm":[1.,5080.]}))
}

/// New defaults select a usable loading without rotating or scaling the source.
/// Legacy saved profiles keep their previous registration until explicitly edited.
pub fn review_profile(size: [f64; 2]) -> Result<Value> {
    let original = profile(size)?;
    let base = if size[0] >= size[1] { 0 } else { 90 };
    let angle = if fits_loading(size, base) {
        base
    } else {
        (base + 90) % 180
    };
    orient_profile(&original, angle)
}

fn orient_profile(media: &Value, angle: u16) -> Result<Value> {
    let size: [f64; 2] = serde_json::from_value(media["sheet_size_mm"].clone())?;
    let base = media["orientation_deg"]
        .as_u64()
        .unwrap_or(if size[0] >= size[1] { 0 } else { 90 }) as u16;
    let turns = ((angle + 360 - base) % 360 / 90) as usize;
    let [x, y, w, h]: [f64; 4] = serde_json::from_value(media["printable_rect_mm"].clone())?;
    let mut edges = [x, y, size[0] - x - w, size[1] - y - h];
    edges.rotate_right(turns);
    let [l, t, r, b] = edges;
    ensure!(
        size[0] > l + r + 2. && size[1] > t + b + 2.,
        "This loading is smaller than the HP7585 margins"
    );
    let mut result = media.clone();
    result["orientation_deg"] = json!(angle);
    result["printable_rect_mm"] = json!([l, t, size[0] - l - r, size[1] - t - b]);
    if turns % 2 == 1 {
        result.as_object_mut().unwrap().remove("calibration");
    } else if turns == 2
        && let Some(cal) = result.get_mut("calibration")
    {
        let [a, b, c, d, e, f]: [f64; 6] =
            serde_json::from_value(cal["sheet_to_device_units"].clone())?;
        cal["sheet_to_device_units"] = json!([
            -a,
            -b,
            -c,
            -d,
            a * size[0] + c * size[1] + e,
            b * size[0] + d * size[1] + f
        ]);
    }
    Ok(result)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Registration {
    pub sheet_size_mm: [f64; 2],
    pub sheet_to_device_units: [f64; 6],
    pub limits: [i32; 4],
    pub rotation: u16,
    pub evidence: String,
}

// Nominal half-spans use the same nearest device coordinate in PDF and HPGL.
// Flooring a PDF-derived 161.899999… mm span loses a whole step at each edge.
// Calibrated and measured limits are already in device units and stay exact.
pub fn nominal_limits([width, height]: [f64; 2]) -> [i32; 4] {
    let [x, y] = [width, height].map(|mm| (mm * 20.).round() as i32);
    [-x, -y, x, y]
}

impl Registration {
    pub fn for_media(media: &Value) -> Result<Self> {
        let requested: Option<u16> = media
            .get("orientation_deg")
            .map(|v| serde_json::from_value(v.clone()))
            .transpose()?;
        ensure!(
            requested.is_none_or(|angle| [0, 90, 180, 270].contains(&angle)),
            "Use a quarter-turn media orientation"
        );
        let registration = Self::base_registration(media)?;
        if let Some(angle) = requested {
            ensure!(
                fits_loading(registration.sheet_size_mm, angle),
                "HP 7585B sheets need 10.5–11.75 or 21.5–36.5 inches across the platen and 8–48.5 inches along the feed. Choose another loading or sheet."
            );
            ensure!(
                angle == registration.rotation,
                "Media orientation disagrees with its calibration transform"
            );
        }
        Ok(registration)
    }

    fn base_registration(media: &Value) -> Result<Self> {
        let size: [f64; 2] = serde_json::from_value(media["sheet_size_mm"].clone())?;
        let nominal = profile(size)?;
        let nominal = if let Some(angle) = media["orientation_deg"].as_u64() {
            orient_profile(&nominal, angle as u16)?
        } else {
            nominal
        };
        let calibrated = media
            .get("calibration")
            .or_else(|| nominal.get("calibration"));
        if let Some(c) = calibrated {
            ensure!(
                c["device"] == "HP7585B" && c["units_per_mm"] == 40.,
                "Use an HP7585 paper calibration at 40 units/mm"
            );
            let matrix: [f64; 6] = serde_json::from_value(c["sheet_to_device_units"].clone())?;
            let limits: [i32; 4] = serde_json::from_value(c["hard_clip_units"].clone())?;
            ensure!(
                matrix.iter().all(|n| n.is_finite()),
                "Invalid paper registration"
            );
            let axes = [
                [40., 0., 0., -40.],
                [0., 40., 40., 0.],
                [-40., 0., 0., 40.],
                [0., -40., -40., 0.],
            ];
            let rotation = axes
                .iter()
                .position(|expected| {
                    matrix[..4]
                        .iter()
                        .zip(expected)
                        .all(|(actual, want)| (actual - want).abs() < 1e-6)
                })
                .ok_or_else(|| {
                    anyhow::anyhow!("HP7585 calibration must use a quarter-turn at 40 units/mm")
                })? as u16
                * 90;
            ensure!(
                limits[0] < limits[2] && limits[1] < limits[3],
                "Invalid calibrated drawing limits"
            );
            return Ok(Self {
                sheet_size_mm: size,
                sheet_to_device_units: matrix,
                limits,
                rotation,
                evidence: c["evidence"]
                    .as_str()
                    .unwrap_or("Recorded calibration")
                    .into(),
            });
        }
        let [w, h] = size;
        let [l, t, rw, rh]: [f64; 4] =
            serde_json::from_value(nominal["printable_rect_mm"].clone())?;
        let cx = l + rw / 2.;
        let cy = t + rh / 2.;
        let rotation = media["orientation_deg"]
            .as_u64()
            .unwrap_or(if w >= h { 0 } else { 90 }) as u16;
        let [a, b, c, d] = match rotation {
            0 => [40., 0., 0., -40.],
            90 => [0., 40., 40., 0.],
            180 => [-40., 0., 0., 40.],
            270 => [0., -40., -40., 0.],
            _ => anyhow::bail!("Use a quarter-turn media orientation"),
        };
        let matrix = [a, b, c, d, -a * cx - c * cy, -b * cx - d * cy];
        let (dx, dy) = if rotation.is_multiple_of(180) {
            (rw, rh)
        } else {
            (rh, rw)
        };
        Ok(Self {
            sheet_size_mm: size,
            sheet_to_device_units: matrix,
            limits: nominal_limits([dx, dy]),
            rotation,
            evidence: "Nominal page registration using HP7585 margins; loaded drawing limits are checked again at Plot".into(),
        })
    }
    pub fn point(&self, sheet_mm: [f64; 2]) -> [f64; 2] {
        let [a, b, c, d, e, f] = self.sheet_to_device_units;
        let [x, y] = sheet_mm;
        [a * x + c * y + e, b * x + d * y + f]
    }

    /// Map the device window back through this sheet's registration, preserving
    /// the device origin and any tighter printable margins in the document.
    pub fn printable_rect(&self, [x, y, w, h]: [f64; 4], limits: [i32; 4]) -> Result<[f64; 4]> {
        let [x0, y0, x1, y1] = limits.map(f64::from);
        ensure!(x0 < x1 && y0 < y1, "No common drawing area on this loading");
        let [a, b, c, d, e, f] = self.sheet_to_device_units;
        let det = a * d - b * c;
        let sheet = |u: f64, v: f64| {
            [
                (d * (u - e) - c * (v - f)) / det,
                (a * (v - f) - b * (u - e)) / det,
            ]
        };
        // A validated quarter-turn takes opposite corners to opposite corners.
        let [u, v] = sheet(x0, y0);
        let [s, t] = sheet(x1, y1);
        let left = x.max(u.min(s));
        let top = y.max(v.min(t));
        let right = (x + w).min(u.max(s));
        let bottom = (y + h).min(v.max(t));
        ensure!(
            left < right && top < bottom,
            "The drawable window misses the selected printable area. Check paper loading"
        );
        Ok([left, top, right - left, bottom - top])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn observation(limits: [i32; 4]) -> crate::layout::Observation {
        crate::layout::Observation {
            identity: "7585B".into(),
            observed_at: "2026-12-01T12:00:00Z".into(),
            units_per_mm: 40.,
            limits,
        }
    }

    #[test]
    fn nominal_registration_rounds_pdf_dimensions_only_once() -> Result<()> {
        for (size, expected) in [
            ([215.89999999999998, 279.4], [3238, 4988]),
            ([297.0000023735894, 419.9999881320529], [7320, 5424]),
            ([279.4, 431.8], [7539, 5072]),
        ] {
            let registration = Registration::for_media(&review_profile(size)?)?;
            let [x, y] = expected;
            assert_eq!(registration.limits, [-x, -y, x, y]);
            let smaller = observation([-x + 1, -y, x, y - 1]);
            assert_eq!(smaller.registered_limits(&registration)?, smaller.limits);
        }
        Ok(())
    }

    #[test]
    fn loaded_rect_keeps_asymmetric_device_origin_in_all_four_loadings() -> Result<()> {
        let source = profile([863.6, 558.8])?;
        let observed = observation([-3200, -2000, 4000, 3600]);
        for angle in [0, 90, 180, 270] {
            let media = orient_profile(&source, angle)?;
            let r = Registration::for_media(&media)?;
            let rect = serde_json::from_value(media["printable_rect_mm"].clone())?;
            let [x, y, w, h] = r.printable_rect(rect, observed.registered_limits(&r)?)?;
            let center = r.point([x + w / 2., y + h / 2.]);
            assert!((center[0] - 400.).abs() < 1e-8 && (center[1] - 800.).abs() < 1e-8);
            let [width, height] = if angle % 180 == 0 {
                [180., 140.]
            } else {
                [140., 180.]
            };
            assert!((w - width).abs() < 1e-8 && (h - height).abs() < 1e-8);
        }
        Ok(())
    }

    #[test]
    fn measured_fit_intersects_both_profile_and_document_margins() -> Result<()> {
        let media = review_profile([279.4, 431.8])?;
        let r = Registration::for_media(&media)?;
        let rect = serde_json::from_value(media["printable_rect_mm"].clone())?;
        let mut loaded = observation([-7541, -5014, 7542, 5014]);
        let limits = loaded.registered_limits(&r)?;
        assert_eq!(limits, [-7539, -5014, 7539, 5014]);
        for (actual, expected) in r
            .printable_rect(rect, limits)?
            .into_iter()
            .zip([16.25, 39.425, 250.7, 376.95])
        {
            assert!((actual - expected).abs() < 1e-8);
        }
        let custom = [25., 45., 230., 330.];
        assert_eq!(r.printable_rect(custom, limits)?, custom);
        assert!(r.printable_rect([0., 0., 10., 10.], limits).is_err());
        let outside = observation([8000, -5014, 9200, 5014]);
        assert!(
            r.printable_rect(rect, outside.registered_limits(&r)?)
                .is_err()
        );
        loaded.units_per_mm = 20.;
        assert!(loaded.registered_limits(&r).is_err());
        Ok(())
    }

    #[test]
    fn page_origin_and_measured_tabloid_ruler_survive_registration() {
        let r = Registration::for_media(&profile([431.8, 279.4]).unwrap()).unwrap();
        assert_eq!(r.point([60., 35.]), [-6716., 4112.]);
        assert_eq!(r.point([160., 35.]), [-2716., 4112.]);
        let p = Registration::for_media(&profile([215.9, 279.4]).unwrap()).unwrap();
        assert_eq!(p.rotation, 90);
        let a = p.point([25., 65.]);
        let b = p.point([125., 65.]);
        assert!((b[1] - a[1] - 4000.).abs() < 1e-6);
        assert!((a[0] - (-3468.)).abs() < 1e-6);
    }

    #[test]
    fn four_orientations_preserve_the_physical_sheet_and_scale() {
        for size in [
            [431.8, 279.4],
            [279.4, 431.8],
            [558.8, 431.8],
            [431.8, 558.8],
        ] {
            let normal = review_profile(size).unwrap();
            let before = Registration::for_media(&normal).unwrap();
            let mut reversed = normal.clone();
            reversed["orientation_deg"] = json!((before.rotation + 180) % 360);
            let [x, y, w, h]: [f64; 4] =
                serde_json::from_value(normal["printable_rect_mm"].clone()).unwrap();
            reversed["printable_rect_mm"] = json!([size[0] - x - w, size[1] - y - h, w, h]);
            if normal.get("calibration").is_some() {
                let [a, b, c, d, e, f] = before.sheet_to_device_units;
                reversed["calibration"]["sheet_to_device_units"] = json!([
                    -a,
                    -b,
                    -c,
                    -d,
                    a * size[0] + c * size[1] + e,
                    b * size[0] + d * size[1] + f
                ]);
            }
            let after = Registration::for_media(&reversed).unwrap();
            assert_eq!(after.rotation, (before.rotation + 180) % 360);
            assert_eq!(after.limits, before.limits);
            for p in [[0., 0.], size, [60., 35.], [160., 35.]] {
                let a = before.point(p);
                let b = after.point([size[0] - p[0], size[1] - p[1]]);
                for i in 0..2 {
                    assert!((a[i] - b[i]).abs() < 1e-8);
                }
            }
            let a = after.point([60., 35.]);
            let b = after.point([160., 35.]);
            assert!(((b[0] - a[0]).hypot(b[1] - a[1]) - 4000.).abs() < 1e-8);
        }
    }

    #[test]
    fn orientation_is_validated_instead_of_silently_ignored() {
        let base = profile([431.8, 279.4]).unwrap();
        for angle in [
            json!(45),
            json!(90),
            json!(180),
            json!(-90),
            json!("180"),
            json!(true),
        ] {
            let mut media = base.clone();
            media["orientation_deg"] = angle;
            assert!(
                Registration::for_media(&media).is_err(),
                "Mismatched or invalid orientation accepted: {media}"
            );
        }
        let mut media = base.clone();
        media.as_object_mut().unwrap().remove("calibration");
        media["orientation_deg"] = json!(180);
        assert_eq!(
            Registration::for_media(&media).unwrap().rotation,
            180,
            "Nominal fallback must also turn its calibrated default"
        );
        let portrait = profile([279.4, 431.8]).unwrap();
        assert!(Registration::for_media(&orient_profile(&portrait, 180).unwrap()).is_err());
        let media = orient_profile(&portrait, 270).unwrap();
        assert_eq!(Registration::for_media(&media).unwrap().rotation, 270);
        let across_17 = orient_profile(&base, 90).unwrap();
        assert!(across_17.get("calibration").is_none());
        assert!(Registration::for_media(&across_17).is_err());
        let mut media = base;
        media["calibration"]["sheet_to_device_units"] = json!([40., 1., 0., -40., 0., 0.]);
        assert!(Registration::for_media(&media).is_err());
    }

    #[test]
    fn explicit_loading_changes_device_axes_without_changing_sheet_size() {
        let base = profile([863.6, 558.8]).unwrap();
        for angle in [0, 90, 180, 270] {
            let media = orient_profile(&base, angle).unwrap();
            let registration = Registration::for_media(&media).unwrap();
            assert_eq!(registration.rotation, angle);
            assert_eq!(registration.sheet_size_mm, [863.6, 558.8]);
            let a = registration.point([60., 60.]);
            let b = registration.point([160., 60.]);
            let delta = [b[0] - a[0], b[1] - a[1]];
            assert_eq!(
                delta,
                match angle {
                    0 => [4000., 0.],
                    90 => [0., 4000.],
                    180 => [-4000., 0.],
                    _ => [0., -4000.],
                }
            );
            let [x, y, w, h]: [f64; 4] =
                serde_json::from_value(media["printable_rect_mm"].clone()).unwrap();
            for point in [[x + 1., y + 1.], [x + w - 1., y + h - 1.]] {
                let [px, py] = registration.point(point);
                let [l, b, r, t] = registration.limits.map(f64::from);
                assert!(
                    px >= l && px <= r && py >= b && py <= t,
                    "{angle}: {point:?} outside {registration:?}"
                );
            }
        }
    }

    #[test]
    fn catalog_matches_available_sheets_and_ipp_sizes() -> Result<()> {
        let expected = [
            ("na_letter_8.5x11in", [215.9, 279.4], 279.4, false),
            ("na_ledger_11x17in", [279.4, 431.8], 279.4, false),
            ("na_c_17x22in", [431.8, 558.8], 558.8, false),
            ("na_d_22x34in", [558.8, 863.6], 558.8, true),
            ("na_e_34x44in", [863.6, 1117.6], 863.6, false),
            ("na_arch-c_18x24in", [457.2, 609.6], 609.6, false),
            ("na_arch-d_24x36in", [609.6, 914.4], 609.6, true),
            ("na_arch-e_36x48in", [914.4, 1219.2], 914.4, false),
        ];
        let catalog = catalog()?;
        let profiles = catalog["media_profiles"].as_array().unwrap();
        let ipp = catalog["ipp_media"].as_array().unwrap();
        assert_eq!(profiles.len(), expected.len());
        assert_eq!(ipp.len(), expected.len());
        assert_eq!(profiles[1], profile([431.8, 279.4])?);
        for (i, (name, [short, long], across, either)) in expected.into_iter().enumerate() {
            assert_eq!(ipp[i]["name"], name);
            assert_eq!(ipp[i]["profile"]["sheet_size_mm"], json!([short, long]));
            for media in [
                &profiles[i],
                &ipp[i]["profile"],
                &review_profile([long, short])?,
            ] {
                let reg = Registration::for_media(media)?;
                let [w, h] = reg.sheet_size_mm;
                assert_eq!([w.min(h), w.max(h)], [short, long]);
                assert_eq!(if reg.rotation % 180 == 0 { h } else { w }, across);
                for angle in [0, 90, 180, 270] {
                    let loading = orient_profile(media, angle)?;
                    let valid = either || reg.rotation % 180 == angle % 180;
                    assert_eq!(
                        Registration::for_media(&loading).is_ok(),
                        valid,
                        "{name} at {angle}°"
                    );
                }
            }
        }
        Ok(())
    }

    #[test]
    fn right_roller_bands_and_feed_limits_are_inclusive() {
        for across in [266.7, 279.4, 298.45, 546.1, 927.1] {
            assert!(fits_loading([203.2, across], 0));
            assert!(fits_loading([across, 1231.9], 90));
        }
        for inches in [8.5, 9., 10.49, 11.76, 12., 14., 17., 18., 21.49, 36.51, 44.] {
            assert!(!fits_platen(inches * 25.4));
        }
        for feed in [203.19, 1231.91] {
            assert!(!fits_loading([feed, 279.4], 180));
        }
        for size in [[200., 200.], [1000., 1100.]] {
            assert!(Registration::for_media(&review_profile(size).unwrap()).is_err());
        }
    }
}
