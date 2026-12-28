//! Malha TIN por triangulação de Delaunay, com checagem de índices e cota.

use crate::geom::{non_degenerate, require_point, tri_area, Xy, Xyz};
use delaunator::{triangulate, Point};

#[derive(Clone, Debug)]
pub struct Tin {
    pub points: Vec<Xyz>,
    pub triangles: Vec<[usize; 3]>,
}

pub fn build_tin(raw: &[Xyz]) -> Result<Tin, String> {
    if raw.len() < 3 {
        return Err("são necessários pelo menos 3 pontos".into());
    }
    let mut points: Vec<Xyz> = Vec::with_capacity(raw.len());
    for p in raw {
        let p = require_point(*p)?;
        let dup = points.iter().any(|q| (q.x - p.x).abs() < 1e-6 && (q.y - p.y).abs() < 1e-6);
        if !dup {
            points.push(p);
        }
    }
    if points.len() < 3 {
        return Err("pontos insuficientes depois de remover duplicados".into());
    }
    let cloud: Vec<Point> = points
        .iter()
        .map(|p| Point { x: p.x, y: p.y })
        .collect();
    let tri = triangulate(&cloud);
    let mut triangles = Vec::new();
    let mut rejected = 0u32;
    for chunk in tri.triangles.chunks_exact(3) {
        let a = chunk[0];
        let b = chunk[1];
        let c = chunk[2];
        if a >= points.len() || b >= points.len() || c >= points.len() {
            return Err("índice de triângulo fora dos pontos".into());
        }
        if a == b || b == c || a == c {
            rejected += 1;
            continue;
        }
        let pa = Xy { x: points[a].x, y: points[a].y };
        let pb = Xy { x: points[b].x, y: points[b].y };
        let pc = Xy { x: points[c].x, y: points[c].y };
        if !non_degenerate(pa, pb, pc, 1e-8)? {
            rejected += 1;
            continue;
        }
        triangles.push([a, b, c]);
    }
    if triangles.is_empty() {
        return Err(format!(
            "triangulação vazia ({rejected} triângulos degenerados rejeitados)"
        ));
    }
    let _ = rejected;
    Ok(Tin { points, triangles })
}

pub fn triangle_z_bounds(tin: &Tin, tri: [usize; 3]) -> Result<(f64, f64), String> {
    let n = tin.points.len();
    if tri[0] >= n || tri[1] >= n || tri[2] >= n {
        return Err("índice fora do intervalo".into());
    }
    let z0 = tin.points[tri[0]].z;
    let z1 = tin.points[tri[1]].z;
    let z2 = tin.points[tri[2]].z;
    if !z0.is_finite() || !z1.is_finite() || !z2.is_finite() {
        return Err("cota não finita".into());
    }
    Ok((z0.min(z1).min(z2), z0.max(z1).max(z2)))
}

fn barycentric(p: Xy, a: Xy, b: Xy, c: Xy) -> Option<(f64, f64, f64)> {
    let den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if !den.is_finite() || den.abs() < 1e-14 {
        return None;
    }
    let w0 = ((b.y - c.y) * (p.x - c.x) + (c.x - b.x) * (p.y - c.y)) / den;
    let w1 = ((c.y - a.y) * (p.x - c.x) + (a.x - c.x) * (p.y - c.y)) / den;
    let w2 = 1.0 - w0 - w1;
    if ![w0, w1, w2].iter().all(|w| w.is_finite()) {
        return None;
    }
    Some((w0, w1, w2))
}

/// Interpola Z. `Ok(None)` = fora da malha. `Ok(Some(z))` garante
/// `min(z vértices) <= z <= max(z vértices)` e `z` finito.
pub fn interpolate(tin: &Tin, x: f64, y: f64) -> Result<Option<f64>, String> {
    if !x.is_finite() || !y.is_finite() {
        return Err("coordenada de consulta não finita".into());
    }
    let p = Xy { x, y };
    let eps = 1e-8;
    for tri in &tin.triangles {
        let ia = tri[0];
        let ib = tri[1];
        let ic = tri[2];
        if ia >= tin.points.len() || ib >= tin.points.len() || ic >= tin.points.len() {
            return Err("índice fora do intervalo".into());
        }
        let a = tin.points[ia];
        let b = tin.points[ib];
        let c = tin.points[ic];
        let pa = Xy { x: a.x, y: a.y };
        let pb = Xy { x: b.x, y: b.y };
        let pc = Xy { x: c.x, y: c.y };
        let Some((w0, w1, w2)) = barycentric(p, pa, pb, pc) else {
            continue;
        };
        if w0 < -eps || w1 < -eps || w2 < -eps {
            continue;
        }
        let z = w0 * a.z + w1 * b.z + w2 * c.z;
        if !z.is_finite() {
            return Err("interpolação produziu valor não finito".into());
        }
        let (zmin, zmax) = triangle_z_bounds(tin, *tri)?;
        let z = z.clamp(zmin, zmax);
        if !z.is_finite() || z < zmin || z > zmax {
            return Err("cota interpolada fora dos vértices".into());
        }
        return Ok(Some(z));
    }
    Ok(None)
}

pub fn elevation_range(tin: &Tin) -> Result<(f64, f64), String> {
    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    for p in &tin.points {
        if !p.z.is_finite() {
            return Err("cota não finita".into());
        }
        min_z = min_z.min(p.z);
        max_z = max_z.max(p.z);
    }
    if !min_z.is_finite() || !max_z.is_finite() || min_z > max_z {
        return Err("faixa de cotas inválida".into());
    }
    Ok((min_z, max_z))
}

pub fn count_valid(tin: &Tin) -> Result<usize, String> {
    let mut n = 0;
    for tri in &tin.triangles {
        if tri[0] >= tin.points.len() || tri[1] >= tin.points.len() || tri[2] >= tin.points.len() {
            return Err("índice fora do intervalo".into());
        }
        let a = tin.points[tri[0]];
        let b = tin.points[tri[1]];
        let c = tin.points[tri[2]];
        let area = tri_area(
            Xy { x: a.x, y: a.y },
            Xy { x: b.x, y: b.y },
            Xy { x: c.x, y: c.y },
        )?;
        if area <= 1e-8 {
            return Err("triângulo degenerado na malha".into());
        }
        n += 1;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid() -> Vec<Xyz> {
        let mut pts = Vec::new();
        for i in 0..4 {
            for j in 0..4 {
                let x = i as f64 * 10.0;
                let y = j as f64 * 10.0;
                let z = 100.0 + x * 0.2 + y * 0.1;
                pts.push(Xyz { x, y, z });
            }
        }
        pts
    }

    #[test]
    fn indices_in_range_and_interpolation_bounded() {
        let tin = build_tin(&grid()).unwrap();
        assert!(count_valid(&tin).unwrap() > 0);
        let z = interpolate(&tin, 15.0, 15.0).unwrap().unwrap();
        assert!(z.is_finite());
        let (zmin, zmax) = elevation_range(&tin).unwrap();
        assert!(z >= zmin && z <= zmax);
        let expected = 100.0 + 15.0 * 0.2 + 15.0 * 0.1;
        assert!((z - expected).abs() < 1e-6);
        assert!(interpolate(&tin, -50.0, -50.0).unwrap().is_none());
    }
}
