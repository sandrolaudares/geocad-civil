import { Copc, type Getter } from "copc";
import { createLazPerf } from "laz-perf";
import { crsFromWkt, normalizeCrsId } from "../crs";

export interface CopcPoint {
  x: number;
  y: number;
  z: number;
  class: number;
}

export interface CopcImport {
  points: CopcPoint[];
  count: number;
  kept: number;
  loadedNodes: number;
  loadedDepth: number;
  filePoints: number;
  crs: string | null;
  wkt: string | null;
  bounds: { minX: number; minY: number; maxX: number; maxY: number; minZ: number; maxZ: number };
  usedGround: boolean;
}

export interface CopcReadOptions {
  pointBudget?: number;
  maxDepth?: number;
}

let lazPerfPromise: Promise<unknown> | null = null;

async function lazPerf(): Promise<unknown> {
  if (!lazPerfPromise) {
    if (typeof document === "undefined") {
      lazPerfPromise = createLazPerf();
    } else {
      const wasmUrl = new URL("./laz-perf.wasm", document.baseURI).href;
      lazPerfPromise = createLazPerf({
        locateFile: (path: string) => (path.endsWith(".wasm") ? wasmUrl : path),
      });
    }
  }
  return lazPerfPromise;
}

function bufferGetter(bytes: Uint8Array): Getter {
  return async (begin, end) => bytes.subarray(begin, end);
}

function httpGetter(url: string): Getter {
  return async (begin, end) => {
    const res = await fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` } });
    if (!res.ok && res.status !== 206) throw new Error(`falha HTTP ${res.status} ao ler COPC`);
    return new Uint8Array(await res.arrayBuffer());
  };
}

function keyDepth(key: string): number {
  return Number(key.split("-")[0] ?? 0);
}

async function loadHierarchy(getter: Getter, copc: Copc): Promise<Record<string, { pointCount: number; pointDataOffset: number; pointDataLength: number }>> {
  const nodes: Record<string, { pointCount: number; pointDataOffset: number; pointDataLength: number }> = {};
  const pending = [copc.info.rootHierarchyPage];
  const seen = new Set<string>();
  while (pending.length) {
    const page = pending.pop();
    if (!page) break;
    const id = `${page.pageOffset}:${page.pageLength}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const subtree = await Copc.loadHierarchyPage(getter, page);
    for (const [key, node] of Object.entries(subtree.nodes)) {
      if (node) nodes[key] = node;
    }
    for (const child of Object.values(subtree.pages)) {
      if (child) pending.push(child);
    }
  }
  return nodes;
}

function crsOf(copc: Copc): { crs: string | null; wkt: string | null } {
  const wkt = copc.wkt ?? null;
  return { crs: crsFromWkt(wkt) ?? normalizeCrsId(wkt), wkt };
}

async function readCopc(getter: Getter, options: CopcReadOptions): Promise<CopcImport> {
  const budget = options.pointBudget ?? 12000;
  const maxDepth = options.maxDepth ?? 6;
  const copc = await Copc.create(getter);
  if (!copc.info) throw new Error("o arquivo não contém o VLR COPC");
  const nodes = await loadHierarchy(getter, copc);
  const ordered = Object.entries(nodes)
    .filter(([, node]) => node.pointCount > 0)
    .sort((a, b) => keyDepth(a[0]) - keyDepth(b[0]) || a[0].localeCompare(b[0]));
  const perf = await lazPerf();
  const raw: CopcPoint[] = [];
  let loadedNodes = 0;
  let loadedDepth = 0;
  const usable = ordered.filter(([key]) => keyDepth(key) <= maxDepth);
  const target = Math.max(budget * 3, budget);
  for (const [key, node] of usable) {
    const depth = keyDepth(key);
    if (raw.length >= target && depth >= 2) break;
    const view = await Copc.loadPointDataView(getter, copc, node, {
      lazPerf: perf as never,
      include: ["X", "Y", "Z", "Classification"],
    });
    const getX = view.getter("X");
    const getY = view.getter("Y");
    const getZ = view.getter("Z");
    const getC = view.getter("Classification");
    const remainNodes = Math.max(1, usable.length - loadedNodes);
    const share = Math.max(24, Math.ceil((target - raw.length) / remainNodes));
    const step = Math.max(1, Math.ceil(view.pointCount / share));
    for (let i = 0; i < view.pointCount; i += step) {
      raw.push({ x: getX(i), y: getY(i), z: getZ(i), class: getC(i) });
    }
    loadedNodes++;
    loadedDepth = Math.max(loadedDepth, depth);
  }
  const ground = raw.filter((p) => p.class === 2);
  const usedGround = ground.length >= 3;
  const source = usedGround ? ground : raw;
  const stride = Math.max(1, Math.ceil(source.length / budget));
  const points = source.filter((_, i) => i % stride === 0).slice(0, budget);
  if (points.length < 3) throw new Error("a nuvem tem menos de 3 pontos");
  const { crs, wkt } = crsOf(copc);
  return {
    points,
    count: raw.length,
    kept: points.length,
    loadedNodes,
    loadedDepth,
    filePoints: copc.header.pointCount,
    crs,
    wkt,
    bounds: {
      minX: copc.header.min[0],
      minY: copc.header.min[1],
      maxX: copc.header.max[0],
      maxY: copc.header.max[1],
      minZ: copc.header.min[2],
      maxZ: copc.header.max[2],
    },
    usedGround,
  };
}

export async function readCopcFile(file: Blob, options: CopcReadOptions = {}): Promise<CopcImport> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return readCopc(bufferGetter(bytes), options);
}

export async function readCopcUrl(url: string, options: CopcReadOptions = {}): Promise<CopcImport> {
  return readCopc(httpGetter(url), options);
}

export function isCopcName(name: string): boolean {
  return /\.copc\.laz$/i.test(name) || /\.copc$/i.test(name);
}
