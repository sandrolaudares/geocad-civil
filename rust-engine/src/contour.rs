//! Curvas de nível por marching-triangles sobre a TIN.

use crate::geom::{require_finite, Xy};
use crate::tin::{elevation_range, Tin};

#[derive(Clone, Debug)]
pub struct ContourLine {
    pub elevation: f64,
    pub master: bool,
    pub points: Vec<Xy>,
}

pub fn generate_contours(tin: &Tin, interval: f64) -> Result<Vec<ContourLine>, String> {
    let interval = require_finite(interval, "intervalo")?;
    if interval <= 0.0 {
        return Err("intervalo de curva deve ser positivo".into());
    }
    let (zmin, zmax) = elevation_range(tin)?;
    if (zmax - zmin).abs() < 1e-9 {
        return Ok(Vec::new());
    }
    let mut level = (zmin / interval).ceil() * interval;
    if !level.is_finite() {
        return Err("nível de curva inválido".into());
    }
    if (level - zmin).abs() < interval * 1e-8 {
        level += interval;
    }
    let mut segments: Vec<(f64, Xy, Xy)> = Vec::new();
    while level < zmax - interval * 1e-8 {
        if !level.is_finite() {
            return Err("nível de curva inválido".into());
        }
        for tri in &tin.triangles {
            if let Some((p, q)) = crossing(tin, *tri, level)? {
                segments.push((level, p, q));
            }
        }
        level += interval;
        if segments.len() > 2_000_000 {
            return Err("muitas curvas — aumente o intervalo".into());
        }
    }
    stitch(segments, interval)
}

fn crossing(tin: &Tin, tri: [usize; 3], level: f64) -> Result<Option<(Xy, Xy)>, String> {
    let n = tin.points.len();
    if tri[0] >= n || tri[1] >= n || tri[2] >= n {
        return Err("índice fora do intervalo".into());
    }
    let pts = [tin.points[tri[0]], tin.points[tri[1]], tin.points[tri[2]]];
    let mut hits: Vec<Xy> = Vec::new();
    for i in 0..3 {
        let j = (i + 1) % 3;
        let z0 = pts[i].z;
        let z1 = pts[j].z;
        let below0 = z0 < level;
        let below1 = z1 < level;
        if below0 == below1 {
            continue;
        }
        let den = z1 - z0;
        if !den.is_finite() || den.abs() < 1e-15 {
            continue;
        }
        let t = (level - z0) / den;
        if !t.is_finite() || !(0.0..=1.0).contains(&t) {
            continue;
        }
        let x = pts[i].x + t * (pts[j].x - pts[i].x);
        let y = pts[i].y + t * (pts[j].y - pts[i].y);
        if !x.is_finite() || !y.is_finite() {
            return Err("curva de nível não finita".into());
        }
        hits.push(Xy { x, y });
    }
    if hits.len() >= 2 {
        Ok(Some((hits[0], hits[1])))
    } else {
        Ok(None)
    }
}

fn key(p: Xy) -> (i64, i64) {
    ((p.x * 1000.0).round() as i64, (p.y * 1000.0).round() as i64)
}

fn is_master(elevation: f64, interval: f64) -> bool {
    let step = interval * 5.0;
    if step <= 0.0 {
        return false;
    }
    let k = (elevation / step).round();
    (elevation - k * step).abs() <= interval * 1e-4
}

fn stitch(segments: Vec<(f64, Xy, Xy)>, interval: f64) -> Result<Vec<ContourLine>, String> {
    use std::collections::HashMap;
    let mut by_level: HashMap<i64, Vec<(Xy, Xy)>> = HashMap::new();
    for (level, a, b) in segments {
        let bucket = (level * 1000.0).round() as i64;
        by_level.entry(bucket).or_default().push((a, b));
    }
    let mut lines = Vec::new();
    let mut levels: Vec<i64> = by_level.keys().copied().collect();
    levels.sort_unstable();
    for bucket in levels {
        let segs = by_level.remove(&bucket).unwrap_or_default();
        let elevation = bucket as f64 / 1000.0;
        let master = is_master(elevation, interval);
        let mut unused = vec![true; segs.len()];
        let mut adj: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
        for (i, (a, b)) in segs.iter().enumerate() {
            adj.entry(key(*a)).or_default().push(i);
            adj.entry(key(*b)).or_default().push(i);
        }
        for start in 0..segs.len() {
            if !unused[start] {
                continue;
            }
            unused[start] = false;
            let (a0, b0) = segs[start];
            let mut forward = vec![a0, b0];
            extend_chain(&segs, &mut unused, &adj, &mut forward, false);
            let mut backward = vec![a0];
            // walk the other way from a0, skipping the seed segment
            extend_chain(&segs, &mut unused, &adj, &mut backward, true);
            backward.reverse();
            backward.pop();
            backward.extend(forward);
            if backward.len() >= 2 {
                lines.push(ContourLine {
                    elevation,
                    master,
                    points: backward,
                });
            }
        }
    }
    Ok(lines)
}

fn extend_chain(
    segs: &[(Xy, Xy)],
    unused: &mut [bool],
    adj: &std::collections::HashMap<(i64, i64), Vec<usize>>,
    chain: &mut Vec<Xy>,
    _backward: bool,
) {
    loop {
        let tip = *chain.last().unwrap();
        let Some(cands) = adj.get(&key(tip)) else {
            break;
        };
        let mut found = None;
        for &idx in cands {
            if unused[idx] {
                found = Some(idx);
                break;
            }
        }
        let Some(idx) = found else { break };
        unused[idx] = false;
        let (a, b) = segs[idx];
        let next = if (a.x - tip.x).abs() < 2e-3 && (a.y - tip.y).abs() < 2e-3 {
            b
        } else {
            a
        };
        chain.push(next);
        if chain.len() > segs.len() + 2 {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Xyz;
    use crate::tin::build_tin;

    #[test]
    fn plane_has_contours() {
        let mut pts = Vec::new();
        for i in 0..5 {
            for j in 0..5 {
                let x = i as f64 * 10.0;
                let y = j as f64 * 10.0;
                pts.push(Xyz { x, y, z: x });
            }
        }
        let tin = build_tin(&pts).unwrap();
        let lines = generate_contours(&tin, 10.0).unwrap();
        assert!(!lines.is_empty());
        for line in &lines {
            assert!(line.elevation.is_finite());
            assert!(line.points.len() >= 2);
            for p in &line.points {
                assert!(p.x.is_finite() && p.y.is_finite());
            }
        }
    }
}
