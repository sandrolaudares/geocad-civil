/** Importação de pontos e cadernetas de estação total. */

import type { FieldShot } from "./types";

export interface ParsedPoint {
  id: string;
  x: number;
  y: number;
  z: number;
  code: string;
}

export interface ParseResult {
  format: string;
  points: ParsedPoint[];
  shots: FieldShot[];
  notes: string[];
}

export interface CsvOptions {
  separator: string;
  decimal: "," | ".";
  columns: { id: number; x: number; y: number; z: number; code: number };
  hasHeader: boolean;
}

function num(text: string, decimal: "," | "." = "."): number {
  const raw = decimal === "," ? text.replace(/\./g, "").replace(",", ".") : text.replace(",", ".");
  return Number(raw);
}

function split(line: string, separator: string): string[] {
  if (separator === " ") return line.trim().split(/\s+/);
  return line.split(separator).map((s) => s.trim());
}

export function parseConfigurableCsv(text: string, options: CsvOptions): ParseResult {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const start = options.hasHeader ? 1 : 0;
  const points: ParsedPoint[] = [];
  for (let i = start; i < lines.length; i++) {
    const cols = split(lines[i], options.separator);
    const x = num(cols[options.columns.x] ?? "", options.decimal);
    const y = num(cols[options.columns.y] ?? "", options.decimal);
    const z = num(cols[options.columns.z] ?? "0", options.decimal);
    if (![x, y, z].every(Number.isFinite)) continue;
    points.push({
      id: cols[options.columns.id] || `P${points.length + 1}`,
      x,
      y,
      z,
      code: options.columns.code >= 0 ? cols[options.columns.code] ?? "" : "",
    });
  }
  if (!points.length) throw new Error("nenhum ponto válido no CSV");
  return { format: "CSV/XYZ configurável", points, shots: [], notes: [`${points.length} pontos`] };
}

function dmsToDeg(raw: string): number {
  const t = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(t) && !t.includes(".")) {
    // packed DDDMMSS or DDMMSS
  }
  const packed = t.replace(/[^0-9+-]/g, "");
  if (/^[+-]?\d{5,7}$/.test(packed) && !t.includes(".") && !t.includes(",")) {
    const sign = packed.startsWith("-") ? -1 : 1;
    const digits = packed.replace(/^[+-]/, "").padStart(7, "0");
    const d = Number(digits.slice(0, digits.length - 4));
    const m = Number(digits.slice(-4, -2));
    const s = Number(digits.slice(-2));
    return sign * (d + m / 60 + s / 3600);
  }
  const n = Number(t.replace(",", "."));
  if (Number.isFinite(n)) return n;
  throw new Error(`ângulo inválido: ${raw}`);
}

/** Leica GSI-8 e GSI-16. Palavras 11 ponto, 21 Hz, 22 V, 31 SD, 32 HD, 81/82/83 E/N/H, 87 IH, 88 TH. */
export function parseLeicaGsi(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const shots: FieldShot[] = [];
  const notes: string[] = [];
  let format = "Leica GSI";
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const words = line.trim().split(/\s+/);
    const rec: Record<string, string> = {};
    for (const word of words) {
      const m = /^(\*?)(\d{2}).*?([+-])(\d+)\s*$/.exec(word);
      if (!m) continue;
      const wi = m[2];
      const payload = m[4];
      if (payload.length >= 16) format = "Leica GSI-16";
      else if (format === "Leica GSI") format = "Leica GSI-8";
      rec[wi] = (m[3] === "-" ? "-" : "") + payload;
    }
    const id = (rec["11"] ?? "").replace(/^0+/, "") || `P${points.length + 1}`;
    const scale = (v: string | undefined, digits: number) => {
      if (!v) return NaN;
      const sign = v.startsWith("-") ? -1 : 1;
      const n = Number(v.replace(/^[+-]/, ""));
      return sign * n / 10 ** digits;
    };
    if (rec["81"] && rec["82"]) {
      points.push({
        id,
        x: scale(rec["81"], 3),
        y: scale(rec["82"], 3),
        z: rec["83"] ? scale(rec["83"], 3) : 0,
        code: "",
      });
    }
    if (rec["21"] && rec["31"]) {
      shots.push({
        station: "",
        backsight: "",
        foresight: id,
        hzDeg: dmsToDeg(rec["21"]),
        vDeg: rec["22"] ? dmsToDeg(rec["22"]) : 90,
        slopeDist: scale(rec["31"], 3),
        instrumentHeight: rec["87"] ? scale(rec["87"], 3) : 0,
        targetHeight: rec["88"] ? scale(rec["88"], 3) : 0,
        code: "",
        face: "",
      });
    }
  }
  notes.push(`${points.length} coordenadas, ${shots.length} visadas`);
  if (!points.length && !shots.length) throw new Error("nenhum registro GSI reconhecido");
  return { format, points, shots, notes };
}

/** CSV exportado de Leica IDX/DBX (Id, E, N, H, Code) quando o arquivo é texto. */
export function parseLeicaIdxCsv(text: string): ParseResult {
  return { ...parseConfigurableCsv(text, { separator: text.includes(";") ? ";" : ",", decimal: text.includes(",") && !text.includes(";") ? "," : ".", columns: { id: 0, x: 1, y: 2, z: 3, code: 4 }, hasHeader: /[A-Za-z]/.test(text.split(/\n/)[0] ?? "") }), format: "Leica IDX/DBX CSV" };
}

/** Topcon GTS-7 / FC: linhas STN, BS, SS/HV/SD ou coordenadas. */
export function parseTopcon(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const shots: FieldShot[] = [];
  let station = "";
  let backsight = "";
  let ih = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[,\s]+/);
    const tag = parts[0].toUpperCase();
    if (tag === "STN" || tag === "ST") {
      station = parts[1] ?? "";
      ih = Number(parts[2] ?? "0") || 0;
    } else if (tag === "BS" || tag === "BKB") {
      backsight = parts[1] ?? "";
    } else if (tag === "SS" || tag === "HV" || tag === "SD" || tag === "FS") {
      const id = parts[1] ?? `P${shots.length + 1}`;
      const a = Number(parts[2]);
      const b = Number(parts[3]);
      const c = Number(parts[4]);
      if ([a, b, c].every(Number.isFinite) && Math.abs(a) > 1000) {
        points.push({ id, x: a, y: b, z: c, code: parts[5] ?? "" });
      } else {
        shots.push({
          station,
          backsight,
          foresight: id,
          hzDeg: dmsToDeg(parts[2] ?? "0"),
          vDeg: dmsToDeg(parts[3] ?? "90"),
          slopeDist: Number(String(parts[4] ?? "0").replace(",", ".")),
          instrumentHeight: ih,
          targetHeight: Number(parts[5] ?? "0") || 0,
          code: parts[6] ?? "",
          face: "",
        });
      }
    } else if (parts.length >= 4 && Number.isFinite(Number(parts[1])) && Number.isFinite(Number(parts[2]))) {
      points.push({ id: parts[0], x: Number(parts[1]), y: Number(parts[2]), z: Number(parts[3] ?? "0"), code: parts[4] ?? "" });
    }
  }
  if (!points.length && !shots.length) throw new Error("nenhum registro Topcon reconhecido");
  return { format: "Topcon GTS-7/FC", points, shots, notes: [`estação ${station || "não informada"}`] };
}

/** South DAT/RAW texto: ponto, E, N, Z, código ou observações. */
export function parseSouth(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const shots: FieldShot[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/[,\s;]+/);
    if (parts.length >= 4 && Number.isFinite(Number(parts[1])) && Math.abs(Number(parts[1])) > 1000) {
      points.push({ id: parts[0], x: Number(parts[1]), y: Number(parts[2]), z: Number(parts[3]), code: parts[4] ?? "" });
    } else if (parts.length >= 5) {
      shots.push({
        station: parts[0],
        backsight: parts[1],
        foresight: parts[2],
        hzDeg: dmsToDeg(parts[3]),
        vDeg: dmsToDeg(parts[4]),
        slopeDist: Number(parts[5] ?? "0"),
        instrumentHeight: Number(parts[6] ?? "0") || 0,
        targetHeight: Number(parts[7] ?? "0") || 0,
        code: parts[8] ?? "",
        face: "",
      });
    }
  }
  if (!points.length && !shots.length) throw new Error("nenhum registro South reconhecido");
  return { format: "South DAT/RAW", points, shots, notes: [] };
}

/** Trimble DC texto e JobXML simplificado. */
export function parseTrimble(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const shots: FieldShot[] = [];
  if (text.includes("<JOBFile") || text.includes("<Reductions") || text.includes("JobXML")) {
    const blocks = text.split(/<Point[\s>]/).slice(1);
    for (const block of blocks) {
      const id = /<Name>([^<]+)<\/Name>/.exec(block)?.[1] ?? /Name="([^"]+)"/.exec(block)?.[1] ?? `P${points.length + 1}`;
      const east = Number(/<East(?:ing)?>([^<]+)<\/East/.exec(block)?.[1] ?? "");
      const north = Number(/<North(?:ing)?>([^<]+)<\/North/.exec(block)?.[1] ?? "");
      const elev = Number(/<Elevation>([^<]+)<\/Elevation>/.exec(block)?.[1] ?? "0");
      if (Number.isFinite(east) && Number.isFinite(north)) points.push({ id, x: east, y: north, z: Number.isFinite(elev) ? elev : 0, code: "" });
    }
    if (!points.length) throw new Error("JobXML sem pontos reduzidos");
    return { format: "Trimble JobXML", points, shots, notes: ["lidos pontos reduzidos do JobXML"] };
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("69") || line.includes("KI")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 5) {
        points.push({ id: parts[1], x: Number(parts[2]), y: Number(parts[3]), z: Number(parts[4]), code: parts[5] ?? "" });
      }
    } else {
      const parts = line.split(/[,\s]+/);
      if (parts.length >= 4 && Number.isFinite(Number(parts[1]))) {
        points.push({ id: parts[0], x: Number(parts[1]), y: Number(parts[2]), z: Number(parts[3]), code: parts[4] ?? "" });
      }
    }
  }
  if (!points.length) throw new Error("nenhum ponto Trimble reconhecido");
  return { format: "Trimble DC texto", points, shots, notes: [] };
}

/** Nikon / Sokkia RAW texto: SS, SD, HV. */
export function parseNikonSokkia(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const shots: FieldShot[] = [];
  let station = "";
  let ih = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[,\s]+/);
    const tag = parts[0].toUpperCase();
    if (tag === "ST" || tag === "STN") {
      station = parts[1] ?? "";
      ih = Number(parts.find((p) => p.startsWith("HI"))?.slice(2) ?? parts[3] ?? "0") || 0;
    } else if (tag === "SS" || tag === "SD" || tag === "F1" || tag === "BS") {
      shots.push({
        station,
        backsight: tag === "BS" ? parts[1] ?? "" : "",
        foresight: parts[1] ?? "",
        hzDeg: dmsToDeg(parts[3] ?? parts[2] ?? "0"),
        vDeg: dmsToDeg(parts[4] ?? parts[3] ?? "90"),
        slopeDist: Number(parts[2] ?? parts[4] ?? "0"),
        instrumentHeight: ih,
        targetHeight: 0,
        code: parts[5] ?? "",
        face: tag === "F1" ? "D" : "",
      });
    } else if (parts.length >= 4 && Number.isFinite(Number(parts[1])) && Math.abs(Number(parts[1])) > 100) {
      points.push({ id: parts[0], x: Number(parts[1]), y: Number(parts[2]), z: Number(parts[3]), code: parts[4] ?? "" });
    }
  }
  if (!points.length && !shots.length) throw new Error("nenhum registro Nikon/Sokkia reconhecido");
  return { format: "Nikon/Sokkia RAW", points, shots, notes: [] };
}

export function detectAndParse(filename: string, text: string, csv?: CsvOptions): ParseResult {
  const name = filename.toLowerCase();
  const head = text.slice(0, 400);
  if (name.endsWith(".gsi") || /^\*?11/.test(text.trim()) || text.includes("*11")) return parseLeicaGsi(text);
  if (name.endsWith(".xml") || head.includes("JOBFile") || head.includes("JobXML")) return parseTrimble(text);
  if (name.endsWith(".dc") || head.includes("00NMSC")) return parseTrimble(text);
  if (name.endsWith(".sdr") || head.includes("00NMSDR") || /\bGTS-?7\b/i.test(head) || name.includes("topcon")) return parseTopcon(text);
  if (name.endsWith(".dat") || name.endsWith(".raw") || name.includes("south")) return parseSouth(text);
  if (name.includes("nikon") || name.includes("sokkia") || /^ST,/m.test(text)) return parseNikonSokkia(text);
  if (name.includes("idx") || name.includes("dbx")) return parseLeicaIdxCsv(text);
  if (csv) return parseConfigurableCsv(text, csv);
  const sep = text.includes(";") ? ";" : text.includes("\t") ? "\t" : text.includes(",") ? "," : " ";
  return parseConfigurableCsv(text, {
    separator: sep,
    decimal: sep === ";" ? "," : ".",
    columns: { id: 0, x: 1, y: 2, z: 3, code: 4 },
    hasHeader: /[A-Za-z]/.test(text.split(/\n/)[0] ?? ""),
  });
}

export const FORMAT_NOTES = [
  "XYZ/CSV: colunas e separador configuráveis (vírgula, ponto e vírgula, tabulação ou espaço); decimal ponto ou vírgula.",
  "Leica GSI-8 e GSI-16: palavras 11, 21, 22, 31, 81, 82, 83, 87 e 88.",
  "Leica IDX/IDEX: texto com a seção POINTS. DBX clássico XCF/X01 não tem especificação pública; DBX SQLite e HeXML são lidos.",
  "Topcon GTS-7 e FC: registros STN, BS, SS, HV e coordenadas em texto.",
  "South DAT/RAW: linhas de coordenadas ou de visada em texto.",
  "Trimble: JobXML, DC 10.70 em texto de largura fixa e .job pelo enquadramento público do OpenFieldView. O .job não tem especificação publicada pela Trimble.",
  "Nikon/Sokkia RAW texto: estações, visadas SS/SD e coordenadas.",
];
