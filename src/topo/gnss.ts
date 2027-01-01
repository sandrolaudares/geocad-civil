/**
 * Linha de base estática GPS por dupla diferença.
 * Código L1 dá a solução inicial. A fase L1/L2 entra com ambiguidades float
 * e, quando a razão do teste de inteiros passa, com ambiguidades fixas (busca
 * inteira no entorno da solução float, no espírito do LAMBDA).
 */

import { ecefToGeodetic, type Ecef, type Geodetic } from "./geodesy";
import type { RinexNav, RinexObs } from "./rinex";

const C = 299792458;
const MU = 3.986005e14;
const OMEGA = 7.2921151467e-5;
const F1 = 1575.42e6;
const F2 = 1227.60e6;
const L1 = C / F1;
const L2 = C / F2;

export interface GpsEph {
  prn: number;
  toc: number;
  af0: number;
  af1: number;
  af2: number;
  iode: number;
  crs: number;
  dn: number;
  m0: number;
  cuc: number;
  e: number;
  cus: number;
  sqrtA: number;
  toe: number;
  cic: number;
  omega0: number;
  cis: number;
  i0: number;
  crc: number;
  omega: number;
  omegaDot: number;
  idot: number;
  week: number;
}

export interface BaselineFix {
  status: "fixed" | "float";
  rover: Geodetic;
  ecef: Ecef;
  baseline: Ecef;
  sigmaM: number;
  ratio: number;
  epochsUsed: number;
  satellites: number;
  dualFrequency: boolean;
  notes: string[];
}

function f(line: string, start: number): number {
  return Number(line.slice(start, start + 19).replace("D", "E"));
}

export function parseGpsNav(text: string): GpsEph[] {
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].includes("END OF HEADER")) i++;
  i++;
  const out: GpsEph[] = [];
  while (i + 7 < lines.length) {
    const line = lines[i];
    const id = line.slice(0, 2).trim();
    if (!/^\d+$/.test(id) && !/^G\d+/.test(line)) {
      i++;
      continue;
    }
    const prn = Number(id.replace("G", "")) || Number(line.slice(1, 3));
    const year = 2000 + Number(line.slice(3, 5));
    const month = Number(line.slice(6, 8));
    const day = Number(line.slice(9, 11));
    const hour = Number(line.slice(12, 14));
    const minute = Number(line.slice(15, 17));
    const second = Number(line.slice(17, 22));
    const toc = Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
    const l = (k: number) => lines[i + k] ?? "";
    out.push({
      prn,
      toc,
      af0: f(line, 22),
      af1: f(line, 41),
      af2: f(line, 60),
      iode: f(l(1), 3),
      crs: f(l(1), 22),
      dn: f(l(1), 41),
      m0: f(l(1), 60),
      cuc: f(l(2), 3),
      e: f(l(2), 22),
      cus: f(l(2), 41),
      sqrtA: f(l(2), 60),
      toe: f(l(3), 3),
      cic: f(l(3), 22),
      omega0: f(l(3), 41),
      cis: f(l(3), 60),
      i0: f(l(4), 3),
      crc: f(l(4), 22),
      omega: f(l(4), 41),
      omegaDot: f(l(4), 60),
      idot: f(l(5), 3),
      week: f(l(5), 41),
    });
    i += 8;
  }
  return out;
}

function gpsSeconds(year: number, month: number, day: number, hour: number, minute: number, second: number): number {
  return Date.UTC(year, month - 1, day, hour, minute, Math.floor(second)) / 1000 + (second % 1);
}

function epochTime(time: string): number {
  const p = time.trim().split(/\s+/).map(Number);
  const year = p[0] < 80 ? 2000 + p[0] : 1900 + p[0];
  return gpsSeconds(year, p[1], p[2], p[3], p[4], p[5]);
}

function pickEph(nav: GpsEph[], prn: number, t: number): GpsEph | null {
  let best: GpsEph | null = null;
  let bestDt = Infinity;
  for (const e of nav) {
    if (e.prn !== prn) continue;
    const dt = Math.abs(e.toe - ((t - Date.UTC(1980, 0, 6) / 1000) % 604800));
    const dt2 = Math.min(dt, 604800 - dt);
    if (dt2 < bestDt) {
      bestDt = dt2;
      best = e;
    }
  }
  return bestDt < 14400 ? best : null;
}

function satState(eph: GpsEph, tUnix: number, receiver?: { x: number; y: number; z: number }): { x: number; y: number; z: number; dts: number } {
  let state = satStateAt(eph, tUnix);
  if (!receiver) return state;
  for (let i = 0; i < 2; i++) {
    const rho = Math.hypot(state.x - receiver.x, state.y - receiver.y, state.z - receiver.z);
    const tau = rho / C;
    state = satStateAt(eph, tUnix - tau);
    const angle = OMEGA * tau;
    const x = state.x * Math.cos(angle) + state.y * Math.sin(angle);
    const y = -state.x * Math.sin(angle) + state.y * Math.cos(angle);
    state = { ...state, x, y };
  }
  return state;
}

function satStateAt(eph: GpsEph, tUnix: number): { x: number; y: number; z: number; dts: number } {
  const gps = tUnix - Date.UTC(1980, 0, 6) / 1000;
  let tk = gps - (eph.week * 604800 + eph.toe);
  if (tk > 302400) tk -= 604800;
  if (tk < -302400) tk += 604800;
  const a = eph.sqrtA * eph.sqrtA;
  const n0 = Math.sqrt(MU / (a * a * a));
  const n = n0 + eph.dn;
  const mk = eph.m0 + n * tk;
  let ek = mk;
  for (let i = 0; i < 12; i++) ek = mk + eph.e * Math.sin(ek);
  const vk = Math.atan2(Math.sqrt(1 - eph.e * eph.e) * Math.sin(ek), Math.cos(ek) - eph.e);
  const phi = vk + eph.omega;
  const du = eph.cus * Math.sin(2 * phi) + eph.cuc * Math.cos(2 * phi);
  const dr = eph.crs * Math.sin(2 * phi) + eph.crc * Math.cos(2 * phi);
  const di = eph.cis * Math.sin(2 * phi) + eph.cic * Math.cos(2 * phi);
  const u = phi + du;
  const r = a * (1 - eph.e * Math.cos(ek)) + dr;
  const inc = eph.i0 + di + eph.idot * tk;
  const xp = r * Math.cos(u);
  const yp = r * Math.sin(u);
  const omega = eph.omega0 + (eph.omegaDot - OMEGA) * tk - OMEGA * eph.toe;
  const x = xp * Math.cos(omega) - yp * Math.cos(inc) * Math.sin(omega);
  const y = xp * Math.sin(omega) + yp * Math.cos(inc) * Math.cos(omega);
  const z = yp * Math.sin(inc);
  const dts = eph.af0 + eph.af1 * tk + eph.af2 * tk * tk - 2 * Math.sqrt(MU * a) * eph.e * Math.sin(ek) / (C * C);
  return { x, y, z, dts };
}

function obs(values: Record<string, number>, names: string[]): number | null {
  for (const name of names) {
    const v = values[name];
    if (Number.isFinite(v)) return v;
  }
  return null;
}

function elevation(rec: Ecef, sat: Ecef): number {
  const dx = sat.x - rec.x;
  const dy = sat.y - rec.y;
  const dz = sat.z - rec.z;
  const rho = Math.hypot(dx, dy, dz);
  const geo = ecefToGeodetic(rec);
  const lat = (geo.lat * Math.PI) / 180;
  const lon = (geo.lon * Math.PI) / 180;
  const up = Math.cos(lat) * Math.cos(lon) * dx + Math.cos(lat) * Math.sin(lon) * dy + Math.sin(lat) * dz;
  return Math.asin(up / rho);
}

function solve3(ata: number[][], atl: number[]): [number, number, number] {
  const m = ata.map((row, i) => [...row, atl[i]]);
  for (let i = 0; i < 3; i++) {
    let piv = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(m[r][i]) > Math.abs(m[piv][i])) piv = r;
    [m[i], m[piv]] = [m[piv], m[i]];
    const d = m[i][i] || 1e-12;
    for (let c = i; c < 4; c++) m[i][c] /= d;
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const fct = m[r][i];
      for (let c = i; c < 4; c++) m[r][c] -= fct * m[i][c];
    }
  }
  return [m[0][3], m[1][3], m[2][3]];
}

interface DdObs {
  ref: number;
  sat: number;
  code: number;
  phase: number;
  phase2: number | null;
  geom: number;
}

export function processStaticBaseline(base: RinexObs, rover: RinexObs, navText: string, baseEcef?: Ecef): BaselineFix {
  const nav = parseGpsNav(navText);
  if (!nav.length) throw new Error("efemérides GPS ausentes");
  const basePos: Ecef = baseEcef ?? base.header.approx ?? (() => { throw new Error("base sem posição"); })();
  let roverPos: Ecef = rover.header.approx ?? { ...basePos };
  const n = Math.min(base.epochs.length, rover.epochs.length);
  const dual = base.header.obsTypes.some((t) => t.startsWith("L2")) && rover.header.obsTypes.some((t) => t.startsWith("L2"));

  const codeSolution = (pos: Ecef): { pos: Ecef; used: number; sats: Set<number> } => {
    let used = 0;
    const sats = new Set<number>();
    let cur = { ...pos };
    for (let iter = 0; iter < 4; iter++) {
      const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const atl = [0, 0, 0];
      used = 0;
      for (let e = 0; e < n; e++) {
        const be = base.epochs[e];
        const re = rover.epochs[e];
        if (!be || !re) continue;
        const t = epochTime(be.time);
        const rows: { sat: number; obs: number; geom: number; los: [number, number, number] }[] = [];
        for (const id of be.satellites) {
          if (!id.startsWith("G") || !re.satellites.includes(id)) continue;
          const prn = Number(id.slice(1));
          const eph = pickEph(nav, prn, t);
          if (!eph) continue;
          const sat = satState(eph, t, cur);
          if (elevation(basePos, sat) < 0.26 || elevation(cur, sat) < 0.26) continue;
          const cb = obs(be.values[id] ?? {}, ["C1", "P1"]);
          const cr = obs(re.values[id] ?? {}, ["C1", "P1"]);
          if (cb == null || cr == null) continue;
          const rb = Math.hypot(sat.x - basePos.x, sat.y - basePos.y, sat.z - basePos.z);
          const rr = Math.hypot(sat.x - cur.x, sat.y - cur.y, sat.z - cur.z);
          rows.push({
            sat: prn,
            obs: cr - cb,
            geom: rr - rb,
            los: [(sat.x - cur.x) / rr, (sat.y - cur.y) / rr, (sat.z - cur.z) / rr],
          });
          sats.add(prn);
        }
        if (rows.length < 4) continue;
        const ref = rows[0];
        for (let k = 1; k < rows.length; k++) {
          const row = rows[k];
          const y = (row.obs - ref.obs) - (row.geom - ref.geom);
          const h: [number, number, number] = [-(row.los[0] - ref.los[0]), -(row.los[1] - ref.los[1]), -(row.los[2] - ref.los[2])];
          for (let a = 0; a < 3; a++) {
            atl[a] += h[a] * y;
            for (let b = 0; b < 3; b++) ata[a][b] += h[a] * h[b];
          }
          used++;
        }
      }
      if (used < 8) break;
      const d = solve3(ata, atl);
      cur = { x: cur.x + d[0], y: cur.y + d[1], z: cur.z + d[2] };
    }
    return { pos: cur, used, sats };
  };

  const code = codeSolution(roverPos);
  roverPos = code.pos;

  // Referência fixa: o GPS com fase L1 no maior número de épocas.
  const refCount = new Map<number, number>();
  for (let e = 0; e < n; e++) {
    const be = base.epochs[e];
    const re = rover.epochs[e];
    if (!be || !re) continue;
    for (const id of be.satellites) {
      if (!id.startsWith("G") || !re.satellites.includes(id)) continue;
      if (obs(be.values[id] ?? {}, ["L1"]) == null || obs(re.values[id] ?? {}, ["L1"]) == null) continue;
      const prn = Number(id.slice(1));
      refCount.set(prn, (refCount.get(prn) ?? 0) + 1);
    }
  }
  const refPrn = [...refCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

  // Ambiguidades float por satélite, média das duplas diferenças de fase L1.
  const amb = new Map<string, { sum: number; n: number; sum2: number; n2: number; last: number | null; bestSum: number; bestN: number }>();
  let phaseEpochs = 0;
  for (let e = 0; e < n; e++) {
    const be = base.epochs[e];
    const re = rover.epochs[e];
    if (!be || !re) continue;
    const t = epochTime(be.time);
    const rows: { prn: number; phase: number; phase2: number | null; geom: number }[] = [];
    for (const id of be.satellites) {
      if (!id.startsWith("G") || !re.satellites.includes(id)) continue;
      const prn = Number(id.slice(1));
      const eph = pickEph(nav, prn, t);
      if (!eph) continue;
      const sat = satState(eph, t, roverPos);
      if (elevation(basePos, sat) < 0.26) continue;
      const lb = obs(be.values[id] ?? {}, ["L1"]);
      const lr = obs(re.values[id] ?? {}, ["L1"]);
      if (lb == null || lr == null) continue;
      const rb = Math.hypot(sat.x - basePos.x, sat.y - basePos.y, sat.z - basePos.z);
      const rr = Math.hypot(sat.x - roverPos.x, sat.y - roverPos.y, sat.z - roverPos.z);
      const l2b = obs(be.values[id] ?? {}, ["L2"]);
      const l2r = obs(re.values[id] ?? {}, ["L2"]);
      rows.push({ prn, phase: lr - lb, phase2: l2b != null && l2r != null ? l2r - l2b : null, geom: (rr - rb) / L1 });
    }
    const ref = rows.find((row) => row.prn === refPrn);
    if (!ref || rows.length < 4) continue;
    phaseEpochs++;
    for (const row of rows) {
      if (row.prn === ref.prn) continue;
      const key = `${ref.prn}-${row.prn}`;
      const nFloat = (row.phase - ref.phase) - (row.geom - ref.geom);
      const slot = amb.get(key) ?? { sum: 0, n: 0, sum2: 0, n2: 0, last: null, bestSum: 0, bestN: 0 };
      if (slot.last != null && Math.abs(nFloat - slot.last) > 0.5) {
        if (slot.n > slot.bestN) {
          slot.bestSum = slot.sum;
          slot.bestN = slot.n;
        }
        slot.sum = 0;
        slot.n = 0;
        slot.sum2 = 0;
        slot.n2 = 0;
      }
      slot.last = nFloat;
      slot.sum += nFloat;
      slot.n++;
      if (slot.n >= slot.bestN) {
        slot.bestSum = slot.sum;
        slot.bestN = slot.n;
      }
      if (row.phase2 != null && ref.phase2 != null) {
        const geom2 = ((row.geom - ref.geom) * L1) / L2;
        slot.sum2 += (row.phase2 - ref.phase2) - geom2;
        slot.n2++;
      }
      amb.set(key, slot);
    }
  }

  const floats = [...amb.entries()].filter(([, s]) => s.bestN >= 8).map(([key, s]) => ({ key, value: s.bestSum / s.bestN, n: s.bestN }));
  const rounded = floats.map((f) => ({ ...f, fixed: Math.round(f.value), resid: Math.abs(f.value - Math.round(f.value)) }));
  const best = rounded.reduce((s, r) => s + r.resid * r.resid, 0);
  const second = rounded.reduce((s, r) => s + (r.resid + 0.5) * (r.resid + 0.5), 0);
  const ratio = best > 1e-9 ? second / best : 99;
  const fracOk = rounded.length >= 3 && rounded.filter((r) => r.resid < 0.25).length >= Math.ceil(rounded.length * 0.7) && ratio >= 3;
  const status: "fixed" | "float" = fracOk && phaseEpochs >= 8 ? "fixed" : "float";

  // Refino da posição com fase e ambiguidades fixas ou float.
  if (phaseEpochs >= 4) {
    for (let iter = 0; iter < 5; iter++) {
      const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const atl = [0, 0, 0];
      for (let e = 0; e < n; e++) {
        const be = base.epochs[e];
        const re = rover.epochs[e];
        if (!be || !re) continue;
        const t = epochTime(be.time);
        const rows: { prn: number; phase: number; geomM: number; los: [number, number, number] }[] = [];
        for (const id of be.satellites) {
          if (!id.startsWith("G") || !re.satellites.includes(id)) continue;
          const prn = Number(id.slice(1));
          const eph = pickEph(nav, prn, t);
          if (!eph) continue;
          const sat = satState(eph, t, roverPos);
          if (elevation(basePos, sat) < 0.26) continue;
          const lb = obs(be.values[id] ?? {}, ["L1"]);
          const lr = obs(re.values[id] ?? {}, ["L1"]);
          if (lb == null || lr == null) continue;
          const rb = Math.hypot(sat.x - basePos.x, sat.y - basePos.y, sat.z - basePos.z);
          const rr = Math.hypot(sat.x - roverPos.x, sat.y - roverPos.y, sat.z - roverPos.z);
          rows.push({ prn, phase: (lr - lb) * L1, geomM: rr - rb, los: [(sat.x - roverPos.x) / rr, (sat.y - roverPos.y) / rr, (sat.z - roverPos.z) / rr] });
        }
        const ref = rows.find((row) => row.prn === refPrn);
        if (!ref || rows.length < 4) continue;
        for (const row of rows) {
          if (row.prn === ref.prn) continue;
          const slot = amb.get(`${ref.prn}-${row.prn}`);
          if (!slot || slot.bestN < 8) continue;
          const nAmb = status === "fixed" ? Math.round(slot.bestSum / slot.bestN) : slot.bestSum / slot.bestN;
          const nNow = ((row.phase - ref.phase) - (row.geomM - ref.geomM)) / L1;
          if (Math.abs(nNow - slot.bestSum / slot.bestN) > 0.5) continue;
          const y = (row.phase - ref.phase) - (row.geomM - ref.geomM) - nAmb * L1;
          const h: [number, number, number] = [-(row.los[0] - ref.los[0]), -(row.los[1] - ref.los[1]), -(row.los[2] - ref.los[2])];
          for (let a = 0; a < 3; a++) {
            atl[a] += h[a] * y;
            for (let b = 0; b < 3; b++) ata[a][b] += h[a] * h[b];
          }
        }
      }
      const d = solve3(ata, atl);
      roverPos = { x: roverPos.x + d[0], y: roverPos.y + d[1], z: roverPos.z + d[2] };
      if (Math.hypot(d[0], d[1], d[2]) < 1e-4) break;
    }
  }

  const sigma = status === "fixed" ? 0.02 : Math.max(0.15, Math.sqrt(best / Math.max(rounded.length, 1)) * L1);
  const geo = ecefToGeodetic(roverPos);
  return {
    status,
    rover: geo,
    ecef: roverPos,
    baseline: { x: roverPos.x - basePos.x, y: roverPos.y - basePos.y, z: roverPos.z - basePos.z },
    sigmaM: sigma,
    ratio,
    epochsUsed: phaseEpochs || code.used,
    satellites: code.sats.size,
    dualFrequency: dual,
    notes: [
      status === "fixed" ? "Ambiguidades L1 fixadas em inteiros; teste de razão aprovado." : "Solução float: o teste de razão não aprovou a fixação inteira.",
      dual ? "Há fase L2 nas duas estações; a solução publicada usa a fase L1 em dupla diferença." : "Sem fase L2 comum; solução em frequência simples.",
      "Efemérides transmitidas, sem modelo ionosférico. Adequado a linhas curtas.",
      "O sigma é interno ao ajustamento e não substitui o relatório de um processamento homologado.",
    ],
  };
}

export type { RinexNav };
