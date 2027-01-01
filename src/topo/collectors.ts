/**
 * Leitores de coletoras.
 * IDX/IDEX e DC 10.70 são texto documentado.
 * O .job do Trimble Access não tem especificação publicada; a leitura segue o
 * enquadramento público descrito pelo OpenFieldView (Apache-2.0) e devolve
 * pontos com coordenadas de grade ou WGS84 quando o registro as traz.
 * O DBX clássico da Leica (XCF/X01) não tem especificação pública. Quando o
 * arquivo é SQLite, as tabelas de pontos são lidas. Caso contrário o usuário
 * deve exportar HeXML, IDX, GSI ou CSV.
 */

import initSqlJs from "sql.js/dist/sql-wasm-browser.js";
import type { FieldShot } from "./types";
import type { ParseResult, ParsedPoint } from "./parsers";

export const COLLECTOR_NOTES = [
  "Leica IDX/IDEX: arquivo texto com seções HEADER, DATABASE e POINTS (PointID, East, North, Elevation, Code).",
  "Leica DBX clássico (XCF, X01 e demais arquivos do job) não tem especificação pública da Leica. O GeoCAD lê DBX quando o job é um banco SQLite com tabela de pontos, e lê HeXML quando essa exportação acompanha o job.",
  "Trimble DC 10.70 é texto de largura fixa, não binário. São lidos os registros 02, 69, 79, D9 e E0.",
  "Trimble .job não tem especificação publicada. A leitura usa o enquadramento descrito pelo projeto aberto OpenFieldView e extrai nome, grade e posição WGS84 quando esses registros existem. JobXML continua sendo o substituto documentado.",
];

function textOf(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function looksText(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 400);
  let odd = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) odd++;
  return odd < 2;
}

export function parseIdex(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const block = /POINTS\s*\(([^)]*)\)([\s\S]*?)(?:END DATABASE|LINES|CODES|$)/i.exec(text);
  if (!block) throw new Error("IDX/IDEX sem seção POINTS");
  const cols = block[1].split(",").map((c) => c.trim().toLowerCase());
  const iId = cols.findIndex((c) => c === "pointid" || c === "id");
  const iE = cols.findIndex((c) => c === "east");
  const iN = cols.findIndex((c) => c === "north");
  const iH = cols.findIndex((c) => c === "elevation");
  const iC = cols.findIndex((c) => c === "code");
  for (const raw of block[2].split(/;|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("END")) continue;
    const parts = line.split(",").map((p) => p.trim().replace(/^"|"$/g, ""));
    const east = Number(parts[iE]);
    const north = Number(parts[iN]);
    if (!Number.isFinite(east) || !Number.isFinite(north)) continue;
    points.push({
      id: parts[iId] || parts[0],
      x: east,
      y: north,
      z: Number(parts[iH]) || 0,
      code: parts[iC] ?? "",
    });
  }
  if (!points.length) throw new Error("IDX/IDEX sem pontos com coordenadas");
  return { format: "Leica IDX/IDEX", points, shots: [], notes: ["lido o formato texto IDEX"] };
}

function field(line: string, start: number, len: number): string {
  return line.slice(start - 1, start - 1 + len).trim();
}

export function parseTrimbleDc(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const shots: FieldShot[] = [];
  let station = "";
  let ih = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.padEnd(110, " ");
    const code = line.slice(0, 2);
    if (code === "02" || code === "E0") {
      station = field(line, 5, 16);
      ih = Number(field(line, 69, 16)) || 0;
    } else if (code === "69") {
      const north = Number(field(line, 21, 16));
      const east = Number(field(line, 37, 16));
      const elev = Number(field(line, 53, 16));
      if (Number.isFinite(east) && Number.isFinite(north)) {
        points.push({ id: field(line, 5, 16), x: east, y: north, z: Number.isFinite(elev) ? elev : 0, code: field(line, 69, 16) });
      }
    } else if (code === "79" || code === "D9") {
      shots.push({
        station: field(line, 5, 16) || station,
        backsight: "",
        foresight: field(line, 21, 16),
        hzDeg: Number(field(line, 69, 16)) || 0,
        vDeg: Number(field(line, 53, 16)) || 0,
        slopeDist: Number(field(line, 37, 16)) || 0,
        instrumentHeight: ih,
        targetHeight: 0,
        code: field(line, 85, 16),
        face: "",
      });
    }
  }
  if (!points.length && !shots.length) throw new Error("DC sem registros 69, 79 ou D9");
  return { format: "Trimble DC 10.70", points, shots, notes: ["DC lido como texto de largura fixa"] };
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}
function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}
function f64(view: DataView, offset: number): number {
  return view.getFloat64(offset, true);
}
function cstr(bytes: Uint8Array, offset: number): { text: string; next: number } {
  let end = offset;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return { text: new TextDecoder().decode(bytes.slice(offset, end)), next: end + 1 };
}

export function parseTrimbleJob(bytes: Uint8Array): ParseResult {
  const magic = new TextDecoder().decode(bytes.slice(0, 31));
  if (!magic.startsWith("Trimble General Survey Journal")) throw new Error("arquivo .job sem o cabeçalho Trimble General Survey Journal");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const points: ParsedPoint[] = [];
  const notes = ["Trimble não publica o formato .job. Leitura pelo enquadramento descrito no OpenFieldView."];
  let offset = 48;
  let pending: { name: string; code: string } | null = null;
  while (offset + 4 < bytes.length) {
    const n = u32(view, offset);
    if (n < 25 || offset + 4 + n > bytes.length) break;
    const rec = offset + 4;
    const type = u16(view, rec + 7);
    const payload = rec + 23;
    const payloadLen = n - 25;
    if (type === 2 && payloadLen > 8) {
      let p = payload;
      const note = cstr(bytes, p);
      p = note.next;
      if (p + 4 <= bytes.length) {
        const count = u32(view, p);
        p += 4;
        let code = "";
        for (let i = 0; i < count && p < bytes.length; i++) {
          const num = cstr(bytes, p);
          p = num.next;
          const name = cstr(bytes, p);
          p = name.next;
          code = `${num.text}${name.text}` || code;
          if (p + 3 <= bytes.length) p += 3;
          const attrs = p + 4 <= bytes.length ? u32(view, p) : 0;
          p += 4;
          for (let a = 0; a < attrs && p + 2 < bytes.length; a++) {
            const kind = u16(view, p);
            p += 2;
            const an = cstr(bytes, p);
            p = an.next;
            if (kind === 0) p += 8;
            else if (kind === 7) p += 4;
            else if (kind === 2) {
              p += 2;
              p = cstr(bytes, p).next;
            } else p = cstr(bytes, p).next;
          }
        }
        p = cstr(bytes, p).next;
        p = cstr(bytes, p).next;
        p += 2;
        const name = cstr(bytes, p);
        pending = { name: name.text || `P${points.length + 1}`, code };
      }
    } else if ((type === 17 || type === 15) && pending && payloadLen >= 24) {
      const a = f64(view, payload);
      const b = f64(view, payload + 8);
      const c = f64(view, payload + 16);
      if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) < 1e10) {
        if (type === 17) points.push({ id: pending.name, x: b, y: a, z: Number.isFinite(c) ? c : 0, code: pending.code });
        else points.push({ id: pending.name, x: (b * 180) / Math.PI, y: (a * 180) / Math.PI, z: Number.isFinite(c) ? c : 0, code: pending.code });
      }
    }
    offset += 4 + n;
  }
  if (!points.length) throw new Error("job sem coordenadas de grade ou WGS84 legíveis; exporte JobXML");
  return { format: "Trimble Access JOB", points, shots: [], notes };
}

export function parseHexml(text: string): ParseResult {
  const points: ParsedPoint[] = [];
  const blocks = text.split(/<Point[\s>]/i).slice(1);
  for (const block of blocks) {
    const id = /<(?:Name|PointName|ID)>([^<]+)</i.exec(block)?.[1] ?? `P${points.length + 1}`;
    const east = Number(/<(?:Easting|East|X)>([^<]+)</i.exec(block)?.[1] ?? "");
    const north = Number(/<(?:Northing|North|Y)>([^<]+)</i.exec(block)?.[1] ?? "");
    const elev = Number(/<(?:Elevation|Height|Z|EllipsoidalHeight)>([^<]+)</i.exec(block)?.[1] ?? "0");
    if (Number.isFinite(east) && Number.isFinite(north)) points.push({ id, x: east, y: north, z: Number.isFinite(elev) ? elev : 0, code: "" });
  }
  if (!points.length) throw new Error("HeXML sem pontos");
  return { format: "Leica HeXML", points, shots: [], notes: ["HeXML é a exportação documentada do job DBX"] };
}

async function sqlDb(bytes: Uint8Array) {
  const SQL = typeof document === "undefined"
    ? await initSqlJs({ wasmBinary: (await import("node:fs")).readFileSync("node_modules/sql.js/dist/sql-wasm.wasm") })
    : await initSqlJs({ locateFile: () => new URL("./sql-wasm-browser.wasm", document.baseURI).href });
  return new SQL.Database(bytes);
}

export async function parseDbxSqlite(bytes: Uint8Array): Promise<ParseResult> {
  const db = await sqlDb(bytes);
  const tables = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
  const names = (tables[0]?.values ?? []).map((row) => String(row[0]));
  const points: ParsedPoint[] = [];
  for (const table of names) {
    const info = db.exec(`PRAGMA table_info("${table.replace(/"/g, "")}")`);
    const cols = (info[0]?.values ?? []).map((row) => String(row[1]));
    const idCol = cols.find((c) => /^(id|name|pointid|ptid|nome)$/i.test(c));
    const eCol = cols.find((c) => /^(east|easting|x|e)$/i.test(c));
    const nCol = cols.find((c) => /^(north|northing|y|n)$/i.test(c));
    const hCol = cols.find((c) => /^(height|elevation|z|h|alt)$/i.test(c));
    const cCol = cols.find((c) => /^(code|codigo)$/i.test(c));
    if (!idCol || !eCol || !nCol) continue;
    const rows = db.exec(`SELECT "${idCol}","${eCol}","${nCol}"${hCol ? `,"${hCol}"` : ""}${cCol ? `,"${cCol}"` : ""} FROM "${table.replace(/"/g, "")}"`);
    for (const row of rows[0]?.values ?? []) {
      const east = Number(row[1]);
      const north = Number(row[2]);
      if (!Number.isFinite(east) || !Number.isFinite(north)) continue;
      points.push({ id: String(row[0]), x: east, y: north, z: hCol ? Number(row[3]) || 0 : 0, code: cCol ? String(row[hCol ? 4 : 3] ?? "") : "" });
    }
  }
  db.close();
  if (!points.length) throw new Error("SQLite sem tabela de pontos com leste e norte");
  return { format: "Leica DBX SQLite", points, shots: [], notes: ["job lido como banco SQLite"] };
}

export async function parseCollectorFile(filename: string, bytes: Uint8Array): Promise<ParseResult> {
  const name = filename.toLowerCase();
  const sqlite = bytes.length > 16 && textOf(bytes.slice(0, 15)) === "SQLite format 3";
  if (sqlite || name.endsWith(".dbx")) {
    if (sqlite) return parseDbxSqlite(bytes);
    throw new Error("DBX clássico da Leica (XCF/X01) não tem especificação pública. Exporte HeXML, IDX, GSI ou CSV no Infinity ou no Captivate.");
  }
  if (name.endsWith(".job") || textOf(bytes.slice(0, 31)).startsWith("Trimble General Survey Journal")) return parseTrimbleJob(bytes);
  const text = textOf(bytes);
  if (name.endsWith(".idx") || /POINTS\s*\(/i.test(text)) return parseIdex(text);
  if (name.endsWith(".xml") && /LandXML|Hexagon|HeXML/i.test(text)) return parseHexml(text);
  if (name.endsWith(".dc") || /^00/m.test(text) || /^69/m.test(text)) return parseTrimbleDc(text);
  if (!looksText(bytes)) throw new Error("arquivo binário sem leitor: use a exportação texto ou JobXML");
  throw new Error("formato de coletora não reconhecido");
}
