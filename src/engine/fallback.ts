import Delaunator from "delaunator";
import type {
  CivilEngine,
  ContourLine,
  EarthworkResult,
  GradePoint,
  Memorial,
  ProfileResult,
  TinResult,
  XY,
  XYZ,
} from "../types";

function finite(n: number, what: string): number {
  if (!Number.isFinite(n)) throw new Error(`${what} não é um número finito`);
  return n;
}

function dist(a: XY, b: XY): number {
  const d = Math.hypot(finite(b.x - a.x, "ΔX"), finite(b.y - a.y, "ΔY"));
  if (!Number.isFinite(d) || d < 0) throw new Error("distância inválida");
  return d;
}

function azimuth(a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) throw new Error("segmento de comprimento nulo");
  let az = (Math.atan2(dx, dy) * 180) / Math.PI;
  if (az < 0) az += 360;
  if (az >= 360) az = 0;
  if (!(az >= 0 && az < 360)) throw new Error("azimute fora de [0, 360)");
  return az;
}

function ringOf(pts: XY[]): XY[] {
  if (pts.length < 3) throw new Error("polígono precisa de pelo menos 3 vértices");
  const out: XY[] = [];
  for (const p of pts) {
    finite(p.x, "X");
    finite(p.y, "Y");
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.x - p.x) < 1e-9 && Math.abs(prev.y - p.y) < 1e-9) continue;
    out.push({ x: p.x, y: p.y });
  }
  if (out.length >= 2) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) out.pop();
  }
  if (out.length < 3) throw new Error("polígono degenerado");
  return out;
}

function memorialOf(pts: XY[]): Memorial {
  const ring = ringOf(pts);
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    sum += ring[i].x * ring[j].y - ring[j].x * ring[i].y;
  }
  const signed = sum * 0.5;
  const area = Math.abs(signed);
  if (!Number.isFinite(area) || area < 0) throw new Error("área inválida");
  const sides = [];
  let perimeter = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const length = dist(a, b);
    perimeter += length;
    sides.push({ length, azimuth: azimuth(a, b) });
  }
  return {
    area,
    hectares: area / 10000,
    perimeter,
    clockwise: signed < 0,
    sides,
    vertices: ring,
  };
}

function dedupe(points: XYZ[]): XYZ[] {
  const out: XYZ[] = [];
  for (const p of points) {
    finite(p.x, "X");
    finite(p.y, "Y");
    finite(p.z, "Z");
    if (out.some((q) => Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6)) continue;
    out.push({ x: p.x, y: p.y, z: p.z });
  }
  return out;
}

function triArea(a: XY, b: XY, c: XY): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5;
}

function buildTin(raw: XYZ[]): TinResult {
  if (raw.length < 3) throw new Error("são necessários pelo menos 3 pontos");
  const points = dedupe(raw);
  if (points.length < 3) throw new Error("pontos insuficientes depois de remover duplicados");
  const delaunay = Delaunator.from(points, (p) => p.x, (p) => p.y);
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < delaunay.triangles.length; i += 3) {
    const a = delaunay.triangles[i];
    const b = delaunay.triangles[i + 1];
    const c = delaunay.triangles[i + 2];
    if (a >= points.length || b >= points.length || c >= points.length) {
      throw new Error("índice de triângulo fora dos pontos");
    }
    if (a === b || b === c || a === c) continue;
    if (triArea(points[a], points[b], points[c]) <= 1e-8) continue;
    triangles.push([a, b, c]);
  }
  if (!triangles.length) throw new Error("triangulação vazia");
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  return { points, triangles, minZ, maxZ, validTriangles: triangles.length };
}

function bary(p: XY, a: XY, b: XY, c: XY): [number, number, number] | null {
  const den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  if (!Number.isFinite(den) || Math.abs(den) < 1e-14) return null;
  const w0 = ((b.y - c.y) * (p.x - c.x) + (c.x - b.x) * (p.y - c.y)) / den;
  const w1 = ((c.y - a.y) * (p.x - c.x) + (a.x - c.x) * (p.y - c.y)) / den;
  const w2 = 1 - w0 - w1;
  if (![w0, w1, w2].every(Number.isFinite)) return null;
  return [w0, w1, w2];
}

function interpolate(tin: TinResult, x: number, y: number): number | null {
  finite(x, "X");
  finite(y, "Y");
  const eps = 1e-8;
  for (const [ia, ib, ic] of tin.triangles) {
    if (ia >= tin.points.length || ib >= tin.points.length || ic >= tin.points.length) {
      throw new Error("índice fora do intervalo");
    }
    const a = tin.points[ia];
    const b = tin.points[ib];
    const c = tin.points[ic];
    const w = bary({ x, y }, a, b, c);
    if (!w) continue;
    if (w[0] < -eps || w[1] < -eps || w[2] < -eps) continue;
    let z = w[0] * a.z + w[1] * b.z + w[2] * c.z;
    if (!Number.isFinite(z)) throw new Error("interpolação produziu valor não finito");
    const zmin = Math.min(a.z, b.z, c.z);
    const zmax = Math.max(a.z, b.z, c.z);
    z = Math.min(zmax, Math.max(zmin, z));
    return z;
  }
  return null;
}

function contourCrossing(tin: TinResult, tri: [number, number, number], level: number): [XY, XY] | null {
  const pts = tri.map((i) => tin.points[i]);
  const hits: XY[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const z0 = pts[i].z;
    const z1 = pts[j].z;
    if (z0 < level === z1 < level) continue;
    const den = z1 - z0;
    if (Math.abs(den) < 1e-15) continue;
    const t = (level - z0) / den;
    if (t < 0 || t > 1) continue;
    hits.push({
      x: pts[i].x + t * (pts[j].x - pts[i].x),
      y: pts[i].y + t * (pts[j].y - pts[i].y),
    });
  }
  if (hits.length >= 2) return [hits[0], hits[1]];
  return null;
}

function keyOf(p: XY): string {
  return `${Math.round(p.x * 1000)}:${Math.round(p.y * 1000)}`;
}

function stitch(segments: { level: number; a: XY; b: XY }[], interval: number): ContourLine[] {
  const byLevel = new Map<number, { a: XY; b: XY }[]>();
  for (const s of segments) {
    const bucket = Math.round(s.level * 1000);
    const list = byLevel.get(bucket) ?? [];
    list.push({ a: s.a, b: s.b });
    byLevel.set(bucket, list);
  }
  const lines: ContourLine[] = [];
  const levels = [...byLevel.keys()].sort((a, b) => a - b);
  for (const bucket of levels) {
    const segs = byLevel.get(bucket) ?? [];
    const elevation = bucket / 1000;
    const step = interval * 5;
    const master = Math.abs(elevation - Math.round(elevation / step) * step) <= interval * 1e-4;
    const unused = segs.map(() => true);
    const adj = new Map<string, number[]>();
    segs.forEach((s, i) => {
      for (const p of [s.a, s.b]) {
        const k = keyOf(p);
        const list = adj.get(k) ?? [];
        list.push(i);
        adj.set(k, list);
      }
    });
    const extend = (chain: XY[]) => {
      for (;;) {
        const tip = chain[chain.length - 1];
        const cands = adj.get(keyOf(tip)) ?? [];
        const idx = cands.find((i) => unused[i]);
        if (idx === undefined) break;
        unused[idx] = false;
        const s = segs[idx];
        const next = Math.abs(s.a.x - tip.x) < 2e-3 && Math.abs(s.a.y - tip.y) < 2e-3 ? s.b : s.a;
        chain.push(next);
        if (chain.length > segs.length + 2) break;
      }
    };
    for (let start = 0; start < segs.length; start++) {
      if (!unused[start]) continue;
      unused[start] = false;
      const forward = [segs[start].a, segs[start].b];
      extend(forward);
      const backward = [segs[start].a];
      extend(backward);
      backward.reverse();
      backward.pop();
      const points = backward.concat(forward);
      if (points.length >= 2) lines.push({ elevation, master, points });
    }
  }
  return lines;
}

function contoursOf(tin: TinResult, interval: number): ContourLine[] {
  finite(interval, "intervalo");
  if (interval <= 0) throw new Error("intervalo de curva deve ser positivo");
  if (Math.abs(tin.maxZ - tin.minZ) < 1e-9) return [];
  let level = Math.ceil(tin.minZ / interval) * interval;
  if (Math.abs(level - tin.minZ) < interval * 1e-8) level += interval;
  const segments: { level: number; a: XY; b: XY }[] = [];
  while (level < tin.maxZ - interval * 1e-8) {
    for (const tri of tin.triangles) {
      const hit = contourCrossing(tin, tri, level);
      if (hit) segments.push({ level, a: hit[0], b: hit[1] });
    }
    level += interval;
  }
  return stitch(segments, interval);
}

function pointAt(axis: XY[], seg: number[], station: number): XY {
  let acc = 0;
  for (let i = 0; i < seg.length; i++) {
    const len = seg[i];
    if (station <= acc + len || i + 1 === seg.length) {
      const t = len < 1e-12 ? 0 : Math.min(1, Math.max(0, (station - acc) / len));
      return {
        x: axis[i].x + t * (axis[i + 1].x - axis[i].x),
        y: axis[i].y + t * (axis[i + 1].y - axis[i].y),
      };
    }
    acc += len;
  }
  return axis[axis.length - 1];
}

function profileOf(tin: TinResult, axis: XY[], step: number): ProfileResult {
  finite(step, "passo");
  if (step <= 0) throw new Error("passo de estaqueamento deve ser positivo");
  if (axis.length < 2) throw new Error("o eixo precisa de pelo menos 2 vértices");
  const seg: number[] = [];
  let total = 0;
  for (let i = 0; i < axis.length - 1; i++) {
    const d = dist(axis[i], axis[i + 1]);
    seg.push(d);
    total += d;
  }
  if (total <= 0) throw new Error("eixo com comprimento nulo");
  const stations = [0];
  let s = step;
  while (s < total - step * 1e-6) {
    stations.push(s);
    s += step;
  }
  if (Math.abs(stations[stations.length - 1] - total) > 1e-6) stations.push(total);
  return {
    length: total,
    step,
    samples: stations.map((station) => {
      const p = pointAt(axis, seg, station);
      return { station, x: p.x, y: p.y, terrainZ: interpolate(tin, p.x, p.y) };
    }),
  };
}

function pointInRing(p: XY, ring: XY[]): boolean {
  let inside = false;
  let j = ring.length - 1;
  for (let i = 0; i < ring.length; i++) {
    const yi = ring[i].y;
    const yj = ring[j].y;
    const xi = ring[i].x;
    const xj = ring[j].x;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
    j = i;
  }
  return inside;
}

function projectStation(axis: XY[], p: XY): number {
  let best = Infinity;
  let stationBest = 0;
  let acc = 0;
  for (let i = 0; i < axis.length - 1; i++) {
    const a = axis[i];
    const b = axis[i + 1];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    const t = len2 < 1e-18 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
    const x = a.x + t * vx;
    const y = a.y + t * vy;
    const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d2 < best) {
      best = d2;
      stationBest = acc + t * Math.sqrt(len2);
    }
    acc += Math.sqrt(len2);
  }
  return stationBest;
}

function gradeAt(grade: GradePoint[], station: number): number {
  if (!grade.length) throw new Error("greide vazio");
  const sorted = [...grade].sort((a, b) => a.station - b.station);
  if (station <= sorted[0].station) return sorted[0].z;
  if (station >= sorted[sorted.length - 1].station) return sorted[sorted.length - 1].z;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (station >= a.station && station <= b.station) {
      const den = b.station - a.station;
      if (Math.abs(den) < 1e-12) return a.z;
      return a.z + ((station - a.station) / den) * (b.z - a.z);
    }
  }
  return sorted[sorted.length - 1].z;
}

function earthworkOf(
  tin: TinResult,
  polygon: XY[],
  zConst: number | null | undefined,
  axis: XY[],
  grade: GradePoint[],
  cell: number,
): EarthworkResult {
  finite(cell, "célula");
  if (cell <= 0) throw new Error("tamanho da célula deve ser positivo");
  if (polygon.length < 3) throw new Error("polígono de platô inválido");
  if (zConst == null && (grade.length === 0 || axis.length < 2)) {
    throw new Error("informe a cota do platô ou um greide sobre o eixo");
  }
  if (zConst != null) finite(zConst, "cota do platô");
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= 0 || height <= 0) throw new Error("platô sem área");
  let size = cell;
  let nx = Math.max(1, Math.ceil(width / size));
  let ny = Math.max(1, Math.ceil(height / size));
  while (nx * ny > 20000) {
    size *= 1.25;
    nx = Math.max(1, Math.ceil(width / size));
    ny = Math.max(1, Math.ceil(height / size));
  }
  const dx = width / nx;
  const dy = height / ny;
  const area = dx * dy;
  let cut = 0;
  let fill = 0;
  let signed = 0;
  let samples = 0;
  const cells = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const x = minX + (ix + 0.5) * dx;
      const y = minY + (iy + 0.5) * dy;
      if (!pointInRing({ x, y }, polygon)) continue;
      const zt = interpolate(tin, x, y);
      if (zt == null) continue;
      const zd = zConst != null ? zConst : gradeAt(grade, projectStation(axis, { x, y }));
      const delta = zt - zd;
      if (!Number.isFinite(delta)) throw new Error("diferença de corte/aterro não finita");
      const vol = delta * area;
      signed += vol;
      if (delta >= 0) cut += vol;
      else fill += -vol;
      samples++;
      cells.push({ x, y, delta });
    }
  }
  if (!samples) throw new Error("nenhuma célula do platô caiu sobre a malha");
  const net = cut - fill;
  if (cut < 0 || fill < 0) throw new Error("volume negativo");
  if (Math.abs(net - signed) > 1e-6 * (1 + Math.abs(cut) + Math.abs(fill))) {
    throw new Error("conservação de volume violada");
  }
  return { cut, fill, net, conserved: true, cellArea: area, cells, samples };
}

export function createFallbackEngine(): CivilEngine {
  let tin: TinResult | null = null;
  return {
    kind: "typescript",
    triangulate(points) {
      tin = buildTin(points);
      return tin;
    },
    query(x, y) {
      if (!tin) return null;
      return interpolate(tin, x, y);
    },
    contours(points, interval) {
      tin = buildTin(points);
      return contoursOf(tin, interval);
    },
    profile(points, axis, step) {
      tin = buildTin(points);
      return profileOf(tin, axis, step);
    },
    earthwork(input) {
      tin = buildTin(input.points);
      return earthworkOf(tin, input.polygon, input.z, input.axis ?? [], input.grade ?? [], input.cell ?? 5);
    },
    memorial(ring) {
      return memorialOf(ring);
    },
    measure(a, b) {
      return { distance: dist(a, b), azimuth: azimuth(a, b) };
    },
  };
}
