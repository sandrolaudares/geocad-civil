export interface RoadAlignPoint {
  station: number;
  x: number;
  y: number;
  heading: number;
  label: string;
}

export interface RoadCurve {
  pi: number;
  kind: string;
  radius: number;
  deltaDeg: number;
  tangent: number;
  length: number;
  external: number;
  lsIn: number;
  lsOut: number;
  thetaInDeg: number;
  thetaOutDeg: number;
  shiftIn: number;
  shiftOut: number;
  throwIn: number;
  throwOut: number;
  pc: number;
  pt: number;
}

export interface RoadVertical {
  pivStation: number;
  pivZ: number;
  lv: number;
  i1: number;
  i2: number;
  aPercent: number;
  k: number;
  pcv: number;
  ptv: number;
  extremumStation: number | null;
  extremumZ: number | null;
}

export interface RoadSection {
  station: number;
  terrainZ: number;
  designZ: number;
  cutArea: number;
  fillArea: number;
  e: number;
  pavement: number;
  subgradeZ: number;
  ground: { offset: number; z: number }[];
  design: { offset: number; z: number }[];
}

export interface RoadNote {
  station: number;
  terrainZ: number;
  designZ: number;
  red: number;
  leftEdgeOffset: number;
  leftEdgeZ: number;
  rightEdgeOffset: number;
  rightEdgeZ: number;
  leftDayOffset: number;
  leftDayZ: number;
  rightDayOffset: number;
  rightDayZ: number;
  cutArea: number;
  fillArea: number;
  e: number;
}

export interface RoadVolume {
  station: number;
  cutArea: number;
  fillArea: number;
  cutVol: number;
  fillVol: number;
  prismCut: number;
  prismFill: number;
  cumCut: number;
  cumFill: number;
  mass: number;
}

export interface RoadResult {
  ok: true;
  minRadius: number;
  alignment: {
    length: number;
    points: RoadAlignPoint[];
    stations: RoadAlignPoint[];
    curves: RoadCurve[];
  };
  profile?: { station: number; terrainZ: number | null; designZ: number; label: string }[];
  vertical?: RoadVertical[];
  sections?: RoadSection[];
  notes?: RoadNote[];
  volumes?: RoadVolume[];
  corridor?: {
    points: { x: number; y: number; z: number }[];
    triangles: [number, number, number][];
    leftDaylight: { x: number; y: number; z: number; station: number }[];
    rightDaylight: { x: number; y: number; z: number; station: number }[];
  };
  superelevation?: { station: number; e: number }[];
}

type RoadWasm = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  road_design: (body: string) => string;
};

let wasmPromise: Promise<RoadWasm> | null = null;

async function loadRoadWasm(): Promise<RoadWasm> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasm = (await import("../wasm/geocad_engine.js")) as unknown as RoadWasm;
      const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
      await wasm.default({ module_or_path: wasmUrl });
      if (typeof wasm.road_design !== "function") {
        throw new Error("o motor Rust/WASM não expõe o projeto viário");
      }
      return wasm;
    })();
  }
  return wasmPromise;
}

export async function roadDesign(body: unknown): Promise<RoadResult> {
  const wasm = await loadRoadWasm();
  const raw = wasm.road_design(JSON.stringify(body));
  const data = JSON.parse(raw) as RoadResult & { ok?: boolean; error?: string };
  if (!data || data.ok !== true) {
    throw new Error(data?.error || "falha no projeto viário");
  }
  return data;
}
