//! Hidrologia de depressões aninhadas, fill-and-spill e condicionamento.
//!
//! Os algoritmos seguem a abordagem publicada para o lidar-rs
//! (Wu, Lane, Prenger, Zhang, EarthArXiv 2026) e o método de nível
//! (Wu et al., 2019): preenchimento Priority-Flood, fatias de nível
//! dentro de cada pia, hierarquia de bacias, tempo de enchimento e
//! caminhos de extravasamento. A implementação é própria, em Rust MIT,
//! porque o binário do lidar-rs incorpora richdem sob GPL-3.0.

use crate::geom::{require_finite, Xyz};
use crate::tin::{build_tin, interpolate};
use serde::Deserialize;
use serde_json::{json, Value};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, VecDeque};

const EPS: f64 = 1.0e-6;

#[derive(Clone, Debug)]
pub struct Dem {
    pub width: usize,
    pub height: usize,
    pub origin_x: f64,
    pub origin_y: f64,
    pub cell: f64,
    pub z: Vec<f64>,
}

impl Dem {
    fn idx(&self, col: usize, row: usize) -> usize {
        row * self.width + col
    }
    fn xy(&self, col: usize, row: usize) -> (f64, f64) {
        (
            self.origin_x + (col as f64 + 0.5) * self.cell,
            self.origin_y + (row as f64 + 0.5) * self.cell,
        )
    }
    fn inside(&self, col: isize, row: isize) -> bool {
        col >= 0 && row >= 0 && (col as usize) < self.width && (row as usize) < self.height
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Depression {
    id: usize,
    parent: Option<usize>,
    level: usize,
    cells: Vec<usize>,
    spill: f64,
    bottom: f64,
    area: f64,
    volume: f64,
    catchment: f64,
    fill_hours: f64,
    water: f64,
    pond_volume: f64,
}

#[derive(Copy, Clone, PartialEq)]
struct HeapItem {
    z: f64,
    i: usize,
}
impl Eq for HeapItem {}
impl Ord for HeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        other.z.partial_cmp(&self.z).unwrap_or(Ordering::Equal)
    }
}
impl PartialOrd for HeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

const N8: [(isize, isize); 8] = [
    (1, 0),
    (-1, 0),
    (0, 1),
    (0, -1),
    (1, 1),
    (1, -1),
    (-1, 1),
    (-1, -1),
];

pub fn priority_flood(dem: &Dem) -> Vec<f64> {
    let n = dem.z.len();
    let mut filled = dem.z.clone();
    let mut seen = vec![false; n];
    let mut heap = BinaryHeap::new();
    for row in 0..dem.height {
        for col in 0..dem.width {
            if row == 0 || col == 0 || row + 1 == dem.height || col + 1 == dem.width {
                let i = dem.idx(col, row);
                seen[i] = true;
                heap.push(HeapItem { z: dem.z[i], i });
            }
        }
    }
    while let Some(HeapItem { z, i }) = heap.pop() {
        let col = (i % dem.width) as isize;
        let row = (i / dem.width) as isize;
        for (dc, dr) in N8 {
            let nc = col + dc;
            let nr = row + dr;
            if !dem.inside(nc, nr) {
                continue;
            }
            let j = dem.idx(nc as usize, nr as usize);
            if seen[j] {
                continue;
            }
            seen[j] = true;
            let next = dem.z[j].max(z);
            filled[j] = next;
            heap.push(HeapItem { z: next, i: j });
        }
    }
    filled
}

fn components(dem: &Dem, mask: &[bool]) -> Vec<Vec<usize>> {
    let mut seen = vec![false; mask.len()];
    let mut out = Vec::new();
    for start in 0..mask.len() {
        if !mask[start] || seen[start] {
            continue;
        }
        let mut cells = Vec::new();
        let mut q = VecDeque::new();
        seen[start] = true;
        q.push_back(start);
        while let Some(i) = q.pop_front() {
            cells.push(i);
            let col = (i % dem.width) as isize;
            let row = (i / dem.width) as isize;
            for (dc, dr) in N8 {
                let nc = col + dc;
                let nr = row + dr;
                if !dem.inside(nc, nr) {
                    continue;
                }
                let j = dem.idx(nc as usize, nr as usize);
                if mask[j] && !seen[j] {
                    seen[j] = true;
                    q.push_back(j);
                }
            }
        }
        out.push(cells);
    }
    out
}

fn storage(dem: &Dem, cells: &[usize], water: f64) -> f64 {
    let area = dem.cell * dem.cell;
    cells.iter().map(|&i| (water - dem.z[i]).max(0.0) * area).sum()
}

fn outline(dem: &Dem, cells: &[usize]) -> Vec<(f64, f64)> {
    if cells.is_empty() {
        return Vec::new();
    }
    let mut member = vec![false; dem.z.len()];
    for &i in cells {
        member[i] = true;
    }
    let mut edges: Vec<((i32, i32), (i32, i32))> = Vec::new();
    for &i in cells {
        let c = (i % dem.width) as i32;
        let r = (i / dem.width) as i32;
        let left = c == 0 || !member[dem.idx((c - 1) as usize, r as usize)];
        let right = c + 1 == dem.width as i32 || !member[dem.idx((c + 1) as usize, r as usize)];
        let down = r == 0 || !member[dem.idx(c as usize, (r - 1) as usize)];
        let up = r + 1 == dem.height as i32 || !member[dem.idx(c as usize, (r + 1) as usize)];
        if left {
            edges.push(((c, r), (c, r + 1)));
        }
        if right {
            edges.push(((c + 1, r + 1), (c + 1, r)));
        }
        if down {
            edges.push(((c + 1, r), (c, r)));
        }
        if up {
            edges.push(((c, r + 1), (c + 1, r + 1)));
        }
    }
    let mut next: HashMap<(i32, i32), Vec<(i32, i32)>> = HashMap::new();
    for (a, b) in edges {
        next.entry(a).or_default().push(b);
    }
    let mut best: Vec<(i32, i32)> = Vec::new();
    let starts: Vec<(i32, i32)> = next.keys().copied().collect();
    for start in starts {
        let mut ring = vec![start];
        let mut cur = start;
        let mut guard = 0;
        while guard < dem.z.len() * 4 {
            guard += 1;
            let Some(cands) = next.get_mut(&cur) else { break };
            let Some(nxt) = cands.pop() else { break };
            ring.push(nxt);
            cur = nxt;
            if cur == start {
                break;
            }
        }
        if ring.len() > best.len() {
            best = ring;
        }
    }
    if best.len() < 4 {
        let mut min_c = dem.width;
        let mut max_c = 0;
        let mut min_r = dem.height;
        let mut max_r = 0;
        for &i in cells {
            let c = i % dem.width;
            let r = i / dem.width;
            min_c = min_c.min(c);
            max_c = max_c.max(c);
            min_r = min_r.min(r);
            max_r = max_r.max(r);
        }
        let x0 = dem.origin_x + min_c as f64 * dem.cell;
        let y0 = dem.origin_y + min_r as f64 * dem.cell;
        let x1 = dem.origin_x + (max_c as f64 + 1.0) * dem.cell;
        let y1 = dem.origin_y + (max_r as f64 + 1.0) * dem.cell;
        return vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)];
    }
    best
        .into_iter()
        .map(|(c, r)| (dem.origin_x + c as f64 * dem.cell, dem.origin_y + r as f64 * dem.cell))
        .collect()
}

fn d8_catchment(dem: &Dem, filled: &Dem, sink_of: &[Option<usize>], dep_count: usize) -> Vec<f64> {
    let n = dem.z.len();
    let mut down = vec![None; n];
    for i in 0..n {
        if sink_of[i].is_some() {
            continue;
        }
        let col = (i % dem.width) as isize;
        let row = (i / dem.width) as isize;
        let mut best = None;
        let mut best_drop = 0.0;
        for (dc, dr) in N8 {
            let nc = col + dc;
            let nr = row + dr;
            if !dem.inside(nc, nr) {
                continue;
            }
            let j = dem.idx(nc as usize, nr as usize);
            let dist = if dc != 0 && dr != 0 { dem.cell * std::f64::consts::SQRT_2 } else { dem.cell };
            let drop = (filled.z[i] - filled.z[j]) / dist;
            let flat_drop = (dem.z[i] - dem.z[j]) / dist;
            let score = if drop > EPS { drop } else { flat_drop * 0.01 };
            if score > best_drop {
                best_drop = score;
                best = Some(j);
            }
        }
        down[i] = best;
    }
    let mut area = vec![0.0; dep_count.max(1)];
    let cell_area = dem.cell * dem.cell;
    for start in 0..n {
        let mut i = start;
        let mut guard = 0;
        while sink_of[i].is_none() {
            if let Some(j) = down[i] {
                i = j;
            } else {
                break;
            }
            guard += 1;
            if guard > n {
                break;
            }
        }
        if let Some(id) = sink_of[i] {
            area[id] += cell_area;
        }
    }
    area
}

fn spill_path(dem: &Dem, filled: &[f64], from: usize, sink_of: &[Option<usize>], self_id: usize) -> (Vec<(f64, f64)>, Option<usize>) {
    let mut path = Vec::new();
    let mut i = from;
    let mut seen = vec![false; dem.z.len()];
    for _ in 0..dem.z.len() {
        if seen[i] {
            break;
        }
        seen[i] = true;
        let col = i % dem.width;
        let row = i / dem.width;
        path.push(dem.xy(col, row));
        if col == 0 || row == 0 || col + 1 == dem.width || row + 1 == dem.height {
            let target = sink_of[i].filter(|id| *id != self_id);
            return (path, target);
        }
        let mut best = i;
        let mut best_z = filled[i];
        for (dc, dr) in N8 {
            let nc = col as isize + dc;
            let nr = row as isize + dr;
            if !dem.inside(nc, nr) {
                continue;
            }
            let j = dem.idx(nc as usize, nr as usize);
            let leaves = sink_of[i] == Some(self_id) && sink_of[j] != Some(self_id);
            if filled[j] < best_z - EPS || leaves || (sink_of[j].is_none() && filled[j] <= best_z + EPS && dem.z[j] < dem.z[best]) {
                best_z = filled[j].min(best_z);
                best = j;
            }
        }
        if best == i {
            break;
        }
        i = best;
    }
    (path, sink_of[i].filter(|id| *id != self_id))
}

fn split_region(
    dem: &Dem,
    cells: &[usize],
    parent: Option<usize>,
    spill: f64,
    min_size: usize,
    min_depth: f64,
    interval: f64,
    next_id: &mut usize,
    out: &mut Vec<Depression>,
) {
    if cells.len() < min_size {
        return;
    }
    let bottom = cells.iter().map(|&i| dem.z[i]).fold(f64::INFINITY, f64::min);
    if spill - bottom < min_depth {
        return;
    }
    let id = *next_id;
    *next_id += 1;
    out.push(Depression {
        id,
        parent,
        level: 1,
        cells: cells.to_vec(),
        spill,
        bottom,
        area: cells.len() as f64 * dem.cell * dem.cell,
        volume: storage(dem, cells, spill),
        catchment: 0.0,
        fill_hours: 0.0,
        water: bottom,
        pond_volume: 0.0,
    });
    let mut h = spill - interval;
    while h > bottom + min_depth {
        let mut mask = vec![false; dem.z.len()];
        for &i in cells {
            if dem.z[i] <= h {
                mask[i] = true;
            }
        }
        let comps: Vec<Vec<usize>> = components(dem, &mask)
            .into_iter()
            .filter(|c| c.len() >= min_size)
            .filter(|c| {
                let b = c.iter().map(|&i| dem.z[i]).fold(f64::INFINITY, f64::min);
                h - b >= min_depth
            })
            .collect();
        if comps.len() >= 2 {
            for comp in comps {
                split_region(dem, &comp, Some(id), h, min_size, min_depth, interval, next_id, out);
            }
            return;
        }
        h -= interval;
    }
}

fn assign_levels(deps: &mut [Depression]) {
    let n = deps.len();
    let mut level = vec![1usize; n];
    for _ in 0..n {
        for i in 0..n {
            let kids: Vec<usize> = deps.iter().filter(|d| d.parent == Some(deps[i].id)).map(|d| d.id).collect();
            if kids.is_empty() {
                level[deps[i].id] = 1;
            } else {
                let deepest = kids.iter().map(|id| level[*id]).max().unwrap_or(1);
                level[deps[i].id] = deepest + 1;
            }
        }
    }
    for d in deps.iter_mut() {
        d.level = level[d.id];
    }
}

pub(crate) fn delineate(dem: &Dem, min_size: usize, min_depth: f64, interval: f64) -> Result<(Vec<Depression>, Vec<f64>), String> {
    if dem.width < 3 || dem.height < 3 || dem.z.len() != dem.width * dem.height {
        return Err("MDT pequeno demais para delinear depressões".into());
    }
    if interval <= 0.0 || min_depth <= 0.0 || min_size == 0 {
        return Err("intervalo, profundidade e área mínima devem ser positivos".into());
    }
    let filled = priority_flood(dem);
    let sink: Vec<bool> = dem.z.iter().zip(filled.iter()).map(|(z, f)| *f > *z + 1e-4).collect();
    let mut deps = Vec::new();
    let mut next_id = 0usize;
    for region in components(dem, &sink) {
        if region.len() < min_size {
            continue;
        }
        let spill = region.iter().map(|&i| filled[i]).fold(f64::NEG_INFINITY, f64::max);
        split_region(dem, &region, None, spill, min_size, min_depth, interval, &mut next_id, &mut deps);
    }
    assign_levels(&mut deps);
    Ok((deps, filled))
}

fn leaf_sink_map(dem: &Dem, deps: &[Depression]) -> Vec<Option<usize>> {
    let mut map = vec![None; dem.z.len()];
    let mut order: Vec<usize> = (0..deps.len()).collect();
    order.sort_by_key(|i| std::cmp::Reverse(deps[*i].level));
    for i in order {
        for &cell in &deps[i].cells {
            map[cell] = Some(deps[i].id);
        }
    }
    map
}

fn spill_cell(dem: &Dem, filled: &[f64], dep: &Depression) -> usize {
    let mut member = vec![false; dem.z.len()];
    for &i in &dep.cells {
        member[i] = true;
    }
    let mut best = dep.cells[0];
    let mut best_z = f64::INFINITY;
    for &i in &dep.cells {
        let col = (i % dem.width) as isize;
        let row = (i / dem.width) as isize;
        let mut edge = false;
        for (dc, dr) in N8 {
            let nc = col + dc;
            let nr = row + dr;
            if !dem.inside(nc, nr) || !member[dem.idx(nc as usize, nr as usize)] {
                edge = true;
            }
        }
        if edge && filled[i] <= best_z {
            best_z = filled[i];
            best = i;
        }
    }
    best
}

pub(crate) fn simulate(dem: &Dem, deps: &mut [Depression], filled: &[f64], rain_mm: f64, intensity_mm_h: f64) -> Vec<Value> {
    let sink = leaf_sink_map(dem, deps);
    let filled_dem = Dem { z: filled.to_vec(), ..dem.clone() };
    let catch = d8_catchment(dem, &filled_dem, &sink, deps.len());
    let rain_m = rain_mm / 1000.0;
    let intensity = (intensity_mm_h / 1000.0).max(1e-6);
    for d in deps.iter_mut() {
        d.catchment = catch.get(d.id).copied().unwrap_or(d.area).max(d.area);
        let inflow = d.catchment * rain_m;
        d.pond_volume = inflow.min(d.volume);
        let mut lo = d.bottom;
        let mut hi = d.spill;
        for _ in 0..28 {
            let mid = 0.5 * (lo + hi);
            if storage(dem, &d.cells, mid) < d.pond_volume {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        d.water = 0.5 * (lo + hi);
        d.fill_hours = if d.volume <= 0.0 { 0.0 } else { d.volume / (intensity * d.catchment) };
    }
    let mut paths = Vec::new();
    for d in deps.iter() {
        let inflow = d.catchment * rain_m;
        if inflow + EPS < d.volume {
            continue;
        }
        let start = spill_cell(dem, filled, d);
        let (pts, target) = spill_path(dem, filled, start, &sink, d.id);
        if pts.len() >= 2 {
            paths.push(json!({
                "from": d.id,
                "to": target,
                "points": pts.iter().map(|(x, y)| json!({"x": x, "y": y})).collect::<Vec<_>>(),
            }));
        }
    }
    paths
}

pub(crate) fn breach(dem: &Dem, deps: &[Depression]) -> Dem {
    let mut out = dem.clone();
    for d in deps.iter().filter(|d| d.parent.is_none()) {
        let pit = d.cells.iter().copied().min_by(|&a, &b| dem.z[a].partial_cmp(&dem.z[b]).unwrap()).unwrap_or(d.cells[0]);
        let spill = spill_cell(dem, &priority_flood(dem), d);
        let mut i = pit;
        let mut guard = 0;
        let target_z = dem.z[spill] - 0.05;
        while i != spill && guard < dem.z.len() {
            let col = (i % dem.width) as isize;
            let row = (i / dem.width) as isize;
            let sc = (spill % dem.width) as isize;
            let sr = (spill / dem.width) as isize;
            let mut best = i;
            let mut best_d = (col - sc).abs() + (row - sr).abs();
            for (dc, dr) in N8 {
                let nc = col + dc;
                let nr = row + dr;
                if !dem.inside(nc, nr) {
                    continue;
                }
                let dist = (nc - sc).abs() + (nr - sr).abs();
                if dist < best_d {
                    best_d = dist;
                    best = dem.idx(nc as usize, nr as usize);
                }
            }
            if best == i {
                break;
            }
            i = best;
            let t = guard as f64 / 40.0;
            let z = dem.z[pit] * (1.0 - t.min(1.0)) + target_z * t.min(1.0);
            if out.z[i] > z {
                out.z[i] = z;
            }
            guard += 1;
        }
    }
    out
}

pub fn burn_culverts(dem: &Dem, lines: &[(f64, f64, f64, f64, f64, f64)]) -> Dem {
    let mut out = dem.clone();
    for &(x1, y1, x2, y2, z1, z2) in lines {
        let len = (x2 - x1).hypot(y2 - y1).max(dem.cell);
        let steps = (len / (dem.cell * 0.5)).ceil() as usize;
        for s in 0..=steps {
            let t = s as f64 / steps.max(1) as f64;
            let x = x1 + (x2 - x1) * t;
            let y = y1 + (y2 - y1) * t;
            let z = z1 + (z2 - z1) * t;
            let col = ((x - dem.origin_x) / dem.cell).floor() as isize;
            let row = ((y - dem.origin_y) / dem.cell).floor() as isize;
            for dr in -1..=1 {
                for dc in -1..=1 {
                    if dem.inside(col + dc, row + dr) {
                        let i = dem.idx((col + dc) as usize, (row + dr) as usize);
                        if out.z[i] > z {
                            out.z[i] = z;
                        }
                    }
                }
            }
        }
    }
    out
}

pub fn rasterize_points(points: &[Xyz], cell: f64) -> Result<Dem, String> {
    if points.len() < 3 {
        return Err("são necessários pontos do terreno".into());
    }
    if !(cell > 0.0) {
        return Err("a célula do MDT deve ser positiva".into());
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in points {
        require_finite(p.x, "X")?;
        require_finite(p.y, "Y")?;
        require_finite(p.z, "Z")?;
        min_x = min_x.min(p.x);
        min_y = min_y.min(p.y);
        max_x = max_x.max(p.x);
        max_y = max_y.max(p.y);
    }
    let mut cell = cell;
    let mut width = ((max_x - min_x) / cell).ceil() as usize + 1;
    let mut height = ((max_y - min_y) / cell).ceil() as usize + 1;
    if width > 180 || height > 180 {
        let scale = (width.max(height) as f64) / 180.0;
        cell *= scale;
        width = ((max_x - min_x) / cell).ceil() as usize + 1;
        height = ((max_y - min_y) / cell).ceil() as usize + 1;
    }
    width = width.clamp(3, 180);
    height = height.clamp(3, 180);
    let tin = build_tin(points)?;
    let mut z = vec![0.0; width * height];
    for row in 0..height {
        for col in 0..width {
            let x = min_x + (col as f64 + 0.5) * cell;
            let y = min_y + (row as f64 + 0.5) * cell;
            z[row * width + col] = interpolate(&tin, x, y)?.unwrap_or_else(|| {
                points
                    .iter()
                    .min_by(|a, b| {
                        let da = (a.x - x).hypot(a.y - y);
                        let db = (b.x - x).hypot(b.y - y);
                        da.partial_cmp(&db).unwrap()
                    })
                    .map(|p| p.z)
                    .unwrap_or(0.0)
            });
        }
    }
    Ok(Dem { width, height, origin_x: min_x, origin_y: min_y, cell, z })
}

fn fsm_route(dem: &Dem, filled: &[f64], deps: &[Depression], sink_of: &[Option<usize>]) -> Vec<Value> {
    let mut routes = Vec::new();
    for d in deps {
        let start = spill_cell(dem, filled, d);
        let (pts, target) = spill_path(dem, filled, start, sink_of, d.id);
        if pts.len() >= 2 {
            routes.push(json!({
                "from": d.id,
                "to": target,
                "kind": "fill-spill-merge",
                "points": pts.iter().map(|(x, y)| json!({"x": x, "y": y})).collect::<Vec<_>>(),
            }));
        }
    }
    routes
}

fn dem_from_grid(width: usize, height: usize, origin_x: f64, origin_y: f64, cell: f64, values: Vec<f64>) -> Result<Dem, String> {
    if values.len() != width * height || width < 3 || height < 3 {
        return Err("grade do MDT inválida".into());
    }
    for v in &values {
        require_finite(*v, "cota")?;
    }
    Ok(Dem { width, height, origin_x, origin_y, cell, z: values })
}

#[derive(Deserialize)]
struct HydroIn {
    #[serde(default)]
    points: Vec<Pt>,
    #[serde(default)]
    dem: Option<DemIn>,
    #[serde(default = "cell_default")]
    cell: f64,
    #[serde(default = "size_default")]
    min_size: usize,
    #[serde(default = "depth_default")]
    min_depth: f64,
    #[serde(default = "interval_default")]
    interval: f64,
    #[serde(default = "rain_default")]
    rain_mm: f64,
    #[serde(default = "intensity_default")]
    intensity_mm_h: f64,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    culverts: Vec<CulvertIn>,
}

#[derive(Deserialize)]
struct Pt { x: f64, y: f64, z: f64 }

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
struct CulvertIn {
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    z1: f64,
    z2: f64,
}

fn cell_default() -> f64 { 4.0 }
fn size_default() -> usize { 4 }
fn depth_default() -> f64 { 0.25 }
fn interval_default() -> f64 { 0.25 }
fn rain_default() -> f64 { 80.0 }
fn intensity_default() -> f64 { 10.0 }

fn load_dem(input: &HydroIn) -> Result<Dem, String> {
    if let Some(dem) = &input.dem {
        return dem_from_grid(dem.width, dem.height, dem.origin_x, dem.origin_y, dem.cell, dem.values.clone());
    }
    let pts: Vec<Xyz> = input.points.iter().map(|p| Xyz { x: p.x, y: p.y, z: p.z }).collect();
    rasterize_points(&pts, input.cell)
}

pub fn api_hydro(body: &str) -> String {
    match hydro_inner(body) {
        Ok(v) => v.to_string(),
        Err(e) => json!({"ok": false, "error": e, "nan": 0}).to_string(),
    }
}

fn hydro_inner(body: &str) -> Result<Value, String> {
    let input: HydroIn = serde_json::from_str(body).map_err(|e| format!("JSON de hidrologia inválido: {e}"))?;
    let mut dem = load_dem(&input)?;
    let mode = if input.mode.is_empty() { "simulate" } else { input.mode.as_str() };
    if mode == "burn" {
        let lines: Vec<_> = input.culverts.iter().map(|c| (c.x1, c.y1, c.x2, c.y2, c.z1, c.z2)).collect();
        dem = burn_culverts(&dem, &lines);
    }
    let (mut deps, filled0) = delineate(&dem, input.min_size, input.min_depth, input.interval)?;
    let paths = simulate(&dem, &mut deps, &filled0, input.rain_mm, input.intensity_mm_h);
    if mode == "fill" {
        dem.z = filled0.clone();
        for d in deps.iter_mut() {
            d.water = d.spill;
            d.pond_volume = 0.0;
        }
    } else if mode == "breach" {
        dem = breach(&dem, &deps);
        let again = delineate(&dem, input.min_size, input.min_depth, input.interval)?;
        deps = again.0;
        let filled_b = priority_flood(&dem);
        let _ = simulate(&dem, &mut deps, &filled_b, input.rain_mm, input.intensity_mm_h);
    } else if mode == "burn" {
        let again = delineate(&dem, input.min_size, input.min_depth, input.interval)?;
        deps = again.0;
        let filled_b = priority_flood(&dem);
        let _ = simulate(&dem, &mut deps, &filled_b, input.rain_mm, input.intensity_mm_h);
    }
    let filled = priority_flood(&dem);
    let sink = leaf_sink_map(&dem, &deps);
    let fsm = fsm_route(&dem, &filled, &deps, &sink);
    let depressions: Vec<Value> = deps.iter().map(|d| {
        let ring = outline(&dem, &d.cells);
        json!({
            "id": d.id,
            "parent": d.parent,
            "level": d.level,
            "area": d.area,
            "depth": d.spill - d.bottom,
            "volume": d.volume,
            "spill": d.spill,
            "bottom": d.bottom,
            "catchment": d.catchment,
            "fillHours": d.fill_hours,
            "water": d.water,
            "pondVolume": d.pond_volume,
            "ring": ring.iter().map(|(x, y)| json!({"x": x, "y": y})).collect::<Vec<_>>(),
        })
    }).collect();
    let ponds: Vec<Value> = deps.iter().filter(|d| d.water > d.bottom + 0.02).map(|d| {
        let wet: Vec<usize> = d.cells.iter().copied().filter(|&i| dem.z[i] < d.water).collect();
        let ring = outline(&dem, if wet.is_empty() { &d.cells } else { &wet });
        json!({"id": d.id, "water": d.water, "ring": ring.iter().map(|(x, y)| json!({"x": x, "y": y})).collect::<Vec<_>>()})
    }).collect();
    let points: Vec<Value> = (0..dem.z.len()).map(|i| {
        let (x, y) = dem.xy(i % dem.width, i / dem.width);
        json!({"x": x, "y": y, "z": dem.z[i]})
    }).collect();
    Ok(json!({
        "ok": true,
        "nan": 0,
        "mode": mode,
        "width": dem.width,
        "height": dem.height,
        "cell": dem.cell,
        "depressions": depressions,
        "spillPaths": paths,
        "fsmPaths": fsm,
        "ponds": ponds,
        "points": points,
        "maxLevel": deps.iter().map(|d| d.level).max().unwrap_or(0),
    }))
}

pub fn read_cloud(bytes: &[u8]) -> Result<Value, String> {
    use las::Reader;
    use std::io::Cursor;
    let mut reader = Reader::new(Cursor::new(bytes.to_vec())).map_err(|e| format!("não foi possível ler LAS/LAZ: {e}"))?;
    let mut raw = Vec::new();
    for wrapped in reader.points() {
        let p = wrapped.map_err(|e| format!("ponto LAS inválido: {e}"))?;
        raw.push((p.x, p.y, p.z, u8::from(p.classification)));
    }
    let count = raw.len();
    let ground: Vec<_> = raw.iter().copied().filter(|p| p.3 == 2).collect();
    let source = if ground.len() >= 3 { ground } else { raw };
    let step = (source.len() / 9000).max(1);
    let points: Vec<Value> = source
        .iter()
        .step_by(step)
        .take(12000)
        .map(|p| json!({"x": p.0, "y": p.1, "z": p.2, "class": p.3}))
        .collect();
    if points.len() < 3 {
        return Err("a nuvem tem menos de 3 pontos".into());
    }
    Ok(json!({"ok": true, "count": count, "kept": points.len(), "points": points, "nan": 0}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nested_dem() -> Dem {
        let width = 25;
        let height = 25;
        let mut z = vec![12.0; width * height];
        for row in 0..height {
            for col in 0..width {
                let x = col as f64;
                let y = row as f64;
                let r = (x - 12.0).hypot(y - 12.0);
                if r < 9.0 {
                    z[row * width + col] = 8.0 + 0.15 * r;
                }
                let a = (x - 8.5).hypot(y - 12.0);
                let b = (x - 15.5).hypot(y - 12.0);
                if a < 2.4 {
                    z[row * width + col] = 4.0 + 0.3 * a;
                }
                if b < 2.4 {
                    z[row * width + col] = 4.4 + 0.3 * b;
                }
            }
        }
        Dem { width, height, origin_x: 0.0, origin_y: 0.0, cell: 1.0, z }
    }

    #[test]
    fn nested_pits_form_a_hierarchy() {
        let dem = nested_dem();
        let (deps, _) = delineate(&dem, 4, 0.4, 0.3).unwrap();
        assert!(deps.len() >= 3, "depressões {}", deps.len());
        assert!(deps.iter().any(|d| d.level >= 2), "faltou bacia composta");
        assert!(deps.iter().filter(|d| d.level == 1).count() >= 2);
        assert!(deps.iter().all(|d| d.volume > 0.0 && d.spill > d.bottom));
    }

    #[test]
    fn fill_spill_reports_paths_and_fill_time() {
        let dem = nested_dem();
        let (mut deps, filled) = delineate(&dem, 4, 0.4, 0.3).unwrap();
        let paths = simulate(&dem, &mut deps, &filled, 8000.0, 10.0);
        assert!(deps.iter().all(|d| d.fill_hours > 0.0));
        assert!(deps.iter().any(|d| d.pond_volume > 0.0));
        assert!(!paths.is_empty(), "chuva forte deve gerar extravasamento");
        let ring = outline(&dem, &deps[0].cells);
        assert!(ring.len() > 8, "contorno da depressão {}", ring.len());
    }

    #[test]
    fn hydro_api_returns_nested_depressions() {
        let dem = nested_dem();
        let body = json!({
            "dem": {
                "width": dem.width,
                "height": dem.height,
                "origin_x": dem.origin_x,
                "origin_y": dem.origin_y,
                "cell": dem.cell,
                "values": dem.z,
            },
            "min_size": 4,
            "min_depth": 0.4,
            "interval": 0.3,
            "rain_mm": 8000.0,
            "intensity_mm_h": 10.0,
            "mode": "simulate"
        });
        let raw = api_hydro(&body.to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true);
        assert!(v["depressions"].as_array().unwrap().len() >= 3);
        assert!(v["maxLevel"].as_u64().unwrap() >= 2);
        assert!(!v["spillPaths"].as_array().unwrap().is_empty());
        assert!(!v["fsmPaths"].as_array().unwrap().is_empty());
    }

    #[test]
    fn priority_flood_raises_pits_to_spill() {
        let dem = nested_dem();
        let filled = priority_flood(&dem);
        let pit = dem.z.iter().cloned().fold(f64::INFINITY, f64::min);
        let filled_pit = filled.iter().cloned().fold(f64::INFINITY, f64::min);
        assert!(filled_pit > pit + 1.0);
        for (z, f) in dem.z.iter().zip(filled.iter()) {
            assert!(*f + 1e-9 >= *z);
        }
    }

    #[test]
    fn breach_lowers_a_path_out_of_the_pit() {
        let dem = nested_dem();
        let (deps, _) = delineate(&dem, 4, 0.4, 0.3).unwrap();
        let breached = breach(&dem, &deps);
        let changed = dem.z.iter().zip(breached.z.iter()).filter(|(a, b)| (*a - *b).abs() > 1e-6).count();
        assert!(changed > 3, "células rompidas {changed}");
    }

    #[test]
    fn culvert_burn_cuts_the_embankment() {
        let mut dem = nested_dem();
        for row in 0..dem.height {
            dem.z[row * dem.width + 12] = 14.0;
        }
        let burned = burn_culverts(&dem, &[(12.0, 4.0, 12.0, 20.0, 7.0, 6.5)]);
        assert!(burned.z[12 * dem.width + 12] < 8.0);
    }

    #[test]
    fn las_roundtrip_reads_points() {
        use las::{Builder, Writer};
        let mut builder = Builder::from((1, 2));
        builder.point_format = las::point::Format::new(0).unwrap();
        let header = builder.into_header().unwrap();
        let path = std::env::temp_dir().join("geocad-hydro-sample.las");
        {
            let mut writer = Writer::from_path(&path, header).unwrap();
            for i in 0..6 {
                writer.write_point(las::Point { x: i as f64, y: 2.0, z: 10.0 + i as f64, ..Default::default() }).unwrap();
            }
            writer.close().unwrap();
        }
        let bytes = std::fs::read(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        let value = read_cloud(&bytes).unwrap();
        assert_eq!(value["count"], 6);
        assert!(value["points"].as_array().unwrap().len() >= 3);
    }
}
