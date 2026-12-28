//! Volumes de corte e aterro.
//!
//! O saldo é calculado duas vezes: pela soma das células e por
//! `corte - aterro`. As duas quantidades têm de coincidir.

use crate::geom::{point_in_ring, require_finite, Xy};
use crate::profile::{grade_at, project_to_axis};
use crate::tin::{interpolate, Tin};

#[derive(Clone, Debug)]
pub struct Cell {
    pub x: f64,
    pub y: f64,
    pub delta: f64,
}

#[derive(Clone, Debug)]
pub struct Earthwork {
    pub cut_m3: f64,
    pub fill_m3: f64,
    pub net_m3: f64,
    pub cell_area: f64,
    pub cells: Vec<Cell>,
    pub samples: usize,
}

pub fn cut_fill(
    tin: &Tin,
    polygon: &[Xy],
    z_constant: Option<f64>,
    axis: &[Xy],
    grade: &[(f64, f64)],
    cell: f64,
) -> Result<Earthwork, String> {
    let cell = require_finite(cell, "célula")?;
    if cell <= 0.0 {
        return Err("tamanho da célula deve ser positivo".into());
    }
    if polygon.len() < 3 {
        return Err("polígono de platô inválido".into());
    }
    for p in polygon {
        require_finite(p.x, "X")?;
        require_finite(p.y, "Y")?;
    }
    if let Some(z) = z_constant {
        require_finite(z, "cota do platô")?;
    } else if grade.is_empty() || axis.len() < 2 {
        return Err("informe a cota do platô ou um greide sobre o eixo".into());
    }

    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in polygon {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
        min_y = min_y.min(p.y);
        max_y = max_y.max(p.y);
    }
    let width = max_x - min_x;
    let height = max_y - min_y;
    if width <= 0.0 || height <= 0.0 {
        return Err("platô sem área".into());
    }
    let mut cell = cell;
    let mut nx = (width / cell).ceil().max(1.0);
    let mut ny = (height / cell).ceil().max(1.0);
    while nx * ny > 20000.0 {
        cell *= 1.25;
        nx = (width / cell).ceil().max(1.0);
        ny = (height / cell).ceil().max(1.0);
    }
    let nx = nx as i32;
    let ny = ny as i32;
    let dx = width / nx as f64;
    let dy = height / ny as f64;
    let area = dx * dy;
    if !area.is_finite() || area <= 0.0 {
        return Err("área da célula inválida".into());
    }

    let mut cut = 0.0;
    let mut fill = 0.0;
    let mut signed = 0.0;
    let mut cells = Vec::new();
    let mut samples = 0usize;
    for iy in 0..ny {
        for ix in 0..nx {
            let x = min_x + (ix as f64 + 0.5) * dx;
            let y = min_y + (iy as f64 + 0.5) * dy;
            if !point_in_ring(Xy { x, y }, polygon) {
                continue;
            }
            let Some(zt) = interpolate(tin, x, y)? else {
                continue;
            };
            let zd = if let Some(z) = z_constant {
                z
            } else {
                let (station, _, _, _) = project_to_axis(axis, Xy { x, y })?;
                grade_at(grade, station)?
            };
            let delta = zt - zd;
            if !delta.is_finite() {
                return Err("diferença de corte/aterro não finita".into());
            }
            let vol = delta * area;
            signed += vol;
            if delta >= 0.0 {
                cut += vol;
            } else {
                fill += -vol;
            }
            samples += 1;
            cells.push(Cell { x, y, delta });
        }
    }
    if samples == 0 {
        return Err("nenhuma célula do platô caiu sobre a malha".into());
    }
    let net = cut - fill;
    if !cut.is_finite() || !fill.is_finite() || !net.is_finite() {
        return Err("volume não finito".into());
    }
    if cut < 0.0 || fill < 0.0 {
        return Err("volume negativo".into());
    }
    if (net - signed).abs() > 1e-6 * (1.0 + cut.abs() + fill.abs()) {
        return Err("conservação de volume violada".into());
    }
    Ok(Earthwork {
        cut_m3: cut,
        fill_m3: fill,
        net_m3: net,
        cell_area: area,
        cells,
        samples,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Xyz;
    use crate::tin::build_tin;

    #[test]
    fn flat_pad_cut_and_conservation() {
        let mut pts = Vec::new();
        for i in 0..5 {
            for j in 0..5 {
                pts.push(Xyz {
                    x: i as f64 * 10.0,
                    y: j as f64 * 10.0,
                    z: 10.0,
                });
            }
        }
        let tin = build_tin(&pts).unwrap();
        let poly = [
            Xy { x: 10.0, y: 10.0 },
            Xy { x: 30.0, y: 10.0 },
            Xy { x: 30.0, y: 30.0 },
            Xy { x: 10.0, y: 30.0 },
        ];
        let ew = cut_fill(&tin, &poly, Some(8.0), &[], &[], 2.0).unwrap();
        assert!(ew.cut_m3 >= 0.0 && ew.fill_m3 >= 0.0);
        assert!((ew.net_m3 - (ew.cut_m3 - ew.fill_m3)).abs() < 1e-6);
        assert!(ew.fill_m3 < 1e-6);
        assert!((ew.cut_m3 - 800.0).abs() < 1.0);
    }

    #[test]
    fn fill_when_design_is_above() {
        let mut pts = Vec::new();
        for i in 0..4 {
            for j in 0..4 {
                pts.push(Xyz {
                    x: i as f64 * 10.0,
                    y: j as f64 * 10.0,
                    z: 5.0,
                });
            }
        }
        let tin = build_tin(&pts).unwrap();
        let poly = [
            Xy { x: 5.0, y: 5.0 },
            Xy { x: 25.0, y: 5.0 },
            Xy { x: 25.0, y: 25.0 },
            Xy { x: 5.0, y: 25.0 },
        ];
        let ew = cut_fill(&tin, &poly, Some(7.0), &[], &[], 5.0).unwrap();
        assert!(ew.cut_m3 < 1e-6);
        assert!(ew.fill_m3 > 0.0);
        assert!((ew.net_m3 - (ew.cut_m3 - ew.fill_m3)).abs() < 1e-6);
        assert!(ew.net_m3 < 0.0);
    }
}
