export interface GradeResult {
  ok: true;
  elevation: number;
  cut: number;
  fill: number;
  net: number;
  footprint: number;
  padArea: number;
  maxHeight: number;
  balanced: boolean;
  daylight: { x: number; y: number }[];
  pad: { x: number; y: number }[];
  tadpoles: { x1: number; y1: number; x2: number; y2: number }[];
  benches: { x: number; y: number }[][];
  mesh: { points: { x: number; y: number; z: number }[]; triangles: [number, number, number][] };
}

export interface PipeCheck {
  id: string;
  from: string;
  to: string;
  dn: number;
  material: string;
  n: number;
  system: string;
  length: number;
  slope: number;
  slopePercent: number;
  coverMin: number;
  coverMax: number;
  flow: number;
  qFull: number;
  vFull: number;
  yRatio: number;
  velocity: number;
  tau: number;
  coverOk: boolean;
  velocityOk: boolean;
  tauOk: boolean;
  depthOk: boolean;
  ok: boolean;
}

export interface PipeResult {
  ok: true;
  checksOk: boolean;
  structures: { id: string; kind: string; x: number; y: number; rim: number; invert: number; depth: number; diameter: number }[];
  pipes: PipeCheck[];
  profile: { station: number; ground: number; invert: number; structure: string }[];
  quantities: {
    lengths: { group: string; length: number }[];
    depthClasses: { ate1_5?: number; de1_5a3?: number; de3a5?: number; acima5?: number };
    excavation: number;
    bedding: number;
    backfill: number;
    structureCount: number;
    pipeLength: number;
  };
}

type SiteWasm = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  grade_pad: (body: string) => string;
  pipe_network: (body: string) => string;
};

let wasmPromise: Promise<SiteWasm> | null = null;

async function loadSiteWasm(): Promise<SiteWasm> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasm = (await import("../wasm/geocad_engine.js")) as unknown as SiteWasm;
      const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
      await wasm.default({ module_or_path: wasmUrl });
      if (typeof wasm.grade_pad !== "function" || typeof wasm.pipe_network !== "function") {
        throw new Error("o motor Rust/WASM não expõe terraplenagem e redes");
      }
      return wasm;
    })();
  }
  return wasmPromise;
}

function parseOk<T>(raw: string): T {
  const data = JSON.parse(raw) as T & { ok?: boolean; error?: string };
  if (!data || data.ok !== true) throw new Error(data?.error || "falha no cálculo");
  return data;
}

export async function gradePad(body: unknown): Promise<GradeResult> {
  const wasm = await loadSiteWasm();
  return parseOk<GradeResult>(wasm.grade_pad(JSON.stringify(body)));
}

export async function pipeNetwork(body: unknown): Promise<PipeResult> {
  const wasm = await loadSiteWasm();
  return parseOk<PipeResult>(wasm.pipe_network(JSON.stringify(body)));
}
