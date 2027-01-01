export interface ChannelCatchment {
  areaM2: number;
  areaKm2: number;
  areaHa: number;
  lengthM: number;
  slope: number;
  dropM: number;
  meanZ: number;
  outletZ: number;
  outlet: { x: number; y: number };
  ring: { x: number; y: number }[];
  cells?: { x: number; y: number; cell: number }[];
  path: { x: number; y: number }[];
}

export interface ChannelSection {
  station: number;
  x: number;
  y: number;
  invert: number;
  ground: number;
  water: number;
  cutArea: number;
  fillArea: number;
  template: { offset: number; z: number }[];
  terrain: { offset: number; z: number }[];
}

export interface ChannelResult {
  ok: true;
  catchment: ChannelCatchment;
  tc: { method: string; minutes: number; kirpich: number; california: number; giandotti: number };
  idf: {
    k: number;
    a: number;
    b: number;
    c: number;
    returnPeriod: number;
    intensityMmH: number;
    durationMin: number;
    example: boolean;
  };
  peak: {
    method: string;
    reason: string;
    c: number;
    cn: number;
    qRational: number;
    qModified: number;
    qScs: number;
    qPeak: number;
    qDesign: number;
    frequencyFactor: number;
    rainfallMm: number;
    runoffMm: number;
    limitKm2: number;
  };
  channel: {
    section: string;
    b: number;
    zSide: number;
    diameter: number;
    n: number;
    lining: string;
    slope: number;
    length: number;
    yn: number;
    yc: number;
    velocity: number;
    froude: number;
    tau: number;
    area: number;
    radius: number;
    top: number;
    freeboard: number;
    bankDepth: number;
    permissibleVelocity: number;
    velocityOk: boolean;
    freeboardOk: boolean;
    froudeOk: boolean;
    regime: string;
    sizeMode: string;
    axis: { x: number; y: number }[];
    grade: { station: number; z: number }[];
  };
  sections: ChannelSection[];
  earthwork: { cutM3: number; fillM3: number; netM3: number };
}

type ChannelWasm = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  open_channel: (body: string) => string;
};

let wasmPromise: Promise<ChannelWasm> | null = null;

async function loadChannelWasm(): Promise<ChannelWasm> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasm = (await import("../wasm/geocad_engine.js")) as unknown as ChannelWasm;
      const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
      await wasm.default({ module_or_path: wasmUrl });
      if (typeof wasm.open_channel !== "function") {
        throw new Error("o motor Rust/WASM não expõe o canal aberto");
      }
      return wasm;
    })();
  }
  return wasmPromise;
}

function parseOk<T>(raw: string): T {
  const data = JSON.parse(raw) as T & { ok?: boolean; error?: string };
  if (!data || data.ok !== true) throw new Error(data?.error || "falha no cálculo do canal");
  return data;
}

export async function runOpenChannel(body: unknown): Promise<ChannelResult> {
  const wasm = await loadChannelWasm();
  return parseOk<ChannelResult>(wasm.open_channel(JSON.stringify(body)));
}
