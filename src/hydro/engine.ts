export interface HydroDepression {
  id: number;
  parent: number | null;
  level: number;
  area: number;
  depth: number;
  volume: number;
  spill: number;
  bottom: number;
  catchment: number;
  fillHours: number;
  water: number;
  pondVolume: number;
  ring: { x: number; y: number }[];
}

export interface HydroPath {
  from: number;
  to: number | null;
  kind?: string;
  points: { x: number; y: number }[];
}

export interface HydroResult {
  ok: true;
  mode: string;
  width: number;
  height: number;
  cell: number;
  depressions: HydroDepression[];
  spillPaths: HydroPath[];
  fsmPaths: HydroPath[];
  ponds: { id: number; water: number; ring: { x: number; y: number }[] }[];
  points: { x: number; y: number; z: number }[];
  maxLevel: number;
}

export interface CloudResult {
  ok: true;
  count: number;
  kept: number;
  points: { x: number; y: number; z: number; class: number }[];
}

type HydroWasm = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  hydrology: (body: string) => string;
  read_point_cloud: (bytes: Uint8Array) => string;
};

let wasmPromise: Promise<HydroWasm> | null = null;

async function loadHydroWasm(): Promise<HydroWasm> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasm = (await import("../wasm/geocad_engine.js")) as unknown as HydroWasm;
      const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
      await wasm.default({ module_or_path: wasmUrl });
      if (typeof wasm.hydrology !== "function" || typeof wasm.read_point_cloud !== "function") {
        throw new Error("o motor Rust/WASM não expõe a hidrologia");
      }
      return wasm;
    })();
  }
  return wasmPromise;
}

function parseOk<T>(raw: string): T {
  const data = JSON.parse(raw) as T & { ok?: boolean; error?: string };
  if (!data || data.ok !== true) throw new Error(data?.error || "falha no cálculo hidrológico");
  return data;
}

export async function runHydrology(body: unknown): Promise<HydroResult> {
  const wasm = await loadHydroWasm();
  return parseOk<HydroResult>(wasm.hydrology(JSON.stringify(body)));
}

export async function readPointCloud(bytes: Uint8Array): Promise<CloudResult> {
  const wasm = await loadHydroWasm();
  return parseOk<CloudResult>(wasm.read_point_cloud(bytes));
}

export function parseAsciiDem(text: string): {
  width: number;
  height: number;
  origin_x: number;
  origin_y: number;
  cell: number;
  values: number[];
} {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const header: Record<string, number> = {};
  let i = 0;
  while (i < lines.length && /^[A-Za-z]/.test(lines[i])) {
    const [key, raw] = lines[i].split(/\s+/);
    header[key.toLowerCase()] = Number(raw);
    i++;
  }
  const width = header.ncols;
  const height = header.nrows;
  const cell = header.cellsize;
  const nodata = header.nodata_value ?? -9999;
  if (!(width >= 3 && height >= 3 && cell > 0)) throw new Error("cabeçalho ASCII do MDT inválido");
  const rows: number[][] = [];
  for (; i < lines.length; i++) {
    const vals = lines[i].split(/\s+/).map(Number);
    if (vals.length) rows.push(vals);
  }
  if (rows.length < height) throw new Error("grade ASCII incompleta");
  const values: number[] = [];
  for (let r = height - 1; r >= 0; r--) {
    const row = rows[height - 1 - r] ?? rows[r];
    for (let c = 0; c < width; c++) {
      const z = row[c];
      values.push(Number.isFinite(z) && z !== nodata ? z : 0);
    }
  }
  const origin_x = header.xllcorner ?? header.xllcenter - cell / 2;
  const origin_y = header.yllcorner ?? header.yllcenter - cell / 2;
  if (!Number.isFinite(origin_x) || !Number.isFinite(origin_y)) throw new Error("origem do MDT ASCII ausente");
  return { width, height, origin_x, origin_y, cell, values };
}
