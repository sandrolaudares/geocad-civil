/** Divisão e unificação de glebas no plano. */

export interface XY {
  x: number;
  y: number;
}

function area(ring: XY[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

function clip(ring: XY[], inside: (p: XY) => boolean, intersect: (a: XY, b: XY) => XY): XY[] {
  const out: XY[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ain = inside(a);
    const bin = inside(b);
    if (ain && bin) out.push(b);
    else if (ain && !bin) out.push(intersect(a, b));
    else if (!ain && bin) {
      out.push(intersect(a, b));
      out.push(b);
    }
  }
  return out;
}

function intersectX(a: XY, b: XY, x: number): XY {
  const t = (x - a.x) / ((b.x - a.x) || 1e-12);
  return { x, y: a.y + t * (b.y - a.y) };
}

export function splitByArea(ring: XY[], targetArea: number): { left: XY[]; right: XY[]; cutX: number } {
  const total = Math.abs(area(ring));
  if (!(targetArea > 0) || targetArea >= total) throw new Error("área de divisão inválida");
  const xs = ring.map((p) => p.x);
  let lo = Math.min(...xs);
  let hi = Math.max(...xs);
  let cut = (lo + hi) / 2;
  let left: XY[] = [];
  for (let i = 0; i < 40; i++) {
    cut = (lo + hi) / 2;
    left = clip(ring, (p) => p.x <= cut, (a, b) => intersectX(a, b, cut));
    const a = Math.abs(area(left));
    if (a < targetArea) lo = cut;
    else hi = cut;
  }
  const right = clip(ring, (p) => p.x >= cut, (a, b) => intersectX(a, b, cut));
  return { left, right, cutX: cut };
}

export function splitByParallel(ring: XY[], x: number): { left: XY[]; right: XY[] } {
  return {
    left: clip(ring, (p) => p.x <= x, (a, b) => intersectX(a, b, x)),
    right: clip(ring, (p) => p.x >= x, (a, b) => intersectX(a, b, x)),
  };
}

export function splitThroughPoint(ring: XY[], point: XY, azimuthDeg: number): { a: XY[]; b: XY[] } {
  const rad = (azimuthDeg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = Math.cos(rad);
  const side = (p: XY) => (p.x - point.x) * dy - (p.y - point.y) * dx;
  const hit = (a: XY, b: XY): XY => {
    const sa = side(a);
    const sb = side(b);
    const t = sa / ((sa - sb) || 1e-12);
    return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
  };
  return {
    a: clip(ring, (p) => side(p) >= 0, hit),
    b: clip(ring, (p) => side(p) <= 0, hit),
  };
}

export function unify(a: XY[], b: XY[]): XY[] {
  // União aproximada pelo fecho convexo dos vértices, adequada a glebas convexas contíguas.
  const pts = [...a, ...b];
  const sorted = pts.slice().sort((p, q) => p.x - q.x || p.y - q.y);
  const cross = (o: XY, p: XY, q: XY) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const lower: XY[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function polygonArea(ring: XY[]): number {
  return Math.abs(area(ring));
}
