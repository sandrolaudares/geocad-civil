import proj4 from "proj4";
import type { XY } from "./types";

const A = 6378137;
const F = 1 / 298.257222101;
const K0 = 0.9996;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);

const SIRGAS_UTM: Record<string, number> = {
  "EPSG:31978": 18,
  "EPSG:31979": 19,
  "EPSG:31980": 20,
  "EPSG:31981": 21,
  "EPSG:31982": 22,
  "EPSG:31983": 23,
  "EPSG:31984": 24,
  "EPSG:31985": 25,
};

const registered = new Set<string>();

function sirgasUtmDef(zone: number): string {
  return `+proj=utm +zone=${zone} +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`;
}

function wgsUtmDef(zone: number, south: boolean): string {
  return `+proj=utm +zone=${zone} +${south ? "south" : "north"} +datum=WGS84 +units=m +no_defs`;
}

function ensureDef(id: string, def: string): void {
  if (registered.has(id)) return;
  proj4.defs(id, def);
  registered.add(id);
}

function registerKnown(): void {
  ensureDef("EPSG:4326", "+proj=longlat +datum=WGS84 +no_defs");
  ensureDef("EPSG:4269", "+proj=longlat +datum=NAD83 +no_defs");
  ensureDef("EPSG:4674", "+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs");
  ensureDef("EPSG:3857", "+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs");
  ensureDef(
    "EPSG:3089",
    "+proj=lcc +lat_1=37.08333333333334 +lat_2=38.66666666666666 +lat_0=36.33333333333334 +lon_0=-85.75 +x_0=1500000 +y_0=999999.9998983998 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs",
  );
  ensureDef(
    "EPSG:3088",
    "+proj=lcc +lat_1=37.08333333333334 +lat_2=38.66666666666666 +lat_0=36.33333333333334 +lon_0=-85.75 +x_0=1500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  );
  for (const [epsg, zone] of Object.entries(SIRGAS_UTM)) ensureDef(epsg, sirgasUtmDef(zone));
  for (let zone = 1; zone <= 60; zone++) {
    ensureDef(`EPSG:${32600 + zone}`, wgsUtmDef(zone, false));
    ensureDef(`EPSG:${32700 + zone}`, wgsUtmDef(zone, true));
  }
}

registerKnown();

export function utmZone(epsg: string): number | null {
  return SIRGAS_UTM[epsg] ?? null;
}

export function isGeographic(epsg: string): boolean {
  return epsg === "EPSG:4326" || epsg === "EPSG:4269" || epsg === "EPSG:4674";
}

function centralMeridian(zone: number): number {
  return ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
}

export function lonLatToUtm(lonDeg: number, latDeg: number, zone: number): XY {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const lon0 = centralMeridian(zone);
  const sin = Math.sin(lat);
  const cos = Math.cos(lat);
  const tan = Math.tan(lat);
  const n = A / Math.sqrt(1 - E2 * sin * sin);
  const t = tan * tan;
  const c = EP2 * cos * cos;
  const a = (lon - lon0) * cos;
  const m =
    A *
    ((1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256) * lat -
      ((3 * E2) / 8 + (3 * E2 * E2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * lat) +
      ((15 * E2 * E2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * lat) -
      ((35 * E2 ** 3) / 3072) * Math.sin(6 * lat));
  const x =
    K0 *
      n *
      (a +
        ((1 - t + c) * a ** 3) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * EP2) * a ** 5) / 120) +
    500000;
  let y =
    K0 *
    (m +
      n *
        tan *
        (a * a / 2 +
          ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * EP2) * a ** 6) / 720));
  if (latDeg < 0) y += 10000000;
  return { x, y };
}

export function utmToLonLat(x: number, y: number, zone: number, south = true): { lon: number; lat: number } {
  const x0 = x - 500000;
  let y0 = y;
  if (south) y0 -= 10000000;
  const m = y0 / K0;
  const mu = m / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const fp =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
  const sin = Math.sin(fp);
  const cos = Math.cos(fp);
  const tan = Math.tan(fp);
  const c1 = EP2 * cos * cos;
  const t1 = tan * tan;
  const n1 = A / Math.sqrt(1 - E2 * sin * sin);
  const r1 = (A * (1 - E2)) / (1 - E2 * sin * sin) ** 1.5;
  const d = x0 / (n1 * K0);
  const lat =
    fp -
    ((n1 * tan) / r1) *
      (d * d / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6) / 720);
  const lon =
    centralMeridian(zone) +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5) / 120) /
      cos;
  return { lon: (lon * 180) / Math.PI, lat: (lat * 180) / Math.PI };
}

export function normalizeCrsId(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  const epsg = text.match(/EPSG[:\s]*(\d{4,5})/i);
  if (epsg) return `EPSG:${epsg[1]}`;
  if (/^EPSG:\d+$/i.test(text)) return text.toUpperCase();
  return text;
}

function wktBlock(wkt: string, keyword: string): string | null {
  const start = wkt.search(new RegExp(`${keyword}\\s*\\[`, "i"));
  if (start < 0) return null;
  const open = wkt.indexOf("[", start);
  let depth = 0;
  for (let i = open; i < wkt.length; i++) {
    if (wkt[i] === "[") depth++;
    else if (wkt[i] === "]") {
      depth--;
      if (depth === 0) return wkt.slice(start, i + 1);
    }
  }
  return null;
}

function lastEpsg(block: string): string | null {
  const matches = [...block.matchAll(/AUTHORITY\s*\[\s*"EPSG"\s*,\s*"(\d+)"\s*\]/gi)];
  return matches.length ? `EPSG:${matches[matches.length - 1][1]}` : null;
}

export function crsFromWkt(wkt: string | null | undefined): string | null {
  if (!wkt) return null;
  for (const keyword of ["PROJCS", "PROJCRS", "GEOGCS", "GEOGCRS"]) {
    const block = wktBlock(wkt, keyword);
    const code = block ? lastEpsg(block) : null;
    if (code) return code;
  }
  const named = wkt.match(/Kentucky Single Zone/i);
  if (named) return /US survey foot|foot_us|us-ft/i.test(wkt) ? "EPSG:3089" : "EPSG:3088";
  return lastEpsg(wkt);
}

export function registerCrs(id: string, def: string): void {
  ensureDef(id, def);
}

export function crsDefinition(id: string): string | null {
  registerKnown();
  if (registered.has(id) || proj4.defs(id)) return id;
  if (id.startsWith("+proj=") || /^(PROJCS|GEOGCS|PROJCRS|GEOGCRS|COMPD_CS)/i.test(id)) {
    try {
      proj4.defs(id, id);
      registered.add(id);
      return id;
    } catch {
      return null;
    }
  }
  return null;
}

export function canTransform(from: string, to: string): boolean {
  if (from === to) return true;
  return Boolean(crsDefinition(from) && crsDefinition(to));
}

function transformWithProj4(p: XY, from: string, to: string): XY | null {
  const src = crsDefinition(from);
  const dst = crsDefinition(to);
  if (!src || !dst) return null;
  try {
    const out = proj4(src, dst, [p.x, p.y]);
    if (!Number.isFinite(out[0]) || !Number.isFinite(out[1])) return null;
    return { x: out[0], y: out[1] };
  } catch {
    return null;
  }
}

export function transformPoint(p: XY, from: string, to: string): XY {
  if (from === to) return { ...p };
  const projected = transformWithProj4(p, from, to);
  if (projected) return projected;
  const zFrom = utmZone(from);
  const zTo = utmZone(to);
  let lon: number;
  let lat: number;
  if (from === "EPSG:4326") {
    lon = p.x;
    lat = p.y;
  } else if (zFrom) {
    const g = utmToLonLat(p.x, p.y, zFrom, true);
    lon = g.lon;
    lat = g.lat;
  } else {
    throw new Error(`não foi possível reprojetar de ${from} para ${to}`);
  }
  if (to === "EPSG:4326") return { x: lon, y: lat };
  if (zTo) return lonLatToUtm(lon, lat, zTo);
  throw new Error(`não foi possível reprojetar de ${from} para ${to}`);
}

export function crsUnit(epsg: string): string {
  if (isGeographic(epsg)) return "°";
  if (epsg === "EPSG:3089" || /us-ft|ftUS|US survey foot/i.test(epsg)) return "ft";
  return "m";
}

export function crsLabel(epsg: string): string {
  const labels: Record<string, string> = {
    "EPSG:4326": "WGS 84",
    "EPSG:4269": "NAD83",
    "EPSG:4674": "SIRGAS 2000",
    "EPSG:3857": "WGS 84 / Pseudo-Mercator",
    "EPSG:3089": "NAD83 / Kentucky Single Zone (ftUS)",
    "EPSG:3088": "NAD83 / Kentucky Single Zone",
  };
  if (labels[epsg]) return labels[epsg];
  const zone = utmZone(epsg);
  if (zone) return `SIRGAS 2000 / UTM ${zone}S`;
  return epsg;
}
