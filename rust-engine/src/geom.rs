//! Geometria plana com contratos de finitude.
//!
//! Cada função pública recusa `NaN` e infinitos. Área de polígono sai
//! sempre não negativa (valor absoluto do shoelace). Azimute é medido
//! a partir do norte, no sentido horário, no intervalo [0, 360).

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Xy {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Xyz {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Side {
    pub length: f64,
    pub azimuth_deg: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Memorial {
    pub area_m2: f64,
    pub area_ha: f64,
    pub perimeter_m: f64,
    pub sides: Vec<Side>,
    pub clockwise: bool,
}

pub fn finite(v: f64) -> bool {
    v.is_finite()
}

pub fn require_finite(v: f64, what: &str) -> Result<f64, String> {
    if v.is_finite() {
        Ok(v)
    } else {
        Err(format!("{what} não é um número finito"))
    }
}

pub fn require_point(p: Xyz) -> Result<Xyz, String> {
    require_finite(p.x, "X")?;
    require_finite(p.y, "Y")?;
    require_finite(p.z, "Z")?;
    Ok(p)
}

pub fn distance(a: Xy, b: Xy) -> Result<f64, String> {
    let dx = require_finite(b.x - a.x, "ΔX")?;
    let dy = require_finite(b.y - a.y, "ΔY")?;
    let d2 = dx * dx + dy * dy;
    if !d2.is_finite() || d2 < 0.0 {
        return Err("distância inválida".into());
    }
    let d = d2.sqrt();
    if !d.is_finite() || d < 0.0 {
        return Err("distância inválida".into());
    }
    Ok(d)
}

/// Azimute de `a` para `b`, em graus, a partir do norte e no sentido horário.
pub fn azimuth_deg(a: Xy, b: Xy) -> Result<f64, String> {
    let dx = require_finite(b.x - a.x, "ΔX")?;
    let dy = require_finite(b.y - a.y, "ΔY")?;
    if dx == 0.0 && dy == 0.0 {
        return Err("segmento de comprimento nulo".into());
    }
    let mut az = dx.atan2(dy).to_degrees();
    if !az.is_finite() {
        return Err("azimute inválido".into());
    }
    if az < 0.0 {
        az += 360.0;
    }
    if az >= 360.0 {
        az = 0.0;
    }
    if !(0.0..360.0).contains(&az) {
        return Err("azimute fora de [0, 360)".into());
    }
    Ok(az)
}

pub fn ring_xy(pts: &[Xy]) -> Result<Vec<Xy>, String> {
    if pts.len() < 3 {
        return Err("polígono precisa de pelo menos 3 vértices".into());
    }
    let mut out: Vec<Xy> = Vec::with_capacity(pts.len());
    for p in pts {
        require_finite(p.x, "X")?;
        require_finite(p.y, "Y")?;
        if let Some(prev) = out.last() {
            if (prev.x - p.x).abs() < 1e-9 && (prev.y - p.y).abs() < 1e-9 {
                continue;
            }
        }
        out.push(*p);
    }
    if out.len() >= 2 {
        let a = out[0];
        let b = *out.last().unwrap();
        if (a.x - b.x).abs() < 1e-9 && (a.y - b.y).abs() < 1e-9 {
            out.pop();
        }
    }
    if out.len() < 3 {
        return Err("polígono degenerado".into());
    }
    Ok(out)
}

/// Área não negativa pelo método do cadarço. `Ok` implica `area >= 0`.
pub fn polygon_area(pts: &[Xy]) -> Result<(f64, bool), String> {
    let ring = ring_xy(pts)?;
    let mut sum = 0.0;
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        let term = ring[i].x * ring[j].y - ring[j].x * ring[i].y;
        if !term.is_finite() {
            return Err("área inválida".into());
        }
        sum += term;
    }
    let signed = sum * 0.5;
    if !signed.is_finite() {
        return Err("área inválida".into());
    }
    let area = signed.abs();
    if !area.is_finite() || area < 0.0 {
        return Err("área negativa ou inválida".into());
    }
    Ok((area, signed < 0.0))
}

pub fn memorial(pts: &[Xy]) -> Result<Memorial, String> {
    let ring = ring_xy(pts)?;
    let (area, clockwise) = polygon_area(&ring)?;
    let mut perimeter = 0.0;
    let mut sides = Vec::with_capacity(ring.len());
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        let length = distance(a, b)?;
        let azimuth_deg = azimuth_deg(a, b)?;
        perimeter += length;
        sides.push(Side {
            length,
            azimuth_deg,
        });
    }
    if !perimeter.is_finite() || perimeter < 0.0 {
        return Err("perímetro inválido".into());
    }
    let area_ha = area / 10_000.0;
    if !area_ha.is_finite() || area_ha < 0.0 {
        return Err("área em hectares inválida".into());
    }
    Ok(Memorial {
        area_m2: area,
        area_ha,
        perimeter_m: perimeter,
        sides,
        clockwise,
    })
}

pub fn point_in_ring(p: Xy, ring: &[Xy]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let yi = ring[i].y;
        let yj = ring[j].y;
        let xi = ring[i].x;
        let xj = ring[j].x;
        let intersect = ((yi > p.y) != (yj > p.y))
            && (p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

pub fn tri_area(a: Xy, b: Xy, c: Xy) -> Result<f64, String> {
    let cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if !cross.is_finite() {
        return Err("área do triângulo inválida".into());
    }
    Ok(cross.abs() * 0.5)
}

pub fn non_degenerate(a: Xy, b: Xy, c: Xy, min_area: f64) -> Result<bool, String> {
    let area = tri_area(a, b, c)?;
    Ok(area > min_area)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn square_area_and_azimuths() {
        let pts = [
            Xy { x: 0.0, y: 0.0 },
            Xy { x: 10.0, y: 0.0 },
            Xy { x: 10.0, y: 10.0 },
            Xy { x: 0.0, y: 10.0 },
        ];
        let m = memorial(&pts).unwrap();
        assert!((m.area_m2 - 100.0).abs() < 1e-9);
        assert!(m.area_m2 >= 0.0);
        assert!((m.area_ha - 0.01).abs() < 1e-12);
        assert!((m.perimeter_m - 40.0).abs() < 1e-9);
        let az: Vec<_> = m.sides.iter().map(|s| s.azimuth_deg).collect();
        assert!((az[0] - 90.0).abs() < 1e-9);
        assert!((az[1] - 0.0).abs() < 1e-9);
        assert!((az[2] - 270.0).abs() < 1e-9);
        assert!((az[3] - 180.0).abs() < 1e-9);
        for s in &m.sides {
            assert!(s.length >= 0.0);
            assert!((0.0..360.0).contains(&s.azimuth_deg));
        }
    }

    #[test]
    fn rejects_nan() {
        let err = distance(
            Xy { x: f64::NAN, y: 0.0 },
            Xy { x: 1.0, y: 1.0 },
        );
        assert!(err.is_err());
    }
}
