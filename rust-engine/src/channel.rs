//! Canais abertos e hidrologia de bacia contribuinte.
//!
//! Delineação D8 sobre TIN ou MDT, tempo de concentração, IDF, vazão de
//! projeto (racional, racional modificado e SCS-CN / hidrograma unitário
//! triangular) e hidráulica de Manning: profundidade normal, crítica,
//! Froude, borda livre, tensão de arraste e dimensionamento.

use crate::geom::{require_finite, Xy, Xyz};
use crate::hydro::{rasterize_points, Dem};
use crate::tin::{build_tin, interpolate};
use serde::Deserialize;
use serde_json::{json, Value};

const G: f64 = 9.81;
const GAMMA: f64 = 9810.0;
const N8: [(isize, isize); 8] = [
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
];

fn finite(v: f64, name: &str) -> Result<f64, String> {
    require_finite(v, name)
}

fn fail(msg: &str) -> String {
    json!({ "ok": false, "error": msg, "nan": 0 }).to_string()
}

#[derive(Clone, Debug)]
pub struct SectionGeom {
    pub area: f64,
    pub perimeter: f64,
    pub top: f64,
    pub radius: f64,
    pub depth_h: f64,
}

#[derive(Clone, Debug)]
pub struct HydroState {
    pub y: f64,
    pub area: f64,
    pub perimeter: f64,
    pub top: f64,
    pub radius: f64,
    pub velocity: f64,
    pub froude: f64,
    pub tau: f64,
    pub discharge: f64,
}

#[derive(Clone, Debug)]
pub enum SectionKind {
    Trapezoidal { b: f64, z: f64 },
    Rectangular { b: f64 },
    Triangular { z: f64 },
    Circular { d: f64 },
    Compound { pts: Vec<(f64, f64)> },
}

impl SectionKind {
    fn max_depth(&self) -> f64 {
        match self {
            SectionKind::Circular { d } => *d * 0.999,
            SectionKind::Compound { pts } => {
                let zmin = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
                let zmax = pts.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
                (zmax - zmin).max(0.05)
            }
            _ => 20.0,
        }
    }
}

pub fn geom_at(kind: &SectionKind, y: f64) -> Result<SectionGeom, String> {
    finite(y, "profundidade")?;
    if y <= 0.0 {
        return Err("a profundidade deve ser positiva".into());
    }
    let (area, perimeter, top) = match kind {
        SectionKind::Rectangular { b } => {
            finite(*b, "largura")?;
            if *b <= 0.0 {
                return Err("largura de fundo inválida".into());
            }
            (*b * y, *b + 2.0 * y, *b)
        }
        SectionKind::Trapezoidal { b, z } => {
            finite(*b, "largura")?;
            finite(*z, "talude")?;
            if *b < 0.0 || *z < 0.0 {
                return Err("geometria trapezoidal inválida".into());
            }
            let top = *b + 2.0 * *z * y;
            let area = (*b + *z * y) * y;
            let peri = *b + 2.0 * y * (1.0 + *z * *z).sqrt();
            (area, peri, top)
        }
        SectionKind::Triangular { z } => {
            finite(*z, "talude")?;
            if *z <= 0.0 {
                return Err("talude triangular deve ser positivo".into());
            }
            let top = 2.0 * *z * y;
            ( *z * y * y, 2.0 * y * (1.0 + *z * *z).sqrt(), top)
        }
        SectionKind::Circular { d } => {
            finite(*d, "diâmetro")?;
            if *d <= 0.0 {
                return Err("diâmetro inválido".into());
            }
            if y >= *d {
                let area = std::f64::consts::PI * d * d / 4.0;
                (area, std::f64::consts::PI * d, 1e-6)
            } else {
                let theta = 2.0 * (1.0 - 2.0 * y / d).clamp(-1.0, 1.0).acos();
                let area = (d * d / 8.0) * (theta - theta.sin());
                let peri = (d / 2.0) * theta;
                let top = 2.0 * (y * (d - y)).max(0.0).sqrt();
                (area, peri, top.max(1e-6))
            }
        }
        SectionKind::Compound { pts } => compound_geom(pts, y)?,
    };
    if area <= 0.0 || perimeter <= 0.0 {
        return Err("seção molhada degenerada".into());
    }
    Ok(SectionGeom {
        area,
        perimeter,
        top,
        radius: area / perimeter,
        depth_h: area / top.max(1e-9),
    })
}

fn compound_geom(pts: &[(f64, f64)], y: f64) -> Result<(f64, f64, f64), String> {
    if pts.len() < 2 {
        return Err("seção composta precisa de pelo menos dois pontos".into());
    }
    let z0 = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let water = z0 + y;
    let mut area = 0.0;
    let mut peri = 0.0;
    let mut top = 0.0;
    for w in pts.windows(2) {
        let (x1, z1) = w[0];
        let (x2, z2) = w[1];
        finite(x1, "X da seção")?;
        finite(z1, "Z da seção")?;
        finite(x2, "X da seção")?;
        finite(z2, "Z da seção")?;
        let wet1 = z1 < water;
        let wet2 = z2 < water;
        if !wet1 && !wet2 {
            continue;
        }
        let (xa, za, xb, zb) = if wet1 && wet2 {
            (x1, z1, x2, z2)
        } else if wet1 {
            let t = (water - z1) / (z2 - z1);
            (x1, z1, x1 + t * (x2 - x1), water)
        } else {
            let t = (water - z2) / (z1 - z2);
            (x2 + t * (x1 - x2), water, x2, z2)
        };
        let dx = xb - xa;
        let h1 = (water - za).max(0.0);
        let h2 = (water - zb).max(0.0);
        area += 0.5 * (h1 + h2) * dx.abs();
        peri += ((xb - xa).hypot(zb - za)).abs();
        top += dx.abs();
    }
    if area <= 0.0 {
        return Err("nível d'água abaixo do fundo da seção composta".into());
    }
    Ok((area, peri.max(1e-9), top.max(1e-9)))
}

pub fn manning_q(kind: &SectionKind, y: f64, n: f64, slope: f64) -> Result<f64, String> {
    finite(n, "Manning")?;
    finite(slope, "declividade")?;
    if n <= 0.0 {
        return Err("rugosidade de Manning deve ser positiva".into());
    }
    if slope <= 0.0 {
        return Err("declividade deve ser positiva no sentido do escoamento".into());
    }
    let g = geom_at(kind, y)?;
    Ok((1.0 / n) * g.area * g.radius.powf(2.0 / 3.0) * slope.sqrt())
}

pub fn normal_depth(kind: &SectionKind, q: f64, n: f64, slope: f64) -> Result<f64, String> {
    finite(q, "vazão")?;
    if q <= 0.0 {
        return Err("vazão de projeto deve ser positiva".into());
    }
    let mut lo = 1e-4;
    let mut hi = kind.max_depth();
    let q_hi = manning_q(kind, hi, n, slope)?;
    if q_hi < q {
        hi = (hi * 4.0).min(40.0);
        let q2 = manning_q(kind, hi, n, slope)?;
        if q2 < q {
            return Err("a seção não comporta a vazão de projeto na profundidade máxima".into());
        }
    }
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        if manning_q(kind, mid, n, slope)? < q {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(0.5 * (lo + hi))
}

pub fn critical_depth(kind: &SectionKind, q: f64) -> Result<f64, String> {
    finite(q, "vazão")?;
    if q <= 0.0 {
        return Err("vazão de projeto deve ser positiva".into());
    }
    let target = q * q / G;
    let mut lo = 1e-4;
    let mut hi = kind.max_depth().max(8.0);
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        let g = geom_at(kind, mid)?;
        let lhs = g.area.powi(3) / g.top.max(1e-9);
        if lhs < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(0.5 * (lo + hi))
}

pub fn hydro_at(kind: &SectionKind, y: f64, q: f64, slope: f64) -> Result<HydroState, String> {
    let g = geom_at(kind, y)?;
    let velocity = if g.area > 0.0 { q / g.area } else { 0.0 };
    let froude = velocity / (G * g.depth_h).sqrt();
    let tau = GAMMA * g.radius * slope.max(0.0);
    Ok(HydroState {
        y,
        area: g.area,
        perimeter: g.perimeter,
        top: g.top,
        radius: g.radius,
        velocity,
        froude,
        tau,
        discharge: q,
    })
}

pub fn size_width(kind_base: &SectionKind, q: f64, n: f64, slope: f64, y_target: f64) -> Result<f64, String> {
    finite(y_target, "profundidade alvo")?;
    if y_target <= 0.0 {
        return Err("profundidade alvo deve ser positiva".into());
    }
    let mut lo = 0.40;
    let mut hi = 40.0;
    for _ in 0..50 {
        let mid = 0.5 * (lo + hi);
        let kind = with_width(kind_base, mid)?;
        let q_mid = manning_q(&kind, y_target, n, slope)?;
        if q_mid < q {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(0.5 * (lo + hi))
}

fn with_width(kind: &SectionKind, b: f64) -> Result<SectionKind, String> {
    match kind {
        SectionKind::Trapezoidal { z, .. } => Ok(SectionKind::Trapezoidal { b, z: *z }),
        SectionKind::Rectangular { .. } => Ok(SectionKind::Rectangular { b }),
        SectionKind::Triangular { z } => Ok(SectionKind::Triangular { z: *z }),
        SectionKind::Circular { d } => Ok(SectionKind::Circular { d: *d }),
        SectionKind::Compound { pts } => Ok(SectionKind::Compound { pts: pts.clone() }),
    }
}

pub fn permissible_velocity(lining: &str) -> f64 {
    match lining {
        "concreto" | "concrete" => 6.0,
        "enrocamento" | "riprap" => 3.5,
        "gabião" | "gabiao" | "gabion" => 4.0,
        "grama" | "grass" => 1.8,
        "solo" | "earth" | "terra" => 0.9,
        "pedra" | "stone" => 2.5,
        _ => 2.0,
    }
}

pub fn manning_n(lining: &str) -> f64 {
    match lining {
        "concreto" | "concrete" => 0.013,
        "enrocamento" | "riprap" => 0.035,
        "gabião" | "gabiao" | "gabion" => 0.027,
        "grama" | "grass" => 0.030,
        "solo" | "earth" | "terra" => 0.025,
        "pedra" | "stone" => 0.033,
        _ => 0.025,
    }
}

pub fn kirpich_min(length_m: f64, slope: f64) -> Result<f64, String> {
    finite(length_m, "comprimento")?;
    finite(slope, "declividade")?;
    if length_m <= 0.0 || slope <= 0.0 {
        return Err("Kirpich exige comprimento e declividade positivos".into());
    }
    Ok(0.0195 * length_m.powf(0.77) * slope.powf(-0.385))
}

pub fn california_min(length_m: f64, drop_m: f64) -> Result<f64, String> {
    finite(length_m, "comprimento")?;
    finite(drop_m, "desnível")?;
    if length_m <= 0.0 || drop_m <= 0.0 {
        return Err("California Culverts exige L e H positivos".into());
    }
    let l_km = length_m / 1000.0;
    Ok(57.0 * (l_km.powi(3) / drop_m).powf(0.385))
}

pub fn giandotti_min(area_km2: f64, length_m: f64, drop_m: f64) -> Result<f64, String> {
    finite(area_km2, "área")?;
    finite(length_m, "comprimento")?;
    finite(drop_m, "desnível")?;
    if area_km2 <= 0.0 || length_m <= 0.0 || drop_m <= 0.0 {
        return Err("Giandotti exige área, L e H positivos".into());
    }
    let l_km = length_m / 1000.0;
    let hours = (4.0 * area_km2.sqrt() + 1.5 * l_km) / (0.8 * drop_m.sqrt());
    Ok(hours * 60.0)
}

pub fn idf_intensity(k: f64, t_years: f64, a: f64, duration_min: f64, b: f64, c: f64) -> Result<f64, String> {
    for (v, n) in [(k, "K"), (t_years, "T"), (a, "a"), (duration_min, "t"), (b, "b"), (c, "c")] {
        finite(v, n)?;
    }
    if k <= 0.0 || t_years <= 0.0 || duration_min < 0.0 || (duration_min + b) <= 0.0 {
        return Err("coeficientes IDF inválidos".into());
    }
    Ok(k * t_years.powf(a) / (duration_min + b).powf(c))
}

pub fn rational_q(c: f64, i_mm_h: f64, area_km2: f64) -> Result<f64, String> {
    finite(c, "C")?;
    finite(i_mm_h, "intensidade")?;
    finite(area_km2, "área")?;
    if !(0.0..=1.0).contains(&c) || i_mm_h < 0.0 || area_km2 <= 0.0 {
        return Err("parâmetros do método racional inválidos".into());
    }
    Ok(c * i_mm_h * area_km2 / 3.6)
}

pub fn frequency_factor(t_years: f64) -> f64 {
    if t_years <= 10.0 {
        1.0
    } else if t_years <= 25.0 {
        1.1
    } else if t_years <= 50.0 {
        1.2
    } else {
        1.25
    }
}

pub fn scs_storage_mm(cn: f64) -> Result<f64, String> {
    finite(cn, "CN")?;
    if cn <= 1.0 || cn > 100.0 {
        return Err("CN deve estar entre 1 e 100".into());
    }
    Ok(25400.0 / cn - 254.0)
}

pub fn scs_runoff_mm(p_mm: f64, cn: f64) -> Result<f64, String> {
    finite(p_mm, "precipitação")?;
    if p_mm < 0.0 {
        return Err("precipitação negativa".into());
    }
    let s = scs_storage_mm(cn)?;
    let ia = 0.2 * s;
    if p_mm <= ia {
        return Ok(0.0);
    }
    Ok((p_mm - ia).powi(2) / (p_mm - ia + s))
}

pub fn scs_peak_m3s(area_km2: f64, runoff_mm: f64, tc_min: f64) -> Result<f64, String> {
    finite(area_km2, "área")?;
    finite(runoff_mm, "lâmina")?;
    finite(tc_min, "tc")?;
    if area_km2 <= 0.0 || tc_min <= 0.0 {
        return Err("área e tc devem ser positivos no hidrograma SCS".into());
    }
    if runoff_mm <= 0.0 {
        return Ok(0.0);
    }
    let tc_h = tc_min / 60.0;
    let d_h = (tc_h / 6.0).max(0.05);
    let tp = d_h / 2.0 + 0.6 * tc_h;
    Ok(0.208 * area_km2 * runoff_mm / tp)
}

fn dem_from_input(points: &[Xyz], dem: Option<&DemIn>, cell: f64) -> Result<Dem, String> {
    if let Some(grid) = dem {
        if grid.values.len() != grid.width * grid.height || grid.width < 3 || grid.height < 3 {
            return Err("grade do MDT inválida".into());
        }
        for v in &grid.values {
            finite(*v, "cota")?;
        }
        return Ok(Dem {
            width: grid.width,
            height: grid.height,
            origin_x: grid.origin_x,
            origin_y: grid.origin_y,
            cell: grid.cell,
            z: grid.values.clone(),
        });
    }
    rasterize_points(points, cell)
}

fn idx(dem: &Dem, col: usize, row: usize) -> usize {
    row * dem.width + col
}

fn xy(dem: &Dem, col: usize, row: usize) -> (f64, f64) {
    (
        dem.origin_x + (col as f64 + 0.5) * dem.cell,
        dem.origin_y + (row as f64 + 0.5) * dem.cell,
    )
}

fn fill_pits(dem: &Dem) -> Vec<f64> {
    let mut z = dem.z.clone();
    for _ in 0..40 {
        let mut changed = false;
        for row in 0..dem.height {
            for col in 0..dem.width {
                let i = idx(dem, col, row);
                let mut min_n = f64::INFINITY;
                let mut lower = false;
                for (dc, dr) in N8 {
                    let nc = col as isize + dc;
                    let nr = row as isize + dr;
                    if nc < 0 || nr < 0 || nc as usize >= dem.width || nr as usize >= dem.height {
                        lower = true;
                        continue;
                    }
                    let nz = z[idx(dem, nc as usize, nr as usize)];
                    min_n = min_n.min(nz);
                    if nz < z[i] - 1e-9 {
                        lower = true;
                    }
                }
                if !lower && min_n.is_finite() && min_n > z[i] {
                    z[i] = min_n + 1e-4;
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    z
}

fn d8_dir(dem: &Dem, z: &[f64]) -> Vec<Option<usize>> {
    let mut dir = vec![None; z.len()];
    for row in 0..dem.height {
        for col in 0..dem.width {
            let i = idx(dem, col, row);
            let mut best = None;
            let mut best_slope = 0.0;
            for (dc, dr) in N8 {
                let nc = col as isize + dc;
                let nr = row as isize + dr;
                if nc < 0 || nr < 0 || nc as usize >= dem.width || nr as usize >= dem.height {
                    continue;
                }
                let j = idx(dem, nc as usize, nr as usize);
                let dist = if dc != 0 && dr != 0 { dem.cell * std::f64::consts::SQRT_2 } else { dem.cell };
                let slope = (z[i] - z[j]) / dist;
                if slope > best_slope {
                    best_slope = slope;
                    best = Some(j);
                }
            }
            dir[i] = best;
        }
    }
    dir
}

fn nearest_cell(dem: &Dem, x: f64, y: f64) -> usize {
    let col = ((x - dem.origin_x) / dem.cell - 0.5).round().clamp(0.0, (dem.width - 1) as f64) as usize;
    let row = ((y - dem.origin_y) / dem.cell - 0.5).round().clamp(0.0, (dem.height - 1) as f64) as usize;
    idx(dem, col, row)
}

fn flow_accumulation(dir: &[Option<usize>]) -> Vec<u32> {
    let n = dir.len();
    let mut acc = vec![1u32; n];
    let mut indeg = vec![0u32; n];
    for d in dir {
        if let Some(j) = d {
            indeg[*j] += 1;
        }
    }
    let mut queue: Vec<usize> = (0..n).filter(|&i| indeg[i] == 0).collect();
    let mut head = 0;
    while head < queue.len() {
        let i = queue[head];
        head += 1;
        if let Some(j) = dir[i] {
            acc[j] = acc[j].saturating_add(acc[i]);
            indeg[j] -= 1;
            if indeg[j] == 0 {
                queue.push(j);
            }
        }
    }
    acc
}

fn snap_outlet(dem: &Dem, dir: &[Option<usize>], x: f64, y: f64) -> usize {
    let start = nearest_cell(dem, x, y);
    let acc = flow_accumulation(dir);
    let (c0, r0) = (start % dem.width, start / dem.width);
    let mut best = start;
    let mut best_acc = acc[start];
    for dr in -3isize..=3 {
        for dc in -3isize..=3 {
            let nc = c0 as isize + dc;
            let nr = r0 as isize + dr;
            if nc < 0 || nr < 0 || nc as usize >= dem.width || nr as usize >= dem.height {
                continue;
            }
            let i = idx(dem, nc as usize, nr as usize);
            if acc[i] > best_acc {
                best_acc = acc[i];
                best = i;
            }
        }
    }
    best
}

fn catchment_mask(dir: &[Option<usize>], outlet: usize) -> Vec<bool> {
    let n = dir.len();
    let mut incoming: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (i, d) in dir.iter().enumerate() {
        if let Some(j) = d {
            incoming[*j].push(i);
        }
    }
    let mut mask = vec![false; n];
    let mut stack = vec![outlet];
    mask[outlet] = true;
    while let Some(i) = stack.pop() {
        for &up in &incoming[i] {
            if !mask[up] {
                mask[up] = true;
                stack.push(up);
            }
        }
    }
    mask
}

fn catchment_cells(dem: &Dem, mask: &[bool]) -> Vec<Value> {
    let mut cells = Vec::new();
    for row in 0..dem.height {
        for col in 0..dem.width {
            if mask[idx(dem, col, row)] {
                cells.push(json!({
                    "x": dem.origin_x + col as f64 * dem.cell,
                    "y": dem.origin_y + row as f64 * dem.cell,
                    "cell": dem.cell
                }));
            }
        }
    }
    cells
}

fn mask_ring(dem: &Dem, mask: &[bool]) -> Vec<Xy> {
    let mut edges: Vec<((i64, i64), (i64, i64))> = Vec::new();
    let key = |x: f64, y: f64| ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64);
    for row in 0..dem.height {
        for col in 0..dem.width {
            if !mask[idx(dem, col, row)] {
                continue;
            }
            let x0 = dem.origin_x + col as f64 * dem.cell;
            let y0 = dem.origin_y + row as f64 * dem.cell;
            let x1 = x0 + dem.cell;
            let y1 = y0 + dem.cell;
            let sides = [
                (col as isize, row as isize - 1, (x0, y0), (x1, y0)),
                (col as isize + 1, row as isize, (x1, y0), (x1, y1)),
                (col as isize, row as isize + 1, (x1, y1), (x0, y1)),
                (col as isize - 1, row as isize, (x0, y1), (x0, y0)),
            ];
            for (nc, nr, a, b) in sides {
                let outside = nc < 0
                    || nr < 0
                    || nc as usize >= dem.width
                    || nr as usize >= dem.height
                    || !mask[idx(dem, nc as usize, nr as usize)];
                if outside {
                    edges.push((key(a.0, a.1), key(b.0, b.1)));
                }
            }
        }
    }
    if edges.is_empty() {
        return Vec::new();
    }
    let mut adj: std::collections::HashMap<(i64, i64), Vec<(i64, i64)>> = std::collections::HashMap::new();
    for (a, b) in &edges {
        adj.entry(*a).or_default().push(*b);
    }
    let mut best: Vec<Xy> = Vec::new();
    let starts: Vec<(i64, i64)> = adj.keys().copied().collect();
    for start in starts {
        let mut ring = Vec::new();
        let mut cur = start;
        let mut guard = 0;
        loop {
            ring.push(Xy { x: cur.0 as f64 / 1000.0, y: cur.1 as f64 / 1000.0 });
            let Some(nexts) = adj.get_mut(&cur) else { break };
            let Some(next) = nexts.pop() else { break };
            cur = next;
            guard += 1;
            if cur == start || guard > edges.len() + 2 {
                ring.push(Xy { x: start.0 as f64 / 1000.0, y: start.1 as f64 / 1000.0 });
                break;
            }
        }
        if ring.len() > best.len() {
            best = ring;
        }
    }
    best
}

fn step_distance(dem: &Dem, a: usize, b: usize) -> f64 {
    let (c1, r1) = (a % dem.width, a / dem.width);
    let (c2, r2) = (b % dem.width, b / dem.width);
    if c1 != c2 && r1 != r2 {
        dem.cell * std::f64::consts::SQRT_2
    } else {
        dem.cell
    }
}

fn flow_length_to_outlet(dem: &Dem, dir: &[Option<usize>], mask: &[bool], outlet: usize) -> Vec<f64> {
    let n = dir.len();
    let mut length = vec![f64::NAN; n];
    length[outlet] = 0.0;
    for start in 0..n {
        if !mask[start] || length[start].is_finite() {
            continue;
        }
        let mut chain = Vec::new();
        let mut cur = start;
        let mut guard = 0;
        while mask[cur] && !length[cur].is_finite() {
            chain.push(cur);
            let Some(next) = dir[cur] else { break };
            if !mask[next] {
                break;
            }
            cur = next;
            guard += 1;
            if guard > n {
                break;
            }
        }
        let mut acc = if length[cur].is_finite() { length[cur] } else { 0.0 };
        for &cell in chain.iter().rev() {
            if let Some(next) = dir[cell] {
                if mask[next] {
                    acc += step_distance(dem, cell, next);
                }
            }
            length[cell] = acc;
        }
    }
    length
}

fn longest_path(dem: &Dem, z: &[f64], dir: &[Option<usize>], mask: &[bool], outlet: usize) -> (Vec<Xy>, f64, f64, f64) {
    let n = dir.len();
    let length = flow_length_to_outlet(dem, dir, mask, outlet);
    let mut head = outlet;
    let mut best = 0.0;
    for i in 0..n {
        if mask[i] && length[i].is_finite() && length[i] > best {
            best = length[i];
            head = i;
        }
    }
    let mut path = Vec::new();
    let mut cur = head;
    let mut guard = 0;
    loop {
        let (c, r) = (cur % dem.width, cur / dem.width);
        let (x, y) = xy(dem, c, r);
        path.push(Xy { x, y });
        if cur == outlet {
            break;
        }
        let Some(next) = dir[cur] else { break };
        if !mask[next] {
            break;
        }
        cur = next;
        guard += 1;
        if guard > n {
            break;
        }
    }
    let mut plan = 0.0;
    for w in path.windows(2) {
        plan += (w[1].x - w[0].x).hypot(w[1].y - w[0].y);
    }
    let z_head = z[head];
    let z_out = z[outlet];
    (path, plan, (z_head - z_out).max(0.0), z_head)
}

fn polygon_area(ring: &[Xy]) -> f64 {
    if ring.len() < 3 {
        return 0.0;
    }
    let mut a = 0.0;
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        a += ring[i].x * ring[j].y - ring[j].x * ring[i].y;
    }
    a.abs() * 0.5
}

fn point_in_ring(p: Xy, ring: &[Xy]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let yi = ring[i].y;
        let yj = ring[j].y;
        if (yi > p.y) != (yj > p.y) {
            let xint = (ring[j].x - ring[i].x) * (p.y - yi) / (yj - yi + 1e-18) + ring[i].x;
            if p.x < xint {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

fn polygon_metrics(dem: &Dem, z: &[f64], ring: &[Xy]) -> Result<(f64, f64, f64, f64, Vec<Xy>), String> {
    if ring.len() < 3 {
        return Err("polígono da bacia precisa de pelo menos 3 vértices".into());
    }
    let area = polygon_area(ring);
    if area <= 0.0 {
        return Err("área da bacia nula".into());
    }
    let mut zs = Vec::new();
    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    let mut outlet = ring[0];
    for row in 0..dem.height {
        for col in 0..dem.width {
            let (x, y) = xy(dem, col, row);
            if point_in_ring(Xy { x, y }, ring) {
                let zz = z[idx(dem, col, row)];
                zs.push(zz);
                if zz < min_z {
                    min_z = zz;
                    outlet = Xy { x, y };
                }
                max_z = max_z.max(zz);
            }
        }
    }
    let drop = if zs.is_empty() { 0.0 } else { (max_z - min_z).max(0.0) };
    let mut max_d = 0.0;
    let mut a = ring[0];
    let mut b = ring[1];
    for i in 0..ring.len() {
        for j in i + 1..ring.len() {
            let d = (ring[i].x - ring[j].x).hypot(ring[i].y - ring[j].y);
            if d > max_d {
                max_d = d;
                a = ring[i];
                b = ring[j];
            }
        }
    }
    let path = vec![a, b, outlet];
    Ok((area, max_d.max(1.0), drop, if zs.is_empty() { 0.0 } else { zs.iter().sum::<f64>() / zs.len() as f64 }, path))
}

fn weighted(values: &[(f64, f64)]) -> f64 {
    let area: f64 = values.iter().map(|v| v.0).sum();
    if area <= 0.0 {
        return 0.0;
    }
    values.iter().map(|v| v.0 * v.1).sum::<f64>() / area
}

fn parse_kind(input: &ChannelIn) -> Result<SectionKind, String> {
    match input.section.as_str() {
        "rectangular" => Ok(SectionKind::Rectangular { b: input.b }),
        "triangular" => Ok(SectionKind::Triangular { z: input.z_side }),
        "circular" => Ok(SectionKind::Circular { d: input.diameter }),
        "compound" => {
            if input.compound.len() < 2 {
                return Err("seção composta sem pontos".into());
            }
            Ok(SectionKind::Compound {
                pts: input.compound.iter().map(|p| (p.x, p.z)).collect(),
            })
        }
        _ => Ok(SectionKind::Trapezoidal { b: input.b, z: input.z_side }),
    }
}

fn sample_axis(axis: &[Xy], step: f64) -> Result<Vec<(f64, Xy)>, String> {
    if axis.len() < 2 {
        return Err("o eixo do canal precisa de pelo menos dois pontos".into());
    }
    let mut out = Vec::new();
    let mut station = 0.0;
    out.push((0.0, axis[0]));
    for w in axis.windows(2) {
        let len = (w[1].x - w[0].x).hypot(w[1].y - w[0].y);
        if len < 1e-6 {
            continue;
        }
        let n = (len / step).ceil().max(1.0) as usize;
        for k in 1..=n {
            let t = k as f64 / n as f64;
            station += len / n as f64;
            out.push((
                station,
                Xy {
                    x: w[0].x + (w[1].x - w[0].x) * t,
                    y: w[0].y + (w[1].y - w[0].y) * t,
                },
            ));
        }
    }
    Ok(out)
}

fn grade_at(grade: &[(f64, f64)], station: f64) -> f64 {
    if grade.is_empty() {
        return 0.0;
    }
    if station <= grade[0].0 {
        return grade[0].1;
    }
    if station >= grade[grade.len() - 1].0 {
        return grade[grade.len() - 1].1;
    }
    for w in grade.windows(2) {
        if station >= w[0].0 && station <= w[1].0 {
            let t = (station - w[0].0) / (w[1].0 - w[0].0).max(1e-9);
            return w[0].1 + t * (w[1].1 - w[0].1);
        }
    }
    grade[grade.len() - 1].1
}

fn heading(a: Xy, b: Xy) -> f64 {
    (b.y - a.y).atan2(b.x - a.x)
}

fn section_area_cut(kind: &SectionKind, y_bank: f64, invert: f64, ground: &[(f64, f64)], cut_slope: f64) -> (f64, f64, Vec<(f64, f64)>) {
    let half = match kind {
        SectionKind::Rectangular { b } => *b / 2.0,
        SectionKind::Trapezoidal { b, z } => *b / 2.0 + *z * y_bank,
        SectionKind::Triangular { z } => *z * y_bank,
        SectionKind::Circular { d } => *d / 2.0,
        SectionKind::Compound { pts } => {
            let xmin = pts.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
            let xmax = pts.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
            (xmax - xmin) / 2.0
        }
    };
    let mut template = Vec::new();
    template.push((-half - y_bank * cut_slope, invert + y_bank));
    match kind {
        SectionKind::Trapezoidal { b, z } => {
            template.push((-b / 2.0 - z * y_bank, invert + y_bank));
            template.push((-b / 2.0, invert));
            template.push((b / 2.0, invert));
            template.push((b / 2.0 + z * y_bank, invert + y_bank));
        }
        SectionKind::Rectangular { b } => {
            template.push((-b / 2.0, invert + y_bank));
            template.push((-b / 2.0, invert));
            template.push((b / 2.0, invert));
            template.push((b / 2.0, invert + y_bank));
        }
        SectionKind::Triangular { .. } => {
            template.push((0.0, invert));
        }
        SectionKind::Circular { d } => {
            template.push((0.0, invert));
            let _ = d;
        }
        SectionKind::Compound { pts } => {
            let z0 = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
            for p in pts {
                template.push((p.0, invert + (p.1 - z0)));
            }
        }
    }
    template.push((half + y_bank * cut_slope, invert + y_bank));

    let mut cut = 0.0;
    let mut fill = 0.0;
    if ground.len() >= 2 {
        let offsets: Vec<f64> = ground.iter().map(|g| g.0).collect();
        for w in offsets.windows(2) {
            let o1 = w[0];
            let o2 = w[1];
            let g1 = ground.iter().find(|g| (g.0 - o1).abs() < 1e-9).map(|g| g.1).unwrap_or(invert);
            let g2 = ground.iter().find(|g| (g.0 - o2).abs() < 1e-9).map(|g| g.1).unwrap_or(invert);
            let d1 = design_z(&template, o1, invert, y_bank);
            let d2 = design_z(&template, o2, invert, y_bank);
            let a1 = g1 - d1;
            let a2 = g2 - d2;
            let dx = (o2 - o1).abs();
            if a1 >= 0.0 && a2 >= 0.0 {
                cut += 0.5 * (a1 + a2) * dx;
            } else if a1 <= 0.0 && a2 <= 0.0 {
                fill += 0.5 * (-a1 - a2) * dx;
            } else {
                let t = a1.abs() / (a1.abs() + a2.abs());
                if a1 > 0.0 {
                    cut += 0.5 * a1 * dx * t;
                    fill += 0.5 * (-a2) * dx * (1.0 - t);
                } else {
                    fill += 0.5 * (-a1) * dx * t;
                    cut += 0.5 * a2 * dx * (1.0 - t);
                }
            }
        }
    }
    (cut, fill, template)
}

fn design_z(template: &[(f64, f64)], offset: f64, invert: f64, y_bank: f64) -> f64 {
    if template.len() < 2 {
        return invert;
    }
    if offset <= template[0].0 {
        return invert + y_bank;
    }
    if offset >= template[template.len() - 1].0 {
        return invert + y_bank;
    }
    for w in template.windows(2) {
        if offset >= w[0].0 && offset <= w[1].0 {
            let t = (offset - w[0].0) / (w[1].0 - w[0].0).max(1e-9);
            return w[0].1 + t * (w[1].1 - w[0].1);
        }
    }
    invert
}

#[derive(Deserialize)]
struct Pt {
    x: f64,
    y: f64,
    #[serde(default)]
    z: f64,
}

#[derive(Deserialize)]
struct DemIn {
    width: usize,
    height: usize,
    origin_x: f64,
    origin_y: f64,
    cell: f64,
    values: Vec<f64>,
}

#[derive(Deserialize)]
struct LandIn {
    #[serde(default)]
    name: String,
    area_m2: f64,
    #[serde(default)]
    c: f64,
    #[serde(default)]
    cn: f64,
}

#[derive(Deserialize)]
struct GradeIn {
    station: f64,
    z: f64,
}

#[derive(Deserialize)]
struct CompoundPt {
    x: f64,
    z: f64,
}

#[derive(Deserialize)]
struct ChannelIn {
    #[serde(default)]
    mode: String,
    #[serde(default)]
    points: Vec<Pt>,
    #[serde(default)]
    dem: Option<DemIn>,
    #[serde(default = "default_cell")]
    cell: f64,
    #[serde(default)]
    outlet: Option<Pt>,
    #[serde(default)]
    polygon: Vec<Pt>,
    #[serde(default = "tc_default")]
    tc_method: String,
    #[serde(default = "k_default")]
    idf_k: f64,
    #[serde(default = "a_default")]
    idf_a: f64,
    #[serde(default = "b_default")]
    idf_b: f64,
    #[serde(default = "c_default")]
    idf_c: f64,
    #[serde(default = "t_default")]
    return_period: f64,
    #[serde(default = "limit_default")]
    rational_limit_km2: f64,
    #[serde(default = "method_default")]
    peak_method: String,
    #[serde(default)]
    landuse: Vec<LandIn>,
    #[serde(default = "c_runoff")]
    runoff_c: f64,
    #[serde(default = "cn_default")]
    cn: f64,
    #[serde(default)]
    storm_duration_min: Option<f64>,
    #[serde(default)]
    axis: Vec<Pt>,
    #[serde(default)]
    grade: Vec<GradeIn>,
    #[serde(default = "section_default")]
    section: String,
    #[serde(default = "b_width")]
    b: f64,
    #[serde(default = "z_default")]
    z_side: f64,
    #[serde(default = "diam_default")]
    diameter: f64,
    #[serde(default)]
    compound: Vec<CompoundPt>,
    #[serde(default)]
    n: Option<f64>,
    #[serde(default = "lining_default")]
    lining: String,
    #[serde(default = "fb_default")]
    freeboard: f64,
    #[serde(default = "size_default")]
    size_mode: String,
    #[serde(default)]
    design_depth: Option<f64>,
    #[serde(default = "step_default")]
    station_step: f64,
    #[serde(default = "cut_default")]
    cut_slope: f64,
    #[serde(default)]
    design_q: Option<f64>,
}

fn default_cell() -> f64 { 8.0 }
fn tc_default() -> String { "kirpich".into() }
fn k_default() -> f64 { 1200.0 }
fn a_default() -> f64 { 0.15 }
fn b_default() -> f64 { 15.0 }
fn c_default() -> f64 { 0.75 }
fn t_default() -> f64 { 25.0 }
fn limit_default() -> f64 { 2.0 }
fn method_default() -> String { "auto".into() }
fn c_runoff() -> f64 { 0.45 }
fn cn_default() -> f64 { 75.0 }
fn section_default() -> String { "trapezoidal".into() }
fn b_width() -> f64 { 1.2 }
fn z_default() -> f64 { 1.5 }
fn diam_default() -> f64 { 1.5 }
fn lining_default() -> String { "grama".into() }
fn fb_default() -> f64 { 0.30 }
fn size_default() -> String { "width".into() }
fn step_default() -> f64 { 20.0 }
fn cut_default() -> f64 { 1.0 }

pub fn api_channel(body: &str) -> String {
    match channel_inner(body) {
        Ok(v) => v.to_string(),
        Err(e) => fail(&e),
    }
}

fn channel_inner(body: &str) -> Result<Value, String> {
    let input: ChannelIn = serde_json::from_str(body).map_err(|e| format!("JSON do canal inválido: {e}"))?;
    let pts: Vec<Xyz> = input.points.iter().map(|p| Xyz { x: p.x, y: p.y, z: p.z }).collect();
    let dem = dem_from_input(&pts, input.dem.as_ref(), input.cell)?;
    let filled = fill_pits(&dem);
    let dir = d8_dir(&dem, &filled);

    let polygon: Vec<Xy> = input.polygon.iter().map(|p| Xy { x: p.x, y: p.y }).collect();
    let mut catch_cells: Vec<Value> = Vec::new();
    let (ring, area_m2, length_m, drop_m, mean_z, path, outlet_xy, outlet_z) = if polygon.len() >= 3 {
        let (area, length, drop, mean, path) = polygon_metrics(&dem, &filled, &polygon)?;
        let outlet = input.outlet.as_ref().map(|p| Xy { x: p.x, y: p.y }).unwrap_or(path[path.len() - 1]);
        let oz = filled[nearest_cell(&dem, outlet.x, outlet.y)];
        (polygon.clone(), area, length, drop, mean, path, outlet, oz)
    } else {
        let outlet = input.outlet.as_ref().ok_or("informe o exutório ou um polígono da bacia")?;
        finite(outlet.x, "X do exutório")?;
        finite(outlet.y, "Y do exutório")?;
        let cell = snap_outlet(&dem, &dir, outlet.x, outlet.y);
        let mask = catchment_mask(&dir, cell);
        let count = mask.iter().filter(|v| **v).count();
        if count < 2 {
            return Err("a bacia delineada é pequena demais; escolha outro exutório".into());
        }
        let ring = mask_ring(&dem, &mask);
        catch_cells = catchment_cells(&dem, &mask);
        let area = count as f64 * dem.cell * dem.cell;
        let (path, length, drop, _) = longest_path(&dem, &dem.z, &dir, &mask, cell);
        if length < dem.cell || drop <= 0.0 {
            return Err("o talvegue da bacia não tem comprimento ou desnível suficientes".into());
        }
        let mut sum = 0.0;
        for (i, m) in mask.iter().enumerate() {
            if *m {
                sum += filled[i];
            }
        }
        let mean = sum / count as f64;
        let (c, r) = (cell % dem.width, cell / dem.width);
        let (ox, oy) = xy(&dem, c, r);
        (ring, area, length, drop, mean, path, Xy { x: ox, y: oy }, filled[cell])
    };

    let area_km2 = area_m2 / 1_000_000.0;
    if length_m <= 0.0 || drop_m <= 0.0 {
        return Err("comprimento do talvegue e desnível devem ser positivos".into());
    }
    let slope = drop_m / length_m;
    let giandotti_h = (mean_z - outlet_z).max(drop_m).max(0.05);
    let tc_kirpich = kirpich_min(length_m, slope)?;
    let tc_cal = california_min(length_m, drop_m.max(0.05))?;
    let tc_gia = giandotti_min(area_km2.max(1e-6), length_m, giandotti_h)?;
    let tc = match input.tc_method.as_str() {
        "california" | "chow" => tc_cal,
        "giandotti" => tc_gia,
        _ => tc_kirpich,
    };

    let intensity = idf_intensity(input.idf_k, input.return_period, input.idf_a, tc, input.idf_b, input.idf_c)?;
    let (c_w, cn_w) = if input.landuse.is_empty() {
        (input.runoff_c, input.cn)
    } else {
        let c = weighted(&input.landuse.iter().map(|l| (l.area_m2, l.c)).collect::<Vec<_>>());
        let cn = weighted(&input.landuse.iter().map(|l| (l.area_m2, l.cn)).collect::<Vec<_>>());
        (c, cn)
    };

    let method = if input.peak_method == "auto" {
        if area_km2 <= input.rational_limit_km2 {
            "rational"
        } else if area_km2 <= input.rational_limit_km2 * 4.0 {
            "modified"
        } else {
            "scs"
        }
    } else {
        input.peak_method.as_str()
    };
    let method_reason = if input.peak_method != "auto" {
        format!("método escolhido pelo usuário: {method}")
    } else if method == "rational" {
        format!("área {area_km2:.3} km² ≤ limite racional {:.2} km²", input.rational_limit_km2)
    } else if method == "modified" {
        format!("área {area_km2:.3} km² acima do limite racional e até 4× esse limite; racional modificado")
    } else {
        format!("área {area_km2:.3} km² grande para o método racional; SCS-CN / hidrograma unitário")
    };

    let q_rational = rational_q(c_w.clamp(0.01, 1.0), intensity, area_km2.max(1e-9))?;
    let cf = frequency_factor(input.return_period);
    let q_modified = (q_rational * cf).min(q_rational * 1.25);
    let duration = input.storm_duration_min.unwrap_or(tc.max(60.0));
    let i_storm = idf_intensity(input.idf_k, input.return_period, input.idf_a, duration, input.idf_b, input.idf_c)?;
    let p_mm = i_storm * duration / 60.0;
    let runoff_mm = scs_runoff_mm(p_mm, cn_w.clamp(1.1, 100.0))?;
    let q_scs = scs_peak_m3s(area_km2.max(1e-9), runoff_mm, tc)?;
    let q_peak = match method {
        "modified" => q_modified,
        "scs" => q_scs,
        _ => q_rational,
    };
    let q_design = input.design_q.unwrap_or(q_peak);

    let mut kind = parse_kind(&input)?;
    let n = input.n.unwrap_or_else(|| manning_n(&input.lining));
    let axis: Vec<Xy> = if input.axis.len() >= 2 {
        input.axis.iter().map(|p| Xy { x: p.x, y: p.y }).collect()
    } else if path.len() >= 2 {
        path.clone()
    } else {
        return Err("desenhe o eixo do canal ou delineie a bacia".into());
    };
    let samples = sample_axis(&axis, input.station_step.max(1.0))?;
    let length_axis = samples.last().map(|s| s.0).unwrap_or(0.0);
    let mut grade: Vec<(f64, f64)> = input.grade.iter().map(|g| (g.station, g.z)).collect();
    if grade.len() < 2 {
        let tin = if pts.len() >= 3 { Some(build_tin(&pts)?) } else { None };
        let z0 = if let Some(t) = &tin {
            interpolate(t, axis[0].x, axis[0].y)?.unwrap_or(outlet_z + drop_m)
        } else {
            filled[nearest_cell(&dem, axis[0].x, axis[0].y)]
        };
        let z1 = if let Some(t) = &tin {
            interpolate(t, axis[axis.len() - 1].x, axis[axis.len() - 1].y)?.unwrap_or(outlet_z)
        } else {
            filled[nearest_cell(&dem, axis[axis.len() - 1].x, axis[axis.len() - 1].y)]
        };
        grade = vec![(0.0, z0 - 1.35), (length_axis, (z1 - 1.45).min(z0 - 1.55))];
    }
    let slope_ch = ((grade[0].1 - grade[grade.len() - 1].1) / length_axis.max(1.0)).abs().max(1e-4);

    if input.size_mode == "width" {
        let y_t = input.design_depth.unwrap_or(1.0);
        let b = size_width(&kind, q_design, n, slope_ch, y_t)?;
        kind = with_width(&kind, b)?;
    }

    let y_n = if input.size_mode == "depth" {
        let y = normal_depth(&kind, q_design, n, slope_ch)?;
        y
    } else {
        normal_depth(&kind, q_design, n, slope_ch)?
    };
    let y_c = critical_depth(&kind, q_design)?;
    let hydro = hydro_at(&kind, y_n, q_design, slope_ch)?;
    let v_perm = permissible_velocity(&input.lining);
    let y_bank = y_n + input.freeboard;
    let freeboard_ok = y_bank > y_n + 1e-6;
    let velocity_ok = hydro.velocity <= v_perm + 1e-9;
    let froude_ok = hydro.froude > 0.0 && hydro.froude < 3.0;
    let regime = if hydro.froude < 1.0 { "subcritico" } else if (hydro.froude - 1.0).abs() < 0.05 { "critico" } else { "supercritico" };

    let tin = if pts.len() >= 3 { Some(build_tin(&pts)?) } else { None };
    let mut sections = Vec::new();
    let mut cut_vol = 0.0;
    let mut fill_vol = 0.0;
    let mut prev: Option<(f64, f64, f64)> = None;
    for (k, (station, p)) in samples.iter().enumerate() {
        let invert = grade_at(&grade, *station);
        let ground_z = if let Some(t) = &tin {
            interpolate(t, p.x, p.y)?.unwrap_or(filled[nearest_cell(&dem, p.x, p.y)])
        } else {
            filled[nearest_cell(&dem, p.x, p.y)]
        };
        let next = samples.get(k + 1).map(|s| s.1).unwrap_or(*p);
        let prev_p = if k == 0 { *p } else { samples[k - 1].1 };
        let hdg = heading(prev_p, next);
        let nx = -hdg.sin();
        let ny = hdg.cos();
        let mut ground = Vec::new();
        for s in -16..=16 {
            let off = s as f64 * 0.75;
            let x = p.x + nx * off;
            let y = p.y + ny * off;
            let z = if let Some(t) = &tin {
                interpolate(t, x, y)?.unwrap_or(ground_z)
            } else {
                filled[nearest_cell(&dem, x, y)]
            };
            ground.push((off, z));
        }
        let (cut_a, fill_a, template) = section_area_cut(&kind, y_bank, invert, &ground, input.cut_slope);
        if let Some((ps, pc, pf)) = prev {
            let ds = station - ps;
            cut_vol += 0.5 * (pc + cut_a) * ds;
            fill_vol += 0.5 * (pf + fill_a) * ds;
        }
        prev = Some((*station, cut_a, fill_a));
        sections.push(json!({
            "station": station,
            "x": p.x,
            "y": p.y,
            "invert": invert,
            "ground": ground_z,
            "water": invert + y_n,
            "cutArea": cut_a,
            "fillArea": fill_a,
            "template": template.iter().map(|t| json!({"offset": t.0, "z": t.1})).collect::<Vec<_>>(),
            "terrain": ground.iter().map(|g| json!({"offset": g.0, "z": g.1})).collect::<Vec<_>>(),
        }));
    }

    let b_out = match kind {
        SectionKind::Trapezoidal { b, .. } | SectionKind::Rectangular { b } => b,
        _ => input.b,
    };

    Ok(json!({
        "ok": true,
        "nan": 0,
        "catchment": {
            "areaM2": area_m2,
            "areaKm2": area_km2,
            "areaHa": area_m2 / 10000.0,
            "lengthM": length_m,
            "slope": slope,
            "dropM": drop_m,
            "meanZ": mean_z,
            "outletZ": outlet_z,
            "outlet": {"x": outlet_xy.x, "y": outlet_xy.y},
            "ring": ring.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>(),
            "cells": catch_cells,
            "path": path.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>(),
        },
        "tc": {
            "method": input.tc_method,
            "minutes": tc,
            "kirpich": tc_kirpich,
            "california": tc_cal,
            "giandotti": tc_gia,
        },
        "idf": {
            "k": input.idf_k,
            "a": input.idf_a,
            "b": input.idf_b,
            "c": input.idf_c,
            "returnPeriod": input.return_period,
            "intensityMmH": intensity,
            "durationMin": tc,
            "example": true,
        },
        "peak": {
            "method": method,
            "reason": method_reason,
            "c": c_w,
            "cn": cn_w,
            "qRational": q_rational,
            "qModified": q_modified,
            "qScs": q_scs,
            "qPeak": q_peak,
            "qDesign": q_design,
            "frequencyFactor": cf,
            "rainfallMm": p_mm,
            "runoffMm": runoff_mm,
            "limitKm2": input.rational_limit_km2,
        },
        "channel": {
            "section": input.section,
            "b": b_out,
            "zSide": input.z_side,
            "diameter": input.diameter,
            "n": n,
            "lining": input.lining,
            "slope": slope_ch,
            "length": length_axis,
            "yn": y_n,
            "yc": y_c,
            "velocity": hydro.velocity,
            "froude": hydro.froude,
            "tau": hydro.tau,
            "area": hydro.area,
            "radius": hydro.radius,
            "top": hydro.top,
            "freeboard": input.freeboard,
            "bankDepth": y_bank,
            "permissibleVelocity": v_perm,
            "velocityOk": velocity_ok,
            "freeboardOk": freeboard_ok,
            "froudeOk": froude_ok,
            "regime": regime,
            "sizeMode": input.size_mode,
            "axis": axis.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>(),
            "grade": grade.iter().map(|g| json!({"station": g.0, "z": g.1})).collect::<Vec<_>>(),
        },
        "sections": sections,
        "earthwork": {
            "cutM3": cut_vol,
            "fillM3": fill_vol,
            "netM3": cut_vol - fill_vol,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rectangular_normal_depth_roundtrip() {
        let kind = SectionKind::Rectangular { b: 2.0 };
        let y = 1.0;
        let n = 0.013;
        let s = 0.001;
        let q = manning_q(&kind, y, n, s).unwrap();
        assert!((q - 3.064).abs() < 0.02, "Q {q}");
        let yn = normal_depth(&kind, q, n, s).unwrap();
        assert!((yn - 1.0).abs() < 1e-3, "yn {yn}");
        let yc = critical_depth(&kind, q).unwrap();
        assert!(yc > 0.4 && yc < 1.2, "yc {yc}");
    }

    #[test]
    fn chow_trapezoid_capacity_increases_with_depth() {
        // Seção trapezoidal clássica: fundo 6,1 m, talude 1,5, n = 0,025, S = 0,0016.
        let kind = SectionKind::Trapezoidal { b: 6.1, z: 1.5 };
        let q1 = manning_q(&kind, 1.0, 0.025, 0.0016).unwrap();
        let q2 = manning_q(&kind, 1.52, 0.025, 0.0016).unwrap();
        assert!(q2 > q1 && q1 > 5.0, "Q1 {q1} Q2 {q2}");
        let yn = normal_depth(&kind, q2, 0.025, 0.0016).unwrap();
        assert!((yn - 1.52).abs() < 0.01, "yn {yn}");
    }

    #[test]
    fn rational_method_known_example() {
        // C=0,60; i=80 mm/h; A=0,50 km² → Q = C i A / 3,6 = 6,667 m³/s
        let q = rational_q(0.60, 80.0, 0.50).unwrap();
        assert!((q - 6.666666).abs() < 1e-4, "Q {q}");
    }

    #[test]
    fn tr55_curve_number_runoff() {
        // CN=80, P=100 mm → S=63,5; Ia=12,7; Q=(87,3)^2/(87,3+63,5) ≈ 50,54 mm
        let q = scs_runoff_mm(100.0, 80.0).unwrap();
        assert!((q - 50.54).abs() < 0.05, "Qmm {q}");
        let dry = scs_runoff_mm(10.0, 80.0).unwrap();
        assert!(dry.abs() < 1e-9);
    }

    #[test]
    fn kirpich_and_idf_are_positive() {
        let tc = kirpich_min(1000.0, 0.01).unwrap();
        assert!(tc > 15.0 && tc < 35.0, "tc {tc}");
        let i = idf_intensity(1200.0, 25.0, 0.15, tc, 15.0, 0.75).unwrap();
        assert!(i > 40.0 && i < 250.0, "i {i}");
        let cal = california_min(1000.0, 10.0).unwrap();
        let gia = giandotti_min(0.4, 1000.0, 12.0).unwrap();
        assert!(cal > 5.0 && gia > 5.0);
    }

    #[test]
    fn catchment_and_channel_on_valley_dem() {
        let mut points = Vec::new();
        for i in 0..21 {
            for j in 0..17 {
                let x = i as f64 * 20.0;
                let y = j as f64 * 20.0;
                let z = 100.0 + 0.04 * y + 0.012 * (x - 200.0).abs();
                points.push(json!({"x": x, "y": y, "z": z}));
            }
        }
        let body = json!({
            "points": points,
            "cell": 10.0,
            "outlet": {"x": 200.0, "y": 20.0},
            "tc_method": "kirpich",
            "idf_k": 1200.0,
            "idf_a": 0.15,
            "idf_b": 15.0,
            "idf_c": 0.75,
            "return_period": 25.0,
            "peak_method": "auto",
            "runoff_c": 0.45,
            "cn": 75.0,
            "axis": [{"x": 200.0, "y": 300.0}, {"x": 200.0, "y": 10.0}],
            "section": "trapezoidal",
            "b": 1.2,
            "z_side": 1.5,
            "lining": "grama",
            "freeboard": 0.3,
            "size_mode": "width",
            "design_depth": 0.9,
            "station_step": 20.0
        });
        let raw = api_channel(&body.to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{}", v["error"]);
        assert!(v["catchment"]["areaM2"].as_f64().unwrap() > 1000.0);
        assert!(v["catchment"]["lengthM"].as_f64().unwrap() > 150.0, "talvegue {}", v["catchment"]["lengthM"]);
        assert!(v["catchment"]["dropM"].as_f64().unwrap() > 2.0, "desnível {}", v["catchment"]["dropM"]);
        assert!(v["catchment"]["slope"].as_f64().unwrap() > 0.005, "declividade {}", v["catchment"]["slope"]);
        assert!(v["peak"]["qPeak"].as_f64().unwrap() > 0.0);
        assert!(v["channel"]["yn"].as_f64().unwrap() > 0.1);
        assert!(v["sections"].as_array().unwrap().len() > 3);
        assert!(v["earthwork"]["cutM3"].as_f64().unwrap() >= 0.0);
    }

    #[test]
    fn flow_path_length_and_drop_follow_the_valley() {
        let mut points = Vec::new();
        for i in 0..25 {
            for j in 0..21 {
                let x = i as f64 * 10.0;
                let y = j as f64 * 10.0;
                let z = 90.0 + 0.05 * y + 0.02 * (x - 120.0).abs();
                points.push(json!({"x": x, "y": y, "z": z}));
            }
        }
        let body = json!({
            "points": points,
            "cell": 10.0,
            "outlet": {"x": 120.0, "y": 10.0},
            "axis": [{"x": 120.0, "y": 180.0}, {"x": 120.0, "y": 10.0}],
            "section": "trapezoidal",
            "b": 1.0,
            "z_side": 1.0,
            "lining": "grama",
            "size_mode": "none",
            "station_step": 20.0
        });
        let raw = api_channel(&body.to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{}", v["error"]);
        let length = v["catchment"]["lengthM"].as_f64().unwrap();
        let drop = v["catchment"]["dropM"].as_f64().unwrap();
        let slope = v["catchment"]["slope"].as_f64().unwrap();
        assert!(length > 140.0 && length < 360.0, "L {length}");
        assert!(drop > 6.0 && drop < 14.0, "H {drop}");
        assert!((slope - drop / length).abs() < 1e-9, "S {slope}");
        assert!(v["tc"]["kirpich"].as_f64().unwrap() > 1.0);
    }

    #[test]
    fn circular_and_compound_sections_solve() {
        let circ = SectionKind::Circular { d: 1.5 };
        let q = manning_q(&circ, 0.8, 0.013, 0.002).unwrap();
        let yn = normal_depth(&circ, q, 0.013, 0.002).unwrap();
        assert!((yn - 0.8).abs() < 0.01);
        let compound = SectionKind::Compound {
            pts: vec![(-4.0, 2.0), (-1.5, 0.0), (1.5, 0.0), (4.0, 2.0)],
        };
        let qc = manning_q(&compound, 1.0, 0.03, 0.001).unwrap();
        assert!(qc > 1.0, "Qc {qc}");
    }
}
