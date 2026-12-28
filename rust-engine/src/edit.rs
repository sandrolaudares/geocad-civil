//! Edição geométrica 2D do GeoCAD Civil.
//!
//! Interseções, TRIM, EXTEND, OFFSET, FILLET, CHAMFER, transformações e
//! hachura. Toda entrada passa por checagem de finitude; resultados com
//! NaN são recusados antes de voltar ao desenho.

use crate::geom::{require_finite, Xy};
use serde::Deserialize;
use serde_json::{json, Value};

const EPS: f64 = 1.0e-9;

#[derive(Clone, Copy, Debug)]
pub struct Seg {
    pub a: Xy,
    pub b: Xy,
}

fn pt(x: f64, y: f64) -> Result<Xy, String> {
    Ok(Xy {
        x: require_finite(x, "X")?,
        y: require_finite(y, "Y")?,
    })
}

fn require_xy(p: Xy) -> Result<Xy, String> {
    pt(p.x, p.y)
}

fn dist(a: Xy, b: Xy) -> f64 {
    (b.x - a.x).hypot(b.y - a.y)
}

fn sub(a: Xy, b: Xy) -> Xy {
    Xy {
        x: a.x - b.x,
        y: a.y - b.y,
    }
}

fn add(a: Xy, b: Xy) -> Xy {
    Xy {
        x: a.x + b.x,
        y: a.y + b.y,
    }
}

fn mul(a: Xy, s: f64) -> Xy {
    Xy {
        x: a.x * s,
        y: a.y * s,
    }
}

fn dot(a: Xy, b: Xy) -> f64 {
    a.x * b.x + a.y * b.y
}

fn cross(a: Xy, b: Xy) -> f64 {
    a.x * b.y - a.y * b.x
}

fn norm(v: Xy) -> Result<Xy, String> {
    let len = v.x.hypot(v.y);
    if !len.is_finite() || len < EPS {
        return Err("segmento de comprimento nulo".into());
    }
    Ok(Xy {
        x: v.x / len,
        y: v.y / len,
    })
}

fn lerp(a: Xy, b: Xy, t: f64) -> Xy {
    Xy {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
    }
}

fn json_pt(p: Xy) -> Value {
    json!({ "x": p.x, "y": p.y })
}

fn json_pts(pts: &[Xy]) -> Value {
    Value::Array(pts.iter().copied().map(json_pt).collect())
}

/// Interseção de segmentos. `None` se paralelos, coincidentes sem cruzar, ou fora dos segmentos.
pub fn segment_intersection(s1: Seg, s2: Seg, infinite1: bool, infinite2: bool) -> Option<(Xy, f64, f64)> {
    let r = sub(s1.b, s1.a);
    let s = sub(s2.b, s2.a);
    let denom = cross(r, s);
    if denom.abs() < EPS {
        return None;
    }
    let qp = sub(s2.a, s1.a);
    let t = cross(qp, s) / denom;
    let u = cross(qp, r) / denom;
    if !t.is_finite() || !u.is_finite() {
        return None;
    }
    let on1 = infinite1 || (-1e-8..=1.0 + 1e-8).contains(&t);
    let on2 = infinite2 || (-1e-8..=1.0 + 1e-8).contains(&u);
    if on1 && on2 {
        Some((lerp(s1.a, s1.b, t), t, u))
    } else {
        None
    }
}

fn project_t(p: Xy, seg: Seg) -> f64 {
    let v = sub(seg.b, seg.a);
    let len2 = dot(v, v);
    if len2 < EPS {
        0.0
    } else {
        dot(sub(p, seg.a), v) / len2
    }
}

fn unique_sorted(mut ts: Vec<f64>) -> Vec<f64> {
    ts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = Vec::new();
    for t in ts {
        if out.last().map(|prev: &f64| (t - prev).abs() > 1e-7).unwrap_or(true) {
            out.push(t);
        }
    }
    out
}

/// Corta o segmento no intervalo que contém o ponto de clique.
pub fn trim_segment(target: Seg, cutters: &[Seg], pick: Xy) -> Result<Vec<Seg>, String> {
    require_xy(target.a)?;
    require_xy(target.b)?;
    require_xy(pick)?;
    if dist(target.a, target.b) < EPS {
        return Err("segmento a cortar é degenerado".into());
    }
    let mut ts = vec![0.0, 1.0];
    for cutter in cutters {
        require_xy(cutter.a)?;
        require_xy(cutter.b)?;
        if let Some((_, t, _)) = segment_intersection(target, *cutter, false, false) {
            if t > 1e-7 && t < 1.0 - 1e-7 {
                ts.push(t);
            }
        }
    }
    let ts = unique_sorted(ts);
    if ts.len() < 3 {
        return Err("nenhuma interseção de corte neste segmento".into());
    }
    let pick_t = project_t(pick, target).clamp(0.0, 1.0);
    let mut cut_i = 0usize;
    for i in 0..ts.len() - 1 {
        if pick_t + 1e-9 >= ts[i] && pick_t - 1e-9 <= ts[i + 1] {
            cut_i = i;
            break;
        }
    }
    let mut kept = Vec::new();
    for i in 0..ts.len() - 1 {
        if i == cut_i {
            continue;
        }
        let a = lerp(target.a, target.b, ts[i]);
        let b = lerp(target.a, target.b, ts[i + 1]);
        if dist(a, b) > 1e-7 {
            kept.push(Seg { a, b });
        }
    }
    if kept.is_empty() {
        return Err("o corte removeria o segmento inteiro".into());
    }
    Ok(kept)
}

/// Estende a ponta mais próxima do clique até a primeira aresta limite.
pub fn extend_segment(target: Seg, bounds: &[Seg], pick: Xy) -> Result<Seg, String> {
    require_xy(target.a)?;
    require_xy(target.b)?;
    require_xy(pick)?;
    let da = dist(pick, target.a);
    let db = dist(pick, target.b);
    let (fixed, moving, dir_sign) = if db <= da {
        (target.a, target.b, 1.0)
    } else {
        (target.b, target.a, -1.0)
    };
    let dir = mul(norm(sub(target.b, target.a))?, dir_sign);
    let ray = Seg {
        a: moving,
        b: add(moving, mul(dir, 1.0e6)),
    };
    let mut best: Option<(f64, Xy)> = None;
    for bound in bounds {
        require_xy(bound.a)?;
        require_xy(bound.b)?;
        if let Some((hit, t, _)) = segment_intersection(ray, *bound, false, false) {
            if t > 1e-7 {
                let d = dist(moving, hit);
                if best.map(|(bd, _)| d < bd).unwrap_or(true) {
                    best = Some((d, hit));
                }
            }
        }
    }
    let Some((_, hit)) = best else {
        return Err("nenhuma aresta limite à frente da ponta".into());
    };
    if dist(fixed, hit) < EPS {
        return Err("extensão degenerada".into());
    }
    if dir_sign > 0.0 {
        Ok(Seg { a: fixed, b: hit })
    } else {
        Ok(Seg { a: hit, b: fixed })
    }
}

fn offset_open(pts: &[Xy], dist_off: f64) -> Result<Vec<Xy>, String> {
    if pts.len() < 2 {
        return Err("offset precisa de pelo menos 2 pontos".into());
    }
    require_finite(dist_off, "distância")?;
    if dist_off.abs() < EPS {
        return Err("distância de offset nula".into());
    }
    let mut out = Vec::with_capacity(pts.len());
    for i in 0..pts.len() {
        require_xy(pts[i])?;
        let mut nx = 0.0;
        let mut ny = 0.0;
        if i > 0 {
            let d = norm(sub(pts[i], pts[i - 1]))?;
            nx += -d.y;
            ny += d.x;
        }
        if i + 1 < pts.len() {
            let d = norm(sub(pts[i + 1], pts[i]))?;
            nx += -d.y;
            ny += d.x;
        }
        let nlen = nx.hypot(ny);
        if nlen < EPS {
            return Err("offset degenerado".into());
        }
        out.push(Xy {
            x: pts[i].x + nx / nlen * dist_off,
            y: pts[i].y + ny / nlen * dist_off,
        });
    }
    Ok(out)
}

fn offset_closed(pts: &[Xy], dist_off: f64) -> Result<Vec<Xy>, String> {
    if pts.len() < 3 {
        return Err("polígono precisa de pelo menos 3 vértices".into());
    }
    let mut ring = pts.to_vec();
    ring.push(pts[0]);
    let opened = offset_open(&ring, dist_off)?;
    // média das duas imagens do vértice de fechamento
    let mut out = opened[..pts.len()].to_vec();
    if opened.len() > pts.len() {
        out[0] = Xy {
            x: (opened[0].x + opened[pts.len()].x) * 0.5,
            y: (opened[0].y + opened[pts.len()].y) * 0.5,
        };
    }
    // recalcula cada vértice com vizinhos fechados
    let mut clean = Vec::with_capacity(pts.len());
    for i in 0..pts.len() {
        let prev = pts[(i + pts.len() - 1) % pts.len()];
        let cur = pts[i];
        let next = pts[(i + 1) % pts.len()];
        let d1 = norm(sub(cur, prev))?;
        let d2 = norm(sub(next, cur))?;
        let nx = -d1.y + -d2.y;
        let ny = d1.x + d2.x;
        let nlen = nx.hypot(ny);
        if nlen < EPS {
            return Err("offset de polígono degenerado".into());
        }
        clean.push(Xy {
            x: cur.x + nx / nlen * dist_off,
            y: cur.y + ny / nlen * dist_off,
        });
    }
    let _ = out;
    Ok(clean)
}

pub fn offset_circle(radius: f64, dist_off: f64) -> Result<f64, String> {
    require_finite(radius, "raio")?;
    require_finite(dist_off, "distância")?;
    if radius <= 0.0 {
        return Err("raio do círculo precisa ser positivo".into());
    }
    let next = radius + dist_off;
    if !next.is_finite() || next <= EPS {
        return Err("raio de offset inválido".into());
    }
    Ok(next)
}

fn line_intersection_infinite(a1: Xy, a2: Xy, b1: Xy, b2: Xy) -> Result<Xy, String> {
    segment_intersection(Seg { a: a1, b: a2 }, Seg { a: b1, b: b2 }, true, true)
        .map(|(p, _, _)| p)
        .ok_or_else(|| "as retas não se cruzam".into())
}

fn nearer_end(seg: Seg, toward: Xy) -> (Xy, Xy) {
    if dist(seg.a, toward) <= dist(seg.b, toward) {
        (seg.b, seg.a)
    } else {
        (seg.a, seg.b)
    }
}

/// Concordância. `radius == 0` devolve o canto vivo (ponto de interseção).
pub fn fillet_lines(s1: Seg, s2: Seg, radius: f64) -> Result<Value, String> {
    require_finite(radius, "raio")?;
    if radius < 0.0 {
        return Err("raio de concordância não pode ser negativo".into());
    }
    let hit = line_intersection_infinite(s1.a, s1.b, s2.a, s2.b)?;
    let (far1, near1) = nearer_end(s1, hit);
    let (far2, near2) = nearer_end(s2, hit);
    let _ = (near1, near2);
    if radius <= EPS {
        return Ok(json!({
            "kind": "corner",
            "point": json_pt(hit),
            "line1": { "a": json_pt(far1), "b": json_pt(hit) },
            "line2": { "a": json_pt(far2), "b": json_pt(hit) },
        }));
    }
    let d1 = norm(sub(far1, hit))?;
    let d2 = norm(sub(far2, hit))?;
    let ang = dot(d1, d2).clamp(-1.0, 1.0).acos();
    if !ang.is_finite() || ang < 1e-4 || (std::f64::consts::PI - ang).abs() < 1e-4 {
        return Err("concordância degenerada: retas quase paralelas".into());
    }
    let tan_half = (ang * 0.5).tan();
    if tan_half.abs() < EPS {
        return Err("concordância degenerada".into());
    }
    let trim = radius / tan_half;
    let len1 = dist(far1, hit);
    let len2 = dist(far2, hit);
    if trim >= len1 - EPS || trim >= len2 - EPS {
        return Err("raio grande demais para os segmentos".into());
    }
    let t1 = add(hit, mul(d1, trim));
    let t2 = add(hit, mul(d2, trim));
    let bis = norm(add(d1, d2))?;
    let center_dist = radius / (ang * 0.5).sin();
    let center = add(hit, mul(bis, center_dist));
    if !center.x.is_finite() || !center.y.is_finite() {
        return Err("centro da concordância inválido".into());
    }
    let a0 = (t1.y - center.y).atan2(t1.x - center.x);
    let a1 = (t2.y - center.y).atan2(t2.x - center.x);
    let mut sweep = a1 - a0;
    while sweep <= -std::f64::consts::PI {
        sweep += std::f64::consts::TAU;
    }
    while sweep > std::f64::consts::PI {
        sweep -= std::f64::consts::TAU;
    }
    let steps = 12;
    let mut arc = Vec::new();
    for i in 0..=steps {
        let a = a0 + sweep * (i as f64) / (steps as f64);
        arc.push(Xy {
            x: center.x + radius * a.cos(),
            y: center.y + radius * a.sin(),
        });
    }
    Ok(json!({
        "kind": "fillet",
        "radius": radius,
        "center": json_pt(center),
        "line1": { "a": json_pt(far1), "b": json_pt(t1) },
        "line2": { "a": json_pt(far2), "b": json_pt(t2) },
        "arc": json_pts(&arc),
        "startAngle": a0,
        "endAngle": a0 + sweep,
    }))
}

pub fn chamfer_lines(s1: Seg, s2: Seg, d1: f64, d2: f64) -> Result<Value, String> {
    require_finite(d1, "d1")?;
    require_finite(d2, "d2")?;
    if d1 < 0.0 || d2 < 0.0 {
        return Err("distâncias de chanfro não podem ser negativas".into());
    }
    let hit = line_intersection_infinite(s1.a, s1.b, s2.a, s2.b)?;
    let (far1, _) = nearer_end(s1, hit);
    let (far2, _) = nearer_end(s2, hit);
    let dir1 = norm(sub(far1, hit))?;
    let dir2 = norm(sub(far2, hit))?;
    if d1 >= dist(far1, hit) - EPS || d2 >= dist(far2, hit) - EPS {
        return Err("chanfro maior que o segmento".into());
    }
    let p1 = add(hit, mul(dir1, d1));
    let p2 = add(hit, mul(dir2, d2));
    Ok(json!({
        "kind": "chamfer",
        "line1": { "a": json_pt(far1), "b": json_pt(p1) },
        "line2": { "a": json_pt(far2), "b": json_pt(p2) },
        "chamfer": { "a": json_pt(p1), "b": json_pt(p2) },
    }))
}

pub fn transform_points(pts: &[Xy], kind: &str, origin: Xy, angle_deg: f64, factor: f64, dx: f64, dy: f64, axis_a: Xy, axis_b: Xy) -> Result<Vec<Xy>, String> {
    require_xy(origin)?;
    let mut out = Vec::with_capacity(pts.len());
    match kind {
        "move" | "copy" => {
            require_finite(dx, "ΔX")?;
            require_finite(dy, "ΔY")?;
            for p in pts {
                require_xy(*p)?;
                out.push(Xy { x: p.x + dx, y: p.y + dy });
            }
        }
        "rotate" => {
            require_finite(angle_deg, "ângulo")?;
            let a = angle_deg.to_radians();
            let (s, c) = (a.sin(), a.cos());
            for p in pts {
                require_xy(*p)?;
                let v = sub(*p, origin);
                out.push(Xy {
                    x: origin.x + v.x * c - v.y * s,
                    y: origin.y + v.x * s + v.y * c,
                });
            }
        }
        "scale" => {
            require_finite(factor, "fator")?;
            if factor.abs() < EPS {
                return Err("fator de escala nulo".into());
            }
            for p in pts {
                require_xy(*p)?;
                out.push(Xy {
                    x: origin.x + (p.x - origin.x) * factor,
                    y: origin.y + (p.y - origin.y) * factor,
                });
            }
        }
        "mirror" => {
            require_xy(axis_a)?;
            require_xy(axis_b)?;
            let dir = norm(sub(axis_b, axis_a))?;
            for p in pts {
                require_xy(*p)?;
                let v = sub(*p, axis_a);
                let proj = mul(dir, dot(v, dir));
                let mirrored = add(axis_a, sub(mul(proj, 2.0), v));
                out.push(mirrored);
            }
        }
        _ => return Err("transformação desconhecida".into()),
    }
    for p in &out {
        if !p.x.is_finite() || !p.y.is_finite() {
            return Err("transformação gerou coordenada inválida".into());
        }
    }
    Ok(out)
}

fn point_in_ring(p: Xy, ring: &[Xy]) -> bool {
    let mut inside = false;
    let mut j = ring.len() - 1;
    for i in 0..ring.len() {
        let yi = ring[i].y;
        let yj = ring[j].y;
        if (yi > p.y) != (yj > p.y) {
            let x = (ring[j].x - ring[i].x) * (p.y - yi) / (yj - yi) + ring[i].x;
            if p.x < x {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

fn ring_area(ring: &[Xy]) -> f64 {
    let mut sum = 0.0;
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        sum += ring[i].x * ring[j].y - ring[j].x * ring[i].y;
    }
    (sum * 0.5).abs()
}

fn clip_line_to_ring(origin: Xy, dir: Xy, ring: &[Xy]) -> Vec<Seg> {
    let mut hits = Vec::new();
    let far = add(origin, mul(dir, 1.0));
    let line = Seg { a: origin, b: far };
    for i in 0..ring.len() {
        let edge = Seg {
            a: ring[i],
            b: ring[(i + 1) % ring.len()],
        };
        if let Some((p, t, u)) = segment_intersection(line, edge, true, false) {
            if (0.0..=1.0).contains(&u) {
                hits.push((t, p));
            }
        }
    }
    hits.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut cleaned: Vec<(f64, Xy)> = Vec::new();
    for hit in hits {
        if cleaned.last().map(|prev| (hit.0 - prev.0).abs() > 1e-7).unwrap_or(true) {
            cleaned.push(hit);
        }
    }
    let mut segs = Vec::new();
    let mut i = 0;
    while i + 1 < cleaned.len() {
        let mid_t = (cleaned[i].0 + cleaned[i + 1].0) * 0.5;
        let mid = add(origin, mul(dir, mid_t));
        if point_in_ring(mid, ring) {
            segs.push(Seg {
                a: cleaned[i].1,
                b: cleaned[i + 1].1,
            });
        }
        i += 1;
    }
    segs
}

pub fn hatch_ring(ring: &[Xy], pattern: &str, scale: f64, angle_deg: f64) -> Result<Value, String> {
    if ring.len() < 3 {
        return Err("hachura exige polígono fechado".into());
    }
    require_finite(scale, "escala")?;
    require_finite(angle_deg, "ângulo")?;
    if scale <= EPS {
        return Err("escala da hachura precisa ser positiva".into());
    }
    for p in ring {
        require_xy(*p)?;
    }
    let area = ring_area(ring);
    if area < 1e-8 {
        return Err("polígono da hachura é degenerado".into());
    }
    if pattern == "SOLID" {
        return Ok(json!({
            "pattern": pattern,
            "solid": true,
            "segments": [],
            "dots": [],
            "area": area,
        }));
    }
    let spacing = scale.max(0.05);
    let mut min_x = ring[0].x;
    let mut max_x = ring[0].x;
    let mut min_y = ring[0].y;
    let mut max_y = ring[0].y;
    for p in ring {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
        min_y = min_y.min(p.y);
        max_y = max_y.max(p.y);
    }
    let cx = (min_x + max_x) * 0.5;
    let cy = (min_y + max_y) * 0.5;
    let span = ((max_x - min_x).hypot(max_y - min_y)).max(spacing) + spacing * 2.0;
    let mut angles = vec![angle_deg];
    if pattern == "ANSI37" {
        angles.push(angle_deg + 90.0);
    }
    let mut segments = Vec::new();
    let mut dots = Vec::new();
    if pattern == "CONCRETE" || pattern == "DOTS" {
        let step = spacing;
        let mut y = min_y;
        let mut row = 0;
        while y <= max_y + EPS {
            let mut x = min_x + if row % 2 == 0 { 0.0 } else { step * 0.5 };
            while x <= max_x + EPS {
                let p = Xy { x, y };
                if point_in_ring(p, ring) {
                    dots.push(p);
                }
                x += step;
            }
            y += step;
            row += 1;
        }
    } else {
        let base = if pattern == "SOIL" { angle_deg + 45.0 } else { angle_deg };
        let use_angles = if pattern == "ANSI37" {
            vec![base, base + 90.0]
        } else {
            vec![base]
        };
        for ang in use_angles {
            let rad = ang.to_radians();
            let dir = Xy { x: rad.cos(), y: rad.sin() };
            let normal = Xy { x: -dir.y, y: dir.x };
            let mut offset = -span;
            while offset <= span {
                let origin = Xy {
                    x: cx + normal.x * offset,
                    y: cy + normal.y * offset,
                };
                for seg in clip_line_to_ring(origin, dir, ring) {
                    segments.push(seg);
                }
                offset += spacing;
            }
        }
    }
    if segments.len() > 8000 || dots.len() > 8000 {
        return Err("hachura densa demais; aumente a escala".into());
    }
    Ok(json!({
        "pattern": pattern,
        "solid": false,
        "area": area,
        "segments": segments.iter().map(|s| json!({
            "a": json_pt(s.a),
            "b": json_pt(s.b),
        })).collect::<Vec<_>>(),
        "dots": dots.iter().copied().map(json_pt).collect::<Vec<_>>(),
    }))
}

pub fn viewport_scale_ok(scale: f64) -> Result<f64, String> {
    require_finite(scale, "escala")?;
    if scale <= 0.0 {
        return Err("escala da viewport precisa ser positiva".into());
    }
    Ok(scale)
}

#[derive(Deserialize)]
struct PtIn {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
struct SegIn {
    a: PtIn,
    b: PtIn,
}

fn xy_in(p: &PtIn) -> Result<Xy, String> {
    pt(p.x, p.y)
}

fn seg_in(s: &SegIn) -> Result<Seg, String> {
    Ok(Seg {
        a: xy_in(&s.a)?,
        b: xy_in(&s.b)?,
    })
}

fn pts_in(raw: &[PtIn]) -> Result<Vec<Xy>, String> {
    raw.iter().map(xy_in).collect()
}

fn fail(msg: &str) -> String {
    json!({ "ok": false, "error": msg, "nan": 0 }).to_string()
}

fn ok(mut value: Value) -> String {
    if let Some(obj) = value.as_object_mut() {
        obj.insert("ok".into(), json!(true));
        obj.insert("nan".into(), json!(0));
    }
    value.to_string()
}

pub fn api_cad(body: &str) -> String {
    let value: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(&format!("JSON de edição inválido: {e}")),
    };
    let op = value.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let result = match op {
        "intersect" => {
            let s1: SegIn = match serde_json::from_value(value["s1"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let s2: SegIn = match serde_json::from_value(value["s2"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            match (seg_in(&s1), seg_in(&s2)) {
                (Ok(a), Ok(b)) => match segment_intersection(a, b, false, false) {
                    Some((p, t, u)) => Ok(json!({ "hit": true, "point": json_pt(p), "t": t, "u": u })),
                    None => Ok(json!({ "hit": false })),
                },
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "trim" => {
            let target: SegIn = match serde_json::from_value(value["target"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let cutters: Vec<SegIn> = match serde_json::from_value(value["cutters"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let pick: PtIn = match serde_json::from_value(value["pick"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            match (seg_in(&target), xy_in(&pick)) {
                (Ok(seg), Ok(pk)) => {
                    let mut cuts = Vec::new();
                    for c in &cutters {
                        match seg_in(c) {
                            Ok(s) => cuts.push(s),
                            Err(e) => return fail(&e),
                        }
                    }
                    trim_segment(seg, &cuts, pk).map(|kept| {
                        json!({
                            "segments": kept.iter().map(|s| json!({ "a": json_pt(s.a), "b": json_pt(s.b) })).collect::<Vec<_>>()
                        })
                    })
                }
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "extend" => {
            let target: SegIn = match serde_json::from_value(value["target"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let bounds: Vec<SegIn> = match serde_json::from_value(value["bounds"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let pick: PtIn = match serde_json::from_value(value["pick"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            match (seg_in(&target), xy_in(&pick)) {
                (Ok(seg), Ok(pk)) => {
                    let mut bs = Vec::new();
                    for c in &bounds {
                        match seg_in(c) {
                            Ok(s) => bs.push(s),
                            Err(e) => return fail(&e),
                        }
                    }
                    extend_segment(seg, &bs, pk).map(|s| json!({ "a": json_pt(s.a), "b": json_pt(s.b) }))
                }
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "offset" => {
            let dist_off = value.get("dist").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            let kind = value.get("kind").and_then(|v| v.as_str()).unwrap_or("polyline");
            if kind == "circle" {
                let radius = value.get("radius").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
                offset_circle(radius, dist_off).map(|r| json!({ "radius": r }))
            } else {
                let pts: Vec<PtIn> = match serde_json::from_value(value["pts"].clone()) {
                    Ok(v) => v,
                    Err(e) => return fail(&e.to_string()),
                };
                match pts_in(&pts) {
                    Ok(points) => {
                        let closed = kind == "polygon" || value.get("closed").and_then(|v| v.as_bool()).unwrap_or(false);
                        let out = if closed {
                            offset_closed(&points, dist_off)
                        } else {
                            offset_open(&points, dist_off)
                        };
                        out.map(|p| json!({ "pts": json_pts(&p) }))
                    }
                    Err(e) => Err(e),
                }
            }
        }
        "fillet" => {
            let s1: SegIn = match serde_json::from_value(value["s1"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let s2: SegIn = match serde_json::from_value(value["s2"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let radius = value.get("radius").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            match (seg_in(&s1), seg_in(&s2)) {
                (Ok(a), Ok(b)) => fillet_lines(a, b, radius),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "chamfer" => {
            let s1: SegIn = match serde_json::from_value(value["s1"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let s2: SegIn = match serde_json::from_value(value["s2"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let d1 = value.get("d1").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            let d2 = value.get("d2").and_then(|v| v.as_f64()).unwrap_or(d1);
            match (seg_in(&s1), seg_in(&s2)) {
                (Ok(a), Ok(b)) => chamfer_lines(a, b, d1, d2),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "transform" => {
            let pts: Vec<PtIn> = match serde_json::from_value(value["pts"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let kind = value.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            let origin = value.get("origin").cloned().unwrap_or(json!({"x":0,"y":0}));
            let origin: PtIn = match serde_json::from_value(origin) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            let axis_a: PtIn = serde_json::from_value(value.get("axisA").cloned().unwrap_or(json!({"x":0,"y":0}))).unwrap_or(PtIn { x: 0.0, y: 0.0 });
            let axis_b: PtIn = serde_json::from_value(value.get("axisB").cloned().unwrap_or(json!({"x":1,"y":0}))).unwrap_or(PtIn { x: 1.0, y: 0.0 });
            match (pts_in(&pts), xy_in(&origin), xy_in(&axis_a), xy_in(&axis_b)) {
                (Ok(points), Ok(o), Ok(aa), Ok(ab)) => transform_points(
                    &points,
                    kind,
                    o,
                    value.get("angle").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    value.get("factor").and_then(|v| v.as_f64()).unwrap_or(1.0),
                    value.get("dx").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    value.get("dy").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    aa,
                    ab,
                )
                .map(|p| json!({ "pts": json_pts(&p) })),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "hatch" => {
            let pts: Vec<PtIn> = match serde_json::from_value(value["ring"].clone()) {
                Ok(v) => v,
                Err(e) => return fail(&e.to_string()),
            };
            match pts_in(&pts) {
                Ok(ring) => hatch_ring(
                    &ring,
                    value.get("pattern").and_then(|v| v.as_str()).unwrap_or("ANSI31"),
                    value.get("scale").and_then(|v| v.as_f64()).unwrap_or(1.0),
                    value.get("angle").and_then(|v| v.as_f64()).unwrap_or(45.0),
                ),
                Err(e) => Err(e),
            }
        }
        "viewportScale" => {
            let scale = value.get("scale").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            viewport_scale_ok(scale).map(|s| json!({ "scale": s }))
        }
        _ => Err("operação CAD desconhecida".into()),
    };
    match result {
        Ok(v) => ok(v),
        Err(e) => fail(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(x: f64, y: f64) -> Xy {
        Xy { x, y }
    }
    fn s(ax: f64, ay: f64, bx: f64, by: f64) -> Seg {
        Seg { a: p(ax, ay), b: p(bx, by) }
    }

    #[test]
    fn intersection_cross() {
        let hit = segment_intersection(s(0.0, 0.0, 10.0, 0.0), s(5.0, -2.0, 5.0, 2.0), false, false).unwrap();
        assert!((hit.0.x - 5.0).abs() < 1e-9);
        assert!((hit.0.y - 0.0).abs() < 1e-9);
    }

    #[test]
    fn trim_middle() {
        let kept = trim_segment(
            s(0.0, 0.0, 10.0, 0.0),
            &[s(3.0, -1.0, 3.0, 1.0), s(7.0, -1.0, 7.0, 1.0)],
            p(5.0, 0.0),
        )
        .unwrap();
        assert_eq!(kept.len(), 2);
        assert!((kept[0].b.x - 3.0).abs() < 1e-6);
        assert!((kept[1].a.x - 7.0).abs() < 1e-6);
    }

    #[test]
    fn extend_to_bound() {
        let out = extend_segment(s(0.0, 0.0, 4.0, 0.0), &[s(8.0, -2.0, 8.0, 2.0)], p(4.0, 0.0)).unwrap();
        assert!((out.b.x - 8.0).abs() < 1e-6);
    }

    #[test]
    fn offset_line_and_circle() {
        let pts = offset_open(&[p(0.0, 0.0), p(10.0, 0.0)], 2.0).unwrap();
        assert!((pts[0].y - 2.0).abs() < 1e-6);
        assert!((offset_circle(5.0, 1.5).unwrap() - 6.5).abs() < 1e-9);
        assert!(offset_circle(1.0, -2.0).is_err());
    }

    #[test]
    fn fillet_zero_and_radius() {
        let corner = fillet_lines(s(0.0, 0.0, 10.0, 0.0), s(10.0, 0.0, 10.0, 8.0), 0.0).unwrap();
        assert_eq!(corner["kind"], "corner");
        let arc = fillet_lines(s(0.0, 0.0, 10.0, 0.0), s(10.0, 0.0, 10.0, 8.0), 2.0).unwrap();
        assert_eq!(arc["kind"], "fillet");
        assert!(arc["arc"].as_array().unwrap().len() > 4);
    }

    #[test]
    fn chamfer_distances() {
        let out = chamfer_lines(s(0.0, 0.0, 10.0, 0.0), s(10.0, 0.0, 10.0, 8.0), 2.0, 3.0).unwrap();
        let a = &out["chamfer"]["a"];
        let b = &out["chamfer"]["b"];
        assert!((a["x"].as_f64().unwrap() - 8.0).abs() < 1e-6);
        assert!((b["y"].as_f64().unwrap() - 3.0).abs() < 1e-6);
    }

    #[test]
    fn hatch_closed_polygon() {
        let ring = [p(0.0, 0.0), p(10.0, 0.0), p(10.0, 6.0), p(0.0, 6.0)];
        let out = hatch_ring(&ring, "ANSI31", 1.0, 45.0).unwrap();
        assert!(out["segments"].as_array().unwrap().len() > 2);
        assert!(hatch_ring(&[p(0.0, 0.0), p(1.0, 0.0)], "ANSI31", 1.0, 45.0).is_err());
    }

    #[test]
    fn rotate_and_mirror() {
        let moved = transform_points(&[p(1.0, 0.0)], "rotate", p(0.0, 0.0), 90.0, 1.0, 0.0, 0.0, p(0.0, 0.0), p(1.0, 0.0)).unwrap();
        assert!(moved[0].x.abs() < 1e-9);
        assert!((moved[0].y - 1.0).abs() < 1e-9);
        let mirrored = transform_points(&[p(2.0, 3.0)], "mirror", p(0.0, 0.0), 0.0, 1.0, 0.0, 0.0, p(0.0, 0.0), p(0.0, 1.0)).unwrap();
        assert!((mirrored[0].x + 2.0).abs() < 1e-9);
    }

    #[test]
    fn api_trim_json() {
        let raw = api_cad(r#"{
            "op":"trim",
            "target":{"a":{"x":0,"y":0},"b":{"x":10,"y":0}},
            "cutters":[{"a":{"x":4,"y":-1},"b":{"x":4,"y":1}}],
            "pick":{"x":7,"y":0}
        }"#);
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["segments"].as_array().unwrap().len(), 1);
    }
}
