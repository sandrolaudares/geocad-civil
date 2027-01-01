import proj4 from "proj4";
import type { XY } from "./types";

const A = 6378137;
const F = 1 / 298.257222101;
const K0 = 0.9996;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);

const SIRGAS_UTM: Record<string, { zone: number; south: boolean }> = {
  "EPSG:31978": { zone: 18, south: false },
  "EPSG:31979": { zone: 19, south: false },
  "EPSG:31980": { zone: 20, south: false },
  "EPSG:31981": { zone: 21, south: true },
  "EPSG:31982": { zone: 22, south: true },
  "EPSG:31983": { zone: 23, south: true },
  "EPSG:31984": { zone: 24, south: true },
  "EPSG:31985": { zone: 25, south: true },
};

let defsReady = false;

function ensureDefs(): void {
  if (defsReady) return;
  proj4.defs("EPSG:4326", "+proj=longlat +datum=WGS84 +no_defs +type=crs");
  proj4.defs("EPSG:4269", "+proj=longlat +datum=NAD83 +no_defs +type=crs");
  proj4.defs(
    "EPSG:3857",
    "+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs +type=crs",
  );
  for (const [id, spec] of Object.entries(SIRGAS_UTM)) {
    const south = spec.south ? " +south" : "";
    proj4.defs(
      id,
      `+proj=utm +zone=${spec.zone}${south} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs`,
    );
  }
  for (let zone = 1; zone <= 60; zone++) {
    proj4.defs(`EPSG:${32600 + zone}`, `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs +type=crs`);
    proj4.defs(`EPSG:${32700 + zone}`, `+proj=utm +zone=${zone} +south +datum=WGS84 +units=m +no_defs +type=crs`);
    proj4.defs(`EPSG:${26900 + zone}`, `+proj=utm +zone=${zone} +datum=NAD83 +units=m +no_defs +type=crs`);
  }
  defsReady = true;
}

export function utmZone(epsg: string): number | null {
  return SIRGAS_UTM[epsg]?.zone ?? null;
}

export function isGeographic(epsg: string): boolean {
  return epsg === "EPSG:4326" || epsg === "EPSG:4269";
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

export function epsgFromWkt(wkt: string): string | null {
  const codes = [...wkt.matchAll(/AUTHORITY\["EPSG","(\d+)"\]/gi)].map((m) => Number(m[1]));
  const horizontal = codes.filter(
    (code) =>
      code >= 2000 &&
      !(code >= 6000 && code <= 7999) &&
      !(code >= 5000 && code <= 5899) &&
      code !== 8901 &&
      code !== 9001 &&
      code !== 9002 &&
      code !== 9003 &&
      code !== 9122,
  );
  const projected = horizontal.filter((code) => code !== 4269 && code !== 4326 && code !== 4674);
  const pick = projected.at(-1) ?? horizontal.at(-1);
  return pick ? `EPSG:${pick}` : null;
}

export function registerCrs(id: string, definition: string): void {
  ensureDefs();
  proj4.defs(id, definition);
}

export function normalizeCrs(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;
  if (/^(PROJCS|GEOGCS|COMPD_CS|PROJCRS|GEOGCRS|BOUNDCRS)\b/i.test(text)) {
    const epsg = epsgFromWkt(text);
    if (epsg) {
      try {
        registerCrs(epsg, text);
      } catch {
        /* keep the WKT if the EPSG alias cannot be registered */
      }
      return canTransform(text, "EPSG:4326") ? text : epsg;
    }
    return text;
  }
  const epsg = text.match(/EPSG[:\s]*"?(\d{4,5})"?/i);
  if (epsg) return `EPSG:${epsg[1]}`;
  if (text.startsWith("+proj=")) return text;
  return text;
}

export function crsFromEpsgCode(code: number | string | null | undefined): string | null {
  const n = Number(code);
  if (!Number.isFinite(n) || n <= 0 || n === 32767) return null;
  return `EPSG:${Math.round(n)}`;
}

export function canTransform(from: string, to: string): boolean {
  if (!from || !to || from === to) return true;
  try {
    ensureDefs();
    proj4(from, to, [0, 0]);
    return true;
  } catch {
    try {
      ensureDefs();
      const sample = isGeographic(from) ? [ -43.9, -19.9 ] : [500000, 7800000];
      proj4(from, to, sample);
      return true;
    } catch {
      return false;
    }
  }
}

export function transformPoint(p: XY, from: string, to: string): XY {
  if (!from || !to || from === to) return { ...p };
  ensureDefs();
  try {
    const [x, y] = proj4(from, to, [p.x, p.y]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("reprojeção não finita");
    return { x, y };
  } catch (err) {
    const zFrom = utmZone(from);
    const zTo = utmZone(to);
    if (from === "EPSG:4326" || zFrom) {
      let lon: number;
      let lat: number;
      if (from === "EPSG:4326") {
        lon = p.x;
        lat = p.y;
      } else {
        const g = utmToLonLat(p.x, p.y, zFrom!, SIRGAS_UTM[from]?.south ?? true);
        lon = g.lon;
        lat = g.lat;
      }
      if (to === "EPSG:4326") return { x: lon, y: lat };
      if (zTo) {
        const south = SIRGAS_UTM[to]?.south ?? true;
        const projected = lonLatToUtm(lon, lat, zTo);
        if (!south) {
          const north = lonLatToUtm(lon, Math.abs(lat), zTo);
          return { x: north.x, y: north.y - (lat < 0 ? 10000000 : 0) };
        }
        return projected;
      }
    }
    const message = err instanceof Error ? err.message : "falha na reprojeção";
    throw new Error(`não foi possível reprojetar de ${from} para ${to}: ${message}`);
  }
}

export function transformPoints<T extends XY>(points: T[], from: string, to: string): T[] {
  if (!from || !to || from === to) return points.map((p) => ({ ...p }));
  return points.map((p) => {
    const t = transformPoint(p, from, to);
    return { ...p, x: t.x, y: t.y };
  });
}

export function crsUnit(epsg: string): string {
  return isGeographic(epsg) ? "°" : "m";
}

export function crsLabel(epsg: string): string {
  return epsg;
}
