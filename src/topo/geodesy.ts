/** Geodésia do GeoCAD Topo: elipsoides, SGL, UTM/LTM/RTM e datum. */

export interface Ellipsoid {
  a: number;
  f: number;
}

export const GRS80: Ellipsoid = { a: 6378137, f: 1 / 298.257222101 };
export const SAD69_ELLIPSOID: Ellipsoid = { a: 6378160, f: 1 / 298.25 };
export const HAYFORD: Ellipsoid = { a: 6378388, f: 1 / 297 };

export interface Geodetic {
  lat: number;
  lon: number;
  h: number;
}

export interface Ecef {
  x: number;
  y: number;
  z: number;
}

export interface LocalEnu {
  e: number;
  n: number;
  u: number;
}

const DEG = Math.PI / 180;

function finite(n: number, what: string): number {
  if (!Number.isFinite(n)) throw new Error(`${what} não é finito`);
  return n;
}

export function e2(ell: Ellipsoid): number {
  return ell.f * (2 - ell.f);
}

export function geodeticToEcef(g: Geodetic, ell: Ellipsoid = GRS80): Ecef {
  const lat = finite(g.lat, "latitude") * DEG;
  const lon = finite(g.lon, "longitude") * DEG;
  const h = finite(g.h, "altitude");
  const sin = Math.sin(lat);
  const cos = Math.cos(lat);
  const n = ell.a / Math.sqrt(1 - e2(ell) * sin * sin);
  return {
    x: (n + h) * cos * Math.cos(lon),
    y: (n + h) * cos * Math.sin(lon),
    z: (n * (1 - e2(ell)) + h) * sin,
  };
}

export function ecefToGeodetic(p: Ecef, ell: Ellipsoid = GRS80): Geodetic {
  const x = finite(p.x, "X");
  const y = finite(p.y, "Y");
  const z = finite(p.z, "Z");
  const lon = Math.atan2(y, x);
  const pxy = Math.hypot(x, y);
  let lat = Math.atan2(z, pxy * (1 - e2(ell)));
  let h = 0;
  for (let i = 0; i < 12; i++) {
    const sin = Math.sin(lat);
    const n = ell.a / Math.sqrt(1 - e2(ell) * sin * sin);
    h = pxy / Math.cos(lat) - n;
    const next = Math.atan2(z, pxy * (1 - (e2(ell) * n) / (n + h)));
    if (Math.abs(next - lat) < 1e-14) {
      lat = next;
      break;
    }
    lat = next;
  }
  return { lat: lat / DEG, lon: lon / DEG, h };
}

/** Translação geocêntrica (Molodensky simplificado / parâmetros IBGE de 3 translações). */
export function translateDatum(g: Geodetic, from: Ellipsoid, to: Ellipsoid, d: Ecef): Geodetic {
  const p = geodeticToEcef(g, from);
  return ecefToGeodetic({ x: p.x + d.x, y: p.y + d.y, z: p.z + d.z }, to);
}

export const SAD69_TO_SIRGAS: Ecef = { x: -67.35, y: 3.88, z: -38.22 };
export const SIRGAS_TO_SAD69: Ecef = { x: 67.35, y: -3.88, z: 38.22 };
/** Parâmetros de 3 translações usados como reserva quando a grade NTv2 não cobre o ponto. Fonte: EPSG 6193 / prática ProGriD. */
export const CORREGO_TO_SIRGAS: Ecef = { x: -206.05, y: 168.28, z: -3.82 };
export const SIRGAS_TO_CORREGO: Ecef = { x: 206.05, y: -168.28, z: 3.82 };

export function sad69ToSirgas(g: Geodetic): Geodetic {
  return translateDatum(g, SAD69_ELLIPSOID, GRS80, SAD69_TO_SIRGAS);
}

export function sirgasToSad69(g: Geodetic): Geodetic {
  return translateDatum(g, GRS80, SAD69_ELLIPSOID, SIRGAS_TO_SAD69);
}

export function corregoToSirgas(g: Geodetic): Geodetic {
  return translateDatum(g, HAYFORD, GRS80, CORREGO_TO_SIRGAS);
}

export function sirgasToCorrego(g: Geodetic): Geodetic {
  return translateDatum(g, GRS80, HAYFORD, SIRGAS_TO_CORREGO);
}

/** Origem do SGL: média das coordenadas geodésicas da parcela (INCRA). */
export function meanGeodetic(points: Geodetic[]): Geodetic {
  if (!points.length) throw new Error("parcela sem vértices");
  let lat = 0;
  let lon = 0;
  let h = 0;
  for (const p of points) {
    lat += finite(p.lat, "latitude");
    lon += finite(p.lon, "longitude");
    h += finite(p.h, "altitude");
  }
  const n = points.length;
  return { lat: lat / n, lon: lon / n, h: h / n };
}

/** Geocêntricas → locais (e, n, u), Manual Técnico de Posicionamento, item 9.1. */
export function ecefToLocal(p: Ecef, origin: Geodetic, ell: Ellipsoid = GRS80): LocalEnu {
  const o = geodeticToEcef(origin, ell);
  const dx = p.x - o.x;
  const dy = p.y - o.y;
  const dz = p.z - o.z;
  const lat = origin.lat * DEG;
  const lon = origin.lon * DEG;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);
  return {
    e: -so * dx + co * dy,
    n: -sl * co * dx - sl * so * dy + cl * dz,
    u: cl * co * dx + cl * so * dy + sl * dz,
  };
}

export function localToEcef(enu: LocalEnu, origin: Geodetic, ell: Ellipsoid = GRS80): Ecef {
  const o = geodeticToEcef(origin, ell);
  const lat = origin.lat * DEG;
  const lon = origin.lon * DEG;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);
  const dx = -so * enu.e - sl * co * enu.n + cl * co * enu.u;
  const dy = co * enu.e - sl * so * enu.n + cl * so * enu.u;
  const dz = cl * enu.n + sl * enu.u;
  return { x: o.x + dx, y: o.y + dy, z: o.z + dz };
}

export function geodeticToLocal(g: Geodetic, origin: Geodetic, ell: Ellipsoid = GRS80): LocalEnu {
  return ecefToLocal(geodeticToEcef(g, ell), origin, ell);
}

export function localToGeodetic(enu: LocalEnu, origin: Geodetic, ell: Ellipsoid = GRS80): Geodetic {
  return ecefToGeodetic(localToEcef(enu, origin, ell), ell);
}

export function gaussArea(ring: { e: number; n: number }[]): number {
  if (ring.length < 3) throw new Error("polígono SGL precisa de 3 vértices");
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.e * b.n - b.e * a.n;
  }
  const area = Math.abs(sum) / 2;
  if (!Number.isFinite(area)) throw new Error("área SGL inválida");
  return area;
}

export function ringPerimeter(ring: { e: number; n: number }[]): number {
  let p = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    p += Math.hypot(b.e - a.e, b.n - a.n);
  }
  return p;
}

export interface SglResult {
  origin: Geodetic;
  local: LocalEnu[];
  areaM2: number;
  areaHa: number;
  perimeterM: number;
}

export function sglArea(vertices: Geodetic[], ell: Ellipsoid = GRS80): SglResult {
  const origin = meanGeodetic(vertices);
  const local = vertices.map((v) => geodeticToLocal(v, origin, ell));
  const areaM2 = gaussArea(local);
  return {
    origin,
    local,
    areaM2,
    areaHa: areaM2 / 10000,
    perimeterM: ringPerimeter(local),
  };
}

export interface TmSpec {
  lon0: number;
  k0: number;
  falseEasting: number;
  falseNorthingSouth: number;
  falseNorthingNorth: number;
}

export function utmSpec(zone: number): TmSpec {
  return {
    lon0: (zone - 1) * 6 - 180 + 3,
    k0: 0.9996,
    falseEasting: 500000,
    falseNorthingSouth: 10000000,
    falseNorthingNorth: 0,
  };
}

/** LTM: fusos de 1°, MC nos meios graus (…, −48,5°, −47,5°, …), NBR 13133. */
export function ltmZone(lon: number): number {
  return Math.floor(lon + 180) + 1;
}

export function ltmSpec(lon: number): TmSpec & { zone: number } {
  const zone = ltmZone(lon);
  return {
    zone,
    lon0: -180 + zone - 0.5,
    k0: 0.999995,
    falseEasting: 200000,
    falseNorthingSouth: 5000000,
    falseNorthingNorth: 0,
  };
}

/** RTM: fusos de 2°, MC ímpar (…, −51°, −49°, …), NBR 13133. */
export function rtmZone(lon: number): number {
  return Math.floor((lon + 180) / 2) + 1;
}

export function rtmSpec(lon: number): TmSpec & { zone: number } {
  const zone = rtmZone(lon);
  return {
    zone,
    lon0: -180 + (zone - 1) * 2 + 1,
    k0: 0.999995,
    falseEasting: 400000,
    falseNorthingSouth: 5000000,
    falseNorthingNorth: 0,
  };
}

function meridianArc(lat: number, ell: Ellipsoid): number {
  const e2v = e2(ell);
  const e4 = e2v * e2v;
  const e6 = e4 * e2v;
  return (
    ell.a *
    ((1 - e2v / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat -
      ((3 * e2v) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat) -
      ((35 * e6) / 3072) * Math.sin(6 * lat))
  );
}

export function geodeticToTm(latDeg: number, lonDeg: number, spec: TmSpec, ell: Ellipsoid = GRS80): { x: number; y: number } {
  const lat = finite(latDeg, "latitude") * DEG;
  const lon = finite(lonDeg, "longitude") * DEG;
  const lon0 = spec.lon0 * DEG;
  const e2v = e2(ell);
  const ep2 = e2v / (1 - e2v);
  const sin = Math.sin(lat);
  const cos = Math.cos(lat);
  const tan = Math.tan(lat);
  const n = ell.a / Math.sqrt(1 - e2v * sin * sin);
  const t = tan * tan;
  const c = ep2 * cos * cos;
  const a = (lon - lon0) * cos;
  const m = meridianArc(lat, ell);
  const x =
    spec.k0 *
      n *
      (a + ((1 - t + c) * a ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * a ** 5) / 120) +
    spec.falseEasting;
  let y =
    spec.k0 *
    (m +
      n *
        tan *
        ((a * a) / 2 + ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24 + ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * a ** 6) / 720));
  y += latDeg < 0 ? spec.falseNorthingSouth : spec.falseNorthingNorth;
  if (![x, y].every(Number.isFinite)) throw new Error("projeção TM inválida");
  return { x, y };
}

export function tmToGeodetic(x: number, y: number, spec: TmSpec, south: boolean, ell: Ellipsoid = GRS80): { lat: number; lon: number } {
  const e2v = e2(ell);
  const ep2 = e2v / (1 - e2v);
  const x0 = finite(x, "E") - spec.falseEasting;
  let y0 = finite(y, "N");
  if (south) y0 -= spec.falseNorthingSouth;
  else y0 -= spec.falseNorthingNorth;
  const m = y0 / spec.k0;
  const mu = m / (ell.a * (1 - e2v / 4 - (3 * e2v * e2v) / 64 - (5 * e2v ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - e2v)) / (1 + Math.sqrt(1 - e2v));
  const fp =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
  const sin = Math.sin(fp);
  const cos = Math.cos(fp);
  const tan = Math.tan(fp);
  const c1 = ep2 * cos * cos;
  const t1 = tan * tan;
  const n1 = ell.a / Math.sqrt(1 - e2v * sin * sin);
  const r1 = (ell.a * (1 - e2v)) / (1 - e2v * sin * sin) ** 1.5;
  const d = x0 / (n1 * spec.k0);
  const lat =
    fp -
    ((n1 * tan) / r1) *
      ((d * d) / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6) / 720);
  const lon =
    spec.lon0 * DEG +
    (d - ((1 + 2 * t1 + c1) * d ** 3) / 6 + ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5) / 120) / cos;
  return { lat: lat / DEG, lon: lon / DEG };
}

export function utmZoneOf(lon: number): number {
  return Math.floor((lon + 180) / 6) + 1;
}

export function geodeticToUtm(lat: number, lon: number, zone = utmZoneOf(lon), ell: Ellipsoid = GRS80): { x: number; y: number; zone: number } {
  const p = geodeticToTm(lat, lon, utmSpec(zone), ell);
  return { ...p, zone };
}

export function utmToGeodetic(x: number, y: number, zone: number, south = true, ell: Ellipsoid = GRS80): { lat: number; lon: number } {
  return tmToGeodetic(x, y, utmSpec(zone), south, ell);
}

export function geodeticToLtm(lat: number, lon: number, ell: Ellipsoid = GRS80): { x: number; y: number; zone: number; lon0: number } {
  const spec = ltmSpec(lon);
  const p = geodeticToTm(lat, lon, spec, ell);
  return { ...p, zone: spec.zone, lon0: spec.lon0 };
}

export function ltmToGeodetic(x: number, y: number, zone: number, south = true, ell: Ellipsoid = GRS80): { lat: number; lon: number } {
  const spec: TmSpec = {
    lon0: -180 + zone - 0.5,
    k0: 0.999995,
    falseEasting: 200000,
    falseNorthingSouth: 5000000,
    falseNorthingNorth: 0,
  };
  return tmToGeodetic(x, y, spec, south, ell);
}

export function geodeticToRtm(lat: number, lon: number, ell: Ellipsoid = GRS80): { x: number; y: number; zone: number; lon0: number } {
  const spec = rtmSpec(lon);
  const p = geodeticToTm(lat, lon, spec, ell);
  return { ...p, zone: spec.zone, lon0: spec.lon0 };
}

export function rtmToGeodetic(x: number, y: number, zone: number, south = true, ell: Ellipsoid = GRS80): { lat: number; lon: number } {
  const spec: TmSpec = {
    lon0: -180 + (zone - 1) * 2 + 1,
    k0: 0.999995,
    falseEasting: 400000,
    falseNorthingSouth: 5000000,
    falseNorthingNorth: 0,
  };
  return tmToGeodetic(x, y, spec, south, ell);
}

export function dms(deg: number, digits = 3): string {
  const sign = deg < 0 ? "-" : "";
  const a = Math.abs(deg);
  const d = Math.floor(a);
  const mFloat = (a - d) * 60;
  const m = Math.floor(mFloat);
  const s = (mFloat - m) * 60;
  return `${sign}${d}°${String(m).padStart(2, "0")}'${s.toFixed(digits).padStart(digits + 3, "0")}"`;
}

export function azimuthDistance(a: { e: number; n: number }, b: { e: number; n: number }): { azimuth: number; distance: number } {
  const de = b.e - a.e;
  const dn = b.n - a.n;
  const distance = Math.hypot(de, dn);
  if (distance === 0) throw new Error("segmento nulo");
  let azimuth = (Math.atan2(de, dn) * 180) / Math.PI;
  if (azimuth < 0) azimuth += 360;
  return { azimuth, distance };
}

export function planarArea(ring: { x: number; y: number }[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}
