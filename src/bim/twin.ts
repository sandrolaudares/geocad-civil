export type SensorKind = "nivel" | "vazao" | "chuva" | "recalque" | "outro";
export type AlertLevel = "ok" | "warn" | "alert" | "invalid";

export interface TwinSample {
  t: string;
  value: number;
}

export interface TwinSensor {
  id: string;
  name: string;
  kind: SensorKind;
  unit: string;
  elementId: number | null;
  x: number;
  y: number;
  z: number;
  warn: number | null;
  alert: number | null;
  rising: boolean;
  series: TwinSample[];
  source: "csv" | "json" | "http" | "mqtt" | "sample";
}

export function parseSensorTable(text: string, source: TwinSensor["source"] = "csv"): TwinSensor[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return parseSensorJson(trimmed, source);
  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error("CSV de sensores sem linhas");
  const header = splitCsv(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (name: string) => header.indexOf(name);
  const iId = Math.max(idx("id"), idx("sensor"), 0);
  const iName = idx("name") >= 0 ? idx("name") : idx("nome");
  const iKind = idx("kind") >= 0 ? idx("kind") : idx("tipo");
  const iUnit = idx("unit") >= 0 ? idx("unit") : idx("unidade");
  const iT = idx("t") >= 0 ? idx("t") : idx("time") >= 0 ? idx("time") : idx("data");
  const iV = idx("value") >= 0 ? idx("value") : idx("valor");
  const iX = idx("x") >= 0 ? idx("x") : idx("e");
  const iY = idx("y") >= 0 ? idx("y") : idx("n");
  const iZ = idx("z") >= 0 ? idx("z") : idx("h");
  const iWarn = idx("warn") >= 0 ? idx("warn") : idx("aviso");
  const iAlert = idx("alert") >= 0 ? idx("alert") : idx("alerta");
  const iEl = idx("element") >= 0 ? idx("element") : idx("elemento");
  if (iV < 0 || iT < 0) throw new Error("CSV precisa das colunas t e value");
  const map = new Map<string, TwinSensor>();
  for (const line of lines.slice(1)) {
    const cols = splitCsv(line);
    const id = cols[iId] || "S";
    const value = Number(String(cols[iV] ?? "").replace(",", "."));
    if (!Number.isFinite(value)) continue;
    let sensor = map.get(id);
    if (!sensor) {
      sensor = {
        id,
        name: (iName >= 0 ? cols[iName] : id) || id,
        kind: normalizeKind(iKind >= 0 ? cols[iKind] : ""),
        unit: (iUnit >= 0 ? cols[iUnit] : "") || "",
        elementId: iEl >= 0 && cols[iEl] ? Number(cols[iEl]) : null,
        x: iX >= 0 ? Number(cols[iX]) : 0,
        y: iY >= 0 ? Number(cols[iY]) : 0,
        z: iZ >= 0 ? Number(cols[iZ]) : 0,
        warn: iWarn >= 0 && cols[iWarn] !== "" ? Number(cols[iWarn]) : null,
        alert: iAlert >= 0 && cols[iAlert] !== "" ? Number(cols[iAlert]) : null,
        rising: true,
        series: [],
        source,
      };
      map.set(id, sensor);
    }
    sensor.series.push({ t: cols[iT], value });
  }
  return [...map.values()];
}

function parseSensorJson(text: string, source: TwinSensor["source"]): TwinSensor[] {
  const data = JSON.parse(text) as unknown;
  const rows = Array.isArray(data) ? data : (data as { sensors?: unknown[] }).sensors;
  if (!Array.isArray(rows)) throw new Error("JSON de sensores inválido");
  return rows.map((row, i) => {
    const r = row as Record<string, unknown>;
    const seriesRaw = Array.isArray(r.series) ? r.series : [];
    return {
      id: String(r.id ?? `S${i + 1}`),
      name: String(r.name ?? r.nome ?? r.id ?? `S${i + 1}`),
      kind: normalizeKind(String(r.kind ?? r.tipo ?? "")),
      unit: String(r.unit ?? r.unidade ?? ""),
      elementId: r.elementId == null && r.element == null ? null : Number(r.elementId ?? r.element),
      x: Number(r.x ?? r.e ?? 0),
      y: Number(r.y ?? r.n ?? 0),
      z: Number(r.z ?? r.h ?? 0),
      warn: r.warn == null && r.aviso == null ? null : Number(r.warn ?? r.aviso),
      alert: r.alert == null && r.alerta == null ? null : Number(r.alert ?? r.alerta),
      rising: r.rising !== false,
      series: seriesRaw.map((s) => {
        const p = s as Record<string, unknown>;
        return { t: String(p.t ?? p.time ?? ""), value: Number(p.value ?? p.valor) };
      }),
      source,
    };
  });
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') q = !q;
    else if ((c === "," || c === ";") && !q) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function normalizeKind(raw: string): SensorKind {
  const v = raw.toLowerCase();
  if (v.includes("nivel") || v.includes("level") || v.includes("water")) return "nivel";
  if (v.includes("vaz") || v.includes("flow")) return "vazao";
  if (v.includes("chuva") || v.includes("rain")) return "chuva";
  if (v.includes("recal") || v.includes("settle")) return "recalque";
  return "outro";
}

export function valueAt(sensor: TwinSensor, index: number): number | null {
  if (!sensor.series.length) return null;
  const i = Math.max(0, Math.min(sensor.series.length - 1, index));
  const v = sensor.series[i]?.value;
  return Number.isFinite(v) ? v : null;
}

export function timelineLength(sensors: TwinSensor[]): number {
  return sensors.reduce((n, s) => Math.max(n, s.series.length), 0);
}

export function colorForLevel(level: AlertLevel): number {
  if (level === "alert") return 0xc0392b;
  if (level === "warn") return 0xd68910;
  if (level === "ok") return 0x1e8449;
  return 0x7f8c8d;
}

export function rampColor(value: number, min: number, max: number): number {
  const t = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const r = Math.round(30 + t * 190);
  const g = Math.round(140 - t * 90);
  const b = Math.round(90 - t * 50);
  return (r << 16) | (g << 8) | b;
}
