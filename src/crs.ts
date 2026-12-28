import type { XY } from "./types";

const A = 6378137;
const F = 1 / 298.257222101;
const K0 = 0.9996;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);

export function utmZone(epsg: string): number | null {
  const map: Record<string, number> = {
    "EPSG:31981": 21,
    "EPSG:31982": 22,
    "EPSG:31983": 23,
    "EPSG:31984": 24,
    "EPSG:31985": 25,
  };
  return map[epsg] ?? null;
}

export function isGeographic(epsg: string): boolean {
  return epsg === "EPSG:4326";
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

export function transformPoint(p: XY, from: string, to: string): XY {
  if (from === to) return { ...p };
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
    return { ...p };
  }
  if (to === "EPSG:4326") return { x: lon, y: lat };
  if (zTo) return lonLatToUtm(lon, lat, zTo);
  return { ...p };
}

export function crsUnit(epsg: string): string {
  return epsg === "EPSG:4326" ? "°" : "m";
}
