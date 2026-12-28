//! Estaqueamento e amostragem do terreno ao longo de um eixo.

use crate::geom::{distance, require_finite, Xy};
use crate::tin::{interpolate, Tin};

#[derive(Clone, Debug)]
pub struct StationSample {
    pub station: f64,
    pub x: f64,
    pub y: f64,
    pub terrain_z: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct Chain {
    pub length: f64,
    pub samples: Vec<StationSample>,
}

pub fn sample_alignment(tin: &Tin, axis: &[Xy], step: f64) -> Result<Chain, String> {
    let step = require_finite(step, "passo")?;
    if step <= 0.0 {
        return Err("passo de estaqueamento deve ser positivo".into());
    }
    if axis.len() < 2 {
        return Err("o eixo precisa de pelo menos 2 vértices".into());
    }
    for p in axis {
        require_finite(p.x, "X")?;
        require_finite(p.y, "Y")?;
    }
    let mut seg_len = Vec::with_capacity(axis.len() - 1);
    let mut total = 0.0;
    for i in 0..axis.len() - 1 {
        let d = distance(axis[i], axis[i + 1])?;
        seg_len.push(d);
        total += d;
    }
    if total <= 0.0 {
        return Err("eixo com comprimento nulo".into());
    }
    let mut stations = vec![0.0];
    let mut s = step;
    while s < total - step * 1e-6 {
        stations.push(s);
        s += step;
        if stations.len() > 200_000 {
            return Err("passo pequeno demais para o comprimento do eixo".into());
        }
    }
    if (stations.last().copied().unwrap_or(0.0) - total).abs() > 1e-6 {
        stations.push(total);
    }
    let mut samples = Vec::with_capacity(stations.len());
    for station in stations {
        let (x, y) = point_at(axis, &seg_len, station)?;
        let terrain_z = interpolate(tin, x, y)?;
        if let Some(z) = terrain_z {
            if !z.is_finite() {
                return Err("cota de perfil não finita".into());
            }
        }
        samples.push(StationSample {
            station,
            x,
            y,
            terrain_z,
        });
    }
    Ok(Chain {
        length: total,
        samples,
    })
}

fn point_at(axis: &[Xy], seg_len: &[f64], station: f64) -> Result<(f64, f64), String> {
    let mut acc = 0.0;
    for i in 0..seg_len.len() {
        let len = seg_len[i];
        if station <= acc + len || i + 1 == seg_len.len() {
            let t = if len < 1e-12 {
                0.0
            } else {
                ((station - acc) / len).clamp(0.0, 1.0)
            };
            let x = axis[i].x + t * (axis[i + 1].x - axis[i].x);
            let y = axis[i].y + t * (axis[i + 1].y - axis[i].y);
            if !x.is_finite() || !y.is_finite() {
                return Err("ponto de estaca não finito".into());
            }
            return Ok((x, y));
        }
        acc += len;
    }
    let last = *axis.last().unwrap();
    Ok((last.x, last.y))
}

/// Projeta um ponto no eixo e devolve (estaca, distância lateral com sinal, x, y).
/// Sinal positivo = esquerda do sentido do eixo.
pub fn project_to_axis(axis: &[Xy], p: Xy) -> Result<(f64, f64, f64, f64), String> {
    if axis.len() < 2 {
        return Err("eixo curto".into());
    }
    let mut best_d2 = f64::INFINITY;
    let mut best = (0.0, 0.0, axis[0].x, axis[0].y);
    let mut acc = 0.0;
    for i in 0..axis.len() - 1 {
        let a = axis[i];
        let b = axis[i + 1];
        let vx = b.x - a.x;
        let vy = b.y - a.y;
        let len2 = vx * vx + vy * vy;
        let t = if len2 < 1e-18 {
            0.0
        } else {
            (((p.x - a.x) * vx + (p.y - a.y) * vy) / len2).clamp(0.0, 1.0)
        };
        let x = a.x + t * vx;
        let y = a.y + t * vy;
        let dx = p.x - x;
        let dy = p.y - y;
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            let cross = vx * dy - vy * dx;
            let lateral = if cross >= 0.0 { d2.sqrt() } else { -d2.sqrt() };
            let station = acc + t * len2.sqrt();
            best = (station, lateral, x, y);
        }
        acc += len2.sqrt();
    }
    if !best.0.is_finite() || !best.1.is_finite() {
        return Err("projeção inválida".into());
    }
    Ok(best)
}

pub fn grade_at(grade: &[(f64, f64)], station: f64) -> Result<f64, String> {
    if grade.is_empty() {
        return Err("greide vazio".into());
    }
    for &(s, z) in grade {
        require_finite(s, "estaca do greide")?;
        require_finite(z, "cota do greide")?;
    }
    if station <= grade[0].0 {
        return Ok(grade[0].1);
    }
    if station >= grade[grade.len() - 1].0 {
        return Ok(grade[grade.len() - 1].1);
    }
    for w in grade.windows(2) {
        let (s0, z0) = w[0];
        let (s1, z1) = w[1];
        if station >= s0 && station <= s1 {
            let den = s1 - s0;
            if den.abs() < 1e-12 {
                return Ok(z0);
            }
            let t = (station - s0) / den;
            let z = z0 + t * (z1 - z0);
            return require_finite(z, "greide");
        }
    }
    Ok(grade[grade.len() - 1].1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Xyz;
    use crate::tin::build_tin;

    #[test]
    fn stations_every_step_include_ends() {
        let mut pts = Vec::new();
        for i in 0..6 {
            for j in 0..3 {
                pts.push(Xyz {
                    x: i as f64 * 20.0,
                    y: j as f64 * 20.0 - 20.0,
                    z: 50.0 + i as f64,
                });
            }
        }
        let tin = build_tin(&pts).unwrap();
        let axis = [Xy { x: 0.0, y: 0.0 }, Xy { x: 100.0, y: 0.0 }];
        let chain = sample_alignment(&tin, &axis, 20.0).unwrap();
        assert!((chain.length - 100.0).abs() < 1e-6);
        assert!((chain.samples[0].station - 0.0).abs() < 1e-9);
        assert!((chain.samples.last().unwrap().station - 100.0).abs() < 1e-6);
        assert_eq!(chain.samples.len(), 6);
        for s in &chain.samples {
            let z = s.terrain_z.unwrap();
            assert!(z.is_finite());
            assert!((z - (50.0 + s.station / 20.0)).abs() < 1e-6);
        }
    }
}
