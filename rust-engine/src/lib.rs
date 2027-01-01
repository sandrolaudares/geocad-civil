//! Núcleo GeoCAD Civil.
//!
//! Este crate é o ponto de partida no dialeto Rust do Rattle
//! (`#![dialect(Rust)]` no código nativo equivalente). Os contratos
//! formais — índices, ausência de NaN, área não negativa e conservação
//! de corte/aterro — estão em `rattle-core/` e são checados aqui em
//! tempo de execução antes de qualquer número chegar ao desenho.
//!
//! Compilação para o navegador: `wasm-pack build --target web`.

mod channel;
mod contour;
mod earthwork;
mod edit;
mod geom;
mod grading;
mod hydro;
mod ifc;
mod pipes;
mod profile;
mod road;
mod tin;
mod topo;

use channel::api_channel;
use contour::generate_contours;
use edit::api_cad;
use earthwork::cut_fill;
use geom::{azimuth_deg, distance, memorial, Xy, Xyz};
use ifc::{api_bim_georef, api_ifc_export, api_ifc_mesh, api_ifc_mesh_batch, api_ifc_open, api_ifc_sample, api_twin_threshold};
use profile::{grade_at, sample_alignment};
use grading::api_grading;
use hydro::{api_hydro, read_cloud};
use pipes::api_pipes;
use road::api_road;
use serde::Deserialize;
use serde_json::json;
use std::cell::RefCell;
use tin::{build_tin, count_valid, elevation_range, interpolate, Tin};

thread_local! {
    static SURFACE: RefCell<Option<Tin>> = const { RefCell::new(None) };
}

#[derive(Deserialize)]
struct InPoint {
    x: f64,
    y: f64,
    #[serde(default)]
    z: f64,
}

fn parse_points(text: &str) -> Result<Vec<Xyz>, String> {
    let raw: Vec<InPoint> =
        serde_json::from_str(text).map_err(|e| format!("JSON de pontos inválido: {e}"))?;
    Ok(raw
        .into_iter()
        .map(|p| Xyz {
            x: p.x,
            y: p.y,
            z: p.z,
        })
        .collect())
}

fn parse_xy(text: &str) -> Result<Vec<Xy>, String> {
    let raw: Vec<InPoint> =
        serde_json::from_str(text).map_err(|e| format!("JSON inválido: {e}"))?;
    Ok(raw
        .into_iter()
        .map(|p| Xy { x: p.x, y: p.y })
        .collect())
}

fn fail(msg: &str) -> String {
    json!({ "ok": false, "error": msg, "nan": 0 }).to_string()
}

fn nan_count_f64(values: &[f64]) -> usize {
    values.iter().filter(|v| !v.is_finite()).count()
}

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn engine_health() -> String {
    health()
}

pub fn health() -> String {
    json!({
        "ok": true,
        "engine": "geocad-engine",
        "lang": "rust",
        "dialect": "Rust",
        "target": if cfg!(target_arch = "wasm32") { "wasm32" } else { "native" },
        "nanPolicy": "reject"
    })
    .to_string()
}

pub fn api_triangulate(points_json: &str) -> String {
    let points = match parse_points(points_json) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let tin = match build_tin(&points) {
        Ok(t) => t,
        Err(e) => return fail(&e),
    };
    SURFACE.with(|slot| *slot.borrow_mut() = Some(tin.clone()));
    let valid = match count_valid(&tin) {
        Ok(n) => n,
        Err(e) => return fail(&e),
    };
    let (min_z, max_z) = match elevation_range(&tin) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let mut flat = Vec::new();
    for p in &tin.points {
        flat.extend([p.x, p.y, p.z]);
    }
    if nan_count_f64(&flat) != 0 {
        return fail("NaN na malha");
    }
    json!({
        "ok": true,
        "nan": 0,
        "validTriangles": valid,
        "trianglesTotal": tin.triangles.len(),
        "minZ": min_z,
        "maxZ": max_z,
        "points": tin.points.iter().map(|p| json!({"x": p.x, "y": p.y, "z": p.z})).collect::<Vec<_>>(),
        "triangles": tin.triangles,
    })
    .to_string()
}

pub fn api_contours(points_json: &str, interval: f64) -> String {
    let points = match parse_points(points_json) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let tin = match build_tin(&points) {
        Ok(t) => t,
        Err(e) => return fail(&e),
    };
    let lines = match generate_contours(&tin, interval) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let mut elevs = Vec::new();
    for line in &lines {
        elevs.push(line.elevation);
        for p in &line.points {
            elevs.push(p.x);
            elevs.push(p.y);
        }
    }
    if nan_count_f64(&elevs) != 0 {
        return fail("NaN nas curvas");
    }
    json!({
        "ok": true,
        "nan": 0,
        "interval": interval,
        "lines": lines.iter().map(|l| json!({
            "elevation": l.elevation,
            "master": l.master,
            "points": l.points.iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>()
        })).collect::<Vec<_>>()
    })
    .to_string()
}

pub fn api_profile(points_json: &str, axis_json: &str, step: f64) -> String {
    let points = match parse_points(points_json) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let axis = match parse_xy(axis_json) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let tin = match build_tin(&points) {
        Ok(t) => t,
        Err(e) => return fail(&e),
    };
    let chain = match sample_alignment(&tin, &axis, step) {
        Ok(c) => c,
        Err(e) => return fail(&e),
    };
    json!({
        "ok": true,
        "nan": 0,
        "length": chain.length,
        "step": step,
        "samples": chain.samples.iter().map(|s| json!({
            "station": s.station,
            "x": s.x,
            "y": s.y,
            "terrainZ": s.terrain_z,
        })).collect::<Vec<_>>()
    })
    .to_string()
}

#[derive(Deserialize)]
struct EarthIn {
    points: Vec<InPoint>,
    polygon: Vec<InPoint>,
    #[serde(default)]
    z: Option<f64>,
    #[serde(default)]
    axis: Vec<InPoint>,
    #[serde(default)]
    grade: Vec<GradeIn>,
    #[serde(default = "default_cell")]
    cell: f64,
}

#[derive(Deserialize)]
struct GradeIn {
    station: f64,
    z: f64,
}

fn default_cell() -> f64 {
    5.0
}

pub fn api_earthwork(body: &str) -> String {
    let input: EarthIn = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(&format!("JSON de terraplenagem inválido: {e}")),
    };
    let points: Vec<Xyz> = input
        .points
        .iter()
        .map(|p| Xyz { x: p.x, y: p.y, z: p.z })
        .collect();
    let polygon: Vec<Xy> = input.polygon.iter().map(|p| Xy { x: p.x, y: p.y }).collect();
    let axis: Vec<Xy> = input.axis.iter().map(|p| Xy { x: p.x, y: p.y }).collect();
    let grade: Vec<(f64, f64)> = input.grade.iter().map(|g| (g.station, g.z)).collect();
    let tin = match build_tin(&points) {
        Ok(t) => t,
        Err(e) => return fail(&e),
    };
    let ew = match cut_fill(&tin, &polygon, input.z, &axis, &grade, input.cell) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let conserved = (ew.net_m3 - (ew.cut_m3 - ew.fill_m3)).abs() < 1e-4;
    if !conserved || ew.cut_m3 < 0.0 || ew.fill_m3 < 0.0 {
        return fail("contrato de volume violado");
    }
    json!({
        "ok": true,
        "nan": 0,
        "cut": ew.cut_m3,
        "fill": ew.fill_m3,
        "net": ew.net_m3,
        "conserved": true,
        "cellArea": ew.cell_area,
        "samples": ew.samples,
        "cells": ew.cells.iter().map(|c| json!({"x": c.x, "y": c.y, "delta": c.delta})).collect::<Vec<_>>()
    })
    .to_string()
}

pub fn api_memorial(points_json: &str) -> String {
    let pts = match parse_xy(points_json) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let m = match memorial(&pts) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    if m.area_m2 < 0.0 || m.perimeter_m < 0.0 {
        return fail("contrato de área violado");
    }
    json!({
        "ok": true,
        "nan": 0,
        "area": m.area_m2,
        "hectares": m.area_ha,
        "perimeter": m.perimeter_m,
        "clockwise": m.clockwise,
        "sides": m.sides.iter().map(|s| json!({
            "length": s.length,
            "azimuth": s.azimuth_deg
        })).collect::<Vec<_>>()
    })
    .to_string()
}

pub fn api_measure(ax: f64, ay: f64, bx: f64, by: f64) -> String {
    let d = match distance(Xy { x: ax, y: ay }, Xy { x: bx, y: by }) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let az = match azimuth_deg(Xy { x: ax, y: ay }, Xy { x: bx, y: by }) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    json!({ "ok": true, "nan": 0, "distance": d, "azimuth": az }).to_string()
}

pub fn api_query(points_json: &str, x: f64, y: f64) -> String {
    let cached = SURFACE.with(|slot| slot.borrow().clone());
    let tin = if let Some(tin) = cached {
        tin
    } else {
        let points = match parse_points(points_json) {
            Ok(p) => p,
            Err(e) => return fail(&e),
        };
        match build_tin(&points) {
            Ok(t) => t,
            Err(e) => return fail(&e),
        }
    };
    match interpolate(&tin, x, y) {
        Ok(Some(z)) => json!({ "ok": true, "hit": true, "z": z, "nan": 0 }).to_string(),
        Ok(None) => json!({ "ok": true, "hit": false, "z": 0.0, "nan": 0 }).to_string(),
        Err(e) => fail(&e),
    }
}

pub fn api_query_cached(x: f64, y: f64) -> String {
    let cached = SURFACE.with(|slot| slot.borrow().clone());
    let Some(tin) = cached else {
        return fail("malha ainda não gerada");
    };
    match interpolate(&tin, x, y) {
        Ok(Some(z)) => json!({ "ok": true, "hit": true, "z": z, "nan": 0 }).to_string(),
        Ok(None) => json!({ "ok": true, "hit": false, "z": 0.0, "nan": 0 }).to_string(),
        Err(e) => fail(&e),
    }
}

pub fn api_grade(grade_json: &str, station: f64) -> String {
    let rows: Vec<GradeIn> = match serde_json::from_str(grade_json) {
        Ok(v) => v,
        Err(e) => return fail(&e.to_string()),
    };
    let grade: Vec<(f64, f64)> = rows.iter().map(|g| (g.station, g.z)).collect();
    match grade_at(&grade, station) {
        Ok(z) => json!({ "ok": true, "z": z, "nan": 0 }).to_string(),
        Err(e) => fail(&e),
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn triangulate(points_json: &str) -> String {
    api_triangulate(points_json)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn contours(points_json: &str, interval: f64) -> String {
    api_contours(points_json, interval)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn profile(points_json: &str, axis_json: &str, step: f64) -> String {
    api_profile(points_json, axis_json, step)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn earthwork(body: &str) -> String {
    api_earthwork(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn memorial_polygon(points_json: &str) -> String {
    api_memorial(points_json)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn measure(ax: f64, ay: f64, bx: f64, by: f64) -> String {
    api_measure(ax, ay, bx, by)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn query_elevation(points_json: &str, x: f64, y: f64) -> String {
    api_query(points_json, x, y)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn query_cached(x: f64, y: f64) -> String {
    api_query_cached(x, y)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn design_grade(grade_json: &str, station: f64) -> String {
    api_grade(grade_json, station)
}

pub fn api_cad_edit(body: &str) -> String {
    api_cad(body)
}

pub fn api_road_design(body: &str) -> String {
    api_road(body)
}

pub fn api_grade_pad(body: &str) -> String {
    api_grading(body)
}

pub fn api_pipe_network(body: &str) -> String {
    api_pipes(body)
}

pub fn api_hydrology(body: &str) -> String {
    api_hydro(body)
}

pub fn api_open_channel(body: &str) -> String {
    api_channel(body)
}

pub fn api_read_cloud(bytes: &[u8]) -> String {
    match read_cloud(bytes) {
        Ok(v) => v.to_string(),
        Err(e) => json!({"ok": false, "error": e, "nan": 0}).to_string(),
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn grade_pad(body: &str) -> String {
    api_grading(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn pipe_network(body: &str) -> String {
    api_pipes(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn hydrology(body: &str) -> String {
    api_hydro(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn open_channel(body: &str) -> String {
    api_channel(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn read_point_cloud(bytes: &[u8]) -> String {
    api_read_cloud(bytes)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn road_design(body: &str) -> String {
    api_road(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn cad_edit(body: &str) -> String {
    api_cad(body)
}

pub fn api_sgl_area(points_json: &str) -> String {
    let raw: Vec<InPoint> = match serde_json::from_str(points_json) {
        Ok(v) => v,
        Err(e) => return fail(&format!("JSON SGL inválido: {e}")),
    };
    let coords: Vec<(f64, f64, f64)> = raw.iter().map(|p| (p.x, p.y, p.z)).collect();
    match topo::sgl_area(&coords) {
        Ok((area, peri)) => json!({ "ok": true, "nan": 0, "area": area, "perimeter": peri }).to_string(),
        Err(e) => fail(&e),
    }
}

pub fn api_sad69_to_sirgas(lat: f64, lon: f64, h: f64) -> String {
    match topo::sad69_to_sirgas(lat, lon, h) {
        Ok((lat, lon, h)) => json!({ "ok": true, "nan": 0, "lat": lat, "lon": lon, "h": h }).to_string(),
        Err(e) => fail(&e),
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn sgl_area(points_json: &str) -> String {
    api_sgl_area(points_json)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn sad69_to_sirgas(lat: f64, lon: f64, h: f64) -> String {
    api_sad69_to_sirgas(lat, lon, h)
}

pub fn api_open_ifc(bytes: &[u8]) -> String {
    api_ifc_open(bytes)
}

pub fn api_ifc_element_mesh(id: u32, lod: u32) -> String {
    api_ifc_mesh(id, lod)
}

pub fn api_ifc_meshes(ids_json: &str, lod: u32) -> String {
    api_ifc_mesh_batch(ids_json, lod)
}

pub fn api_georef_point(body: &str) -> String {
    api_bim_georef(body)
}

pub fn api_export_ifc(body: &str) -> String {
    api_ifc_export(body)
}

pub fn api_sensor_threshold(body: &str) -> String {
    api_twin_threshold(body)
}

pub fn api_sample_ifc() -> String {
    api_ifc_sample()
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn ifc_open(bytes: &[u8]) -> String {
    api_ifc_open(bytes)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn ifc_mesh(id: u32, lod: u32) -> String {
    api_ifc_mesh(id, lod)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn ifc_mesh_batch(ids_json: &str, lod: u32) -> String {
    api_ifc_mesh_batch(ids_json, lod)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn bim_georef(body: &str) -> String {
    api_bim_georef(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn ifc_export(body: &str) -> String {
    api_ifc_export(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn twin_threshold(body: &str) -> String {
    api_twin_threshold(body)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn ifc_sample() -> String {
    api_ifc_sample()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_square_memorial() {
        let raw = api_memorial(r#"[{"x":0,"y":0},{"x":10,"y":0},{"x":10,"y":10},{"y":10,"x":0}]"#);
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true);
        assert!((v["area"].as_f64().unwrap() - 100.0).abs() < 1e-6);
        assert_eq!(v["nan"], 0);
    }
}
