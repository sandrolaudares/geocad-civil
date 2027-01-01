//! Cálculos do GeoCAD Topo: área no SGL e transformação SAD 69.

const GRS_A: f64 = 6378137.0;
const GRS_F: f64 = 1.0 / 298.257222101;
const SAD_A: f64 = 6378160.0;
const SAD_F: f64 = 1.0 / 298.25;

fn e2(f: f64) -> f64 {
    f * (2.0 - f)
}

fn geodetic_to_ecef(lat_deg: f64, lon_deg: f64, h: f64, a: f64, f: f64) -> (f64, f64, f64) {
    let lat = lat_deg.to_radians();
    let lon = lon_deg.to_radians();
    let sin = lat.sin();
    let cos = lat.cos();
    let n = a / (1.0 - e2(f) * sin * sin).sqrt();
    (
        (n + h) * cos * lon.cos(),
        (n + h) * cos * lon.sin(),
        (n * (1.0 - e2(f)) + h) * sin,
    )
}

fn ecef_to_geodetic(x: f64, y: f64, z: f64, a: f64, f: f64) -> (f64, f64, f64) {
    let lon = y.atan2(x);
    let p = (x * x + y * y).sqrt();
    let mut lat = z.atan2(p * (1.0 - e2(f)));
    let mut h = 0.0;
    for _ in 0..12 {
        let sin = lat.sin();
        let n = a / (1.0 - e2(f) * sin * sin).sqrt();
        h = p / lat.cos() - n;
        let next = z.atan2(p * (1.0 - e2(f) * n / (n + h)));
        if (next - lat).abs() < 1e-14 {
            lat = next;
            break;
        }
        lat = next;
    }
    (lat.to_degrees(), lon.to_degrees(), h)
}

pub fn sad69_to_sirgas(lat: f64, lon: f64, h: f64) -> Result<(f64, f64, f64), String> {
    if ![lat, lon, h].iter().all(|v| v.is_finite()) {
        return Err("coordenada SAD 69 não finita".into());
    }
    let (x, y, z) = geodetic_to_ecef(lat, lon, h, SAD_A, SAD_F);
    Ok(ecef_to_geodetic(x - 67.35, y + 3.88, z - 38.22, GRS_A, GRS_F))
}

pub fn sgl_area(coords: &[(f64, f64, f64)]) -> Result<(f64, f64), String> {
    if coords.len() < 3 {
        return Err("SGL exige 3 vértices".into());
    }
    let n = coords.len() as f64;
    let lat0 = coords.iter().map(|c| c.0).sum::<f64>() / n;
    let lon0 = coords.iter().map(|c| c.1).sum::<f64>() / n;
    let h0 = coords.iter().map(|c| c.2).sum::<f64>() / n;
    let (x0, y0, z0) = geodetic_to_ecef(lat0, lon0, h0, GRS_A, GRS_F);
    let lat = lat0.to_radians();
    let lon = lon0.to_radians();
    let mut en = Vec::new();
    for c in coords {
        if ![c.0, c.1, c.2].iter().all(|v| v.is_finite()) {
            return Err("vértice SGL não finito".into());
        }
        let (x, y, z) = geodetic_to_ecef(c.0, c.1, c.2, GRS_A, GRS_F);
        let dx = x - x0;
        let dy = y - y0;
        let dz = z - z0;
        let e = -lon.sin() * dx + lon.cos() * dy;
        let nn = -lat.sin() * lon.cos() * dx - lat.sin() * lon.sin() * dy + lat.cos() * dz;
        en.push((e, nn));
    }
    let mut sum = 0.0;
    let mut peri = 0.0;
    for i in 0..en.len() {
        let a = en[i];
        let b = en[(i + 1) % en.len()];
        sum += a.0 * b.1 - b.0 * a.1;
        peri += ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
    }
    let area = (sum / 2.0).abs();
    if !area.is_finite() || area < 0.0 {
        return Err("área SGL inválida".into());
    }
    Ok((area, peri))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sad69_chapeco_xyz_shift() {
        let (lat, lon, h) = sad69_to_sirgas(-27.137082111, -52.598990861, 743.078).unwrap();
        assert!((lat + 27.137565741).abs() < 2e-6);
        assert!((lon + 52.599506734).abs() < 2e-6);
        assert!((h - 744.240).abs() < 0.01);
    }

    #[test]
    fn sgl_square_positive() {
        let pts = [
            (-19.9, -43.9, 800.0),
            (-19.9, -43.899, 800.0),
            (-19.901, -43.899, 800.0),
            (-19.901, -43.9, 800.0),
        ];
        let (area, peri) = sgl_area(&pts).unwrap();
        assert!(area > 1000.0);
        assert!(peri > 100.0);
    }
}
