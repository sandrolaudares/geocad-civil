//! Redes de drenagem e esgoto: Manning, recobrimento e quantitativos de vala.

use crate::geom::{require_finite, Xyz};
use crate::tin::{build_tin, interpolate, Tin};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const G: f64 = 9.81;
const RHO: f64 = 1000.0;

#[derive(Clone, Debug)]
pub struct Hydro {
    pub q_full: f64,
    pub v_full: f64,
    pub y_ratio: f64,
    pub velocity: f64,
    pub tau: f64,
    pub radius: f64,
}

fn finite(v: f64, name: &str) -> Result<f64, String> {
    require_finite(v, name)
}

pub fn manning_full(diameter_m: f64, n: f64, slope: f64) -> Result<(f64, f64), String> {
    finite(diameter_m, "diâmetro")?;
    finite(n, "Manning")?;
    finite(slope, "declividade")?;
    if diameter_m <= 0.0 || n <= 0.0 {
        return Err("diâmetro e rugosidade devem ser positivos".into());
    }
    if slope <= 0.0 {
        return Err("declividade deve ser positiva no sentido do escoamento".into());
    }
    let area = std::f64::consts::PI * diameter_m * diameter_m / 4.0;
    let radius = diameter_m / 4.0;
    let velocity = (1.0 / n) * radius.powf(2.0 / 3.0) * slope.sqrt();
    Ok((velocity * area * 1000.0, velocity))
}

fn partial_geometry(diameter: f64, ratio: f64) -> (f64, f64) {
    let h = ratio.clamp(1e-4, 0.999);
    let theta = 2.0 * (1.0 - 2.0 * h).clamp(-1.0, 1.0).acos();
    let area = (diameter * diameter / 8.0) * (theta - theta.sin());
    let perimeter = (diameter / 2.0) * theta;
    let radius = if perimeter > 0.0 { area / perimeter } else { 0.0 };
    (area, radius)
}

pub fn manning_partial(diameter_m: f64, n: f64, slope: f64, q_lps: f64) -> Result<Hydro, String> {
    let (q_full, v_full) = manning_full(diameter_m, n, slope)?;
    finite(q_lps, "vazão")?;
    if q_lps < 0.0 {
        return Err("vazão negativa".into());
    }
    if q_lps >= q_full {
        let radius = diameter_m / 4.0;
        let tau = RHO * G * radius * slope;
        return Ok(Hydro {
            q_full,
            v_full,
            y_ratio: 1.0,
            velocity: v_full,
            tau,
            radius,
        });
    }
    let mut lo = 0.001;
    let mut hi = 0.999;
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        let (area, radius) = partial_geometry(diameter_m, mid);
        let q = (1.0 / n) * area * radius.powf(2.0 / 3.0) * slope.sqrt() * 1000.0;
        if q < q_lps {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let y_ratio = 0.5 * (lo + hi);
    let (area, radius) = partial_geometry(diameter_m, y_ratio);
    let velocity = if area > 0.0 { (q_lps / 1000.0) / area } else { 0.0 };
    let tau = RHO * G * radius * slope;
    Ok(Hydro { q_full, v_full, y_ratio, velocity, tau, radius })
}

pub fn trench_volume(length: f64, diameter_m: f64, depth: f64) -> Result<(f64, f64, f64), String> {
    finite(length, "comprimento")?;
    finite(diameter_m, "diâmetro")?;
    finite(depth, "profundidade")?;
    if length <= 0.0 || diameter_m <= 0.0 || depth <= 0.0 {
        return Err("vala com dimensão inválida".into());
    }
    let width = diameter_m + 0.60;
    let bedding_h = 0.10;
    let excavation = length * width * (depth + bedding_h);
    let bedding = length * width * bedding_h;
    let pipe_vol = length * std::f64::consts::PI * diameter_m * diameter_m / 4.0;
    let backfill = (excavation - bedding - pipe_vol).max(0.0);
    Ok((excavation, bedding, backfill))
}

fn roughness(material: &str) -> Result<f64, String> {
    match material {
        "PVC" => Ok(0.010),
        "Concreto" => Ok(0.013),
        "PEAD" => Ok(0.011),
        _ => Err(format!("material não reconhecido: {material}")),
    }
}

#[derive(Deserialize, Clone)]
struct StructIn {
    id: String,
    kind: String,
    x: f64,
    y: f64,
    #[serde(default)]
    rim: Option<f64>,
    invert: f64,
    #[serde(default = "diam")]
    diameter: f64,
}

#[derive(Deserialize, Clone)]
struct PipeIn {
    id: String,
    from: String,
    to: String,
    dn: f64,
    material: String,
    #[serde(default)]
    flow: f64,
    #[serde(default = "system_default")]
    system: String,
}

#[derive(Deserialize)]
struct NetIn {
    points: Vec<Pt>,
    structures: Vec<StructIn>,
    pipes: Vec<PipeIn>,
}

#[derive(Deserialize)]
struct Pt {
    x: f64,
    y: f64,
    z: f64,
}

fn diam() -> f64 { 1.0 }
fn system_default() -> String { "drenagem".into() }

fn rim_of(tin: &Tin, s: &StructIn) -> Result<f64, String> {
    if let Some(z) = s.rim {
        return finite(z, "cota da tampa");
    }
    interpolate(tin, s.x, s.y)?.ok_or_else(|| format!("estrutura {} fora da TIN", s.id))
}

fn assert_acyclic(pipes: &[PipeIn]) -> Result<(), String> {
    let mut outgoing: HashMap<&str, Vec<&str>> = HashMap::new();
    for p in pipes {
        outgoing.entry(p.from.as_str()).or_default().push(p.to.as_str());
    }
    let mut visiting = HashSet::new();
    let mut done = HashSet::new();
    fn walk<'a>(
        node: &'a str,
        outgoing: &HashMap<&'a str, Vec<&'a str>>,
        visiting: &mut HashSet<&'a str>,
        done: &mut HashSet<&'a str>,
    ) -> Result<(), String> {
        if done.contains(node) {
            return Ok(());
        }
        if !visiting.insert(node) {
            return Err("rede com ciclo: o escoamento precisa ser acíclico".into());
        }
        if let Some(next) = outgoing.get(node) {
            for n in next {
                walk(n, outgoing, visiting, done)?;
            }
        }
        visiting.remove(node);
        done.insert(node);
        Ok(())
    }
    for p in pipes {
        walk(p.from.as_str(), &outgoing, &mut visiting, &mut done)?;
    }
    Ok(())
}

pub fn api_pipes(body: &str) -> String {
    match pipe_inner(body) {
        Ok(v) => v.to_string(),
        Err(e) => json!({"ok": false, "error": e, "nan": 0}).to_string(),
    }
}

fn pipe_inner(body: &str) -> Result<Value, String> {
    let input: NetIn = serde_json::from_str(body).map_err(|e| format!("JSON da rede inválido: {e}"))?;
    if input.structures.len() < 2 || input.pipes.is_empty() {
        return Err("a rede precisa de estruturas e tubulações".into());
    }
    let pts: Vec<Xyz> = input.points.iter().map(|p| Xyz { x: p.x, y: p.y, z: p.z }).collect();
    let tin = build_tin(&pts)?;
    assert_acyclic(&input.pipes)?;
    let mut structs = Vec::new();
    let mut by_id: HashMap<String, usize> = HashMap::new();
    for s in &input.structures {
        finite(s.x, "X")?;
        finite(s.y, "Y")?;
        finite(s.invert, "cota de fundo")?;
        finite(s.diameter, "diâmetro da estrutura")?;
        if !matches!(s.kind.as_str(), "PV" | "BL" | "CL") {
            return Err(format!("estrutura {} com tipo inválido", s.id));
        }
        let rim = rim_of(&tin, s)?;
        let depth = rim - s.invert;
        if depth <= 0.0 {
            return Err(format!("estrutura {} com profundidade não positiva", s.id));
        }
        by_id.insert(s.id.clone(), structs.len());
        structs.push(json!({
            "id": s.id,
            "kind": s.kind,
            "x": s.x,
            "y": s.y,
            "rim": rim,
            "invert": s.invert,
            "depth": depth,
            "diameter": s.diameter,
        }));
    }
    let mut pipes_out = Vec::new();
    let mut excavation = 0.0;
    let mut bedding = 0.0;
    let mut backfill = 0.0;
    let mut length_groups: HashMap<String, f64> = HashMap::new();
    let mut checks_ok = true;
    for p in &input.pipes {
        let ia = *by_id.get(&p.from).ok_or_else(|| format!("estrutura {} ausente", p.from))?;
        let ib = *by_id.get(&p.to).ok_or_else(|| format!("estrutura {} ausente", p.to))?;
        let a = &input.structures[ia];
        let b = &input.structures[ib];
        if p.dn < 150.0 - 1e-6 || p.dn > 1500.0 + 1e-6 {
            return Err("DN deve estar entre 150 mm e 1500 mm".into());
        }
        let n = roughness(&p.material)?;
        let length = (b.x - a.x).hypot(b.y - a.y);
        if length < 0.5 {
            return Err(format!("tubo {} com comprimento insuficiente", p.id));
        }
        let slope = (a.invert - b.invert) / length;
        let diameter = p.dn / 1000.0;
        let rim_a = structs[ia]["rim"].as_f64().unwrap();
        let rim_b = structs[ib]["rim"].as_f64().unwrap();
        let cover_a = rim_a - (a.invert + diameter);
        let cover_b = rim_b - (b.invert + diameter);
        let cover_min = cover_a.min(cover_b);
        let cover_max = cover_a.max(cover_b);
        let hydro = manning_partial(diameter, n, slope, p.flow.max(0.0))?;
        let sewer = p.system == "esgoto";
        let y_limit = if sewer { 0.75 } else { 0.85 };
        let cover_ok = cover_min + 1e-9 >= 0.90;
        let vel_ok = hydro.velocity + 1e-9 >= 0.60 && hydro.velocity <= 5.0 + 1e-9;
        let tau_ok = !sewer || hydro.tau + 1e-9 >= 1.0;
        let y_ok = hydro.y_ratio <= y_limit + 1e-9;
        let ok = cover_ok && vel_ok && tau_ok && y_ok && slope > 0.0;
        if !ok {
            checks_ok = false;
        }
        let depth = 0.5 * ((rim_a - a.invert) + (rim_b - b.invert));
        let (exc, bed, back) = trench_volume(length, diameter, depth)?;
        excavation += exc;
        bedding += bed;
        backfill += back;
        *length_groups.entry(format!("{} DN {:.0}", p.material, p.dn)).or_insert(0.0) += length;
        pipes_out.push(json!({
            "id": p.id,
            "from": p.from,
            "to": p.to,
            "dn": p.dn,
            "material": p.material,
            "n": n,
            "system": p.system,
            "length": length,
            "slope": slope,
            "slopePercent": slope * 100.0,
            "coverMin": cover_min,
            "coverMax": cover_max,
            "flow": p.flow,
            "qFull": hydro.q_full,
            "vFull": hydro.v_full,
            "yRatio": hydro.y_ratio,
            "velocity": hydro.velocity,
            "tau": hydro.tau,
            "coverOk": cover_ok,
            "velocityOk": vel_ok,
            "tauOk": tau_ok,
            "depthOk": y_ok,
            "ok": ok,
        }));
    }
    let mut depth_classes = json!({"ate1_5": 0, "de1_5a3": 0, "de3a5": 0, "acima5": 0});
    for s in &structs {
        let d = s["depth"].as_f64().unwrap();
        let key = if d < 1.5 { "ate1_5" } else if d < 3.0 { "de1_5a3" } else if d < 5.0 { "de3a5" } else { "acima5" };
        let n = depth_classes[key].as_i64().unwrap() + 1;
        depth_classes[key] = json!(n);
    }
    let profile = profile_along(&tin, &input, &structs)?;
    let groups: Vec<Value> = length_groups.iter().map(|(k, v)| json!({"group": k, "length": v})).collect();
    Ok(json!({
        "ok": true,
        "nan": 0,
        "checksOk": checks_ok,
        "structures": structs,
        "pipes": pipes_out,
        "profile": profile,
        "quantities": {
            "lengths": groups,
            "depthClasses": depth_classes,
            "excavation": excavation,
            "bedding": bedding,
            "backfill": backfill,
            "structureCount": structs.len(),
            "pipeLength": pipes_out.iter().map(|p| p["length"].as_f64().unwrap_or(0.0)).sum::<f64>(),
        }
    }))
}

fn profile_along(tin: &Tin, input: &NetIn, structs: &[Value]) -> Result<Vec<Value>, String> {
    // Longest downstream chain, then sample the ground every 5 m.
    let mut next: HashMap<&str, &str> = HashMap::new();
    let mut incoming: HashSet<&str> = HashSet::new();
    for p in &input.pipes {
        next.insert(p.from.as_str(), p.to.as_str());
        incoming.insert(p.to.as_str());
    }
    let start = input.structures.iter().find(|s| !incoming.contains(s.id.as_str())).map(|s| s.id.as_str()).unwrap_or(input.structures[0].id.as_str());
    let mut chain = vec![start];
    let mut guard = 0;
    while let Some(n) = next.get(chain.last().unwrap()) {
        chain.push(*n);
        guard += 1;
        if guard > 200 {
            return Err("cadeia da rede excessiva".into());
        }
    }
    let index: HashMap<&str, usize> = input.structures.iter().enumerate().map(|(i, s)| (s.id.as_str(), i)).collect();
    let mut samples = Vec::new();
    let mut station = 0.0;
    for w in chain.windows(2) {
        let a = &input.structures[index[w[0]]];
        let b = &input.structures[index[w[1]]];
        let length = (b.x - a.x).hypot(b.y - a.y);
        let steps = (length / 5.0).ceil().max(1.0) as usize;
        for k in 0..steps {
            let t = k as f64 / steps as f64;
            let x = a.x + (b.x - a.x) * t;
            let y = a.y + (b.y - a.y) * t;
            let ground = interpolate(tin, x, y)?.unwrap_or(structs[index[w[0]]]["rim"].as_f64().unwrap());
            let invert = a.invert + (b.invert - a.invert) * t;
            samples.push(json!({
                "station": station + length * t,
                "ground": ground,
                "invert": invert,
                "structure": if k == 0 { a.id.clone() } else { String::new() },
            }));
        }
        station += length;
    }
    if let Some(last) = chain.last() {
        let s = &input.structures[index[last]];
        let ground = interpolate(tin, s.x, s.y)?.unwrap_or(s.invert);
        samples.push(json!({"station": station, "ground": ground, "invert": s.invert, "structure": s.id}));
    }
    Ok(samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manning_full_capacity_is_positive() {
        let (q, v) = manning_full(0.40, 0.013, 0.005).unwrap();
        assert!(q > 50.0 && q < 250.0, "Q {q}");
        assert!(v > 0.6 && v < 3.0, "V {v}");
    }

    #[test]
    fn partial_flow_depth_and_tractive_force() {
        let hydro = manning_partial(0.20, 0.010, 0.008, 8.0).unwrap();
        assert!(hydro.y_ratio > 0.2 && hydro.y_ratio < 0.9, "y/D {}", hydro.y_ratio);
        assert!(hydro.velocity > 0.4);
        assert!(hydro.tau > 1.0, "tau {}", hydro.tau);
        let full = manning_partial(0.20, 0.010, 0.008, hydro.q_full + 5.0).unwrap();
        assert!((full.y_ratio - 1.0).abs() < 1e-9);
    }

    #[test]
    fn trench_quantities_are_consistent() {
        let (exc, bed, back) = trench_volume(20.0, 0.40, 1.50).unwrap();
        assert!((bed - 20.0 * 1.0 * 0.10).abs() < 1e-9);
        assert!(exc > bed);
        assert!((back - (exc - bed - 20.0 * std::f64::consts::PI * 0.04)).abs() < 1e-6);
    }

    #[test]
    fn network_rejects_cycle_and_reports_checks() {
        let mut points = Vec::new();
        for i in 0..8 {
            for j in 0..6 {
                points.push(json!({"x": i as f64 * 10.0, "y": j as f64 * 10.0, "z": 100.0}));
            }
        }
        let cycle = json!({
            "points": points,
            "structures": [
                {"id": "PV1", "kind": "PV", "x": 10.0, "y": 10.0, "invert": 98.2, "diameter": 1.0},
                {"id": "PV2", "kind": "PV", "x": 30.0, "y": 10.0, "invert": 98.0, "diameter": 1.0}
            ],
            "pipes": [
                {"id": "T1", "from": "PV1", "to": "PV2", "dn": 400.0, "material": "Concreto", "flow": 40.0, "system": "drenagem"},
                {"id": "T2", "from": "PV2", "to": "PV1", "dn": 400.0, "material": "Concreto", "flow": 40.0, "system": "drenagem"}
            ]
        });
        let raw = api_pipes(&cycle.to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], false);

        let ok = json!({
            "points": points,
            "structures": [
                {"id": "PV1", "kind": "PV", "x": 10.0, "y": 10.0, "invert": 98.2, "diameter": 1.0},
                {"id": "PV2", "kind": "BL", "x": 40.0, "y": 10.0, "invert": 97.9, "diameter": 1.0},
                {"id": "PV3", "kind": "PV", "x": 60.0, "y": 10.0, "invert": 97.6, "diameter": 1.2}
            ],
            "pipes": [
                {"id": "T1", "from": "PV1", "to": "PV2", "dn": 400.0, "material": "Concreto", "flow": 35.0, "system": "drenagem"},
                {"id": "T2", "from": "PV2", "to": "PV3", "dn": 150.0, "material": "PVC", "flow": 6.0, "system": "esgoto"}
            ]
        });
        let raw = api_pipes(&ok.to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{}", v["error"]);
        assert_eq!(v["pipes"].as_array().unwrap().len(), 2);
        assert!(v["quantities"]["excavation"].as_f64().unwrap() > 0.0);
        assert!(v["profile"].as_array().unwrap().len() > 3);
        assert!(v["pipes"][0]["qFull"].as_f64().unwrap() > 0.0);
    }
}
