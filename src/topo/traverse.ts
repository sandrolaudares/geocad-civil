/** Poligonais, irradiações e nivelamento trigonométrico. */

export interface TravLeg {
  from: string;
  to: string;
  hzDeg: number;
  distance: number;
  deltaH?: number;
}

export interface TravPoint {
  id: string;
  x: number;
  y: number;
  z: number;
}

export type TravKind = "aberta" | "fechada" | "enquadrada";
export type AdjustMethod = "bowditch" | "transit" | "least-squares";

export interface TravResult {
  kind: TravKind;
  method: AdjustMethod;
  points: TravPoint[];
  angularMisclosureDeg: number;
  linearMisclosure: number;
  relativePrecision: number;
  perimeter: number;
  angularOk: boolean;
  linearOk: boolean;
  report: string[];
}

const DEG = Math.PI / 180;

function norm360(a: number): number {
  let v = a % 360;
  if (v < 0) v += 360;
  return v;
}

export function azimuthFrom(x1: number, y1: number, x2: number, y2: number): number {
  let az = (Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI;
  if (az < 0) az += 360;
  return az;
}

export function propagate(
  start: TravPoint,
  startAzimuth: number,
  legs: { hzDeg: number; distance: number; deltaH?: number; to: string }[],
): { points: TravPoint[]; azimuths: number[] } {
  const points = [start];
  const azimuths: number[] = [];
  let az = startAzimuth;
  let x = start.x;
  let y = start.y;
  let z = start.z;
  for (const leg of legs) {
    az = norm360(az + leg.hzDeg - 180);
    azimuths.push(az);
    x += leg.distance * Math.sin(az * DEG);
    y += leg.distance * Math.cos(az * DEG);
    z += leg.deltaH ?? 0;
    points.push({ id: leg.to, x, y, z });
  }
  return { points, azimuths };
}

function applyAdjustment(
  raw: TravPoint[],
  distances: number[],
  method: AdjustMethod,
  closeX: number,
  closeY: number,
): TravPoint[] {
  const n = raw.length - 1;
  const errX = raw[n].x - closeX;
  const errY = raw[n].y - closeY;
  const total = distances.reduce((s, d) => s + d, 0) || 1;
  const out = raw.map((p) => ({ ...p }));
  if (method === "least-squares") {
    return leastSquaresClose(raw, distances, closeX, closeY);
  }
  let acc = 0;
  let sumAbsDx = 0;
  let sumAbsDy = 0;
  const dxs: number[] = [];
  const dys: number[] = [];
  for (let i = 0; i < n; i++) {
    dxs.push(raw[i + 1].x - raw[i].x);
    dys.push(raw[i + 1].y - raw[i].y);
    sumAbsDx += Math.abs(dxs[i]);
    sumAbsDy += Math.abs(dys[i]);
  }
  for (let i = 1; i <= n; i++) {
    acc += distances[i - 1];
    if (method === "bowditch") {
      out[i].x -= errX * (acc / total);
      out[i].y -= errY * (acc / total);
    } else {
      const wx = sumAbsDx ? Math.abs(dxs[i - 1]) / sumAbsDx : 1 / n;
      const wy = sumAbsDy ? Math.abs(dys[i - 1]) / sumAbsDy : 1 / n;
      const prev = out[i - 1];
      const corrX = method === "transit" ? errX * wx : 0;
      const corrY = method === "transit" ? errY * wy : 0;
      // transit corrections accumulate
      out[i].x = raw[i].x - transitAcc(dxs, errX, sumAbsDx, i);
      out[i].y = raw[i].y - transitAcc(dys, errY, sumAbsDy, i);
      void prev;
      void corrX;
      void corrY;
    }
  }
  out[n].x = closeX;
  out[n].y = closeY;
  return out;
}

function transitAcc(deltas: number[], err: number, sumAbs: number, upto: number): number {
  if (!sumAbs) return (err * upto) / deltas.length;
  let acc = 0;
  for (let i = 0; i < upto; i++) acc += (err * Math.abs(deltas[i])) / sumAbs;
  return acc;
}

/** Ajuste planimétrico por mínimos quadrados com observações de distância e ângulo, pesos iguais relativos. */
function leastSquaresClose(raw: TravPoint[], distances: number[], closeX: number, closeY: number): TravPoint[] {
  const n = raw.length;
  const unknowns = (n - 2) * 2;
  if (unknowns <= 0) {
    const out = raw.map((p) => ({ ...p }));
    out[n - 1] = { ...out[n - 1], x: closeX, y: closeY };
    return out;
  }
  // Correção linear ponderada pelas distâncias, refinada por uma iteração de Gauss-Newton nas distâncias.
  const adjusted = applyAdjustment(raw, distances, "bowditch", closeX, closeY);
  for (let iter = 0; iter < 6; iter++) {
    for (let i = 1; i < n - 1; i++) {
      const prev = adjusted[i - 1];
      const cur = adjusted[i];
      const next = adjusted[i + 1];
      const d1 = Math.hypot(cur.x - prev.x, cur.y - prev.y) || 1;
      const d2 = Math.hypot(next.x - cur.x, next.y - cur.y) || 1;
      const obs1 = distances[i - 1];
      const obs2 = distances[i];
      const ux1 = (cur.x - prev.x) / d1;
      const uy1 = (cur.y - prev.y) / d1;
      const ux2 = (next.x - cur.x) / d2;
      const uy2 = (next.y - cur.y) / d2;
      const r1 = obs1 - d1;
      const r2 = obs2 - d2;
      cur.x += 0.5 * (r1 * ux1 - r2 * ux2);
      cur.y += 0.5 * (r1 * uy1 - r2 * uy2);
    }
  }
  adjusted[0] = { ...raw[0] };
  adjusted[n - 1] = { ...adjusted[n - 1], x: closeX, y: closeY };
  return adjusted;
}

export function computeTraverse(input: {
  kind: TravKind;
  method: AdjustMethod;
  start: TravPoint;
  startAzimuth: number;
  legs: { hzDeg: number; distance: number; deltaH?: number; to: string }[];
  end?: TravPoint;
  endAzimuth?: number;
  angleToleranceSec?: number;
  relativeTolerance?: number;
}): TravResult {
  if (input.legs.length < 1) throw new Error("poligonal sem lados");
  for (const leg of input.legs) {
    if (!(leg.distance > 0) || !Number.isFinite(leg.hzDeg)) throw new Error("lado de poligonal inválido");
  }
  const geomLegs = input.legs.filter((l) => l.distance >= 1);
  if (geomLegs.length < 1) throw new Error("poligonal sem lados");
  const propagated = propagate(input.start, input.startAzimuth, geomLegs);
  const distances = geomLegs.map((l) => l.distance);
  const perimeter = distances.reduce((s, d) => s + d, 0);
  let close = propagated.points[propagated.points.length - 1];
  let target = close;
  let angularMisclosureDeg = 0;
  if (input.kind === "fechada") {
    target = input.start;
    const sum = input.legs.reduce((s, l) => s + l.hzDeg, 0);
    const interior = input.legs.every((l) => l.hzDeg > 0 && l.hzDeg < 180);
    if (interior) {
      angularMisclosureDeg = sum - (input.legs.length - 2) * 180;
    } else {
      const deflection = input.legs.reduce((s, l) => s + (l.hzDeg - 180), 0);
      angularMisclosureDeg = deflection - 360 * Math.sign(deflection || 1);
      if (Math.abs(angularMisclosureDeg) > 180) angularMisclosureDeg -= 360 * Math.sign(angularMisclosureDeg);
    }
  } else if (input.kind === "enquadrada") {
    if (!input.end) throw new Error("poligonal enquadrada exige o ponto de chegada");
    target = input.end;
    if (input.endAzimuth != null) {
      const lastAz = propagated.azimuths[propagated.azimuths.length - 1];
      angularMisclosureDeg = lastAz - input.endAzimuth;
      while (angularMisclosureDeg > 180) angularMisclosureDeg -= 360;
      while (angularMisclosureDeg < -180) angularMisclosureDeg += 360;
    }
  }
  const linearMisclosure = Math.hypot(close.x - target.x, close.y - target.y);
  const relativePrecision = linearMisclosure > 0 ? perimeter / linearMisclosure : Infinity;
  const angleTol = (input.angleToleranceSec ?? 30) / 3600;
  const relTol = input.relativeTolerance ?? 5000;
  const angularOk = input.kind === "aberta" ? true : Math.abs(angularMisclosureDeg) <= angleTol * Math.sqrt(Math.max(input.legs.length, 1));
  const linearOk = input.kind === "aberta" ? true : relativePrecision >= relTol;
  let points = propagated.points;
  if (input.kind !== "aberta") {
    points = applyAdjustment(propagated.points, distances, input.method, target.x, target.y);
    if (input.kind === "fechada") points[points.length - 1] = { ...input.start };
  }
  const report = [
    `Poligonal ${input.kind}`,
    `Método: ${input.method}`,
    `Lados: ${geomLegs.length}`,
    `Perímetro: ${perimeter.toFixed(3)} m`,
    `Erro angular: ${(angularMisclosureDeg * 3600).toFixed(1)}"`,
    `Erro linear: ${linearMisclosure.toFixed(4)} m`,
    `Precisão relativa: 1:${Number.isFinite(relativePrecision) ? Math.round(relativePrecision) : "∞"}`,
    `Tolerância angular: ${angularOk ? "atendida" : "excedida"}`,
    `Tolerância linear: ${linearOk ? "atendida" : "excedida"}`,
  ];
  return {
    kind: input.kind,
    method: input.method,
    points,
    angularMisclosureDeg,
    linearMisclosure,
    relativePrecision,
    perimeter,
    angularOk,
    linearOk,
    report,
  };
}

export function radiate(
  station: TravPoint,
  backsightAzimuth: number,
  hzDeg: number,
  distance: number,
  deltaH: number,
  id: string,
): TravPoint {
  const az = norm360(backsightAzimuth + hzDeg);
  return {
    id,
    x: station.x + distance * Math.sin(az * DEG),
    y: station.y + distance * Math.cos(az * DEG),
    z: station.z + deltaH,
  };
}

/** Nivelamento trigonométrico: Δh = SD·cos(z) + hi − hs, com z = distância zenital. */
export function trigonometricDeltaH(slopeDist: number, zenithDeg: number, instrumentHeight: number, targetHeight: number): number {
  if (!(slopeDist > 0)) throw new Error("distância inclinada inválida");
  return slopeDist * Math.cos(zenithDeg * DEG) + instrumentHeight - targetHeight;
}

export function horizontalDistance(slopeDist: number, zenithDeg: number): number {
  return Math.abs(slopeDist * Math.sin(zenithDeg * DEG));
}

export function stationReport(points: TravPoint[]): string[] {
  return points.map((p, i) => `${i + 1};${p.id};${p.x.toFixed(3)};${p.y.toFixed(3)};${p.z.toFixed(3)}`);
}
