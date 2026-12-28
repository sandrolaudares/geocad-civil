//! Platôs com taludes, banquetas e encontro com o terreno natural.
//!
//! O talude de corte sobe a partir da borda; o de aterro desce. A
//! banqueta interrompe o talude a cada intervalo de altura. O volume
//! usa a diferença entre a superfície de projeto e a TIN.

use crate::geom::{point_in_ring, polygon_area, require_finite, Xy, Xyz};
use crate::tin::{build_tin, interpolate, Tin};
use serde::Deserialize;
use serde_json::{json, Value};

const EPS: f64 = 1.0e-9;

#[derive(Clone, Copy, Debug)]
pub struct Bench {
    pub enabled: bool,
    pub height: f64,
    pub width: f64,
    pub drain: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct PadSpec {
    pub elevation: f64,
    pub cut_slope: f64,
    pub fill_slope: f64,
    pub bench: Bench,
}

#[derive(Clone, Debug)]
pub struct GradeResult {
    pub elevation: f64,
    pub cut: f64,
    pub fill: f64,
    pub net: f64,
    pub footprint: f64,
    pub pad_area: f64,
    pub max_height: f64,
    pub daylight: Vec<Xy>,
    pub pad: Vec<Xy>,
    pub tadpoles: Vec<(Xy, Xy)>,
    pub benches: Vec<Vec<Xy>>,
    pub mesh_points: Vec<Xyz>,
    pub mesh_tris: Vec<[usize; 3]>,
    pub balanced: bool,
}

fn finite(v: f64, name: &str) -> Result<f64, String> {
    require_finite(v, name)
}

fn signed_area(ring: &[Xy]) -> f64 {
    let mut sum = 0.0;
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        sum += ring[i].x * ring[j].y - ring[j].x * ring[i].y;
    }
    sum * 0.5
}

fn close_ring(pts: &[Xy]) -> Vec<Xy> {
    if pts.len() >= 2 {
        let a = pts[0];
        let b = pts[pts.len() - 1];
        if (a.x - b.x).abs() < 1e-8 && (a.y - b.y).abs() < 1e-8 {
            return pts[..pts.len() - 1].to_vec();
        }
    }
    pts.to_vec()
}

fn dist_point_seg(p: Xy, a: Xy, b: Xy) -> (f64, Xy, f64) {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len2 = dx * dx + dy * dy;
    let t = if len2 < EPS {
        0.0
    } else {
        ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    }
    .clamp(0.0, 1.0);
    let q = Xy { x: a.x + dx * t, y: a.y + dy * t };
    ((p.x - q.x).hypot(p.y - q.y), q, t)
}

fn nearest_on_ring(p: Xy, ring: &[Xy]) -> (f64, usize, Xy) {
    let mut best = f64::INFINITY;
    let mut edge = 0;
    let mut q = ring[0];
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        let (d, hit, _) = dist_point_seg(p, a, b);
        if d < best {
            best = d;
            edge = i;
            q = hit;
        }
    }
    (best, edge, q)
}

pub fn slope_elevation(pad_z: f64, dist: f64, cut: bool, ratio: f64, bench: Bench) -> f64 {
    let ratio = ratio.max(0.2);
    if dist <= 0.0 {
        return pad_z;
    }
    if !bench.enabled || bench.height <= EPS || bench.width < 0.0 {
        let dz = dist / ratio;
        return if cut { pad_z + dz } else { pad_z - dz };
    }
    let mut remaining = dist;
    let mut z = pad_z;
    let mut guard = 0;
    while remaining > EPS && guard < 400 {
        guard += 1;
        let run = bench.height * ratio;
        if remaining <= run {
            let dz = remaining / ratio;
            return if cut { z + dz } else { z - dz };
        }
        remaining -= run;
        z += if cut { bench.height } else { -bench.height };
        let width = bench.width.max(0.0);
        if remaining <= width {
            return z - remaining * bench.drain.max(0.0);
        }
        remaining -= width;
        z -= width * bench.drain.max(0.0);
    }
    z
}

fn terrain(tin: &Tin, x: f64, y: f64) -> Result<f64, String> {
    interpolate(tin, x, y)?.ok_or_else(|| "ponto fora da TIN".to_string())
}

fn daylight_distance(
    tin: &Tin,
    origin: Xy,
    dir: Xy,
    pad_z: f64,
    cut: bool,
    ratio: f64,
    bench: Bench,
) -> Result<f64, String> {
    let z_edge = terrain(tin, origin.x, origin.y)?;
    if (z_edge - pad_z).abs() < 0.03 {
        return Ok(0.15);
    }
    let mut prev_d = 0.0;
    let mut prev_diff = z_edge - pad_z;
    let mut d = 0.25;
    while d <= 90.0 {
        let x = origin.x + dir.x * d;
        let y = origin.y + dir.y * d;
        let z_t = match interpolate(tin, x, y)? {
            Some(z) => z,
            None => return Err("o talude sai da TIN antes de encontrar o terreno".into()),
        };
        let z_d = slope_elevation(pad_z, d, cut, ratio, bench);
        let diff = z_t - z_d;
        if prev_diff.abs() < 0.02 || prev_diff.signum() != diff.signum() || diff.abs() < 0.02 {
            let denom = prev_diff - diff;
            let t = if denom.abs() < 1e-9 { 0.0 } else { prev_diff / denom };
            return Ok(prev_d + (d - prev_d) * t.clamp(0.0, 1.0));
        }
        prev_diff = diff;
        prev_d = d;
        d += 0.25;
    }
    Err("saia de aterro ou crista de corte não fecha no terreno".into())
}

fn outward_dir(ring: &[Xy], edge: usize, ccw: bool) -> Xy {
    let a = ring[edge];
    let b = ring[(edge + 1) % ring.len()];
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len = dx.hypot(dy).max(EPS);
    // CCW: outward is to the right of the edge direction.
    if ccw {
        Xy { x: dy / len, y: -dx / len }
    } else {
        Xy { x: -dy / len, y: dx / len }
    }
}

fn sample_boundary(ring: &[Xy], step: f64) -> Vec<(Xy, usize)> {
    let mut out = Vec::new();
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        let len = (b.x - a.x).hypot(b.y - a.y);
        let n = (len / step).ceil().max(1.0) as usize;
        for k in 0..n {
            let t = k as f64 / n as f64;
            out.push((Xy { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, i));
        }
    }
    out
}

fn design_at(tin: &Tin, pad: &[Xy], spec: &PadSpec, samples: &[(Xy, Xy, bool, f64)], p: Xy) -> Result<Option<f64>, String> {
    if point_in_ring(p, pad) {
        return Ok(Some(spec.elevation));
    }
    let (dist, edge, _) = nearest_on_ring(p, pad);
    let mut best = f64::INFINITY;
    let mut cut = false;
    let mut reach = 0.0;
    for (origin, _dir, is_cut, day) in samples {
        let d = (origin.x - p.x).hypot(origin.y - p.y);
        if d < best {
            best = d;
            cut = *is_cut;
            reach = *day;
        }
    }
    let _ = edge;
    if dist > reach + 0.4 {
        return Ok(None);
    }
    let ratio = if cut { spec.cut_slope } else { spec.fill_slope };
    let _ = tin;
    Ok(Some(slope_elevation(spec.elevation, dist, cut, ratio, spec.bench)))
}

fn volumes(tin: &Tin, pad: &[Xy], daylight: &[Xy], spec: &PadSpec, samples: &[(Xy, Xy, bool, f64)]) -> Result<(f64, f64, f64), String> {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in daylight {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
        min_y = min_y.min(p.y);
        max_y = max_y.max(p.y);
    }
    let cell = 2.0;
    let mut cut = 0.0;
    let mut fill = 0.0;
    let mut max_h: f64 = 0.0;
    let mut x = min_x + cell * 0.5;
    while x < max_x {
        let mut y = min_y + cell * 0.5;
        while y < max_y {
            let p = Xy { x, y };
            if point_in_ring(p, daylight) {
                if let Some(zd) = design_at(tin, pad, spec, samples, p)? {
                    if let Some(zt) = interpolate(tin, x, y)? {
                        let delta = zt - zd;
                        let area = cell * cell;
                        if delta > 0.0 {
                            cut += delta * area;
                        } else {
                            fill += -delta * area;
                        }
                        max_h = max_h.max((zd - spec.elevation).abs());
                    }
                }
            }
            y += cell;
        }
        x += cell;
    }
    if cut < 0.0 || fill < 0.0 {
        return Err("volume de platô negativo".into());
    }
    Ok((cut, fill, max_h))
}

fn build_mesh(pad: &[Xy], spec: &PadSpec, samples: &[(Xy, Xy, bool, f64)]) -> (Vec<Xyz>, Vec<[usize; 3]>) {
    let mut pts = Vec::new();
    let mut tris = Vec::new();
    let mut cx = 0.0;
    let mut cy = 0.0;
    for p in pad {
        cx += p.x;
        cy += p.y;
    }
    cx /= pad.len() as f64;
    cy /= pad.len() as f64;
    pts.push(Xyz { x: cx, y: cy, z: spec.elevation });
    let pad_start = pts.len();
    for (origin, _, _, _) in samples {
        pts.push(Xyz { x: origin.x, y: origin.y, z: spec.elevation });
    }
    for i in 0..samples.len() {
        let a = pad_start + i;
        let b = pad_start + (i + 1) % samples.len();
        tris.push([0, a, b]);
    }
    let max_day = samples.iter().map(|s| s.3).fold(0.0, f64::max);
    let step = if spec.bench.enabled && spec.bench.height > EPS { 0.6 } else { 1.5 };
    let rings = ((max_day / step).ceil() as usize).clamp(3, 48);
    let mut prev = pad_start;
    for ring_i in 1..=rings {
        let start = pts.len();
        for (origin, dir, cut, day) in samples {
            let d = day * ring_i as f64 / rings as f64;
            let ratio = if *cut { spec.cut_slope } else { spec.fill_slope };
            let z = slope_elevation(spec.elevation, d, *cut, ratio, spec.bench);
            pts.push(Xyz {
                x: origin.x + dir.x * d,
                y: origin.y + dir.y * d,
                z,
            });
        }
        for i in 0..samples.len() {
            let a = prev + i;
            let b = prev + (i + 1) % samples.len();
            let c = start + i;
            let d = start + (i + 1) % samples.len();
            tris.push([a, c, d]);
            tris.push([a, d, b]);
        }
        prev = start;
    }
    (pts, tris)
}

pub fn grade_pad(tin: &Tin, polygon: &[Xy], mut spec: PadSpec, balance: bool) -> Result<GradeResult, String> {
    finite(spec.cut_slope, "talude de corte")?;
    finite(spec.fill_slope, "talude de aterro")?;
    if spec.cut_slope <= 0.0 || spec.fill_slope <= 0.0 {
        return Err("talude de corte e de aterro devem ser positivos".into());
    }
    if spec.bench.enabled && (spec.bench.height <= 0.0 || spec.bench.width <= 0.0) {
        return Err("banqueta exige altura e largura positivas".into());
    }
    let pad = close_ring(polygon);
    if pad.len() < 3 {
        return Err("platô precisa de um polígono fechado".into());
    }
    for p in &pad {
        finite(p.x, "X")?;
        finite(p.y, "Y")?;
    }
    let (pad_area, _) = polygon_area(&pad)?;
    if pad_area <= EPS {
        return Err("platô sem área".into());
    }
    if balance {
        spec.elevation = balanced_elevation(tin, &pad, spec)?;
    }
    finite(spec.elevation, "cota do platô")?;
    let ccw = signed_area(&pad) > 0.0;
    let boundary = sample_boundary(&pad, 4.0);
    let mut samples = Vec::new();
    let mut daylight = Vec::new();
    let mut tadpoles = Vec::new();
    for (i, (origin, edge)) in boundary.iter().enumerate() {
        let z_edge = terrain(tin, origin.x, origin.y)?;
        let cut = z_edge >= spec.elevation;
        let ratio = if cut { spec.cut_slope } else { spec.fill_slope };
        let dir = outward_dir(&pad, *edge, ccw);
        let day = daylight_distance(tin, *origin, dir, spec.elevation, cut, ratio, spec.bench)?;
        let hit = Xy { x: origin.x + dir.x * day, y: origin.y + dir.y * day };
        daylight.push(hit);
        samples.push((*origin, dir, cut, day));
        if i % 2 == 0 && day > 0.4 {
            let head = Xy { x: origin.x + dir.x * day * 0.18, y: origin.y + dir.y * day * 0.18 };
            let tail = Xy { x: origin.x + dir.x * day * 0.82, y: origin.y + dir.y * day * 0.82 };
            tadpoles.push((head, tail));
        }
    }
    if daylight.len() < 3 {
        return Err("encontro do talude com o terreno incompleto".into());
    }
    let (footprint, _) = polygon_area(&daylight)?;
    let (cut, fill, max_height) = volumes(tin, &pad, &daylight, &spec, &samples)?;
    let (mesh_points, mesh_tris) = build_mesh(&pad, &spec, &samples);
    let benches = bench_rings(&samples, &spec);
    Ok(GradeResult {
        elevation: spec.elevation,
        cut,
        fill,
        net: cut - fill,
        footprint,
        pad_area,
        max_height,
        daylight,
        pad,
        tadpoles,
        benches,
        mesh_points,
        mesh_tris,
        balanced: balance,
    })
}

fn bench_rings(samples: &[(Xy, Xy, bool, f64)], spec: &PadSpec) -> Vec<Vec<Xy>> {
    if !spec.bench.enabled || spec.bench.height <= EPS {
        return Vec::new();
    }
    let mut rings = Vec::new();
    for bench_i in 1..=6 {
        let mut current = Vec::new();
        let mut ring = Vec::new();
        for (origin, dir, cut, day) in samples {
            let ratio = if *cut { spec.cut_slope } else { spec.fill_slope };
            let start = bench_i as f64 * spec.bench.height * ratio + (bench_i as f64 - 1.0) * spec.bench.width;
            if start + 0.2 < *day {
                current.push(Xy {
                    x: origin.x + dir.x * start,
                    y: origin.y + dir.y * start,
                });
            } else if current.len() >= 2 {
                ring.append(&mut current);
            } else {
                current.clear();
            }
        }
        if current.len() >= 2 {
            ring.append(&mut current);
        }
        if ring.len() >= 3 {
            rings.push(ring);
        }
    }
    rings
}

pub fn balanced_elevation(tin: &Tin, pad: &[Xy], spec: PadSpec) -> Result<f64, String> {
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for p in pad {
        let z = terrain(tin, p.x, p.y)?;
        lo = lo.min(z);
        hi = hi.max(z);
    }
    lo -= 4.0;
    hi += 4.0;
    for _ in 0..22 {
        let mid = 0.5 * (lo + hi);
        let mut trial = spec;
        trial.elevation = mid;
        let graded = grade_pad(tin, pad, trial, false)?;
        if graded.cut > graded.fill {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(0.5 * (lo + hi))
}

#[derive(Deserialize)]
struct GradeIn {
    points: Vec<Pt>,
    polygon: Vec<XyIn>,
    #[serde(default)]
    elevation: Option<f64>,
    #[serde(default)]
    balance: bool,
    #[serde(default = "cut_default")]
    cut_slope: f64,
    #[serde(default = "fill_default")]
    fill_slope: f64,
    #[serde(default)]
    bench: bool,
    #[serde(default = "bench_h")]
    bench_height: f64,
    #[serde(default = "bench_w")]
    bench_width: f64,
    #[serde(default = "bench_d")]
    bench_drain: f64,
}

#[derive(Deserialize)]
struct Pt {
    x: f64,
    y: f64,
    z: f64,
}

#[derive(Deserialize)]
struct XyIn {
    x: f64,
    y: f64,
}

fn cut_default() -> f64 { 1.0 }
fn fill_default() -> f64 { 1.5 }
fn bench_h() -> f64 { 6.0 }
fn bench_w() -> f64 { 2.5 }
fn bench_d() -> f64 { 0.02 }

pub fn api_grading(body: &str) -> String {
    match grade_inner(body) {
        Ok(v) => v.to_string(),
        Err(e) => json!({"ok": false, "error": e, "nan": 0}).to_string(),
    }
}

fn grade_inner(body: &str) -> Result<Value, String> {
    let input: GradeIn = serde_json::from_str(body).map_err(|e| format!("JSON de platô inválido: {e}"))?;
    let pts: Vec<Xyz> = input.points.iter().map(|p| Xyz { x: p.x, y: p.y, z: p.z }).collect();
    let tin = build_tin(&pts)?;
    let polygon: Vec<Xy> = input.polygon.iter().map(|p| Xy { x: p.x, y: p.y }).collect();
    let spec = PadSpec {
        elevation: input.elevation.unwrap_or(0.0),
        cut_slope: input.cut_slope,
        fill_slope: input.fill_slope,
        bench: Bench {
            enabled: input.bench,
            height: input.bench_height,
            width: input.bench_width,
            drain: input.bench_drain,
        },
    };
    if !input.balance && input.elevation.is_none() {
        return Err("informe a cota do platô ou o equilíbrio corte=aterro".into());
    }
    let graded = grade_pad(&tin, &polygon, spec, input.balance)?;
    if graded.cut < 0.0 || graded.fill < 0.0 || (graded.net - (graded.cut - graded.fill)).abs() > 1e-6 {
        return Err("contrato de volume do platô violado".into());
    }
    Ok(json!({
        "ok": true,
        "nan": 0,
        "elevation": graded.elevation,
        "cut": graded.cut,
        "fill": graded.fill,
        "net": graded.net,
        "footprint": graded.footprint,
        "padArea": graded.pad_area,
        "maxHeight": graded.max_height,
        "balanced": graded.balanced,
        "daylight": graded.daylight.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>(),
        "pad": graded.pad.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>(),
        "tadpoles": graded.tadpoles.iter().map(|(a, b)| json!({"x1": a.x, "y1": a.y, "x2": b.x, "y2": b.y})).collect::<Vec<_>>(),
        "benches": graded.benches.iter().map(|ring| ring.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>()).collect::<Vec<_>>(),
        "mesh": {
            "points": graded.mesh_points.iter().map(|p| json!({"x": p.x, "y": p.y, "z": p.z})).collect::<Vec<_>>(),
            "triangles": graded.mesh_tris,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plane_tin(z0: f64, slope_x: f64) -> Tin {
        let mut pts = Vec::new();
        for i in 0..28 {
            for j in 0..28 {
                let x = -20.0 + i as f64 * 5.0;
                let y = -20.0 + j as f64 * 5.0;
                pts.push(Xyz { x, y, z: z0 + slope_x * x });
            }
        }
        build_tin(&pts).unwrap()
    }

    fn square() -> Vec<Xy> {
        vec![
            Xy { x: 20.0, y: 20.0 },
            Xy { x: 40.0, y: 20.0 },
            Xy { x: 40.0, y: 40.0 },
            Xy { x: 20.0, y: 40.0 },
        ]
    }

    fn spec(z: f64, bench: bool) -> PadSpec {
        PadSpec {
            elevation: z,
            cut_slope: 1.0,
            fill_slope: 1.5,
            bench: Bench { enabled: bench, height: 6.0, width: 2.5, drain: 0.02 },
        }
    }

    #[test]
    fn flat_fill_daylight_matches_slope_ratio() {
        let tin = plane_tin(12.0, 0.0);
        let cut = grade_pad(&tin, &square(), spec(10.0, false), false).unwrap();
        let day = &cut.daylight[0];
        let pad = Xy { x: 20.0, y: 20.0 };
        let dist = (day.x - pad.x).hypot(day.y - pad.y);
        // corte 1:1 sobre 2 m encontra o terreno a 2 m
        assert!((dist - 2.0).abs() < 0.4, "daylight corte {dist}");
        assert!(cut.cut > cut.fill);
        let fill = grade_pad(&tin, &square(), spec(14.0, false), false).unwrap();
        let day_f = &fill.daylight[0];
        let dist_f = (day_f.x - pad.x).hypot(day_f.y - pad.y);
        // aterro 1:1.5 sobre 2 m encontra o terreno a 3 m
        assert!((dist_f - 3.0).abs() < 0.45, "daylight aterro {dist_f}");
        assert!(fill.fill > fill.cut);
        assert!((fill.net - (fill.cut - fill.fill)).abs() < 1e-9);
        assert!(fill.footprint > fill.pad_area);
    }

    #[test]
    fn bench_lengthens_the_slope() {
        let tin = plane_tin(4.0, 0.0);
        let plain = grade_pad(&tin, &square(), spec(16.0, false), false).unwrap();
        let benched = grade_pad(&tin, &square(), spec(16.0, true), false).unwrap();
        assert!(benched.footprint > plain.footprint, "{} vs {}", benched.footprint, plain.footprint);
        assert!(benched.max_height > 6.0);
    }

    #[test]
    fn balanced_elevation_reduces_imbalance() {
        let tin = plane_tin(10.0, 0.08);
        let low = grade_pad(&tin, &square(), spec(9.0, false), false).unwrap();
        let balanced = grade_pad(&tin, &square(), spec(0.0, false), true).unwrap();
        assert!(balanced.balanced);
        assert!((balanced.cut - balanced.fill).abs() < (low.cut - low.fill).abs());
        assert!(balanced.elevation > 10.5 && balanced.elevation < 14.5, "z {}", balanced.elevation);
    }

    #[test]
    fn rejects_non_positive_slope() {
        let tin = plane_tin(10.0, 0.0);
        let mut bad = spec(10.0, false);
        bad.cut_slope = 0.0;
        assert!(grade_pad(&tin, &square(), bad, false).is_err());
    }
}
