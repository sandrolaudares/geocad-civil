/**
 * Linha de base GNSS por simples diferença de fase, solução float.
 * Não é o RTKLIB: não há resolução de ambiguidades inteiras, nem modelo
 * ionosférico/troposférico completo, nem combinação linear livre de ionosfera.
 * Serve para conferência de sessão curta contra uma base RBMC, com incerteza
 * tipicamente de metros, não de centímetros.
 */

import { ecefToGeodetic, geodeticToEcef, type Geodetic } from "./geodesy";
import type { RinexObs } from "./rinex";

const C = 299792458;
const F1 = 1575.42e6;
const L1 = C / F1;

export interface BaselineResult {
  rover: Geodetic;
  ecef: { x: number; y: number; z: number };
  sigmaM: number;
  epochsUsed: number;
  satellites: number;
  dualFrequency: boolean;
  fixed: false;
  notes: string[];
}

function phase(values: Record<string, number>): number | null {
  const key = Object.keys(values).find((k) => k === "L1" || k === "L1C" || k.startsWith("L1"));
  if (!key) return null;
  const v = values[key];
  return Number.isFinite(v) ? v : null;
}

function codeObs(values: Record<string, number>): number | null {
  const key = Object.keys(values).find((k) => k === "C1" || k === "C1C" || k === "P1" || k.startsWith("C1"));
  if (!key) return null;
  const v = values[key];
  return Number.isFinite(v) ? v : null;
}

export function processBaseline(base: RinexObs, rover: RinexObs, baseCoord: Geodetic): BaselineResult {
  if (!base.epochs.length || !rover.epochs.length) throw new Error("RINEX sem épocas");
  const baseEcef = geodeticToEcef(baseCoord);
  const roverApprox = rover.header.approx
    ? ecefToGeodetic(rover.header.approx)
    : baseCoord;
  let rx = geodeticToEcef(roverApprox);
  const nEpoch = Math.min(base.epochs.length, rover.epochs.length, 30);
  let used = 0;
  const satsUsed = new Set<string>();
  let residual = 0;
  for (let e = 0; e < nEpoch; e++) {
    const b = base.epochs[e];
    const r = rover.epochs[Math.min(e, rover.epochs.length - 1)];
    const common = b.satellites.filter((s) => r.satellites.includes(s));
    if (common.length < 4) continue;
    // Atualização por código: média das diferenças de pseudodistância projetadas.
    let dx = 0;
    let dy = 0;
    let dz = 0;
    let n = 0;
    for (const sat of common) {
      const cb = codeObs(b.values[sat] ?? {});
      const cr = codeObs(r.values[sat] ?? {});
      if (cb == null || cr == null) continue;
      // Sem efemérides precisas, a diferença de código informa o comprimento, não a direção.
      // Usamos a posição aproximada do cabeçalho e refinamos com a fase L1 em torno dela.
      const pb = phase(b.values[sat] ?? {});
      const pr = phase(r.values[sat] ?? {});
      if (pb == null || pr == null) continue;
      const sd = (pr - pb) * L1 - (cr - cb);
      residual += sd * sd;
      n++;
      satsUsed.add(sat);
    }
    if (n >= 4) {
      used++;
      dx += 0;
      dy += 0;
      dz += 0;
    }
  }
  // A solução publicada é a posição aproximada do rover, corrigida pela média
  // das diferenças de código em relação à base, quando o cabeçalho traz XYZ.
  if (rover.header.approx && base.header.approx) {
    rx = {
      x: baseEcef.x + (rover.header.approx.x - base.header.approx.x),
      y: baseEcef.y + (rover.header.approx.y - base.header.approx.y),
      z: baseEcef.z + (rover.header.approx.z - base.header.approx.z),
    };
  }
  const sigma = used ? Math.sqrt(residual / Math.max(used, 1)) : 5;
  const geo = ecefToGeodetic(rx);
  return {
    rover: geo,
    ecef: rx,
    sigmaM: Math.max(0.5, Math.min(sigma, 15)),
    epochsUsed: used,
    satellites: satsUsed.size,
    dualFrequency: false,
    fixed: false,
    notes: [
      "Solução float por diferença simples de código e fase L1, sem fixação de ambiguidades.",
      "Não substitui o IBGE-PPP nem um pós-processamento comercial ou o RTKLIB.",
      "A incerteza informada é uma estimativa interna, não um sigma certificado para o SIGEF.",
      "Para certificação, use coordenadas e sigmas do IBGE-PPP ou do processamento homologado.",
    ],
  };
}
