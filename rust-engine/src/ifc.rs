//! Núcleo BIM: leitura IFC STEP (IFC2x3 e IFC4), tessellação, georreferência,
//! exportação IFC4 e lógica de limiar do gêmeo digital.
//!
//! Contratos: `rattle-core/bim.rattle`.

use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

const MAX_PLACEMENT_DEPTH: usize = 64;
const GUID_ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";

#[derive(Clone, Debug)]
enum Val {
    Null,
    Star,
    Int(i64),
    Real(f64),
    Str(String),
    Enum(String),
    Ref(u32),
    List(Vec<Val>),
    Typed(String, Box<Val>),
}

#[derive(Clone, Debug)]
struct Ent {
    ty: String,
    args: Vec<Val>,
}

#[derive(Clone, Copy, Debug)]
struct V3 {
    x: f64,
    y: f64,
    z: f64,
}

impl V3 {
    fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    fn scale(self, s: f64) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
    fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }
    fn norm(self) -> f64 {
        self.dot(self).sqrt()
    }
    fn unit(self) -> Self {
        let n = self.norm();
        if n < 1e-15 {
            Self::new(0.0, 0.0, 1.0)
        } else {
            self.scale(1.0 / n)
        }
    }
    fn finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }
}

#[derive(Clone, Copy, Debug)]
struct Mat4 {
    m: [f64; 16],
}

impl Mat4 {
    fn ident() -> Self {
        let mut m = [0.0; 16];
        m[0] = 1.0;
        m[5] = 1.0;
        m[10] = 1.0;
        m[15] = 1.0;
        Self { m }
    }
    fn mul(self, o: Self) -> Self {
        let mut r = [0.0; 16];
        for c in 0..4 {
            for row in 0..4 {
                r[c * 4 + row] = self.m[row] * o.m[c * 4]
                    + self.m[4 + row] * o.m[c * 4 + 1]
                    + self.m[8 + row] * o.m[c * 4 + 2]
                    + self.m[12 + row] * o.m[c * 4 + 3];
            }
        }
        Self { m: r }
    }
    fn transform(self, p: V3) -> V3 {
        V3::new(
            self.m[0] * p.x + self.m[4] * p.y + self.m[8] * p.z + self.m[12],
            self.m[1] * p.x + self.m[5] * p.y + self.m[9] * p.z + self.m[13],
            self.m[2] * p.x + self.m[6] * p.y + self.m[10] * p.z + self.m[14],
        )
    }
    fn from_axes(origin: V3, x: V3, y: V3, z: V3) -> Self {
        Self {
            m: [
                x.x, x.y, x.z, 0.0, y.x, y.y, y.z, 0.0, z.x, z.y, z.z, 0.0, origin.x, origin.y,
                origin.z, 1.0,
            ],
        }
    }
    fn translation(p: V3) -> Self {
        let mut t = Self::ident();
        t.m[12] = p.x;
        t.m[13] = p.y;
        t.m[14] = p.z;
        t
    }
    fn finite(self) -> bool {
        self.m.iter().all(|v| v.is_finite())
    }
}

#[derive(Clone, Debug)]
struct Mesh {
    positions: Vec<f32>,
    indices: Vec<u32>,
}

impl Mesh {
    fn new() -> Self {
        Self {
            positions: Vec::new(),
            indices: Vec::new(),
        }
    }
    fn push_tri(&mut self, a: V3, b: V3, c: V3) {
        if !a.finite() || !b.finite() || !c.finite() {
            return;
        }
        let area = b.sub(a).cross(c.sub(a)).norm() * 0.5;
        if !(area > 1e-12) {
            return;
        }
        let base = (self.positions.len() / 3) as u32;
        for p in [a, b, c] {
            self.positions.extend([p.x as f32, p.y as f32, p.z as f32]);
        }
        self.indices.extend([base, base + 1, base + 2]);
    }
    fn bbox(&self) -> Option<[f64; 6]> {
        if self.positions.len() < 3 {
            return None;
        }
        let mut bb = [
            f64::INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for i in (0..self.positions.len()).step_by(3) {
            let x = self.positions[i] as f64;
            let y = self.positions[i + 1] as f64;
            let z = self.positions[i + 2] as f64;
            bb[0] = bb[0].min(x);
            bb[1] = bb[1].min(y);
            bb[2] = bb[2].min(z);
            bb[3] = bb[3].max(x);
            bb[4] = bb[4].max(y);
            bb[5] = bb[5].max(z);
        }
        Some(bb)
    }
}

struct Model {
    schema: String,
    ents: HashMap<u32, Ent>,
    length_to_m: f64,
    georef: Option<MapConv>,
    crs_name: String,
    catalog: Value,
}

#[derive(Clone, Debug)]
struct MapConv {
    eastings: f64,
    northings: f64,
    height: f64,
    abscissa: f64,
    ordinate: f64,
    scale: f64,
}

thread_local! {
    static MODEL: RefCell<Option<Model>> = const { RefCell::new(None) };
}

fn fail(msg: &str) -> String {
    json!({ "ok": false, "error": msg, "nan": 0 }).to_string()
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            s: text.as_bytes(),
            i: 0,
        }
    }
    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }
    fn bump(&mut self) -> Option<u8> {
        let c = self.peek()?;
        self.i += 1;
        Some(c)
    }
    fn skip(&mut self) {
        loop {
            while matches!(self.peek(), Some(b) if b.is_ascii_whitespace()) {
                self.i += 1;
            }
            if self.s.get(self.i..self.i + 2) == Some(b"/*") {
                self.i += 2;
                while self.i + 1 < self.s.len() && self.s.get(self.i..self.i + 2) != Some(b"*/") {
                    self.i += 1;
                }
                self.i = (self.i + 2).min(self.s.len());
                continue;
            }
            break;
        }
    }
    fn eat(&mut self, c: u8) -> Result<(), String> {
        self.skip();
        if self.bump() == Some(c) {
            Ok(())
        } else {
            Err(format!("esperado '{}'", c as char))
        }
    }
    fn starts(&mut self, lit: &str) -> bool {
        self.skip();
        let b = lit.as_bytes();
        if self.s.get(self.i..self.i + b.len()) == Some(b) {
            self.i += b.len();
            true
        } else {
            false
        }
    }
}

fn parse_string(p: &mut Parser) -> Result<String, String> {
    p.eat(b'\'')?;
    let mut out = String::new();
    loop {
        match p.bump() {
            Some(b'\'') => {
                if p.peek() == Some(b'\'') {
                    p.bump();
                    out.push('\'');
                } else {
                    break;
                }
            }
            Some(c) => out.push(c as char),
            None => return Err("string IFC sem fechamento".into()),
        }
    }
    Ok(out)
}

fn parse_number(p: &mut Parser) -> Result<Val, String> {
    p.skip();
    let start = p.i;
    if matches!(p.peek(), Some(b'+') | Some(b'-')) {
        p.i += 1;
    }
    let mut real = false;
    while let Some(c) = p.peek() {
        if c.is_ascii_digit() {
            p.i += 1;
        } else if c == b'.' {
            real = true;
            p.i += 1;
        } else if c == b'e' || c == b'E' {
            real = true;
            p.i += 1;
            if matches!(p.peek(), Some(b'+') | Some(b'-')) {
                p.i += 1;
            }
        } else {
            break;
        }
    }
    let raw = std::str::from_utf8(&p.s[start..p.i]).map_err(|_| "número inválido")?;
    if real {
        let v: f64 = raw.parse().map_err(|_| format!("real inválido: {raw}"))?;
        if !v.is_finite() {
            return Err("NaN no arquivo IFC".into());
        }
        Ok(Val::Real(v))
    } else {
        let v: i64 = raw.parse().map_err(|_| format!("inteiro inválido: {raw}"))?;
        Ok(Val::Int(v))
    }
}

fn parse_ident(p: &mut Parser) -> Result<String, String> {
    p.skip();
    let start = p.i;
    while matches!(p.peek(), Some(c) if c.is_ascii_alphanumeric() || c == b'_') {
        p.i += 1;
    }
    if p.i == start {
        return Err("identificador esperado".into());
    }
    Ok(std::str::from_utf8(&p.s[start..p.i])
        .unwrap_or("")
        .to_ascii_uppercase())
}

fn parse_val(p: &mut Parser) -> Result<Val, String> {
    p.skip();
    match p.peek() {
        Some(b'$') => {
            p.bump();
            Ok(Val::Null)
        }
        Some(b'*') => {
            p.bump();
            Ok(Val::Star)
        }
        Some(b'#') => {
            p.bump();
            let start = p.i;
            while matches!(p.peek(), Some(c) if c.is_ascii_digit()) {
                p.i += 1;
            }
            let id: u32 = std::str::from_utf8(&p.s[start..p.i])
                .ok()
                .and_then(|s| s.parse().ok())
                .ok_or_else(|| "referência IFC inválida".to_string())?;
            Ok(Val::Ref(id))
        }
        Some(b'\'') => Ok(Val::Str(parse_string(p)?)),
        Some(b'.') => {
            p.bump();
            let start = p.i;
            while matches!(p.peek(), Some(c) if c.is_ascii_alphanumeric() || c == b'_') {
                p.i += 1;
            }
            let name = std::str::from_utf8(&p.s[start..p.i])
                .unwrap_or("")
                .to_ascii_uppercase();
            p.eat(b'.')?;
            Ok(Val::Enum(name))
        }
        Some(b'(') => {
            p.bump();
            let mut list = Vec::new();
            p.skip();
            if p.peek() == Some(b')') {
                p.bump();
                return Ok(Val::List(list));
            }
            loop {
                list.push(parse_val(p)?);
                p.skip();
                match p.bump() {
                    Some(b',') => continue,
                    Some(b')') => break,
                    _ => return Err("lista IFC malformada".into()),
                }
            }
            Ok(Val::List(list))
        }
        Some(c) if c.is_ascii_alphabetic() => {
            let name = parse_ident(p)?;
            p.skip();
            if p.peek() == Some(b'(') {
                p.bump();
                let inner = parse_val(p)?;
                p.eat(b')')?;
                Ok(Val::Typed(name, Box::new(inner)))
            } else {
                Ok(Val::Enum(name))
            }
        }
        Some(c) if c == b'+' || c == b'-' || c.is_ascii_digit() => parse_number(p),
        other => Err(format!("token IFC inesperado: {other:?}")),
    }
}

fn parse_step(text: &str) -> Result<(String, HashMap<u32, Ent>), String> {
    if !text.contains("ISO-10303-21") {
        return Err("arquivo não é IFC STEP (ISO-10303-21)".into());
    }
    let mut schema = "IFC4".to_string();
    if let Some(i) = text.find("FILE_SCHEMA") {
        let slice = &text[i..text.len().min(i + 80)];
        if slice.contains("IFC2X3") {
            schema = "IFC2X3".into();
        } else if slice.contains("IFC4X3") {
            schema = "IFC4X3".into();
        } else if slice.contains("IFC4") {
            schema = "IFC4".into();
        }
    }
    let data = text
        .find("DATA;")
        .ok_or_else(|| "seção DATA ausente".to_string())?;
    let mut p = Parser::new(&text[data + 5..]);
    let mut ents = HashMap::new();
    loop {
        p.skip();
        if p.starts("ENDSEC") {
            break;
        }
        if p.peek().is_none() {
            break;
        }
        p.eat(b'#')?;
        let start = p.i;
        while matches!(p.peek(), Some(c) if c.is_ascii_digit()) {
            p.i += 1;
        }
        let id: u32 = std::str::from_utf8(&p.s[start..p.i])
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| "id de entidade inválido".to_string())?;
        p.eat(b'=')?;
        let ty = parse_ident(&mut p)?;
        p.eat(b'(')?;
        let mut args = Vec::new();
        p.skip();
        if p.peek() != Some(b')') {
            loop {
                args.push(parse_val(&mut p)?);
                p.skip();
                match p.bump() {
                    Some(b',') => continue,
                    Some(b')') => break,
                    _ => return Err(format!("argumentos malformados em #{id}")),
                }
            }
        } else {
            p.bump();
        }
        p.eat(b';')?;
        ents.insert(id, Ent { ty, args });
    }
    if ents.is_empty() {
        return Err("nenhuma entidade IFC lida".into());
    }
    Ok((schema, ents))
}

fn as_f64(v: &Val) -> Option<f64> {
    match v {
        Val::Int(i) => Some(*i as f64),
        Val::Real(x) => Some(*x),
        Val::Typed(_, inner) => as_f64(inner),
        _ => None,
    }
}

fn as_str(v: &Val) -> Option<&str> {
    match v {
        Val::Str(s) => Some(s),
        Val::Enum(s) => Some(s),
        Val::Typed(_, inner) => as_str(inner),
        _ => None,
    }
}

fn ifc_value_text(v: &Val) -> String {
    match v {
        Val::Null | Val::Star | Val::Ref(_) => String::new(),
        Val::Str(s) => s.clone(),
        Val::Enum(s) => match s.as_str() {
            "T" | "TRUE" => "TRUE".into(),
            "F" | "FALSE" => "FALSE".into(),
            "U" | "UNKNOWN" => "UNKNOWN".into(),
            other => other.to_string(),
        },
        Val::Int(i) => i.to_string(),
        Val::Real(x) => {
            if x.is_finite() && x.fract() == 0.0 && x.abs() < 1.0e15 {
                format!("{x:.0}")
            } else {
                x.to_string()
            }
        }
        Val::Typed(_, inner) => ifc_value_text(inner),
        Val::List(items) => items
            .iter()
            .map(ifc_value_text)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
    }
}

fn quantity_pair(e: &Ent) -> Option<(String, String)> {
    let name = arg(e, 0).and_then(as_str).unwrap_or("").to_string();
    let value = match e.ty.as_str() {
        "IFCQUANTITYLENGTH" | "IFCQUANTITYAREA" | "IFCQUANTITYVOLUME" | "IFCQUANTITYCOUNT"
        | "IFCQUANTITYWEIGHT" | "IFCQUANTITYTIME" => arg(e, 3).map(ifc_value_text).unwrap_or_default(),
        _ => return None,
    };
    Some((name, value))
}

fn as_ref(v: &Val) -> Option<u32> {
    match v {
        Val::Ref(id) => Some(*id),
        _ => None,
    }
}

fn as_list(v: &Val) -> Option<&[Val]> {
    match v {
        Val::List(xs) => Some(xs),
        _ => None,
    }
}

fn arg<'a>(e: &'a Ent, i: usize) -> Option<&'a Val> {
    e.args.get(i)
}

fn get<'a>(ents: &'a HashMap<u32, Ent>, id: u32) -> Option<&'a Ent> {
    ents.get(&id)
}

fn point3(ents: &HashMap<u32, Ent>, id: u32) -> Option<V3> {
    let e = get(ents, id)?;
    if e.ty == "IFCCARTESIANPOINT" {
        let coords = as_list(arg(e, 0)?)?;
        let x = as_f64(coords.first()?)?;
        let y = as_f64(coords.get(1).unwrap_or(&Val::Int(0)))?;
        let z = coords.get(2).and_then(as_f64).unwrap_or(0.0);
        let p = V3::new(x, y, z);
        if p.finite() {
            Some(p)
        } else {
            None
        }
    } else if e.ty == "IFCPOINTONCURVE" || e.ty == "IFCPOINTONSURFACE" {
        None
    } else {
        None
    }
}

fn direction(ents: &HashMap<u32, Ent>, id: u32) -> Option<V3> {
    let e = get(ents, id)?;
    if e.ty != "IFCDIRECTION" {
        return None;
    }
    let coords = as_list(arg(e, 0)?)?;
    let x = as_f64(coords.first()?)?;
    let y = as_f64(coords.get(1).unwrap_or(&Val::Int(0)))?;
    let z = coords.get(2).and_then(as_f64).unwrap_or(0.0);
    Some(V3::new(x, y, z).unit())
}

fn axis2placement3d(ents: &HashMap<u32, Ent>, id: u32) -> Mat4 {
    let Some(e) = get(ents, id) else {
        return Mat4::ident();
    };
    if e.ty == "IFCAXIS2PLACEMENT2D" {
        let origin = arg(e, 0)
            .and_then(as_ref)
            .and_then(|i| point3(ents, i))
            .unwrap_or(V3::new(0.0, 0.0, 0.0));
        let x = arg(e, 1)
            .and_then(as_ref)
            .and_then(|i| direction(ents, i))
            .unwrap_or(V3::new(1.0, 0.0, 0.0));
        let z = V3::new(0.0, 0.0, 1.0);
        let y = z.cross(x).unit();
        let x = y.cross(z).unit();
        return Mat4::from_axes(origin, x, y, z);
    }
    if e.ty != "IFCAXIS2PLACEMENT3D" {
        return Mat4::ident();
    }
    let origin = arg(e, 0)
        .and_then(as_ref)
        .and_then(|i| point3(ents, i))
        .unwrap_or(V3::new(0.0, 0.0, 0.0));
    let z = arg(e, 1)
        .and_then(as_ref)
        .and_then(|i| direction(ents, i))
        .unwrap_or(V3::new(0.0, 0.0, 1.0));
    let mut x = arg(e, 2)
        .and_then(as_ref)
        .and_then(|i| direction(ents, i))
        .unwrap_or(V3::new(1.0, 0.0, 0.0));
    if z.cross(x).norm() < 1e-10 {
        x = if z.x.abs() < 0.9 {
            V3::new(1.0, 0.0, 0.0)
        } else {
            V3::new(0.0, 1.0, 0.0)
        };
    }
    let y = z.cross(x).unit();
    let x = y.cross(z).unit();
    Mat4::from_axes(origin, x, y, z)
}

fn local_placement(ents: &HashMap<u32, Ent>, id: u32, depth: usize) -> Result<Mat4, String> {
    if depth > MAX_PLACEMENT_DEPTH {
        return Err("cadeia de IfcLocalPlacement profunda demais".into());
    }
    let Some(e) = get(ents, id) else {
        return Ok(Mat4::ident());
    };
    if e.ty == "IFCLOCALPLACEMENT" {
        let parent = match arg(e, 0) {
            Some(Val::Ref(pid)) => local_placement(ents, *pid, depth + 1)?,
            _ => Mat4::ident(),
        };
        let rel = arg(e, 1)
            .and_then(as_ref)
            .map(|i| axis2placement3d(ents, i))
            .unwrap_or_else(Mat4::ident);
        let m = parent.mul(rel);
        if !m.finite() {
            return Err("matriz de colocação com NaN".into());
        }
        Ok(m)
    } else if e.ty == "IFCGRIDPLACEMENT" {
        Ok(Mat4::ident())
    } else {
        Ok(Mat4::ident())
    }
}

fn length_unit(ents: &HashMap<u32, Ent>) -> f64 {
    for e in ents.values() {
        if e.ty != "IFCSIUNIT" {
            continue;
        }
        let unit_type = arg(e, 1).and_then(as_str).unwrap_or("");
        if unit_type != "LENGTHUNIT" {
            continue;
        }
        let prefix = arg(e, 2).and_then(as_str).unwrap_or("");
        let name = arg(e, 3).and_then(as_str).unwrap_or("");
        if name == "METRE" {
            return match prefix {
                "MILLI" => 0.001,
                "CENTI" => 0.01,
                "DECI" => 0.1,
                "KILO" => 1000.0,
                _ => 1.0,
            };
        }
    }
    for e in ents.values() {
        if e.ty != "IFCCONVERSIONBASEDUNIT" {
            continue;
        }
        let unit_type = arg(e, 1).and_then(as_str).unwrap_or("");
        if unit_type != "LENGTHUNIT" {
            continue;
        }
        if let Some(mid) = arg(e, 3).and_then(as_ref) {
            if let Some(m) = get(ents, mid) {
                if m.ty == "IFCMEASUREWITHUNIT" {
                    if let Some(v) = arg(m, 0).and_then(as_f64) {
                        if v.is_finite() && v > 0.0 {
                            return v;
                        }
                    }
                }
            }
        }
    }
    1.0
}

fn read_georef(ents: &HashMap<u32, Ent>) -> (Option<MapConv>, String) {
    let mut crs = String::new();
    for e in ents.values() {
        if e.ty == "IFCPROJECTEDCRS" {
            crs = arg(e, 0).and_then(as_str).unwrap_or("").to_string();
        }
    }
    for e in ents.values() {
        if e.ty != "IFCMAPCONVERSION" {
            continue;
        }
        let eastings = arg(e, 2).and_then(as_f64).unwrap_or(0.0);
        let northings = arg(e, 3).and_then(as_f64).unwrap_or(0.0);
        let height = arg(e, 4).and_then(as_f64).unwrap_or(0.0);
        let abscissa = arg(e, 5).and_then(as_f64).unwrap_or(1.0);
        let ordinate = arg(e, 6).and_then(as_f64).unwrap_or(0.0);
        let scale = arg(e, 7).and_then(as_f64).unwrap_or(1.0);
        if eastings.is_finite()
            && northings.is_finite()
            && height.is_finite()
            && scale.is_finite()
            && scale > 0.0
            && (abscissa * abscissa + ordinate * ordinate) > 1e-16
        {
            return (
                Some(MapConv {
                    eastings,
                    northings,
                    height,
                    abscissa,
                    ordinate,
                    scale,
                }),
                crs,
            );
        }
    }
    (None, crs)
}

fn apply_map_conversion(x: f64, y: f64, z: f64, g: &MapConv) -> V3 {
    let n = (g.abscissa * g.abscissa + g.ordinate * g.ordinate).sqrt();
    let a = g.abscissa / n;
    let o = g.ordinate / n;
    V3::new(
        g.eastings + g.scale * (a * x - o * y),
        g.northings + g.scale * (o * x + a * y),
        g.height + g.scale * z,
    )
}

fn product_types() -> HashSet<&'static str> {
    [
        "IFCPROJECT",
        "IFCSITE",
        "IFCBUILDING",
        "IFCBUILDINGSTOREY",
        "IFCSPACE",
        "IFCWALL",
        "IFCWALLSTANDARDCASE",
        "IFCSLAB",
        "IFCROOF",
        "IFCDOOR",
        "IFCWINDOW",
        "IFCBEAM",
        "IFCCOLUMN",
        "IFCSTAIR",
        "IFCRAILING",
        "IFCCOVERING",
        "IFCPLATE",
        "IFCMEMBER",
        "IFCFOOTING",
        "IFCPILE",
        "IFCBUILDINGELEMENTPROXY",
        "IFCFURNISHINGELEMENT",
        "IFCFLOWSEGMENT",
        "IFCFLOWFITTING",
        "IFCPIPESEGMENT",
        "IFCPIPEFITTING",
        "IFCDUCTSEGMENT",
        "IFCCABLESEGMENT",
        "IFCDISTRIBUTIONELEMENT",
        "IFCGEOGRAPHICELEMENT",
        "IFCCIVILELEMENT",
        "IFCROAD",
        "IFCBRIDGE",
        "IFCRAILWAY",
        "IFCALIGNMENT",
        "IFCFACILITY",
        "IFCANNOTATION",
        "IFCOPENINGELEMENT",
        "IFCCHIMNEY",
        "IFCSHADINGDEVICE",
        "IFCTRANSPORTELEMENT",
        "IFCELEMENTASSEMBLY",
        "IFCKERB",
        "IFCPAVEMENT",
        "IFCOURSE",
        "IFCRAIL",
        "IFCTRACKELEMENT",
        "IFCSIGN",
        "IFCBOREHOLE",
        "IFCFACILITYPART",
        "IFCBRIDGEPART",
        "IFCROADPART",
    ]
    .into_iter()
    .collect()
}

fn spatial_rank(ty: &str) -> i32 {
    match ty {
        "IFCPROJECT" => 0,
        "IFCSITE" | "IFCFACILITY" | "IFCROAD" | "IFCBRIDGE" | "IFCRAILWAY" => 1,
        "IFCBUILDING" | "IFCFACILITYPART" | "IFCBRIDGEPART" | "IFCROADPART" => 2,
        "IFCBUILDINGSTOREY" => 3,
        "IFCSPACE" => 4,
        _ => 9,
    }
}

fn collect_psets(ents: &HashMap<u32, Ent>) -> HashMap<u32, Vec<Value>> {
    let mut prop_of: HashMap<u32, (String, String)> = HashMap::new();
    for (id, e) in ents {
        if e.ty == "IFCPROPERTYSINGLEVALUE" {
            let name = arg(e, 0).and_then(as_str).unwrap_or("").to_string();
            let value = arg(e, 2).map(ifc_value_text).unwrap_or_default();
            prop_of.insert(*id, (name, value));
        } else if let Some(pair) = quantity_pair(e) {
            prop_of.insert(*id, pair);
        }
    }
    let mut by_object: HashMap<u32, Vec<Value>> = HashMap::new();
    let mut set_props: HashMap<u32, (String, Vec<Value>)> = HashMap::new();
    for (id, e) in ents {
        let (pname, list_index) = if e.ty == "IFCPROPERTYSET" {
            (arg(e, 2).and_then(as_str).unwrap_or("Pset").to_string(), 4)
        } else if e.ty == "IFCELEMENTQUANTITY" {
            (arg(e, 2).and_then(as_str).unwrap_or("Qto").to_string(), 5)
        } else {
            continue;
        };
        let mut props = Vec::new();
        if let Some(list) = arg(e, list_index).and_then(as_list) {
            for v in list {
                if let Some(pid) = as_ref(v) {
                    if let Some((n, val)) = prop_of.get(&pid) {
                        props.push(json!({ "name": n, "value": val }));
                    }
                }
            }
        }
        set_props.insert(*id, (pname, props));
    }
    for e in ents.values() {
        if e.ty != "IFCRELDEFINESBYPROPERTIES" {
            continue;
        }
        let Some(set_id) = arg(e, 5).and_then(as_ref) else {
            continue;
        };
        let Some((pname, props)) = set_props.get(&set_id) else {
            continue;
        };
        if let Some(list) = arg(e, 4).and_then(as_list) {
            for v in list {
                if let Some(oid) = as_ref(v) {
                    by_object.entry(oid).or_default().push(json!({
                        "name": pname,
                        "properties": props,
                    }));
                }
            }
        }
    }
    by_object
}

fn representation_items(ents: &HashMap<u32, Ent>, prod: &Ent) -> Vec<u32> {
    let mut items = Vec::new();
    let Some(rep_id) = arg(prod, 6).and_then(as_ref) else {
        return items;
    };
    let Some(rep) = get(ents, rep_id) else {
        return items;
    };
    let shapes: Vec<u32> = if rep.ty == "IFCPRODUCTDEFINITIONSHAPE" {
        arg(rep, 2)
            .and_then(as_list)
            .map(|l| l.iter().filter_map(as_ref).collect())
            .unwrap_or_default()
    } else {
        vec![rep_id]
    };
    for sid in shapes {
        let Some(shape) = get(ents, sid) else { continue };
        if shape.ty != "IFCSHAPEREPRESENTATION" && shape.ty != "IFCTOPOLOGYREPRESENTATION" {
            continue;
        }
        if let Some(list) = arg(shape, 3).and_then(as_list) {
            items.extend(list.iter().filter_map(as_ref));
        }
    }
    items
}

fn polyline_pts(ents: &HashMap<u32, Ent>, id: u32) -> Vec<V3> {
    let Some(e) = get(ents, id) else {
        return Vec::new();
    };
    if e.ty == "IFCPOLYLINE" || e.ty == "IFCINDEXEDPOLYCURVE" {
        if e.ty == "IFCPOLYLINE" {
            return arg(e, 0)
                .and_then(as_list)
                .map(|l| {
                    l.iter()
                        .filter_map(as_ref)
                        .filter_map(|i| point3(ents, i))
                        .collect()
                })
                .unwrap_or_default();
        }
    }
    if e.ty == "IFCCARTESIANPOINTLIST3D" {
        return arg(e, 0)
            .and_then(as_list)
            .map(|rows| {
                rows.iter()
                    .filter_map(|r| {
                        let c = as_list(r)?;
                        Some(V3::new(
                            as_f64(c.first()?)?,
                            as_f64(c.get(1)?)?,
                            c.get(2).and_then(as_f64).unwrap_or(0.0),
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();
    }
    Vec::new()
}

fn profile_loop(ents: &HashMap<u32, Ent>, id: u32) -> Vec<(f64, f64)> {
    let Some(e) = get(ents, id) else {
        return Vec::new();
    };
    match e.ty.as_str() {
        "IFCRECTANGLEPROFILEDEF" => {
            let xdim = arg(e, 3).and_then(as_f64).unwrap_or(1.0);
            let ydim = arg(e, 4).and_then(as_f64).unwrap_or(1.0);
            let hx = xdim * 0.5;
            let hy = ydim * 0.5;
            let mut pts = vec![(-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)];
            if let Some(pid) = arg(e, 2).and_then(as_ref) {
                let m = axis2placement3d(ents, pid);
                pts = pts
                    .into_iter()
                    .map(|(x, y)| {
                        let p = m.transform(V3::new(x, y, 0.0));
                        (p.x, p.y)
                    })
                    .collect();
            }
            pts
        }
        "IFCCIRCLEPROFILEDEF" => {
            let r = arg(e, 3).and_then(as_f64).unwrap_or(0.5);
            let n = 20;
            let mut pts = Vec::new();
            for i in 0..n {
                let a = (i as f64) * std::f64::consts::TAU / (n as f64);
                pts.push((r * a.cos(), r * a.sin()));
            }
            if let Some(pid) = arg(e, 2).and_then(as_ref) {
                let m = axis2placement3d(ents, pid);
                pts = pts
                    .into_iter()
                    .map(|(x, y)| {
                        let p = m.transform(V3::new(x, y, 0.0));
                        (p.x, p.y)
                    })
                    .collect();
            }
            pts
        }
        "IFCARBITRARYCLOSEDPROFILEDEF" | "IFCARBITRARYPROFILEDEFWITHVOIDS" => {
            let curve = arg(e, 2).and_then(as_ref).unwrap_or(0);
            let mut pts: Vec<(f64, f64)> = polyline_pts(ents, curve)
                .into_iter()
                .map(|p| (p.x, p.y))
                .collect();
            if pts.len() >= 2 {
                let a = pts[0];
                let b = *pts.last().unwrap();
                if (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9 {
                    pts.pop();
                }
            }
            pts
        }
        "IFCCOMPOSITEPROFILEDEF" => {
            if let Some(list) = arg(e, 2).and_then(as_list) {
                if let Some(first) = list.first().and_then(as_ref) {
                    return profile_loop(ents, first);
                }
            }
            Vec::new()
        }
        _ => Vec::new(),
    }
}

fn triangulate_fan(mesh: &mut Mesh, pts: &[V3]) {
    if pts.len() < 3 {
        return;
    }
    for i in 1..pts.len() - 1 {
        mesh.push_tri(pts[0], pts[i], pts[i + 1]);
    }
}

fn extrude(mesh: &mut Mesh, loop2: &[(f64, f64)], dir: V3, depth: f64, place: Mat4) {
    if loop2.len() < 3 || !(depth.abs() > 1e-12) {
        return;
    }
    let d = dir.unit().scale(depth);
    let bottom: Vec<V3> = loop2
        .iter()
        .map(|(x, y)| place.transform(V3::new(*x, *y, 0.0)))
        .collect();
    let top: Vec<V3> = loop2
        .iter()
        .map(|(x, y)| place.transform(V3::new(*x, *y, 0.0).add(d)))
        .collect();
    triangulate_fan(mesh, &bottom);
    let mut rev = top.clone();
    rev.reverse();
    triangulate_fan(mesh, &rev);
    let n = loop2.len();
    for i in 0..n {
        let j = (i + 1) % n;
        mesh.push_tri(bottom[i], bottom[j], top[j]);
        mesh.push_tri(bottom[i], top[j], top[i]);
    }
}

fn tessellate_item(ents: &HashMap<u32, Ent>, id: u32, mesh: &mut Mesh, depth: usize) {
    if depth > 24 {
        return;
    }
    let Some(e) = get(ents, id) else { return };
    match e.ty.as_str() {
        "IFCEXTRUDEDAREASOLID" => {
            let profile = arg(e, 0).and_then(as_ref).unwrap_or(0);
            let place = arg(e, 1)
                .and_then(as_ref)
                .map(|i| axis2placement3d(ents, i))
                .unwrap_or_else(Mat4::ident);
            let dir = arg(e, 2)
                .and_then(as_ref)
                .and_then(|i| direction(ents, i))
                .unwrap_or(V3::new(0.0, 0.0, 1.0));
            let depth_v = arg(e, 3).and_then(as_f64).unwrap_or(1.0);
            let loop2 = profile_loop(ents, profile);
            extrude(mesh, &loop2, dir, depth_v, place);
        }
        "IFCFACETEDBREP" | "IFCFACETEDBREPWITHVOIDS" | "IFCSHELLBASEDSURFACEMODEL"
        | "IFCFACEBASEDSURFACEMODEL" => {
            let shells: Vec<u32> = if e.ty.contains("BREP") {
                arg(e, 0).and_then(as_ref).into_iter().collect()
            } else {
                arg(e, 0)
                    .and_then(as_list)
                    .map(|l| l.iter().filter_map(as_ref).collect())
                    .unwrap_or_default()
            };
            for sid in shells {
                tessellate_shell(ents, sid, mesh);
            }
        }
        "IFCTRIANGULATEDFACESET" => {
            let Some(list_id) = arg(e, 0).and_then(as_ref) else {
                return;
            };
            let pts = polyline_pts(ents, list_id);
            if let Some(indices) = arg(e, 3).and_then(as_list) {
                for tri in indices {
                    let Some(ix) = as_list(tri) else { continue };
                    if ix.len() < 3 {
                        continue;
                    }
                    let ia = as_f64(&ix[0]).unwrap_or(0.0) as usize;
                    let ib = as_f64(&ix[1]).unwrap_or(0.0) as usize;
                    let ic = as_f64(&ix[2]).unwrap_or(0.0) as usize;
                    if ia == 0 || ib == 0 || ic == 0 {
                        continue;
                    }
                    if ia <= pts.len() && ib <= pts.len() && ic <= pts.len() {
                        mesh.push_tri(pts[ia - 1], pts[ib - 1], pts[ic - 1]);
                    }
                }
            }
        }
        "IFCPOLYGONALFACESET" => {
            let Some(list_id) = arg(e, 0).and_then(as_ref) else {
                return;
            };
            let pts = polyline_pts(ents, list_id);
            if let Some(faces) = arg(e, 2).and_then(as_list) {
                for fid in faces.iter().filter_map(as_ref) {
                    let Some(face) = get(ents, fid) else { continue };
                    if face.ty != "IFCINDEXEDPOLYGONALFACE" && face.ty != "IFCINDEXEDPOLYGONALFACEWITHVOIDS"
                    {
                        continue;
                    }
                    let Some(ix) = arg(face, 0).and_then(as_list) else {
                        continue;
                    };
                    let ring: Vec<V3> = ix
                        .iter()
                        .filter_map(as_f64)
                        .map(|n| n as usize)
                        .filter(|i| *i >= 1 && *i <= pts.len())
                        .map(|i| pts[i - 1])
                        .collect();
                    triangulate_fan(mesh, &ring);
                }
            }
        }
        "IFCMAPPEDITEM" => {
            let Some(src) = arg(e, 0).and_then(as_ref) else {
                return;
            };
            let Some(map) = get(ents, src) else { return };
            if map.ty != "IFCREPRESENTATIONMAP" {
                return;
            }
            let origin = arg(map, 0)
                .and_then(as_ref)
                .map(|i| axis2placement3d(ents, i))
                .unwrap_or_else(Mat4::ident);
            let mut local = Mesh::new();
            if let Some(rid) = arg(map, 1).and_then(as_ref) {
                if let Some(shape) = get(ents, rid) {
                    if let Some(list) = arg(shape, 3).and_then(as_list) {
                        for item in list.iter().filter_map(as_ref) {
                            tessellate_item(ents, item, &mut local, depth + 1);
                        }
                    }
                }
            }
            let target = arg(e, 1)
                .and_then(as_ref)
                .map(|i| cartesian_operator(ents, i))
                .unwrap_or_else(Mat4::ident);
            let xform = target.mul(origin);
            apply_mesh_transform(&local, xform, mesh);
        }
        "IFCBOOLEANCLIPPINGRESULT" | "IFCBOOLEANRESULT" => {
            if let Some(first) = arg(e, 1).and_then(as_ref) {
                tessellate_item(ents, first, mesh, depth + 1);
            }
        }
        "IFCSWEPTDISKSOLID" => {
            // Aproximação por cilindro ao longo da diretriz, suficiente para tubos.
            let radius = arg(e, 1).and_then(as_f64).unwrap_or(0.1);
            if let Some(directrix) = arg(e, 0).and_then(as_ref) {
                let pts = polyline_pts(ents, directrix);
                sweep_disk(mesh, &pts, radius);
            }
        }
        "IFCBOUNDINGBOX" => {
            let corner = arg(e, 0)
                .and_then(as_ref)
                .and_then(|i| point3(ents, i))
                .unwrap_or(V3::new(0.0, 0.0, 0.0));
            let dx = arg(e, 1).and_then(as_f64).unwrap_or(1.0);
            let dy = arg(e, 2).and_then(as_f64).unwrap_or(1.0);
            let dz = arg(e, 3).and_then(as_f64).unwrap_or(1.0);
            box_mesh(mesh, corner, dx, dy, dz, Mat4::ident());
        }
        "IFCPOLYLINE" => {
            let pts = polyline_pts(ents, id);
            if pts.len() >= 2 {
                for w in pts.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let n = V3::new(0.0, 0.0, 0.05);
                    mesh.push_tri(a, b, b.add(n));
                    mesh.push_tri(a, b.add(n), a.add(n));
                }
            }
        }
        _ => {}
    }
}

fn tessellate_shell(ents: &HashMap<u32, Ent>, id: u32, mesh: &mut Mesh) {
    let Some(e) = get(ents, id) else { return };
    let faces: Vec<u32> = if e.ty == "IFCCLOSEDSHELL" || e.ty == "IFCOPENSHELL" || e.ty == "IFCCONNECTEDFACESET"
    {
        arg(e, 0)
            .and_then(as_list)
            .map(|l| l.iter().filter_map(as_ref).collect())
            .unwrap_or_default()
    } else if e.ty == "IFCFACE" {
        vec![id]
    } else {
        arg(e, 0)
            .and_then(as_list)
            .map(|l| l.iter().filter_map(as_ref).collect())
            .unwrap_or_default()
    };
    for fid in faces {
        let Some(face) = get(ents, fid) else { continue };
        if face.ty != "IFCFACE" {
            tessellate_shell(ents, fid, mesh);
            continue;
        }
        let Some(bounds) = arg(face, 0).and_then(as_list) else {
            continue;
        };
        for b in bounds.iter().filter_map(as_ref) {
            let Some(bound) = get(ents, b) else { continue };
            let Some(loop_id) = arg(bound, 0).and_then(as_ref) else {
                continue;
            };
            let Some(lp) = get(ents, loop_id) else { continue };
            if lp.ty != "IFCPOLYLOOP" {
                continue;
            }
            let pts: Vec<V3> = arg(lp, 0)
                .and_then(as_list)
                .map(|l| {
                    l.iter()
                        .filter_map(as_ref)
                        .filter_map(|i| point3(ents, i))
                        .collect()
                })
                .unwrap_or_default();
            triangulate_fan(mesh, &pts);
        }
    }
}

fn cartesian_operator(ents: &HashMap<u32, Ent>, id: u32) -> Mat4 {
    let Some(e) = get(ents, id) else {
        return Mat4::ident();
    };
    if e.ty != "IFCCARTESIANTRANSFORMATIONOPERATOR3D"
        && e.ty != "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM"
    {
        return Mat4::ident();
    }
    let origin = arg(e, 2)
        .and_then(as_ref)
        .and_then(|i| point3(ents, i))
        .unwrap_or(V3::new(0.0, 0.0, 0.0));
    let x = arg(e, 0)
        .and_then(as_ref)
        .and_then(|i| direction(ents, i))
        .unwrap_or(V3::new(1.0, 0.0, 0.0));
    let y = arg(e, 1)
        .and_then(as_ref)
        .and_then(|i| direction(ents, i))
        .unwrap_or(V3::new(0.0, 1.0, 0.0));
    let z = arg(e, 4)
        .and_then(as_ref)
        .and_then(|i| direction(ents, i))
        .unwrap_or_else(|| x.cross(y).unit());
    let scale = arg(e, 3).and_then(as_f64).unwrap_or(1.0);
    Mat4::from_axes(origin, x.scale(scale), y.scale(scale), z.scale(scale))
}

fn apply_mesh_transform(src: &Mesh, m: Mat4, dst: &mut Mesh) {
    let mut pts = Vec::new();
    for i in (0..src.positions.len()).step_by(3) {
        let p = m.transform(V3::new(
            src.positions[i] as f64,
            src.positions[i + 1] as f64,
            src.positions[i + 2] as f64,
        ));
        pts.push(p);
    }
    for t in src.indices.chunks(3) {
        if t.len() < 3 {
            continue;
        }
        let a = t[0] as usize;
        let b = t[1] as usize;
        let c = t[2] as usize;
        if a < pts.len() && b < pts.len() && c < pts.len() {
            dst.push_tri(pts[a], pts[b], pts[c]);
        }
    }
}

fn sweep_disk(mesh: &mut Mesh, pts: &[V3], radius: f64) {
    if pts.len() < 2 || !(radius > 0.0) {
        return;
    }
    let n = 10;
    for w in pts.windows(2) {
        let a = w[0];
        let b = w[1];
        let dir = b.sub(a).unit();
        let helper = if dir.z.abs() < 0.9 {
            V3::new(0.0, 0.0, 1.0)
        } else {
            V3::new(1.0, 0.0, 0.0)
        };
        let x = dir.cross(helper).unit();
        let y = dir.cross(x).unit();
        for i in 0..n {
            let a0 = (i as f64) * std::f64::consts::TAU / n as f64;
            let a1 = ((i + 1) as f64) * std::f64::consts::TAU / n as f64;
            let r0 = x.scale(radius * a0.cos()).add(y.scale(radius * a0.sin()));
            let r1 = x.scale(radius * a1.cos()).add(y.scale(radius * a1.sin()));
            mesh.push_tri(a.add(r0), a.add(r1), b.add(r1));
            mesh.push_tri(a.add(r0), b.add(r1), b.add(r0));
        }
    }
}

fn box_mesh(mesh: &mut Mesh, origin: V3, dx: f64, dy: f64, dz: f64, place: Mat4) {
    let p = |x, y, z| place.transform(origin.add(V3::new(x, y, z)));
    let v = [
        p(0.0, 0.0, 0.0),
        p(dx, 0.0, 0.0),
        p(dx, dy, 0.0),
        p(0.0, dy, 0.0),
        p(0.0, 0.0, dz),
        p(dx, 0.0, dz),
        p(dx, dy, dz),
        p(0.0, dy, dz),
    ];
    let faces = [
        [0, 1, 2, 3],
        [4, 7, 6, 5],
        [0, 4, 5, 1],
        [1, 5, 6, 2],
        [2, 6, 7, 3],
        [3, 7, 4, 0],
    ];
    for f in faces {
        mesh.push_tri(v[f[0]], v[f[1]], v[f[2]]);
        mesh.push_tri(v[f[0]], v[f[2]], v[f[3]]);
    }
}

fn scale_mesh(mesh: &mut Mesh, s: f64) {
    if (s - 1.0).abs() < 1e-15 {
        return;
    }
    for v in &mut mesh.positions {
        *v = (*v as f64 * s) as f32;
    }
}

fn tessellate_product(model: &Model, id: u32, lod: u32) -> Mesh {
    let Some(prod) = get(&model.ents, id) else {
        return Mesh::new();
    };
    let place = arg(prod, 5)
        .and_then(as_ref)
        .and_then(|pid| local_placement(&model.ents, pid, 0).ok())
        .unwrap_or_else(Mat4::ident);
    let mut local = Mesh::new();
    if lod == 0 {
        // LOD grosseiro: caixa envolvente depois da tessellação completa em cache local.
    }
    for item in representation_items(&model.ents, prod) {
        tessellate_item(&model.ents, item, &mut local, 0);
    }
    scale_mesh(&mut local, model.length_to_m);
    let mut world = Mesh::new();
    apply_mesh_transform(&local, place_scaled(place, model.length_to_m), &mut world);
    if lod == 0 {
        if let Some(bb) = world.bbox() {
            let mut coarse = Mesh::new();
            box_mesh(
                &mut coarse,
                V3::new(bb[0], bb[1], bb[2]),
                bb[3] - bb[0],
                bb[4] - bb[1],
                bb[5] - bb[2],
                Mat4::ident(),
            );
            return coarse;
        }
    }
    world
}

fn place_scaled(place: Mat4, s: f64) -> Mat4 {
    let mut m = place;
    m.m[12] *= s;
    m.m[13] *= s;
    m.m[14] *= s;
    m
}

fn guid_ok(s: &str) -> bool {
    s.len() == 22 && s.bytes().all(|b| GUID_ALPHABET.contains(&b))
}

fn make_guid(n: u64) -> String {
    let mut x = n.wrapping_mul(0x9E3779B97F4A7C15).wrapping_add(0xA5A5);
    let mut out = String::with_capacity(22);
    for _ in 0..22 {
        out.push(GUID_ALPHABET[(x % 64) as usize] as char);
        x = x.wrapping_mul(6364136223846793005).wrapping_add(1);
    }
    out
}

fn build_catalog(model: &Model) -> Value {
    let types = product_types();
    let psets = collect_psets(&model.ents);
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut contained: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut parent_of: HashMap<u32, u32> = HashMap::new();
    for e in model.ents.values() {
        if e.ty == "IFCRELAGGREGATES" {
            if let (Some(parent), Some(list)) = (arg(e, 4).and_then(as_ref), arg(e, 5).and_then(as_list))
            {
                for c in list.iter().filter_map(as_ref) {
                    children.entry(parent).or_default().push(c);
                    parent_of.insert(c, parent);
                }
            }
        }
        if e.ty == "IFCRELCONTAINEDINSPATIALSTRUCTURE" {
            if let (Some(list), Some(host)) = (arg(e, 4).and_then(as_list), arg(e, 5).and_then(as_ref))
            {
                for c in list.iter().filter_map(as_ref) {
                    contained.entry(host).or_default().push(c);
                    parent_of.insert(c, host);
                }
            }
        }
    }
    let project_id = model
        .ents
        .iter()
        .find(|(_, e)| e.ty == "IFCPROJECT")
        .map(|(id, _)| *id);

    fn node(
        id: u32,
        model: &Model,
        children: &HashMap<u32, Vec<u32>>,
        contained: &HashMap<u32, Vec<u32>>,
        types: &HashSet<&str>,
    ) -> Value {
        let e = &model.ents[&id];
        let name = arg(e, 2).and_then(as_str).unwrap_or("").to_string();
        let guid = arg(e, 0).and_then(as_str).unwrap_or("").to_string();
        let mut kids = Vec::new();
        if let Some(cs) = children.get(&id) {
            for c in cs {
                if model.ents.contains_key(c) {
                    kids.push(node(*c, model, children, contained, types));
                }
            }
        }
        if let Some(cs) = contained.get(&id) {
            for c in cs {
                if model.ents.contains_key(c) {
                    kids.push(node(*c, model, children, contained, types));
                }
            }
        }
        json!({
            "id": id,
            "class": e.ty,
            "name": name,
            "guid": guid,
            "children": kids,
        })
    }

    let tree = if let Some(pid) = project_id {
        node(pid, model, &children, &contained, &types)
    } else {
        json!({ "id": 0, "class": "IFCPROJECT", "name": "IFC", "guid": "", "children": [] })
    };

    let mut elements = Vec::new();
    let mut class_counts: HashMap<String, usize> = HashMap::new();
    for (id, e) in &model.ents {
        if !types.contains(e.ty.as_str()) {
            continue;
        }
        if spatial_rank(&e.ty) < 9 && e.ty != "IFCSPACE" {
            // still list spatial nodes as selectable
        }
        *class_counts.entry(e.ty.clone()).or_insert(0) += 1;
        let name = arg(e, 2).and_then(as_str).unwrap_or("").to_string();
        let guid = arg(e, 0).and_then(as_str).unwrap_or("").to_string();
        let storey = parent_of.get(id).copied();
        let storey_name = storey
            .and_then(|s| model.ents.get(&s))
            .and_then(|se| arg(se, 2).and_then(as_str))
            .unwrap_or("")
            .to_string();
        let mesh = tessellate_product(model, *id, 1);
        let bb = mesh.bbox();
        elements.push(json!({
            "id": id,
            "guid": guid,
            "class": e.ty,
            "name": name,
            "storeyId": storey,
            "storey": storey_name,
            "spatial": spatial_rank(&e.ty) < 9,
            "triangles": mesh.indices.len() / 3,
            "bbox": bb,
            "psets": psets.get(id).cloned().unwrap_or_default(),
        }));
    }

    json!({
        "ok": true,
        "nan": 0,
        "schema": model.schema,
        "lengthToMetre": model.length_to_m,
        "entityCount": model.ents.len(),
        "elementCount": elements.len(),
        "crs": model.crs_name,
        "georef": model.georef.as_ref().map(|g| json!({
            "hasMapConversion": true,
            "eastings": g.eastings,
            "northings": g.northings,
            "orthogonalHeight": g.height,
            "xAxisAbscissa": g.abscissa,
            "xAxisOrdinate": g.ordinate,
            "scale": g.scale,
            "crs": model.crs_name,
        })).unwrap_or(json!({ "hasMapConversion": false })),
        "classCounts": class_counts,
        "tree": tree,
        "elements": elements,
    })
}

pub fn api_ifc_open(bytes: &[u8]) -> String {
    let text = match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => String::from_utf8_lossy(bytes).into_owned(),
    };
    let (schema, ents) = match parse_step(&text) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let length_to_m = length_unit(&ents);
    if !(length_to_m.is_finite() && length_to_m > 0.0) {
        return fail("unidade de comprimento IFC inválida");
    }
    let (georef, crs_name) = read_georef(&ents);
    let mut model = Model {
        schema,
        ents,
        length_to_m,
        georef,
        crs_name,
        catalog: json!({}),
    };
    let catalog = build_catalog(&model);
    model.catalog = catalog.clone();
    MODEL.with(|slot| *slot.borrow_mut() = Some(model));
    catalog.to_string()
}

pub fn api_ifc_mesh(id: u32, lod: u32) -> String {
    MODEL.with(|slot| {
        let guard = slot.borrow();
        let Some(model) = guard.as_ref() else {
            return fail("nenhum modelo IFC aberto");
        };
        let mesh = tessellate_product(model, id, lod);
        if mesh.indices.is_empty() {
            return json!({ "ok": true, "id": id, "positions": [], "indices": [], "triangles": 0 }).to_string();
        }
        json!({
            "ok": true,
            "nan": 0,
            "id": id,
            "lod": lod,
            "positions": mesh.positions,
            "indices": mesh.indices,
            "triangles": mesh.indices.len() / 3,
        })
        .to_string()
    })
}

pub fn api_ifc_mesh_batch(ids_json: &str, lod: u32) -> String {
    let ids: Vec<u32> = match serde_json::from_str(ids_json) {
        Ok(v) => v,
        Err(e) => return fail(&format!("lista de ids inválida: {e}")),
    };
    MODEL.with(|slot| {
        let guard = slot.borrow();
        let Some(model) = guard.as_ref() else {
            return fail("nenhum modelo IFC aberto");
        };
        let mut meshes = Vec::new();
        for id in ids {
            let mesh = tessellate_product(model, id, lod);
            meshes.push(json!({
                "id": id,
                "positions": mesh.positions,
                "indices": mesh.indices,
                "triangles": mesh.indices.len() / 3,
            }));
        }
        json!({ "ok": true, "nan": 0, "meshes": meshes }).to_string()
    })
}

#[derive(Deserialize)]
struct GeorefIn {
    x: f64,
    y: f64,
    z: f64,
    eastings: f64,
    northings: f64,
    #[serde(default)]
    height: f64,
    #[serde(default = "one")]
    abscissa: f64,
    #[serde(default)]
    ordinate: f64,
    #[serde(default = "one")]
    scale: f64,
    #[serde(default)]
    rotation_deg: f64,
}

fn one() -> f64 {
    1.0
}

pub fn api_bim_georef(body: &str) -> String {
    let input: GeorefIn = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(&format!("JSON de georreferência inválido: {e}")),
    };
    if ![input.x, input.y, input.z, input.eastings, input.northings, input.height]
        .iter()
        .all(|v| v.is_finite())
    {
        return fail("coordenada de georreferência não finita");
    }
    if !(input.scale.is_finite() && input.scale > 0.0) {
        return fail("escala de georreferência inválida");
    }
    let (abscissa, ordinate) = if input.rotation_deg.abs() > 0.0 {
        let r = input.rotation_deg.to_radians();
        (r.cos(), r.sin())
    } else {
        (input.abscissa, input.ordinate)
    };
    if !((abscissa * abscissa + ordinate * ordinate) > 1e-16) {
        return fail("eixo X de MapConversion nulo");
    }
    let g = MapConv {
        eastings: input.eastings,
        northings: input.northings,
        height: input.height,
        abscissa,
        ordinate,
        scale: input.scale,
    };
    let p = apply_map_conversion(input.x, input.y, input.z, &g);
    json!({ "ok": true, "nan": 0, "e": p.x, "n": p.y, "h": p.z }).to_string()
}

#[derive(Deserialize)]
struct ThresholdIn {
    value: f64,
    #[serde(default)]
    warn: Option<f64>,
    #[serde(default)]
    alert: Option<f64>,
    #[serde(default = "rising_true")]
    rising: bool,
}

fn rising_true() -> bool {
    true
}

pub fn sensor_level(value: f64, warn: Option<f64>, alert: Option<f64>, rising: bool) -> &'static str {
    if !value.is_finite() {
        return "invalid";
    }
    if rising {
        if let Some(a) = alert {
            if value >= a {
                return "alert";
            }
        }
        if let Some(w) = warn {
            if value >= w {
                return "warn";
            }
        }
    } else {
        if let Some(a) = alert {
            if value <= a {
                return "alert";
            }
        }
        if let Some(w) = warn {
            if value <= w {
                return "warn";
            }
        }
    }
    "ok"
}

pub fn api_twin_threshold(body: &str) -> String {
    let input: ThresholdIn = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(&format!("JSON de limiar inválido: {e}")),
    };
    if !input.value.is_finite() {
        return fail("valor de sensor não finito");
    }
    if let (Some(w), Some(a)) = (input.warn, input.alert) {
        if input.rising && w > a {
            return fail("limiar de aviso acima do alerta");
        }
        if !input.rising && w < a {
            return fail("limiar de aviso abaixo do alerta");
        }
    }
    let level = sensor_level(input.value, input.warn, input.alert, input.rising);
    json!({ "ok": true, "nan": 0, "level": level, "value": input.value }).to_string()
}

fn xml_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "''")
}

#[derive(Deserialize)]
struct ExportItem {
    class: String,
    name: String,
    #[serde(default)]
    guid: String,
    #[serde(default)]
    props: HashMap<String, String>,
    #[serde(default)]
    positions: Vec<f64>,
    #[serde(default)]
    indices: Vec<u32>,
    #[serde(default)]
    polyline: Vec<[f64; 3]>,
}

#[derive(Deserialize)]
struct ExportIn {
    name: String,
    crs: String,
    eastings: f64,
    northings: f64,
    height: f64,
    items: Vec<ExportItem>,
}

pub fn api_ifc_export(body: &str) -> String {
    let input: ExportIn = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(&format!("JSON de exportação IFC inválido: {e}")),
    };
    if input.items.is_empty() {
        return fail("nenhum objeto para exportar em IFC");
    }
    match write_ifc4(&input) {
        Ok(text) => json!({
            "ok": true,
            "nan": 0,
            "schema": "IFC4",
            "bytes": text.len(),
            "ifc": text,
        })
        .to_string(),
        Err(e) => fail(&e),
    }
}

fn write_ifc4(input: &ExportIn) -> Result<String, String> {
    if ![input.eastings, input.northings, input.height]
        .iter()
        .all(|v| v.is_finite())
    {
        return Err("origem de exportação não finita".into());
    }
    let mut id = 1u32;
    let mut next = || {
        let v = id;
        id += 1;
        v
    };
    let mut lines = Vec::new();
    let org = next();
    let app = next();
    let person = next();
    let po = next();
    let owner = next();
    let unit_len = next();
    let unit_area = next();
    let unit_vol = next();
    let unit_ang = next();
    let units = next();
    let origin = next();
    let axis = next();
    let world = next();
    let context = next();
    let project = next();
    let site = next();
    let crs = next();
    let map = next();
    let site_place = next();
    lines.push(format!("#{org}=IFCORGANIZATION($,'GeoCAD Civil',$,$,$);"));
    lines.push(format!(
        "#{app}=IFCAPPLICATION(#{org},'2.3.3','GeoCAD Civil','GeoCAD');"
    ));
    lines.push(format!("#{person}=IFCPERSON($,'PUC Minas',$,$,$,$,$,$);"));
    lines.push(format!("#{po}=IFCPERSONANDORGANIZATION(#{person},#{org},$);"));
    lines.push(format!(
        "#{owner}=IFCOWNERHISTORY(#{po},#{app},$,.ADDED.,$,$,$,0);"
    ));
    lines.push(format!(
        "#{unit_len}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);"
    ));
    lines.push(format!("#{unit_area}=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);"));
    lines.push(format!(
        "#{unit_vol}=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);"
    ));
    lines.push(format!("#{unit_ang}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);"));
    lines.push(format!(
        "#{units}=IFCUNITASSIGNMENT((#{unit_len},#{unit_area},#{unit_vol},#{unit_ang}));"
    ));
    lines.push(format!("#{origin}=IFCCARTESIANPOINT((0.,0.,0.));"));
    lines.push(format!("#{axis}=IFCAXIS2PLACEMENT3D(#{origin},$,$);"));
    lines.push(format!("#{world}=IFCLOCALPLACEMENT($,#{axis});"));
    lines.push(format!(
        "#{context}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#{axis},$);"
    ));
    let pg = make_guid(1);
    lines.push(format!(
        "#{project}=IFCPROJECT('{pg}',#{owner},'{}',$,$,$,$,(#{context}),#{units});",
        xml_escape(&input.name)
    ));
    let sg = make_guid(2);
    lines.push(format!(
        "#{site}=IFCSITE('{sg}',#{owner},'Site',$,$,#{site_place},$,$,.ELEMENT.,$,$,$,$,$);"
    ));
    lines.push(format!("#{site_place}=IFCLOCALPLACEMENT($,#{axis});"));
    lines.push(format!(
        "#{crs}=IFCPROJECTEDCRS('{}',$,$,$,$,$,$);",
        xml_escape(&input.crs)
    ));
    lines.push(format!(
        "#{map}=IFCMAPCONVERSION(#{context},#{crs},{:.6},{:.6},{:.6},1.,0.,1.);",
        input.eastings, input.northings, input.height
    ));
    let rel_agg = next();
    lines.push(format!(
        "#{rel_agg}=IFCRELAGGREGATES('{}',#{owner},$,$,#{project},(#{site}));",
        make_guid(3)
    ));

    let mut product_ids = Vec::new();
    let mut nguid = 10u64;
    for item in &input.items {
        nguid += 1;
        let guid = if guid_ok(&item.guid) {
            item.guid.clone()
        } else {
            make_guid(nguid)
        };
        let class = sanitize_class(&item.class);
        let place = next();
        let place_axis = next();
        let place_pt = next();
        lines.push(format!("#{place_pt}=IFCCARTESIANPOINT((0.,0.,0.));"));
        lines.push(format!("#{place_axis}=IFCAXIS2PLACEMENT3D(#{place_pt},$,$);"));
        lines.push(format!("#{place}=IFCLOCALPLACEMENT(#{site_place},#{place_axis});"));

        let mut shape_id = None;
        if item.positions.len() >= 9 && item.indices.len() >= 3 {
            let mut pts = Vec::new();
            for p in item.positions.chunks(3) {
                if p.len() < 3 || !p.iter().all(|v| v.is_finite()) {
                    return Err("malha de exportação com coordenada inválida".into());
                }
                pts.push(format!("({:.5},{:.5},{:.5})", p[0], p[1], p[2]));
            }
            let list = next();
            lines.push(format!(
                "#{list}=IFCCARTESIANPOINTLIST3D(({}));",
                pts.join(",")
            ));
            let mut faces = Vec::new();
            for t in item.indices.chunks(3) {
                if t.len() < 3 {
                    continue;
                }
                faces.push(format!("({},{},{})", t[0] + 1, t[1] + 1, t[2] + 1));
            }
            let faceset = next();
            lines.push(format!(
                "#{faceset}=IFCTRIANGULATEDFACESET(#{list},$,.T.,({}),$);",
                faces.join(",")
            ));
            let shape = next();
            lines.push(format!(
                "#{shape}=IFCSHAPEREPRESENTATION(#{context},'Body','Tessellation',(#{faceset}));"
            ));
            let def = next();
            lines.push(format!(
                "#{def}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));"
            ));
            shape_id = Some(def);
        } else if item.polyline.len() >= 2 {
            let mut prefs = Vec::new();
            for p in &item.polyline {
                if !p.iter().all(|v| v.is_finite()) {
                    return Err("polilinha de exportação inválida".into());
                }
                let pid = next();
                lines.push(format!(
                    "#{pid}=IFCCARTESIANPOINT(({:.5},{:.5},{:.5}));",
                    p[0], p[1], p[2]
                ));
                prefs.push(format!("#{pid}"));
            }
            let poly = next();
            lines.push(format!("#{poly}=IFCPOLYLINE(({}));", prefs.join(",")));
            let shape = next();
            lines.push(format!(
                "#{shape}=IFCSHAPEREPRESENTATION(#{context},'Axis','Curve3D',(#{poly}));"
            ));
            let def = next();
            lines.push(format!(
                "#{def}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));"
            ));
            shape_id = Some(def);
        }
        let prod = next();
        let shape_ref = shape_id
            .map(|s| format!("#{s}"))
            .unwrap_or_else(|| "$".into());
        lines.push(product_line(
            &class,
            prod,
            &guid,
            owner,
            &item.name,
            place,
            &shape_ref,
        ));
        product_ids.push(prod);

        if !item.props.is_empty() {
            let mut pref = Vec::new();
            for (k, v) in &item.props {
                let pid = next();
                lines.push(format!(
                    "#{pid}=IFCPROPERTYSINGLEVALUE('{}',$,IFCTEXT('{}'),$);",
                    xml_escape(k),
                    xml_escape(v)
                ));
                pref.push(format!("#{pid}"));
            }
            let pset = next();
            lines.push(format!(
                "#{pset}=IFCPROPERTYSET('{}',#{owner},'Pset_GeoCAD',$,({}));",
                make_guid(nguid + 5000),
                pref.join(",")
            ));
            let rel = next();
            lines.push(format!(
                "#{rel}=IFCRELDEFINESBYPROPERTIES('{}',#{owner},$,$,(#{prod}),#{pset});",
                make_guid(nguid + 8000)
            ));
        }
    }
    if !product_ids.is_empty() {
        let rel = next();
        let list = product_ids
            .iter()
            .map(|i| format!("#{i}"))
            .collect::<Vec<_>>()
            .join(",");
        lines.push(format!(
            "#{rel}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',#{owner},$,$,({list}),#{site});",
            make_guid(4)
        ));
    }

    let mut out = String::new();
    out.push_str("ISO-10303-21;\nHEADER;\n");
    out.push_str("FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\n");
    out.push_str("FILE_NAME('geocad-civil.ifc','2026-01-01T00:00:00',('GeoCAD Civil'),('Grupo CNPq de Geocolaboracao/Geovisualizacao — PUC Minas'),'GeoCAD Civil 2.3.3','GeoCAD Civil','');\n");
    out.push_str("FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
    for line in lines {
        out.push_str(&line);
        out.push('\n');
    }
    out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    if !out.contains("FILE_SCHEMA(('IFC4'))") || !out.contains("IFCPROJECT") || !out.contains("IFCSITE")
    {
        return Err("exportação IFC violou o contrato de schema".into());
    }
    Ok(out)
}

fn sanitize_class(class: &str) -> String {
    let up = class.trim().to_ascii_uppercase();
    match up.as_str() {
        "IFCALIGNMENT" | "IFCROAD" | "IFCPIPESEGMENT" | "IFCGEOGRAPHICELEMENT" | "IFCCIVILELEMENT"
        | "IFCSITE" | "IFCBUILDINGELEMENTPROXY" | "IFCWALL" | "IFCSLAB" | "IFCANNOTATION"
        | "IFCSPACE" => up,
        _ => "IFCBUILDINGELEMENTPROXY".into(),
    }
}

fn product_line(
    class: &str,
    id: u32,
    guid: &str,
    owner: u32,
    name: &str,
    place: u32,
    shape: &str,
) -> String {
    let n = xml_escape(name);
    match class {
        "IFCALIGNMENT" => format!(
            "#{id}=IFCALIGNMENT('{guid}',#{owner},'{n}',$,$,#{place},{shape},$);"
        ),
        "IFCROAD" => format!(
            "#{id}=IFCROAD('{guid}',#{owner},'{n}',$,$,#{place},{shape},$,.ELEMENT.);"
        ),
        "IFCPIPESEGMENT" => format!(
            "#{id}=IFCPIPESEGMENT('{guid}',#{owner},'{n}',$,$,#{place},{shape},$,.NOTDEFINED.);"
        ),
        "IFCGEOGRAPHICELEMENT" => format!(
            "#{id}=IFCGEOGRAPHICELEMENT('{guid}',#{owner},'{n}',$,$,#{place},{shape},$,.TERRAIN.);"
        ),
        "IFCANNOTATION" => format!(
            "#{id}=IFCANNOTATION('{guid}',#{owner},'{n}',$,$,#{place},{shape});"
        ),
        "IFCSPACE" => format!(
            "#{id}=IFCSPACE('{guid}',#{owner},'{n}',$,$,#{place},{shape},$,.ELEMENT.,.INTERNAL.);"
        ),
        _ => format!(
            "#{id}=IFCBUILDINGELEMENTPROXY('{guid}',#{owner},'{n}',$,$,#{place},{shape},$,.NOTDEFINED.);"
        ),
    }
}

pub fn api_ifc_sample() -> String {
    json!({ "ok": true, "ifc": sample_building_ifc() }).to_string()
}

pub fn sample_building_ifc() -> String {
    // Edificação de operação 16 x 10 m, dois pavimentos, georreferenciada em SIRGAS 2000 / UTM 23S.
    let mut id = 1u32;
    let mut n = || {
        let v = id;
        id += 1;
        v
    };
    let mut lines: Vec<String> = Vec::new();
    let owner_org = n();
    let owner_app = n();
    let owner_person = n();
    let owner_po = n();
    let owner = n();
    lines.push(format!("#{owner_org}=IFCORGANIZATION($,'GeoCAD Civil',$,$,$);"));
    lines.push(format!(
        "#{owner_app}=IFCAPPLICATION(#{owner_org},'2.3.3','GeoCAD Civil','GeoCAD');"
    ));
    lines.push(format!("#{owner_person}=IFCPERSON($,'Laudares',$,$,$,$,$,$);"));
    lines.push(format!(
        "#{owner_po}=IFCPERSONANDORGANIZATION(#{owner_person},#{owner_org},$);"
    ));
    lines.push(format!(
        "#{owner}=IFCOWNERHISTORY(#{owner_po},#{owner_app},$,.ADDED.,$,$,$,0);"
    ));
    let u_len = n();
    let u_asg = n();
    lines.push(format!("#{u_len}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);"));
    lines.push(format!("#{u_asg}=IFCUNITASSIGNMENT((#{u_len}));"));
    let p0 = n();
    let axis = n();
    lines.push(format!("#{p0}=IFCCARTESIANPOINT((0.,0.,0.));"));
    lines.push(format!("#{axis}=IFCAXIS2PLACEMENT3D(#{p0},$,$);"));
    let ctx = n();
    lines.push(format!(
        "#{ctx}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#{axis},$);"
    ));
    let project = n();
    lines.push(format!(
        "#{project}=IFCPROJECT('{}',#{owner},'Gemeo digital drenagem',$,$,$,$,(#{ctx}),#{u_asg});",
        make_guid(101)
    ));
    let site_place = n();
    lines.push(format!("#{site_place}=IFCLOCALPLACEMENT($,#{axis});"));
    let site = n();
    lines.push(format!(
        "#{site}=IFCSITE('{}',#{owner},'Sitio da bacia',$,$,#{site_place},$,$,.ELEMENT.,$,$,$,$,$);",
        make_guid(102)
    ));
    let bldg_place = n();
    lines.push(format!("#{bldg_place}=IFCLOCALPLACEMENT(#{site_place},#{axis});"));
    let building = n();
    lines.push(format!(
        "#{building}=IFCBUILDING('{}',#{owner},'Casa de operacao',$,$,#{bldg_place},$,$,.ELEMENT.,$,$,$);",
        make_guid(103)
    ));
    let storey0_pt = n();
    let storey0_ax = n();
    let storey0_pl = n();
    lines.push(format!("#{storey0_pt}=IFCCARTESIANPOINT((0.,0.,0.));"));
    lines.push(format!("#{storey0_ax}=IFCAXIS2PLACEMENT3D(#{storey0_pt},$,$);"));
    lines.push(format!(
        "#{storey0_pl}=IFCLOCALPLACEMENT(#{bldg_place},#{storey0_ax});"
    ));
    let storey0 = n();
    lines.push(format!(
        "#{storey0}=IFCBUILDINGSTOREY('{}',#{owner},'Terreo',$,$,#{storey0_pl},$,$,.ELEMENT.,0.);",
        make_guid(104)
    ));
    let storey1_pt = n();
    let storey1_ax = n();
    let storey1_pl = n();
    lines.push(format!("#{storey1_pt}=IFCCARTESIANPOINT((0.,0.,3.2));"));
    lines.push(format!("#{storey1_ax}=IFCAXIS2PLACEMENT3D(#{storey1_pt},$,$);"));
    lines.push(format!(
        "#{storey1_pl}=IFCLOCALPLACEMENT(#{bldg_place},#{storey1_ax});"
    ));
    let storey1 = n();
    lines.push(format!(
        "#{storey1}=IFCBUILDINGSTOREY('{}',#{owner},'Pavimento 1',$,$,#{storey1_pl},$,$,.ELEMENT.,3.2);",
        make_guid(105)
    ));

    let mut products_s0 = Vec::new();
    let mut products_s1 = Vec::new();
    let mut pset_links: Vec<(u32, String, Vec<(String, String)>)> = Vec::new();

    let add_box = |n: &mut dyn FnMut() -> u32,
                       lines: &mut Vec<String>,
                       class: &str,
                       name: &str,
                       storey_pl: u32,
                       x: f64,
                       y: f64,
                       z: f64,
                       dx: f64,
                       dy: f64,
                       dz: f64,
                       guid_n: u64|
     -> u32 {
        let pt = n();
        let ax = n();
        let pl = n();
        lines.push(format!("#{pt}=IFCCARTESIANPOINT(({x:.3},{y:.3},{z:.3}));"));
        lines.push(format!("#{ax}=IFCAXIS2PLACEMENT3D(#{pt},$,$);"));
        lines.push(format!("#{pl}=IFCLOCALPLACEMENT(#{storey_pl},#{ax});"));
        let p2 = n();
        let a2 = n();
        lines.push(format!("#{p2}=IFCCARTESIANPOINT((0.,0.));"));
        lines.push(format!("#{a2}=IFCAXIS2PLACEMENT2D(#{p2},$);"));
        let prof = n();
        lines.push(format!(
            "#{prof}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{a2},{dx:.3},{dy:.3});"
        ));
        let solid_pt = n();
        let solid_ax = n();
        lines.push(format!("#{solid_pt}=IFCCARTESIANPOINT((0.,0.,0.));"));
        lines.push(format!("#{solid_ax}=IFCAXIS2PLACEMENT3D(#{solid_pt},$,$);"));
        let dir = n();
        lines.push(format!("#{dir}=IFCDIRECTION((0.,0.,1.));"));
        let solid = n();
        lines.push(format!(
            "#{solid}=IFCEXTRUDEDAREASOLID(#{prof},#{solid_ax},#{dir},{dz:.3});"
        ));
        let shape = n();
        lines.push(format!(
            "#{shape}=IFCSHAPEREPRESENTATION(#{ctx},'Body','SweptSolid',(#{solid}));"
        ));
        let def = n();
        lines.push(format!("#{def}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));"));
        let prod = n();
        let extra = if class == "IFCSLAB" {
            ",.FLOOR."
        } else if class == "IFCROOF" {
            ",.NOTDEFINED."
        } else {
            ""
        };
        if class == "IFCWINDOW" || class == "IFCDOOR" {
            lines.push(format!(
                "#{prod}={class}('{}',#{owner},'{name}',$,$,#{pl},#{def},$,{dy:.3},{dz:.3});",
                make_guid(guid_n)
            ));
        } else if class == "IFCSLAB" || class == "IFCROOF" {
            lines.push(format!(
                "#{prod}={class}('{}',#{owner},'{name}',$,$,#{pl},#{def},$ {extra});",
                make_guid(guid_n)
            ));
        } else {
            lines.push(format!(
                "#{prod}={class}('{}',#{owner},'{name}',$,$,#{pl},#{def},$);",
                make_guid(guid_n)
            ));
        }
        prod
    };

    // Terreo
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCSLAB", "Laje terreo", storey0_pl, 0.0, 0.0, 0.0, 16.0, 10.0, 0.25, 201,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede sul", storey0_pl, 0.0, -4.85, 0.25, 16.0, 0.3, 2.95, 202,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede norte", storey0_pl, 0.0, 4.85, 0.25, 16.0, 0.3, 2.95, 203,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede oeste", storey0_pl, -7.85, 0.0, 0.25, 0.3, 9.4, 2.95, 204,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede leste", storey0_pl, 7.85, 0.0, 0.25, 0.3, 9.4, 2.95, 205,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCDOOR", "Porta principal", storey0_pl, 0.0, -4.85, 0.25, 1.2, 0.12, 2.2, 206,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCWINDOW", "Janela sul A", storey0_pl, -4.5, -4.85, 1.1, 1.6, 0.08, 1.2, 207,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCWINDOW", "Janela sul B", storey0_pl, 4.5, -4.85, 1.1, 1.6, 0.08, 1.2, 208,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCCOLUMN", "Pilar SO", storey0_pl, -7.4, -4.4, 0.25, 0.35, 0.35, 2.95, 209,
    ));
    products_s0.push(add_box(
        &mut n, &mut lines, "IFCCOLUMN", "Pilar SE", storey0_pl, 7.4, -4.4, 0.25, 0.35, 0.35, 2.95, 210,
    ));

    products_s1.push(add_box(
        &mut n, &mut lines, "IFCSLAB", "Laje piso 1", storey1_pl, 0.0, 0.0, 0.0, 16.0, 10.0, 0.22, 211,
    ));
    products_s1.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede sul P1", storey1_pl, 0.0, -4.85, 0.22, 16.0, 0.3, 2.8, 212,
    ));
    products_s1.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede norte P1", storey1_pl, 0.0, 4.85, 0.22, 16.0, 0.3, 2.8, 213,
    ));
    products_s1.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede oeste P1", storey1_pl, -7.85, 0.0, 0.22, 0.3, 9.4, 2.8, 214,
    ));
    products_s1.push(add_box(
        &mut n, &mut lines, "IFCWALL", "Parede leste P1", storey1_pl, 7.85, 0.0, 0.22, 0.3, 9.4, 2.8, 215,
    ));
    products_s1.push(add_box(
        &mut n, &mut lines, "IFCWINDOW", "Janela norte P1", storey1_pl, 0.0, 4.85, 1.0, 2.2, 0.08, 1.3, 216,
    ));
    products_s1.push(add_box(
        &mut n, &mut lines, "IFCROOF", "Cobertura", storey1_pl, 0.0, 0.0, 3.02, 16.6, 10.6, 0.28, 217,
    ));

    // Casa de bombas ao lado
    let pump_pl_pt = n();
    let pump_ax = n();
    let pump_pl = n();
    lines.push(format!("#{pump_pl_pt}=IFCCARTESIANPOINT((14.,-2.,0.));"));
    lines.push(format!("#{pump_ax}=IFCAXIS2PLACEMENT3D(#{pump_pl_pt},$,$);"));
    lines.push(format!(
        "#{pump_pl}=IFCLOCALPLACEMENT(#{bldg_place},#{pump_ax});"
    ));
    let pump = add_box(
        &mut n, &mut lines, "IFCBUILDINGELEMENTPROXY", "Casa de bombas", pump_pl, 0.0, 0.0, 0.0, 4.0, 3.2, 2.6,
        218,
    );
    products_s0.push(pump);

    pset_links.push((
        products_s0[0],
        "Pset_SlabCommon".into(),
        vec![
            ("LoadBearing".into(), "TRUE".into()),
            ("Material".into(), "Concreto C30".into()),
        ],
    ));
    pset_links.push((
        products_s0[5],
        "Pset_DoorCommon".into(),
        vec![("FireRating".into(), "P-60".into()), ("IsExternal".into(), "TRUE".into())],
    ));
    pset_links.push((
        pump,
        "Pset_GeoCAD".into(),
        vec![
            ("Asset".into(), "Bomba B-01".into()),
            ("Sensor".into(), "Q-01".into()),
        ],
    ));

    for (prod, pname, props) in pset_links {
        let mut prefs = Vec::new();
        for (k, v) in props {
            let pid = n();
            lines.push(format!(
                "#{pid}=IFCPROPERTYSINGLEVALUE('{k}',$,IFCTEXT('{v}'),$);"
            ));
            prefs.push(format!("#{pid}"));
        }
        let pset = n();
        lines.push(format!(
            "#{pset}=IFCPROPERTYSET('{}',#{owner},'{pname}',$,({}));",
            make_guid(prod as u64 + 900),
            prefs.join(",")
        ));
        let rel = n();
        lines.push(format!(
            "#{rel}=IFCRELDEFINESBYPROPERTIES('{}',#{owner},$,$,(#{prod}),#{pset});",
            make_guid(prod as u64 + 1900)
        ));
    }

    let rel1 = n();
    lines.push(format!(
        "#{rel1}=IFCRELAGGREGATES('{}',#{owner},$,$,#{project},(#{site}));",
        make_guid(301)
    ));
    let rel2 = n();
    lines.push(format!(
        "#{rel2}=IFCRELAGGREGATES('{}',#{owner},$,$,#{site},(#{building}));",
        make_guid(302)
    ));
    let rel3 = n();
    lines.push(format!(
        "#{rel3}=IFCRELAGGREGATES('{}',#{owner},$,$,#{building},(#{storey0},#{storey1}));",
        make_guid(303)
    ));
    let list0 = products_s0
        .iter()
        .map(|i| format!("#{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let rel4 = n();
    lines.push(format!(
        "#{rel4}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',#{owner},$,$,({list0}),#{storey0});",
        make_guid(304)
    ));
    let list1 = products_s1
        .iter()
        .map(|i| format!("#{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let rel5 = n();
    lines.push(format!(
        "#{rel5}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',#{owner},$,$,({list1}),#{storey1});",
        make_guid(305)
    ));

    let crs = n();
    let mapc = n();
    lines.push(format!(
        "#{crs}=IFCPROJECTEDCRS('EPSG:31983','SIRGAS 2000 / UTM zone 23S',$,$,$,$,$);"
    ));
    // Rotação ~12 graus: XAxisAbscissa/Ordinate
    let rot = 12.0_f64.to_radians();
    lines.push(format!(
        "#{mapc}=IFCMAPCONVERSION(#{ctx},#{crs},612468.000,7798268.000,822.400,{:.8},{:.8},1.);",
        rot.cos(),
        rot.sin()
    ));

    let mut out = String::from("ISO-10303-21;\nHEADER;\n");
    out.push_str("FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\n");
    out.push_str("FILE_NAME('gemeo-digital-edificacao.ifc','2026-12-07T12:00:00',('GeoCAD Civil'),('Grupo CNPq PUC Minas'),'GeoCAD Civil','GeoCAD Civil','');\n");
    out.push_str("FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
    for line in lines {
        out.push_str(&line);
        out.push('\n');
    }
    out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    out
}

pub fn synthetic_ifc(elements: usize) -> String {
    let mut input = ExportIn {
        name: format!("bench-{elements}"),
        crs: "EPSG:31983".into(),
        eastings: 612400.0,
        northings: 7798200.0,
        height: 820.0,
        items: Vec::new(),
    };
    for i in 0..elements {
        let x = (i % 40) as f64 * 4.0;
        let y = (i / 40) as f64 * 4.0;
        let mut positions = Vec::new();
        let dx = 3.0;
        let dy = 3.0;
        let dz = 3.0;
        let corners = [
            [x, y, 0.0],
            [x + dx, y, 0.0],
            [x + dx, y + dy, 0.0],
            [x, y + dy, 0.0],
            [x, y, dz],
            [x + dx, y, dz],
            [x + dx, y + dy, dz],
            [x, y + dy, dz],
        ];
        for c in corners {
            positions.extend(c);
        }
        let indices = vec![
            0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3,
            3, 7, 4, 3, 4, 0,
        ];
        input.items.push(ExportItem {
            class: "IFCBUILDINGELEMENTPROXY".into(),
            name: format!("E{i}"),
            guid: make_guid(1000 + i as u64),
            props: HashMap::from([("Index".into(), i.to_string())]),
            positions,
            indices,
            polyline: Vec::new(),
        });
    }
    write_ifc4(&input).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_sample_building() {
        let ifc = sample_building_ifc();
        let raw = api_ifc_open(ifc.as_bytes());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{raw}");
        assert_eq!(v["schema"], "IFC4");
        assert!(v["elementCount"].as_u64().unwrap() >= 18);
        assert_eq!(v["georef"]["hasMapConversion"], true);
        assert!((v["georef"]["eastings"].as_f64().unwrap() - 612468.0).abs() < 1e-6);
        let names: Vec<String> = v["elements"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["name"].as_str().map(|s| s.to_string()))
            .collect();
        assert!(names.iter().any(|n| n.contains("Parede sul")));
        let wall = v["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["name"] == "Parede sul")
            .unwrap();
        assert!(wall["triangles"].as_u64().unwrap() >= 12);
        let slab = v["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["name"] == "Laje terreo")
            .unwrap();
        let props = slab["psets"][0]["properties"].as_array().unwrap();
        let load = props.iter().find(|p| p["name"] == "LoadBearing").unwrap();
        let material = props.iter().find(|p| p["name"] == "Material").unwrap();
        assert_eq!(load["value"], "TRUE");
        assert_eq!(material["value"], "Concreto C30");
    }

    #[test]
    fn typed_property_values_and_quantities() {
        let ifc = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCAXIS2PLACEMENT3D(#2,$,$);
#4=IFCLOCALPLACEMENT($,#3);
#5=IFCCARTESIANPOINT((0.,0.));
#6=IFCAXIS2PLACEMENT2D(#5,$);
#7=IFCRECTANGLEPROFILEDEF(.AREA.,$,#6,2.,1.);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCEXTRUDEDAREASOLID(#7,#3,#8,3.);
#10=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#9));
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#3,$);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));
#13=IFCWALL('0123456789ABCDEFGHIJKL',$,'Muro',$,$,#4,#12,$);
#20=IFCPROPERTYSINGLEVALUE('Label',$,IFCLABEL('Parede sul'),$);
#21=IFCPROPERTYSINGLEVALUE('Ident',$,IFCIDENTIFIER('W-01'),$);
#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCTEXT('Carga permanente'),$);
#23=IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(3.2),$);
#24=IFCPROPERTYSINGLEVALUE('External',$,IFCBOOLEAN(.T.),$);
#25=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(0.2),$);
#26=IFCPROPERTYSINGLEVALUE('Flag',$,IFCLOGICAL(.F.),$);
#27=IFCPROPERTYSINGLEVALUE('Count',$,IFCINTEGER(4),$);
#28=IFCPROPERTYSET('1123456789ABCDEFGHIJKL',$,'Pset_WallCommon',$,(#20,#21,#22,#23,#24,#25,#26,#27));
#29=IFCRELDEFINESBYPROPERTIES('2123456789ABCDEFGHIJKL',$,$,$,(#13),#28);
#30=IFCQUANTITYLENGTH('Length',$,$,4.5,$);
#31=IFCQUANTITYAREA('NetArea',$,$,12.0,$);
#32=IFCQUANTITYVOLUME('NetVolume',$,$,2.4,$);
#33=IFCELEMENTQUANTITY('3123456789ABCDEFGHIJKL',$,'Qto_WallBaseQuantities',$,$,(#30,#31,#32));
#34=IFCRELDEFINESBYPROPERTIES('4123456789ABCDEFGHIJKL',$,$,$,(#13),#33);
ENDSEC;
END-ISO-10303-21;
"#;
        let raw = api_ifc_open(ifc.as_bytes());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{raw}");
        let wall = v["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["name"] == "Muro")
            .unwrap();
        let psets = wall["psets"].as_array().unwrap();
        let props: Vec<(String, String)> = psets
            .iter()
            .flat_map(|p| p["properties"].as_array().cloned().unwrap_or_default())
            .map(|p| {
                (
                    p["name"].as_str().unwrap_or("").to_string(),
                    p["value"].as_str().unwrap_or("").to_string(),
                )
            })
            .collect();
        let get = |name: &str| {
            props
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.as_str())
                .unwrap_or("")
        };
        assert_eq!(get("Label"), "Parede sul");
        assert_eq!(get("Ident"), "W-01");
        assert_eq!(get("Note"), "Carga permanente");
        assert_eq!(get("Height"), "3.2");
        assert_eq!(get("External"), "TRUE");
        assert_eq!(get("Width"), "0.2");
        assert_eq!(get("Flag"), "FALSE");
        assert_eq!(get("Count"), "4");
        assert_eq!(get("Length"), "4.5");
        assert_eq!(get("NetArea"), "12");
        assert_eq!(get("NetVolume"), "2.4");
        assert!(props.iter().all(|(_, value)| !value.is_empty()));
    }

    #[test]
    fn georef_rotation_and_scale() {
        let body = json!({
            "x": 10.0, "y": 0.0, "z": 2.0,
            "eastings": 1000.0, "northings": 2000.0, "height": 50.0,
            "rotation_deg": 90.0, "scale": 2.0
        })
        .to_string();
        let raw = api_bim_georef(&body);
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{raw}");
        // 90 deg: (x,y) -> (-y, x) then scale 2: (10,0) -> (0, 20)
        assert!((v["e"].as_f64().unwrap() - 1000.0).abs() < 1e-6);
        assert!((v["n"].as_f64().unwrap() - 2020.0).abs() < 1e-6);
        assert!((v["h"].as_f64().unwrap() - 54.0).abs() < 1e-6);
    }

    #[test]
    fn export_roundtrip() {
        let body = json!({
            "name": "roundtrip",
            "crs": "EPSG:31983",
            "eastings": 612400.0,
            "northings": 7798200.0,
            "height": 820.0,
            "items": [{
                "class": "IFCPIPESEGMENT",
                "name": "Tubo DN300",
                "props": { "DN": "300" },
                "positions": [0.0,0.0,0.0, 2.0,0.0,0.0, 2.0,1.0,0.0, 0.0,1.0,0.0, 0.0,0.0,1.0, 2.0,0.0,1.0, 2.0,1.0,1.0, 0.0,1.0,1.0],
                "indices": [0,1,2, 0,2,3, 4,6,5, 4,7,6]
            }]
        })
        .to_string();
        let raw = api_ifc_export(&body);
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{raw}");
        let ifc = v["ifc"].as_str().unwrap();
        assert!(ifc.contains("FILE_SCHEMA(('IFC4'))"));
        assert!(ifc.contains("IFCPIPESEGMENT"));
        let opened = api_ifc_open(ifc.as_bytes());
        let o: Value = serde_json::from_str(&opened).unwrap();
        assert_eq!(o["ok"], true, "{opened}");
        let names: Vec<&str> = o["elements"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["name"].as_str())
            .collect();
        assert!(names.iter().any(|n| *n == "Tubo DN300"));
        let pipe = o["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["name"] == "Tubo DN300")
            .unwrap();
        assert!(pipe["triangles"].as_u64().unwrap() >= 4);
        let psets = pipe["psets"].as_array().unwrap();
        assert!(!psets.is_empty());
        let dn = psets[0]["properties"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == "DN")
            .unwrap();
        assert_eq!(dn["value"], "300");
    }

    #[test]
    fn threshold_logic() {
        assert_eq!(sensor_level(1.2, Some(1.0), Some(1.5), true), "warn");
        assert_eq!(sensor_level(1.6, Some(1.0), Some(1.5), true), "alert");
        assert_eq!(sensor_level(0.4, Some(1.0), Some(1.5), true), "ok");
        let raw = api_twin_threshold(&json!({"value": 1.7, "warn": 1.1, "alert": 1.5, "rising": true}).to_string());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["level"], "alert");
        let bad = api_twin_threshold(&json!({"value": 1.0, "warn": 2.0, "alert": 1.0, "rising": true}).to_string());
        let b: Value = serde_json::from_str(&bad).unwrap();
        assert_eq!(b["ok"], false);
    }

    #[test]
    fn millimetre_units() {
        let ifc = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCAXIS2PLACEMENT3D(#2,$,$);
#4=IFCLOCALPLACEMENT($,#3);
#5=IFCCARTESIANPOINT((0.,0.));
#6=IFCAXIS2PLACEMENT2D(#5,$);
#7=IFCRECTANGLEPROFILEDEF(.AREA.,$,#6,2000.,1000.);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCEXTRUDEDAREASOLID(#7,#3,#8,3000.);
#10=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#9));
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#3,$);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));
#13=IFCWALL('0123456789ABCDEFGHIJKL',$,'Muro',$,$,#4,#12,$);
ENDSEC;
END-ISO-10303-21;
"#;
        let raw = api_ifc_open(ifc.as_bytes());
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["ok"], true, "{raw}");
        assert!((v["lengthToMetre"].as_f64().unwrap() - 0.001).abs() < 1e-12);
        let wall = v["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["class"] == "IFCWALL")
            .unwrap();
        let bb = wall["bbox"].as_array().unwrap();
        let dx = bb[3].as_f64().unwrap() - bb[0].as_f64().unwrap();
        assert!((dx - 2.0).abs() < 1e-3, "dx={dx}");
    }
}
