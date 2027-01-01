export interface IfcPset {
  name: string;
  properties: { name: string; value: string }[];
}

export interface IfcElement {
  id: number;
  guid: string;
  class: string;
  name: string;
  storeyId: number | null;
  storey: string;
  spatial: boolean;
  triangles: number;
  bbox: number[] | null;
  psets: IfcPset[];
}

export interface IfcTreeNode {
  id: number;
  class: string;
  name: string;
  guid: string;
  children: IfcTreeNode[];
}

export interface IfcCatalog {
  ok: true;
  schema: string;
  lengthToMetre: number;
  entityCount: number;
  elementCount: number;
  crs: string;
  georef: {
    hasMapConversion: boolean;
    eastings?: number;
    northings?: number;
    orthogonalHeight?: number;
    xAxisAbscissa?: number;
    xAxisOrdinate?: number;
    scale?: number;
    crs?: string;
  };
  classCounts: Record<string, number>;
  tree: IfcTreeNode;
  elements: IfcElement[];
}

export interface IfcMesh {
  id: number;
  positions: number[];
  indices: number[];
  triangles: number;
}

type BimWasm = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  ifc_open: (bytes: Uint8Array) => string;
  ifc_mesh: (id: number, lod: number) => string;
  ifc_mesh_batch: (ids: string, lod: number) => string;
  bim_georef: (body: string) => string;
  ifc_export: (body: string) => string;
  twin_threshold: (body: string) => string;
  ifc_sample: () => string;
};

let wasmPromise: Promise<BimWasm> | null = null;

function parseOk<T>(raw: string): T {
  const data = JSON.parse(raw) as T & { ok?: boolean; error?: string };
  if (!data || data.ok !== true) throw new Error(data?.error || "falha no núcleo BIM");
  return data;
}

export async function loadBimWasm(): Promise<BimWasm> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasm = (await import("../wasm/geocad_engine.js")) as unknown as BimWasm;
      const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
      await wasm.default({ module_or_path: wasmUrl });
      if (typeof wasm.ifc_open !== "function") throw new Error("o motor Rust/WASM não expõe o leitor IFC");
      return wasm;
    })();
  }
  return wasmPromise;
}

export async function openIfc(bytes: Uint8Array): Promise<IfcCatalog> {
  const wasm = await loadBimWasm();
  return parseOk<IfcCatalog>(wasm.ifc_open(bytes));
}

export async function meshBatch(ids: number[], lod: number): Promise<IfcMesh[]> {
  const wasm = await loadBimWasm();
  const data = parseOk<{ meshes: IfcMesh[] }>(wasm.ifc_mesh_batch(JSON.stringify(ids), lod));
  return data.meshes;
}

export async function georefPoint(body: Record<string, number>): Promise<{ e: number; n: number; h: number }> {
  const wasm = await loadBimWasm();
  return parseOk(wasm.bim_georef(JSON.stringify(body)));
}

export async function exportIfc(body: unknown): Promise<string> {
  const wasm = await loadBimWasm();
  return parseOk<{ ifc: string }>(wasm.ifc_export(JSON.stringify(body))).ifc;
}

export async function twinThreshold(body: {
  value: number;
  warn?: number | null;
  alert?: number | null;
  rising?: boolean;
}): Promise<{ level: "ok" | "warn" | "alert" | "invalid" }> {
  const wasm = await loadBimWasm();
  return parseOk(wasm.twin_threshold(JSON.stringify(body)));
}

export async function sampleIfcText(): Promise<string> {
  const wasm = await loadBimWasm();
  return parseOk<{ ifc: string }>(wasm.ifc_sample()).ifc;
}
