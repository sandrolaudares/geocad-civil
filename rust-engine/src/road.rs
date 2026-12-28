//! Alinhamento horizontal com clotoides, greide parabólico, corredor e volumes.
//!
//! A clotoide usa a série de Fresnel em coordenadas locais. O corredor
//! fecha o talude no terreno (offset) e as seções alimentam o diagrama
//! de Bruckner.

use crate::geom::{require_finite, Xy, Xyz};
use crate::tin::{build_tin, interpolate, Tin};
use serde::Deserialize;
use serde_json::{json, Value};

const EPS: f64 = 1.0e-9;

#[derive(Clone, Copy, Debug)]
pub struct Pi {
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    pub ls_in: f64,
    pub ls_out: f64,
}

#[derive(Clone, Debug)]
pub struct AlignPoint {
    pub station: f64,
    pub x: f64,
    pub y: f64,
    pub heading: f64,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct CurveRow {
    pub pi: usize,
    pub kind: String,
    pub radius: f64,
    pub delta_deg: f64,
    pub tangent: f64,
    pub length: f64,
    pub external: f64,
    pub ls_in: f64,
    pub ls_out: f64,
    pub theta_in_deg: f64,
    pub theta_out_deg: f64,
    pub shift_in: f64,
    pub shift_out: f64,
    pub throw_in: f64,
    pub throw_out: f64,
    pub pc: f64,
    pub pt: f64,
}

#[derive(Clone, Debug)]
pub struct Alignment {
    pub length: f64,
    pub points: Vec<AlignPoint>,
    pub stations: Vec<AlignPoint>,
    pub curves: Vec<CurveRow>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Piv {
    pub station: f64,
    pub z: f64,
    #[serde(default)]
    pub lv: f64,
}

#[derive(Clone, Debug)]
pub struct VerticalCurve {
    pub piv_station: f64,
    pub piv_z: f64,
    pub lv: f64,
    pub i1: f64,
    pub i2: f64,
    pub a_percent: f64,
    pub k: f64,
    pub pcv: f64,
    pub ptv: f64,
    pub extremum_station: Option<f64>,
    pub extremum_z: Option<f64>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Assembly {
    #[serde(default = "lane")]
    pub lane_left: f64,
    #[serde(default = "lane")]
    pub lane_right: f64,
    #[serde(default = "crown")]
    pub crown: f64,
    #[serde(default = "shoulder")]
    pub shoulder: f64,
    #[serde(default = "shoulder_slope")]
    pub shoulder_slope: f64,
    #[serde(default = "one")]
    pub cut_slope: f64,
    #[serde(default = "fill_slope")]
    pub fill_slope: f64,
    #[serde(default = "pavement")]
    pub pavement: f64,
    #[serde(default = "emax")]
    pub emax: f64,
    #[serde(default = "speed")]
    pub design_speed: f64,
    #[serde(default = "swell")]
    pub swell: f64,
    #[serde(default = "ditch_width")]
    pub ditch_width: f64,
    #[serde(default = "ditch_depth")]
    pub ditch_depth: f64,
}

fn lane() -> f64 { 3.5 }
fn crown() -> f64 { -0.02 }
fn shoulder() -> f64 { 1.5 }
fn shoulder_slope() -> f64 { -0.04 }
fn one() -> f64 { 1.0 }
fn fill_slope() -> f64 { 1.5 }
fn pavement() -> f64 { 0.4 }
fn emax() -> f64 { 0.08 }
fn speed() -> f64 { 60.0 }
fn swell() -> f64 { 1.25 }
fn ditch_width() -> f64 { 0.4 }
fn ditch_depth() -> f64 { 0.15 }

impl Default for Assembly {
    fn default() -> Self {
        Self {
            lane_left: 3.5,
            lane_right: 3.5,
            crown: -0.02,
            shoulder: 1.5,
            shoulder_slope: -0.04,
            cut_slope: 1.0,
            fill_slope: 1.5,
            pavement: 0.4,
            emax: 0.08,
            design_speed: 60.0,
            swell: 1.25,
            ditch_width: 0.4,
            ditch_depth: 0.15,
        }
    }
}

fn finite(v: f64, name: &str) -> Result<f64, String> {
    require_finite(v, name)
}

fn heading_of(a: Xy, b: Xy) -> Result<f64, String> {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    if dx.hypot(dy) < EPS {
        return Err("PI coincidente".into());
    }
    Ok(dy.atan2(dx))
}

fn wrap_delta(delta: f64) -> f64 {
    let mut d = delta;
    while d > std::f64::consts::PI {
        d -= 2.0 * std::f64::consts::PI;
    }
    while d < -std::f64::consts::PI {
        d += 2.0 * std::f64::consts::PI;
    }
    d
}

fn dir(heading: f64) -> Xy {
    Xy { x: heading.cos(), y: heading.sin() }
}

fn left_normal(heading: f64) -> Xy {
    Xy { x: -heading.sin(), y: heading.cos() }
}

/// Coordenadas locais da clotoide e ângulo da tangente.
/// `sign` = +1 para curva à esquerda.
pub fn clothoid_local(s: f64, ls: f64, radius: f64, sign: f64) -> Result<(f64, f64, f64), String> {
    finite(s, "s")?;
    finite(ls, "Ls")?;
    finite(radius, "R")?;
    if ls <= EPS || s <= 0.0 {
        return Ok((s.max(0.0), 0.0, 0.0));
    }
    if radius <= EPS {
        return Err("raio da clotoide inválido".into());
    }
    let theta = sign * (s * s) / (2.0 * radius * ls);
    let th = theta.abs();
    let t2 = th * th;
    let t4 = t2 * t2;
    let t6 = t4 * t2;
    let t8 = t4 * t4;
    let t10 = t8 * t2;
    let x = s * (1.0 - t2 / 10.0 + t4 / 216.0 - t6 / 9360.0 + t8 / 685_440.0 - t10 / 76_204_800.0);
    let y_abs = s * (th / 3.0 - th * t2 / 42.0 + th * t4 / 1320.0 - th * t6 / 75_600.0 + th * t8 / 6_894_720.0);
    if !x.is_finite() || !y_abs.is_finite() || !theta.is_finite() {
        return Err("série de Fresnel não finita".into());
    }
    Ok((x, y_abs * sign, theta))
}

fn spiral_params(ls: f64, radius: f64) -> Result<(f64, f64, f64), String> {
    if ls <= EPS {
        return Ok((0.0, 0.0, 0.0));
    }
    let (x, y, theta) = clothoid_local(ls, ls, radius, 1.0)?;
    let p = y.abs() - radius * (1.0 - theta.abs().cos());
    let k = x - radius * theta.abs().sin();
    if p < -1e-6 {
        return Err("deslocamento da clotoide inválido".into());
    }
    Ok((theta.abs(), p.max(0.0), k))
}

fn advance_spiral(origin: Xy, heading: f64, s: f64, ls: f64, radius: f64, sign: f64) -> Result<(Xy, f64), String> {
    let (x, y, dtheta) = clothoid_local(s, ls, radius, sign)?;
    let d = dir(heading);
    let n = left_normal(heading);
    Ok((
        Xy {
            x: origin.x + d.x * x + n.x * y,
            y: origin.y + d.y * x + n.y * y,
        },
        heading + dtheta,
    ))
}

fn advance_arc(origin: Xy, heading: f64, length: f64, radius: f64, sign: f64) -> Result<(Xy, f64), String> {
    if length <= EPS {
        return Ok((origin, heading));
    }
    let sweep = sign * length / radius;
    let n = left_normal(heading);
    let cx = origin.x + n.x * radius * sign;
    let cy = origin.y + n.y * radius * sign;
    let a0 = (origin.y - cy).atan2(origin.x - cx);
    let a1 = a0 + sweep;
    Ok((
        Xy {
            x: cx + radius * a1.cos(),
            y: cy + radius * a1.sin(),
        },
        heading + sweep,
    ))
}

#[derive(Clone)]
struct CurveBuild {
    start: Xy,
    end: Xy,
    points: Vec<(Xy, f64)>,
    row: CurveRow,
    consumed_in: f64,
    consumed_out: f64,
}

fn trace_curve(ts: Xy, heading_in: f64, delta: f64, radius: f64, ls_in: f64, ls_out: f64) -> Result<(Xy, f64, Vec<(Xy, f64)>), String> {
    let sign = if delta >= 0.0 { 1.0 } else { -1.0 };
    let mut pts = vec![(ts, heading_in)];
    let (sc, h_sc) = if ls_in > EPS {
        let steps = ((ls_in / 2.0).ceil() as usize).max(4);
        let mut last = (ts, heading_in);
        for i in 1..=steps {
            let s = ls_in * (i as f64) / (steps as f64);
            last = advance_spiral(ts, heading_in, s, ls_in, radius, sign)?;
            pts.push(last);
        }
        last
    } else {
        (ts, heading_in)
    };
    let arc_angle = delta.abs() - if ls_in > EPS { ls_in / (2.0 * radius) } else { 0.0 } - if ls_out > EPS { ls_out / (2.0 * radius) } else { 0.0 };
    if arc_angle < -1e-8 {
        return Err("espirais se sobrepõem: 2·θs deve ser menor que Δ".into());
    }
    let arc_len = arc_angle.max(0.0) * radius;
    let (cs, h_cs) = if arc_len > EPS {
        let steps = ((arc_len / 2.0).ceil() as usize).max(4);
        let mut last = (sc, h_sc);
        for i in 1..=steps {
            let s = arc_len * (i as f64) / (steps as f64);
            last = advance_arc(sc, h_sc, s, radius, sign)?;
            pts.push(last);
        }
        last
    } else {
        (sc, h_sc)
    };
    let (st, h_st) = if ls_out > EPS {
        let steps = ((ls_out / 2.0).ceil() as usize).max(4);
        let mut last = (cs, h_cs);
        for i in 1..=steps {
            let s = ls_out * (i as f64) / (steps as f64);
            // exit spiral unwinds: integrate backward from ST is harder; step curvature decreasing
            let remain = ls_out - s;
            let (x, y, _) = clothoid_local(ls_out, ls_out, radius, sign)?;
            let (xb, yb, _) = clothoid_local(remain, ls_out, radius, sign)?;
            let local_x = x - xb;
            let local_y = y - yb;
            let heading_here = h_cs + sign * (ls_out / (2.0 * radius) - remain * remain / (2.0 * radius * ls_out));
            let back_heading = h_cs;
            let d = dir(back_heading);
            let n = left_normal(back_heading);
            // local frame of the exit spiral starts at CS with heading h_cs, curvature decreasing.
            // Approximate by placing the full spiral end and subtracting the remaining clothoid in the end frame.
            let _ = (local_x, local_y, heading_here, d, n);
            last = exit_spiral_point(cs, h_cs, s, ls_out, radius, sign)?;
            pts.push(last);
        }
        last
    } else {
        (cs, h_cs)
    };
    Ok((st, h_st, pts))
}

fn exit_spiral_point(cs: Xy, heading_cs: f64, s: f64, ls: f64, radius: f64, sign: f64) -> Result<(Xy, f64), String> {
    // Integrate curvature linearly from 1/R at CS to 0 at ST.
    let steps = 24;
    let mut p = cs;
    let mut h = heading_cs;
    let ds = s / (steps as f64);
    for i in 0..steps {
        let sm = (i as f64 + 0.5) * ds;
        let kappa = sign * (1.0 - sm / ls) / radius;
        let h_mid = h + kappa * ds * 0.5;
        p = Xy {
            x: p.x + h_mid.cos() * ds,
            y: p.y + h_mid.sin() * ds,
        };
        h += kappa * ds;
    }
    Ok((p, h))
}

fn inward_normal(heading: f64, sign: f64) -> Xy {
    let n = left_normal(heading);
    Xy { x: n.x * sign, y: n.y * sign }
}

fn intersect_lines(p1: Xy, d1: Xy, p2: Xy, d2: Xy) -> Result<Xy, String> {
    let det = d1.x * d2.y - d1.y * d2.x;
    if det.abs() < 1e-12 {
        return Err("tangentes paralelas na curva".into());
    }
    let dx = p2.x - p1.x;
    let dy = p2.y - p1.y;
    let t = (dx * d2.y - dy * d2.x) / det;
    Ok(Xy { x: p1.x + d1.x * t, y: p1.y + d1.y * t })
}

fn rotate(v: Xy, angle: f64) -> Xy {
    let c = angle.cos();
    let s = angle.sin();
    Xy { x: v.x * c - v.y * s, y: v.x * s + v.y * c }
}

fn build_curve(prev: Xy, pi: Xy, next: Xy, spec: Pi, pi_index: usize, station_at_pi_guess: f64) -> Result<CurveBuild, String> {
    let h_in = heading_of(prev, pi)?;
    let h_out = heading_of(pi, next)?;
    let delta = wrap_delta(h_out - h_in);
    if spec.radius <= EPS || delta.abs() < 1e-6 {
        return Ok(CurveBuild {
            start: pi,
            end: pi,
            points: vec![(pi, h_in)],
            row: CurveRow {
                pi: pi_index,
                kind: "tangente".into(),
                radius: 0.0,
                delta_deg: delta.to_degrees(),
                tangent: 0.0,
                length: 0.0,
                external: 0.0,
                ls_in: 0.0,
                ls_out: 0.0,
                theta_in_deg: 0.0,
                theta_out_deg: 0.0,
                shift_in: 0.0,
                shift_out: 0.0,
                throw_in: 0.0,
                throw_out: 0.0,
                pc: station_at_pi_guess,
                pt: station_at_pi_guess,
            },
            consumed_in: 0.0,
            consumed_out: 0.0,
        });
    }
    if spec.radius < 1.0 {
        return Err("raio mínimo inválido".into());
    }
    let (theta_in, p_in, k_in) = spiral_params(spec.ls_in, spec.radius)?;
    let (theta_out, p_out, k_out) = spiral_params(spec.ls_out, spec.radius)?;
    if theta_in + theta_out >= delta.abs() - 1e-8 {
        return Err("espirais se sobrepõem: 2·θs deve ser menor que Δ".into());
    }
    let sign = if delta >= 0.0 { 1.0 } else { -1.0 };
    let n_in = inward_normal(h_in, sign);
    let n_out = inward_normal(h_out, sign);
    let center = intersect_lines(
        Xy { x: pi.x + n_in.x * (spec.radius + p_in), y: pi.y + n_in.y * (spec.radius + p_in) },
        dir(h_in),
        Xy { x: pi.x + n_out.x * (spec.radius + p_out), y: pi.y + n_out.y * (spec.radius + p_out) },
        dir(h_out),
    )?;
    let q_in = Xy {
        x: center.x - n_in.x * spec.radius,
        y: center.y - n_in.y * spec.radius,
    };
    let radius_in = Xy { x: q_in.x - center.x, y: q_in.y - center.y };
    let sc = Xy {
        x: center.x + rotate(radius_in, sign * theta_in).x,
        y: center.y + rotate(radius_in, sign * theta_in).y,
    };
    let (sx, sy, _) = clothoid_local(spec.ls_in.max(0.0), spec.ls_in.max(EPS), spec.radius, sign)?;
    let d_in = dir(h_in);
    let n_left = left_normal(h_in);
    let ts = if spec.ls_in > EPS {
        Xy {
            x: sc.x - d_in.x * sx - n_left.x * sy,
            y: sc.y - d_in.y * sx - n_left.y * sy,
        }
    } else {
        q_in
    };
    let best_d = (pi.x - ts.x) * h_in.cos() + (pi.y - ts.y) * h_in.sin();
    if best_d <= 0.5 {
        return Err(format!("tangente insuficiente para a curva do PI {pi_index}"));
    }
    let (st, h_st, points) = trace_curve(ts, h_in, delta, spec.radius, spec.ls_in, spec.ls_out)?;
    let along = (st.x - pi.x) * h_out.cos() + (st.y - pi.y) * h_out.sin();
    let lateral = ((st.x - pi.x) * h_out.sin() - (st.y - pi.y) * h_out.cos()).abs();
    if lateral > 0.15 || along < -0.15 || wrap_delta(h_st - h_out).abs() > 2e-3 {
        return Err(format!(
            "não foi possível fechar a curva do PI {pi_index} (afastamento {lateral:.3} m)"
        ));
    }
    let tangent = best_d;
    let curve_len = spec.ls_in + spec.ls_out + (delta.abs() - theta_in - theta_out) * spec.radius;
    let external = if spec.ls_in <= EPS && spec.ls_out <= EPS {
        spec.radius * (1.0 / (delta.abs() * 0.5).cos() - 1.0)
    } else {
        let mid = points[points.len() / 2].0;
        ((mid.x - pi.x).hypot(mid.y - pi.y)).abs()
    };
    let kind = if spec.ls_in > EPS || spec.ls_out > EPS {
        "clotoide"
    } else {
        "circular"
    };
    Ok(CurveBuild {
        start: ts,
        end: st,
        points,
        row: CurveRow {
            pi: pi_index,
            kind: kind.into(),
            radius: spec.radius,
            delta_deg: delta.to_degrees(),
            tangent,
            length: curve_len,
            external,
            ls_in: spec.ls_in,
            ls_out: spec.ls_out,
            theta_in_deg: theta_in.to_degrees(),
            theta_out_deg: theta_out.to_degrees(),
            shift_in: p_in,
            shift_out: p_out,
            throw_in: k_in,
            throw_out: k_out,
            pc: 0.0,
            pt: 0.0,
        },
        consumed_in: best_d,
        consumed_out: along.max(0.0),
    })
}

fn push_point(points: &mut Vec<AlignPoint>, station: &mut f64, prev: &mut Xy, p: Xy, heading: f64, label: &str) {
    let ds = (p.x - prev.x).hypot(p.y - prev.y);
    *station += ds;
    points.push(AlignPoint {
        station: *station,
        x: p.x,
        y: p.y,
        heading,
        label: label.into(),
    });
    *prev = p;
}

pub fn build_alignment(pis: &[Pi], step: f64) -> Result<Alignment, String> {
    finite(step, "passo")?;
    if step <= 0.0 {
        return Err("passo de estaqueamento deve ser positivo".into());
    }
    if pis.len() < 2 {
        return Err("o alinhamento precisa de pelo menos 2 PIs".into());
    }
    for pi in pis {
        finite(pi.x, "X")?;
        finite(pi.y, "Y")?;
        finite(pi.radius, "R")?;
        finite(pi.ls_in, "Ls")?;
        finite(pi.ls_out, "Ls")?;
        if pi.ls_in < 0.0 || pi.ls_out < 0.0 {
            return Err("comprimento de clotoide negativo".into());
        }
    }
    let xy: Vec<Xy> = pis.iter().map(|p| Xy { x: p.x, y: p.y }).collect();
    let mut curves_built: Vec<Option<CurveBuild>> = vec![None; pis.len()];
    for i in 1..pis.len() - 1 {
        curves_built[i] = Some(build_curve(xy[i - 1], xy[i], xy[i + 1], pis[i], i, 0.0)?);
    }
    let mut points: Vec<AlignPoint> = Vec::new();
    let mut station = 0.0;
    let mut prev = xy[0];
    let h0 = heading_of(xy[0], xy[1])?;
    points.push(AlignPoint { station: 0.0, x: prev.x, y: prev.y, heading: h0, label: "PI".into() });
    let mut curves = Vec::new();
    for i in 1..pis.len() - 1 {
        let curve = curves_built[i].as_ref().unwrap();
        if curve.row.radius <= EPS {
            push_point(&mut points, &mut station, &mut prev, xy[i], heading_of(xy[i], xy[i + 1])?, "PI");
            continue;
        }
        // tangent up to curve start
        let h_in = heading_of(xy[i - 1], xy[i])?;
        if (curve.start.x - prev.x).hypot(curve.start.y - prev.y) > 1e-6 {
            push_point(&mut points, &mut station, &mut prev, curve.start, h_in, if pis[i].ls_in > EPS { "TS" } else { "PC" });
        }
        let pc = station;
        let labels_spiral = pis[i].ls_in > EPS || pis[i].ls_out > EPS;
        let mut seen_sc = false;
        let mut seen_cs = false;
        let arc_start_heading_change = if pis[i].ls_in > EPS { pis[i].ls_in / (2.0 * pis[i].radius) } else { 0.0 };
        let h_start = curve.points[0].1;
        for (idx, (p, h)) in curve.points.iter().enumerate() {
            if idx == 0 {
                continue;
            }
            let turned = (h - h_start).abs();
            let label = if labels_spiral && !seen_sc && turned + 1e-6 >= arc_start_heading_change && pis[i].ls_in > EPS {
                seen_sc = true;
                "SC"
            } else if labels_spiral && seen_sc && !seen_cs && turned + 1e-6 >= (curve.row.delta_deg.abs().to_radians() - if pis[i].ls_out > EPS { pis[i].ls_out / (2.0 * pis[i].radius) } else { 0.0 }) {
                seen_cs = true;
                "CS"
            } else {
                ""
            };
            push_point(&mut points, &mut station, &mut prev, *p, *h, label);
        }
        if let Some(last) = points.last_mut() {
            last.label = if labels_spiral { "ST".into() } else { "PT".into() };
        }
        let mut row = curve.row.clone();
        row.pc = pc;
        row.pt = station;
        curves.push(row);
    }
    let last = *xy.last().unwrap();
    let h_end = heading_of(xy[xy.len() - 2], last)?;
    if (last.x - prev.x).hypot(last.y - prev.y) > 1e-6 {
        push_point(&mut points, &mut station, &mut prev, last, h_end, "PI");
    }
    if station <= EPS {
        return Err("alinhamento com comprimento nulo".into());
    }
    let stations = station_marks(&points, step)?;
    Ok(Alignment { length: station, points, stations, curves })
}

fn interpolate_align(points: &[AlignPoint], station: f64) -> AlignPoint {
    if station <= points[0].station {
        return points[0].clone();
    }
    for i in 0..points.len() - 1 {
        let a = &points[i];
        let b = &points[i + 1];
        if station <= b.station || i + 2 == points.len() {
            let span = (b.station - a.station).max(EPS);
            let t = ((station - a.station) / span).clamp(0.0, 1.0);
            let mut dh = b.heading - a.heading;
            dh = wrap_delta(dh);
            return AlignPoint {
                station,
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                heading: a.heading + dh * t,
                label: String::new(),
            };
        }
    }
    points.last().unwrap().clone()
}

fn station_marks(points: &[AlignPoint], step: f64) -> Result<Vec<AlignPoint>, String> {
    let length = points.last().unwrap().station;
    let mut marks = Vec::new();
    let mut s = 0.0;
    while s < length - 1e-6 {
        marks.push(interpolate_align(points, s));
        s += step;
        if marks.len() > 100_000 {
            return Err("estaqueamento excessivo".into());
        }
    }
    marks.push(interpolate_align(points, length));
    for p in points {
        if !p.label.is_empty() && p.label != "PI" {
            if !marks.iter().any(|m| (m.station - p.station).abs() < 0.02) {
                marks.push(p.clone());
            } else if let Some(m) = marks.iter_mut().find(|m| (m.station - p.station).abs() < 0.02) {
                m.label = p.label.clone();
            }
        }
    }
    marks.sort_by(|a, b| a.station.partial_cmp(&b.station).unwrap_or(std::cmp::Ordering::Equal));
    Ok(marks)
}

pub fn point_on_alignment(alignment: &Alignment, station: f64) -> AlignPoint {
    interpolate_align(&alignment.points, station)
}

pub fn vertical_curves(pivs: &[Piv]) -> Result<Vec<VerticalCurve>, String> {
    if pivs.len() < 2 {
        return Err("o greide precisa de pelo menos 2 PIVs".into());
    }
    for p in pivs {
        finite(p.station, "estaca")?;
        finite(p.z, "cota")?;
        finite(p.lv, "Lv")?;
        if p.lv < 0.0 {
            return Err("comprimento de curva vertical negativo".into());
        }
    }
    let mut curves = Vec::new();
    for i in 1..pivs.len() - 1 {
        let prev = pivs[i - 1];
        let piv = pivs[i];
        let next = pivs[i + 1];
        if piv.station <= prev.station || next.station <= piv.station {
            return Err("PIVs fora de ordem".into());
        }
        let i1 = (piv.z - prev.z) / (piv.station - prev.station);
        let i2 = (next.z - piv.z) / (next.station - piv.station);
        let a = i2 - i1;
        let lv = piv.lv;
        if lv > EPS {
            let pcv = piv.station - lv * 0.5;
            let ptv = piv.station + lv * 0.5;
            if pcv < prev.station - 1e-6 || ptv > next.station + 1e-6 {
                return Err("curva vertical ultrapassa o PIV vizinho".into());
            }
            let a_percent = a * 100.0;
            if a_percent.abs() < 1e-9 {
                return Err("parâmetro K indefinido: diferença algébrica nula".into());
            }
            let k = lv / a_percent.abs();
            if !k.is_finite() || k <= 0.0 {
                return Err("parâmetro K inválido".into());
            }
            let mut extremum_station = None;
            let mut extremum_z = None;
            if a.abs() > EPS {
                let x = -i1 * lv / a;
                if x > 0.0 && x < lv {
                    let z_pcv = piv.z - i1 * lv * 0.5;
                    let z = z_pcv + i1 * x + a * x * x / (2.0 * lv);
                    extremum_station = Some(pcv + x);
                    extremum_z = Some(z);
                }
            }
            curves.push(VerticalCurve {
                piv_station: piv.station,
                piv_z: piv.z,
                lv,
                i1,
                i2,
                a_percent,
                k,
                pcv,
                ptv,
                extremum_station,
                extremum_z,
            });
        }
    }
    for i in 1..curves.len() {
        if curves[i].pcv < curves[i - 1].ptv - 1e-6 {
            return Err("curvas verticais sobrepostas".into());
        }
    }
    Ok(curves)
}

pub fn grade_elevation(pivs: &[Piv], curves: &[VerticalCurve], station: f64) -> Result<f64, String> {
    finite(station, "estaca")?;
    for c in curves {
        if station >= c.pcv - 1e-9 && station <= c.ptv + 1e-9 {
            let x = station - c.pcv;
            let z_pcv = c.piv_z - c.i1 * c.lv * 0.5;
            let a = c.i2 - c.i1;
            let z = z_pcv + c.i1 * x + a * x * x / (2.0 * c.lv);
            return finite(z, "cota do greide");
        }
    }
    if station <= pivs[0].station {
        return Ok(pivs[0].z);
    }
    for i in 0..pivs.len() - 1 {
        if station <= pivs[i + 1].station {
            let t = (station - pivs[i].station) / (pivs[i + 1].station - pivs[i].station);
            return Ok(pivs[i].z + t * (pivs[i + 1].z - pivs[i].z));
        }
    }
    Ok(pivs.last().unwrap().z)
}

fn design_superelevation(radius: f64, assembly: &Assembly) -> f64 {
    if radius <= EPS {
        return assembly.crown.abs();
    }
    let e = (assembly.design_speed * assembly.design_speed) / (127.0 * radius);
    e.min(assembly.emax).max(assembly.crown.abs())
}

fn side_slopes(station: f64, alignment: &Alignment, assembly: &Assembly) -> (f64, f64, f64) {
    // returns (left slope dz/doffset, right slope, e applied)
    let crown = assembly.crown; // negative
    let mut left = -crown; // +0.02 when crown is -0.02, because offset left is negative
    let mut right = crown;
    let mut e_used: f64 = 0.0;
    for c in &alignment.curves {
        if c.radius <= EPS {
            continue;
        }
        let sign = if c.delta_deg >= 0.0 { 1.0 } else { -1.0 };
        let e = design_superelevation(c.radius, assembly);
        let run_in = c.ls_in.max(20.0);
        let run_out = c.ls_out.max(20.0);
        let full_start = c.pc + c.ls_in;
        let full_end = c.pt - c.ls_out;
        let t = if station < c.pc - run_in || station > c.pt + run_out {
            0.0
        } else if station < c.pc {
            (station - (c.pc - run_in)) / run_in
        } else if station <= full_start {
            if c.ls_in > EPS { (station - c.pc) / c.ls_in } else { 1.0 }
        } else if station <= full_end {
            1.0
        } else if station <= c.pt {
            if c.ls_out > EPS { (c.pt - station) / c.ls_out } else { 1.0 }
        } else {
            1.0 - (station - c.pt) / run_out
        };
        let t = t.clamp(0.0, 1.0);
        if t > 0.0 {
            // full plane: left turn raises the right side, slope = +e
            let target_right = sign * e;
            let target_left = sign * e;
            right = crown + (target_right - crown) * t;
            left = -crown + (target_left - (-crown)) * t;
            e_used = e * t;
        }
    }
    (left, right, e_used)
}

fn section_z(offset: f64, center_z: f64, left_slope: f64, right_slope: f64, assembly: &Assembly, left_edge: f64, right_edge: f64) -> f64 {
    if offset >= 0.0 {
        let lane = assembly.lane_right;
        if offset <= lane {
            center_z + right_slope * offset
        } else if offset <= lane + assembly.shoulder {
            let z_lane = center_z + right_slope * lane;
            z_lane + assembly.shoulder_slope * (offset - lane)
        } else {
            let z_sh = center_z + right_slope * lane + assembly.shoulder_slope * assembly.shoulder;
            let extra = offset - (lane + assembly.shoulder);
            // slope chosen by caller via edge comparison; placeholder replaced outside
            let _ = (left_edge, right_edge);
            z_sh - extra / assembly.fill_slope.max(0.2)
        }
    } else {
        let lane = assembly.lane_left;
        let dist = -offset;
        if dist <= lane {
            center_z + left_slope * offset
        } else if dist <= lane + assembly.shoulder {
            let z_lane = center_z + left_slope * (-lane);
            z_lane + assembly.shoulder_slope * (dist - lane)
        } else {
            let z_sh = center_z + left_slope * (-lane) + assembly.shoulder_slope * assembly.shoulder;
            let extra = dist - (lane + assembly.shoulder);
            z_sh - extra / assembly.fill_slope.max(0.2)
        }
    }
}

fn shoulder_edge_z(center_z: f64, side: f64, slope: f64, assembly: &Assembly) -> (f64, f64) {
    let lane = if side < 0.0 { assembly.lane_left } else { assembly.lane_right };
    let edge = side.signum() * (lane + assembly.shoulder);
    let z_lane = center_z + slope * side.signum() * lane;
    let z = z_lane + assembly.shoulder_slope * assembly.shoulder;
    (edge, z)
}

fn find_daylight(tin: &Tin, center: &AlignPoint, side: f64, edge_off: f64, edge_z: f64, assembly: &Assembly) -> Result<(f64, f64, f64), String> {
    let n = left_normal(center.heading);
    // left normal points left; right side uses negative
    let outward = if side < 0.0 { 1.0 } else { -1.0 };
    let nx = n.x * outward;
    let ny = n.y * outward;
    let terrain_edge = interpolate(tin, center.x + nx * (edge_off.abs()), center.y + ny * (edge_off.abs()))?.unwrap_or(edge_z);
    let cut = terrain_edge > edge_z;
    let hv = if cut { assembly.cut_slope.max(0.2) } else { assembly.fill_slope.max(0.2) };
    let mut prev_diff = terrain_edge - edge_z;
    let mut prev_extra = 0.0;
    let max_extra = 80.0;
    let mut extra = 0.5;
    while extra <= max_extra {
        let off = edge_off.abs() + extra;
        let x = center.x + nx * off;
        let y = center.y + ny * off;
        let terrain = interpolate(tin, x, y)?.unwrap_or(terrain_edge);
        let design = if cut { edge_z + extra / hv } else { edge_z - extra / hv };
        let diff = terrain - design;
        if prev_diff == 0.0 || prev_diff.signum() != diff.signum() || diff.abs() < 0.02 {
            let t = if (prev_diff - diff).abs() < 1e-9 { 0.0 } else { prev_diff / (prev_diff - diff) };
            let extra_hit = prev_extra + (extra - prev_extra) * t.clamp(0.0, 1.0);
            let off_hit = edge_off.abs() + extra_hit;
            let z = if cut { edge_z + extra_hit / hv } else { edge_z - extra_hit / hv };
            return Ok((side.signum() * off_hit, z, if cut { 1.0 } else { -1.0 }));
        }
        prev_diff = diff;
        prev_extra = extra;
        extra += 0.5;
    }
    let off = edge_off.abs() + max_extra;
    let z = if cut { edge_z + max_extra / hv } else { edge_z - max_extra / hv };
    Ok((side.signum() * off, z, 0.0))
}

#[derive(Clone, Debug)]
pub struct SectionPoint {
    pub offset: f64,
    pub z: f64,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug)]
pub struct CrossSection {
    pub station: f64,
    pub terrain_z: f64,
    pub design_z: f64,
    pub cut_area: f64,
    pub fill_area: f64,
    pub left_edge_offset: f64,
    pub left_edge_z: f64,
    pub right_edge_offset: f64,
    pub right_edge_z: f64,
    pub left_day_offset: f64,
    pub left_day_z: f64,
    pub right_day_offset: f64,
    pub right_day_z: f64,
    pub e: f64,
    pub points: Vec<SectionPoint>,
    pub ground: Vec<(f64, f64)>,
}

fn world_of(center: &AlignPoint, offset: f64) -> (f64, f64) {
    let n = left_normal(center.heading);
    // positive offset to the right
    (center.x - n.x * offset, center.y - n.y * offset)
}

pub fn build_section(tin: &Tin, alignment: &Alignment, pivs: &[Piv], curves: &[VerticalCurve], assembly: &Assembly, station: f64) -> Result<CrossSection, String> {
    let center = point_on_alignment(alignment, station);
    let design_z = grade_elevation(pivs, curves, station)?;
    let terrain_z = interpolate(tin, center.x, center.y)?.ok_or_else(|| "eixo fora da TIN".to_string())?;
    let (left_slope, right_slope, e) = side_slopes(station, alignment, assembly);
    let (left_edge, left_edge_z) = shoulder_edge_z(design_z, -1.0, left_slope, assembly);
    let (right_edge, right_edge_z) = shoulder_edge_z(design_z, 1.0, right_slope, assembly);
    let ditch = assembly.ditch_width.max(0.0);
    let left_lip = left_edge - ditch;
    let right_lip = right_edge + ditch;
    let left_lip_z = left_edge_z;
    let right_lip_z = right_edge_z;
    let (left_day, left_day_z, left_close) = find_daylight(tin, &center, -1.0, left_lip, left_lip_z, assembly)?;
    let (right_day, right_day_z, right_close) = find_daylight(tin, &center, 1.0, right_lip, right_lip_z, assembly)?;
    if left_close == 0.0 || right_close == 0.0 || !(left_day < left_lip && right_day > right_lip) {
        return Err("offset do talude não fecha a seção".into());
    }
    let mut offsets = vec![left_day, left_edge, -assembly.lane_left, 0.0, assembly.lane_right, right_edge, right_day];
    let mut o = left_day;
    while o < right_day {
        offsets.push(o);
        o += 0.5;
    }
    offsets.sort_by(|a, b| a.partial_cmp(b).unwrap());
    offsets.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
    let mut ground = Vec::new();
    let mut design_line = Vec::new();
    for off in &offsets {
        let (x, y) = world_of(&center, *off);
        let eg = interpolate(tin, x, y)?.unwrap_or(terrain_z);
        let fg = design_at_offset(*off, design_z, left_slope, right_slope, assembly, left_edge, left_edge_z, right_edge, right_edge_z, left_lip, left_lip_z, right_lip, right_lip_z, left_day, left_day_z, right_day, right_day_z);
        ground.push((*off, eg));
        design_line.push((*off, fg));
    }
    let mut cut = 0.0;
    let mut fill = 0.0;
    for i in 0..offsets.len() - 1 {
        let dx = offsets[i + 1] - offsets[i];
        let d0 = ground[i].1 - design_line[i].1;
        let d1 = ground[i + 1].1 - design_line[i + 1].1;
        // positive d => terrain above design => cut
        let c0 = d0.max(0.0);
        let c1 = d1.max(0.0);
        let f0 = (-d0).max(0.0);
        let f1 = (-d1).max(0.0);
        cut += 0.5 * (c0 + c1) * dx;
        fill += 0.5 * (f0 + f1) * dx;
    }
    if cut < -1e-8 || fill < -1e-8 {
        return Err("área de seção negativa".into());
    }
    let mut points = Vec::new();
    let mut marks = vec![(left_day, left_day_z)];
    if ditch > EPS {
        marks.push((left_lip, left_lip_z));
        marks.push((left_edge - ditch * 0.5, left_edge_z - assembly.ditch_depth.max(0.0)));
    }
    marks.extend([
        (left_edge, left_edge_z),
        (-assembly.lane_left, design_z + left_slope * (-assembly.lane_left)),
        (0.0, design_z),
        (assembly.lane_right, design_z + right_slope * assembly.lane_right),
        (right_edge, right_edge_z),
    ]);
    if ditch > EPS {
        marks.push((right_edge + ditch * 0.5, right_edge_z - assembly.ditch_depth.max(0.0)));
        marks.push((right_lip, right_lip_z));
    }
    marks.push((right_day, right_day_z));
    for (off, z) in marks {
        let (x, y) = world_of(&center, off);
        points.push(SectionPoint { offset: off, z, x, y });
    }
    Ok(CrossSection {
        station,
        terrain_z,
        design_z,
        cut_area: cut.max(0.0),
        fill_area: fill.max(0.0),
        left_edge_offset: left_edge,
        left_edge_z,
        right_edge_offset: right_edge,
        right_edge_z,
        left_day_offset: left_day,
        left_day_z,
        right_day_offset: right_day,
        right_day_z,
        e,
        points,
        ground,
    })
}

fn design_at_offset(
    off: f64,
    center_z: f64,
    left_slope: f64,
    right_slope: f64,
    assembly: &Assembly,
    left_edge: f64,
    left_edge_z: f64,
    right_edge: f64,
    right_edge_z: f64,
    left_lip: f64,
    left_lip_z: f64,
    right_lip: f64,
    right_lip_z: f64,
    left_day: f64,
    left_day_z: f64,
    right_day: f64,
    right_day_z: f64,
) -> f64 {
    let ditch = assembly.ditch_width.max(0.0);
    if off <= left_lip {
        let span = (left_lip - left_day).max(EPS);
        let t = ((off - left_day) / span).clamp(0.0, 1.0);
        left_day_z + (left_lip_z - left_day_z) * t
    } else if off < left_edge && ditch > EPS {
        let mid = left_edge - ditch * 0.5;
        let bottom = left_edge_z - assembly.ditch_depth.max(0.0);
        if off <= mid {
            let t = ((off - left_lip) / (mid - left_lip).max(EPS)).clamp(0.0, 1.0);
            left_lip_z + (bottom - left_lip_z) * t
        } else {
            let t = ((off - mid) / (left_edge - mid).max(EPS)).clamp(0.0, 1.0);
            bottom + (left_edge_z - bottom) * t
        }
    } else if off >= right_lip {
        let span = (right_day - right_lip).max(EPS);
        let t = ((off - right_lip) / span).clamp(0.0, 1.0);
        right_lip_z + (right_day_z - right_lip_z) * t
    } else if off > right_edge && ditch > EPS {
        let mid = right_edge + ditch * 0.5;
        let bottom = right_edge_z - assembly.ditch_depth.max(0.0);
        if off <= mid {
            let t = ((off - right_edge) / (mid - right_edge).max(EPS)).clamp(0.0, 1.0);
            right_edge_z + (bottom - right_edge_z) * t
        } else {
            let t = ((off - mid) / (right_lip - mid).max(EPS)).clamp(0.0, 1.0);
            bottom + (right_lip_z - bottom) * t
        }
    } else {
        section_z(off, center_z, left_slope, right_slope, assembly, left_edge, right_edge)
    }
}

pub struct VolumeRow {
    pub station: f64,
    pub cut_area: f64,
    pub fill_area: f64,
    pub cut_vol: f64,
    pub fill_vol: f64,
    pub cum_cut: f64,
    pub cum_fill: f64,
    pub mass: f64,
}

pub fn volumes(sections: &[CrossSection], swell: f64) -> Result<Vec<VolumeRow>, String> {
    finite(swell, "fator")?;
    if swell <= 0.0 {
        return Err("fator de empolamento deve ser positivo".into());
    }
    if sections.len() < 2 {
        return Err("são necessárias pelo menos 2 seções".into());
    }
    let mut rows = Vec::new();
    let mut cum_cut = 0.0;
    let mut cum_fill = 0.0;
    let mut mass = 0.0;
    rows.push(VolumeRow {
        station: sections[0].station,
        cut_area: sections[0].cut_area,
        fill_area: sections[0].fill_area,
        cut_vol: 0.0,
        fill_vol: 0.0,
        cum_cut: 0.0,
        cum_fill: 0.0,
        mass: 0.0,
    });
    for i in 1..sections.len() {
        let ds = sections[i].station - sections[i - 1].station;
        if ds <= 0.0 {
            return Err("seções fora de ordem".into());
        }
        let cut_vol = 0.5 * (sections[i - 1].cut_area + sections[i].cut_area) * ds;
        let fill_vol = 0.5 * (sections[i - 1].fill_area + sections[i].fill_area) * ds;
        cum_cut += cut_vol;
        cum_fill += fill_vol;
        mass += cut_vol - fill_vol * swell;
        rows.push(VolumeRow {
            station: sections[i].station,
            cut_area: sections[i].cut_area,
            fill_area: sections[i].fill_area,
            cut_vol,
            fill_vol,
            cum_cut,
            cum_fill,
            mass,
        });
    }
    Ok(rows)
}

pub fn prismoidal_volume(a1: f64, am: f64, a2: f64, length: f64) -> f64 {
    length / 6.0 * (a1 + 4.0 * am + a2)
}

fn min_radius(speed: f64, emax: f64) -> f64 {
    let f = 0.15;
    (speed * speed) / (127.0 * (emax + f))
}

#[derive(Deserialize)]
struct RoadIn {
    pis: Vec<PiIn>,
    #[serde(default)]
    points: Vec<PtIn>,
    #[serde(default)]
    pivs: Vec<Piv>,
    #[serde(default)]
    assembly: Option<Assembly>,
    #[serde(default = "step20")]
    step: f64,
}

#[derive(Deserialize)]
struct PiIn {
    x: f64,
    y: f64,
    #[serde(default)]
    radius: f64,
    #[serde(default, rename = "lsIn")]
    ls_in: f64,
    #[serde(default, rename = "lsOut")]
    ls_out: f64,
}

#[derive(Deserialize)]
struct PtIn {
    x: f64,
    y: f64,
    z: f64,
}

fn step20() -> f64 { 20.0 }

fn align_json(alignment: &Alignment) -> Value {
    json!({
        "length": alignment.length,
        "points": alignment.points.iter().map(|p| json!({"station": p.station, "x": p.x, "y": p.y, "heading": p.heading, "label": p.label})).collect::<Vec<_>>(),
        "stations": alignment.stations.iter().map(|p| json!({"station": p.station, "x": p.x, "y": p.y, "heading": p.heading, "label": p.label})).collect::<Vec<_>>(),
        "curves": alignment.curves.iter().map(|c| json!({
            "pi": c.pi,
            "kind": c.kind,
            "radius": c.radius,
            "deltaDeg": c.delta_deg,
            "tangent": c.tangent,
            "length": c.length,
            "external": c.external,
            "lsIn": c.ls_in,
            "lsOut": c.ls_out,
            "thetaInDeg": c.theta_in_deg,
            "thetaOutDeg": c.theta_out_deg,
            "shiftIn": c.shift_in,
            "shiftOut": c.shift_out,
            "throwIn": c.throw_in,
            "throwOut": c.throw_out,
            "pc": c.pc,
            "pt": c.pt,
        })).collect::<Vec<_>>(),
    })
}

pub fn api_road(body: &str) -> String {
    match road_inner(body) {
        Ok(v) => v.to_string(),
        Err(e) => json!({"ok": false, "error": e, "nan": 0}).to_string(),
    }
}

fn road_inner(body: &str) -> Result<Value, String> {
    let input: RoadIn = serde_json::from_str(body).map_err(|e| format!("JSON viário inválido: {e}"))?;
    let pis: Vec<Pi> = input.pis.iter().map(|p| Pi { x: p.x, y: p.y, radius: p.radius, ls_in: p.ls_in, ls_out: p.ls_out }).collect();
    let assembly = input.assembly.unwrap_or_default();
    finite(assembly.crown, "abaulamento")?;
    finite(assembly.emax, "emax")?;
    if assembly.crown.abs() > 0.2 || assembly.emax <= 0.0 || assembly.emax > 0.2 {
        return Err("abaulamento ou superelevação fora da faixa válida".into());
    }
    let alignment = build_alignment(&pis, input.step)?;
    for c in &alignment.curves {
        if c.radius > 0.0 && c.radius + 1e-6 < min_radius(assembly.design_speed, assembly.emax) {
            return Err(format!("raio {:.1} m abaixo do mínimo para {} km/h", c.radius, assembly.design_speed));
        }
        let theta_sum = (c.theta_in_deg + c.theta_out_deg).to_radians();
        if c.ls_in > 0.0 || c.ls_out > 0.0 {
            if theta_sum >= c.delta_deg.abs().to_radians() - 1e-8 {
                return Err("espirais se sobrepõem".into());
            }
        }
    }
    let mut out = json!({
        "ok": true,
        "nan": 0,
        "alignment": align_json(&alignment),
        "minRadius": min_radius(assembly.design_speed, assembly.emax),
    });
    if input.points.len() < 3 || input.pivs.len() < 2 {
        return Ok(out);
    }
    let tin_pts: Vec<Xyz> = input.points.iter().map(|p| Xyz { x: p.x, y: p.y, z: p.z }).collect();
    let tin = build_tin(&tin_pts)?;
    let curves = vertical_curves(&input.pivs)?;
    let mut profile = Vec::new();
    for st in &alignment.stations {
        let eg = interpolate(&tin, st.x, st.y)?;
        let fg = grade_elevation(&input.pivs, &curves, st.station)?;
        profile.push(json!({
            "station": st.station,
            "terrainZ": eg,
            "designZ": fg,
            "label": st.label,
        }));
    }
    let mut sections = Vec::new();
    for st in &alignment.stations {
        sections.push(build_section(&tin, &alignment, &input.pivs, &curves, &assembly, st.station)?);
    }
    let vols = volumes(&sections, assembly.swell)?;
    let mut prism_cut = vec![0.0; sections.len()];
    let mut prism_fill = vec![0.0; sections.len()];
    for i in 1..sections.len() {
        let length = sections[i].station - sections[i - 1].station;
        let mid_station = 0.5 * (sections[i].station + sections[i - 1].station);
        let mid = build_section(&tin, &alignment, &input.pivs, &curves, &assembly, mid_station)?;
        prism_cut[i] = prismoidal_volume(sections[i - 1].cut_area, mid.cut_area, sections[i].cut_area, length);
        prism_fill[i] = prismoidal_volume(sections[i - 1].fill_area, mid.fill_area, sections[i].fill_area, length);
    }
    let mut mesh_points = Vec::new();
    let mut mesh_tris = Vec::new();
    for (si, sec) in sections.iter().enumerate() {
        for p in &sec.points {
            mesh_points.push(json!({"x": p.x, "y": p.y, "z": p.z}));
        }
        if si > 0 {
            let n = sec.points.len();
            let base = (si - 1) * n;
            let next = si * n;
            for k in 0..n - 1 {
                mesh_tris.push([base + k, next + k, next + k + 1]);
                mesh_tris.push([base + k, next + k + 1, base + k + 1]);
            }
        }
    }
    let left_day: Vec<Value> = sections.iter().map(|s| {
        let c = point_on_alignment(&alignment, s.station);
        let (x, y) = world_of(&c, s.left_day_offset);
        json!({"x": x, "y": y, "z": s.left_day_z, "station": s.station})
    }).collect();
    let right_day: Vec<Value> = sections.iter().map(|s| {
        let c = point_on_alignment(&alignment, s.station);
        let (x, y) = world_of(&c, s.right_day_offset);
        json!({"x": x, "y": y, "z": s.right_day_z, "station": s.station})
    }).collect();
    let notes: Vec<Value> = sections.iter().map(|s| json!({
        "station": s.station,
        "terrainZ": s.terrain_z,
        "designZ": s.design_z,
        "red": s.design_z - s.terrain_z,
        "leftEdgeOffset": s.left_edge_offset,
        "leftEdgeZ": s.left_edge_z,
        "rightEdgeOffset": s.right_edge_offset,
        "rightEdgeZ": s.right_edge_z,
        "leftDayOffset": s.left_day_offset,
        "leftDayZ": s.left_day_z,
        "rightDayOffset": s.right_day_offset,
        "rightDayZ": s.right_day_z,
        "cutArea": s.cut_area,
        "fillArea": s.fill_area,
        "e": s.e,
    })).collect();
    let section_json: Vec<Value> = sections.iter().map(|s| json!({
        "station": s.station,
        "terrainZ": s.terrain_z,
        "designZ": s.design_z,
        "cutArea": s.cut_area,
        "fillArea": s.fill_area,
        "e": s.e,
        "pavement": assembly.pavement,
        "subgradeZ": s.design_z - assembly.pavement,
        "ground": s.ground.iter().map(|(o, z)| json!({"offset": o, "z": z})).collect::<Vec<_>>(),
        "design": s.points.iter().map(|p| json!({"offset": p.offset, "z": p.z})).collect::<Vec<_>>(),
    })).collect();
    out["profile"] = json!(profile);
    out["vertical"] = json!(curves.iter().map(|c| json!({
        "pivStation": c.piv_station,
        "pivZ": c.piv_z,
        "lv": c.lv,
        "i1": c.i1,
        "i2": c.i2,
        "aPercent": c.a_percent,
        "k": c.k,
        "pcv": c.pcv,
        "ptv": c.ptv,
        "extremumStation": c.extremum_station,
        "extremumZ": c.extremum_z,
    })).collect::<Vec<_>>());
    out["sections"] = json!(section_json);
    out["notes"] = json!(notes);
    out["volumes"] = json!(vols.iter().enumerate().map(|(i, v)| json!({
        "station": v.station,
        "cutArea": v.cut_area,
        "fillArea": v.fill_area,
        "cutVol": v.cut_vol,
        "fillVol": v.fill_vol,
        "prismCut": prism_cut[i],
        "prismFill": prism_fill[i],
        "cumCut": v.cum_cut,
        "cumFill": v.cum_fill,
        "mass": v.mass,
    })).collect::<Vec<_>>());
    out["corridor"] = json!({
        "points": mesh_points,
        "triangles": mesh_tris,
        "leftDaylight": left_day,
        "rightDaylight": right_day,
    });
    out["superelevation"] = json!(sections.iter().map(|s| json!({"station": s.station, "e": s.e})).collect::<Vec<_>>());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clothoid_fresnel_matches_integration() {
        let ls = 60.0;
        let radius = 180.0;
        let (x, y, theta) = clothoid_local(ls, ls, radius, 1.0).unwrap();
        assert!((theta - ls / (2.0 * radius)).abs() < 1e-12);
        let steps = 4000;
        let mut xi = 0.0;
        let mut yi = 0.0;
        let ds = ls / steps as f64;
        for i in 0..steps {
            let s = (i as f64 + 0.5) * ds;
            let th = (s * s) / (2.0 * radius * ls);
            xi += th.cos() * ds;
            yi += th.sin() * ds;
        }
        assert!((x - xi).abs() < 0.02, "x {x} vs {xi}");
        assert!((y - yi).abs() < 0.02, "y {y} vs {yi}");
        let (x0, y0, t0) = clothoid_local(0.0, ls, radius, 1.0).unwrap();
        assert_eq!((x0, y0, t0), (0.0, 0.0, 0.0));
    }

    #[test]
    fn circular_curve_tangent_and_length() {
        let pis = [
            Pi { x: 0.0, y: 0.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
            Pi { x: 200.0, y: 0.0, radius: 100.0, ls_in: 0.0, ls_out: 0.0 },
            Pi { x: 200.0, y: 200.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
        ];
        let al = build_alignment(&pis, 20.0).unwrap();
        let c = &al.curves[0];
        assert!((c.delta_deg - 90.0).abs() < 1e-6);
        assert!((c.tangent - 100.0).abs() < 0.05, "T {}", c.tangent);
        assert!((c.length - 100.0 * std::f64::consts::FRAC_PI_2).abs() < 0.2, "D {}", c.length);
        assert!((c.external - 100.0 * (2.0_f64.sqrt() - 1.0)).abs() < 0.4, "E {}", c.external);
        assert!(al.stations.iter().any(|s| (s.station - 20.0).abs() < 1e-6));
    }

    #[test]
    fn clothoid_curve_closes_and_respects_spiral_angle() {
        let pis = [
            Pi { x: 0.0, y: 0.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
            Pi { x: 220.0, y: 0.0, radius: 160.0, ls_in: 40.0, ls_out: 40.0 },
            Pi { x: 220.0 + 180.0 * 40.0_f64.to_radians().cos(), y: 180.0 * 40.0_f64.to_radians().sin(), radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
        ];
        let al = build_alignment(&pis, 20.0).unwrap();
        let c = &al.curves[0];
        assert_eq!(c.kind, "clotoide");
        assert!(c.theta_in_deg * 2.0 < c.delta_deg.abs());
        assert!(c.shift_in > 0.0);
        assert!(al.stations.iter().any(|s| s.label == "TS" || s.label == "SC" || s.label == "ST"));
        let end = al.points.last().unwrap();
        assert!((end.x - pis[2].x).abs() < 0.2);
        assert!((end.y - pis[2].y).abs() < 0.2);
    }

    #[test]
    fn overlapping_spirals_are_rejected() {
        let pis = [
            Pi { x: 0.0, y: 0.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
            Pi { x: 120.0, y: 0.0, radius: 80.0, ls_in: 140.0, ls_out: 140.0 },
            Pi { x: 120.0, y: 80.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
        ];
        assert!(build_alignment(&pis, 20.0).is_err());
    }

    #[test]
    fn parabolic_vertical_curve_k_and_midpoint() {
        let pivs = [
            Piv { station: 0.0, z: 100.0, lv: 0.0 },
            Piv { station: 200.0, z: 104.0, lv: 80.0 },
            Piv { station: 400.0, z: 100.0, lv: 0.0 },
        ];
        let curves = vertical_curves(&pivs).unwrap();
        assert_eq!(curves.len(), 1);
        let c = &curves[0];
        assert!((c.i1 - 0.02).abs() < 1e-12);
        assert!((c.i2 + 0.02).abs() < 1e-12);
        assert!((c.a_percent + 4.0).abs() < 1e-9);
        assert!((c.k - 20.0).abs() < 1e-9);
        let z_mid = grade_elevation(&pivs, &curves, 200.0).unwrap();
        // crest: midpoint is below the PIV
        assert!(z_mid < 104.0);
        assert!(c.extremum_station.is_some());
    }

    #[test]
    fn superelevation_reaches_design_value_on_curve() {
        let pis = [
            Pi { x: 0.0, y: 0.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
            Pi { x: 320.0, y: 0.0, radius: 160.0, ls_in: 40.0, ls_out: 40.0 },
            Pi { x: 320.0, y: 220.0, radius: 0.0, ls_in: 0.0, ls_out: 0.0 },
        ];
        let al = build_alignment(&pis, 20.0).unwrap();
        let assembly = Assembly::default();
        let mid = 0.5 * (al.curves[0].pc + al.curves[0].ls_in + al.curves[0].pt - al.curves[0].ls_out);
        let (_, _, e_mid) = side_slopes(mid, &al, &assembly);
        let (_, _, e_tan) = side_slopes(10.0, &al, &assembly);
        assert!(e_tan < 1e-6);
        assert!(e_mid > 0.03, "e {e_mid}");
        assert!(e_mid <= assembly.emax + 1e-9);
    }

    #[test]
    fn section_areas_and_bruckner_mass() {
        let sections = vec![
            CrossSection {
                station: 0.0, terrain_z: 10.0, design_z: 9.0, cut_area: 8.0, fill_area: 1.0,
                left_edge_offset: -5.0, left_edge_z: 9.0, right_edge_offset: 5.0, right_edge_z: 9.0,
                left_day_offset: -8.0, left_day_z: 10.0, right_day_offset: 8.0, right_day_z: 10.0,
                e: 0.0, points: vec![], ground: vec![],
            },
            CrossSection {
                station: 20.0, terrain_z: 10.0, design_z: 9.0, cut_area: 10.0, fill_area: 2.0,
                left_edge_offset: -5.0, left_edge_z: 9.0, right_edge_offset: 5.0, right_edge_z: 9.0,
                left_day_offset: -8.0, left_day_z: 10.0, right_day_offset: 8.0, right_day_z: 10.0,
                e: 0.0, points: vec![], ground: vec![],
            },
        ];
        let rows = volumes(&sections, 1.25).unwrap();
        assert!((rows[1].cut_vol - 180.0).abs() < 1e-9);
        assert!((rows[1].fill_vol - 30.0).abs() < 1e-9);
        assert!((rows[1].mass - (180.0 - 30.0 * 1.25)).abs() < 1e-9);
        let prism = prismoidal_volume(8.0, 9.0, 10.0, 20.0);
        assert!((prism - 180.0).abs() < 1e-9);
    }

    #[test]
    fn api_alignment_json() {
        let raw = api_road(r#"{
            "pis":[
                {"x":0,"y":0},
                {"x":200,"y":0,"radius":160},
                {"x":200,"y":160}
            ],
            "step":20
        }"#);
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true);
        assert!(v["alignment"]["length"].as_f64().unwrap() > 200.0);
    }

    #[test]
    fn corridor_sections_close_and_volumes_balance() {
        let mut points = Vec::new();
        for i in 0..32 {
            for j in 0..24 {
                let x = -20.0 + i as f64 * 20.0;
                let y = -60.0 + j as f64 * 20.0;
                let z = 100.0 + 0.012 * x + 0.4 * (y / 40.0).sin();
                points.push(serde_json::json!({"x": x, "y": y, "z": z}));
            }
        }
        let body = serde_json::json!({
            "pis": [
                {"x": 20.0, "y": 80.0},
                {"x": 220.0, "y": 80.0, "radius": 180.0},
                {"x": 220.0 + 160.0 * 35.0_f64.to_radians().cos(), "y": 80.0 + 160.0 * 35.0_f64.to_radians().sin(), "radius": 160.0, "lsIn": 40.0, "lsOut": 40.0},
                {"x": 220.0 + 160.0 * 35.0_f64.to_radians().cos() + 140.0 * 70.0_f64.to_radians().cos(), "y": 80.0 + 160.0 * 35.0_f64.to_radians().sin() + 140.0 * 70.0_f64.to_radians().sin()}
            ],
            "points": points,
            "pivs": [
                {"station": 0.0, "z": 101.2, "lv": 0.0},
                {"station": 180.0, "z": 103.4, "lv": 80.0},
                {"station": 360.0, "z": 102.2, "lv": 60.0},
                {"station": 520.0, "z": 104.0, "lv": 0.0}
            ],
            "step": 20.0
        });
        let raw = api_road(&body.to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{}", v["error"]);
        assert!(v["corridor"]["triangles"].as_array().unwrap().len() > 20);
        assert!(v["notes"].as_array().unwrap().len() > 10);
        assert!(v["sections"][0]["cutArea"].as_f64().unwrap() >= 0.0);
        assert!(v["sections"][0]["fillArea"].as_f64().unwrap() >= 0.0);
        let last = v["volumes"].as_array().unwrap().last().unwrap();
        assert!(last["mass"].as_f64().unwrap().is_finite());
        assert!(v["vertical"][0]["k"].as_f64().unwrap() > 0.0);
        let kinds: Vec<&str> = v["alignment"]["curves"].as_array().unwrap().iter().map(|c| c["kind"].as_str().unwrap()).collect();
        assert!(kinds.contains(&"circular"));
        assert!(kinds.contains(&"clotoide"));
    }
}
