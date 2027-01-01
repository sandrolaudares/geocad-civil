import { Copc, type Getter } from "copc";
import { createLazPerf } from "laz-perf";
import { epsgFromWkt, normalizeCrs, transformPoint } from "../crs";
import type { XYZ } from "../types";

export interface CopcReadOptions {
  pointBudget?: number;
  maxDepth?: number;
  projectCrs?: string;
}

export interface CopcImport {
  name: string;
  crs: string | null;
  wkt: string | null;
  count: number;
  kept: number;
  loadedNodes: number;
  totalNodes: number;
  maxDepth: number;
  points: (XYZ & { class: number })[];
  ground: boolean;
}

const DEFAULT_BUDGET = 12000;

let lazPerfPromise: Promise<Awaited<ReturnType<typeof createLazPerf>>> | null = null;

async function loadLazPerf() {
  if (!lazPerfPromise) {
    lazPerfPromise = (async () => {
      if (typeof window === "undefined") return createLazPerf();
      const wasmUrl = (await import("laz-perf/lib/web/laz-perf.wasm?url")).default;
      return createLazPerf({
        locateFile: (file: string) => (file.endsWith(".wasm") ? wasmUrl : file),
      });
    })();
  }
  return lazPerfPromise;
}

export function getterFromBuffer(buffer: ArrayBuffer | Uint8Array): Getter {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return async (begin, end) => bytes.subarray(Math.max(0, begin), Math.min(bytes.length, end));
}

export async function getterFromUrl(url: string): Promise<Getter> {
  return async (begin, end) => {
    const response = await fetch(url, { headers: { Range: `bytes=${begin}-${Math.max(begin, end - 1)}` } });
    if (!response.ok && response.status !== 206) {
      throw new Error(`falha ao ler COPC remoto (${response.status})`);
    }
    return new Uint8Array(await response.arrayBuffer());
  };
}

export function looksLikeCopc(bytes: Uint8Array): boolean {
  if (bytes.length < 400) return false;
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (sig !== "LASF") return false;
  const user = String.fromCharCode(...bytes.subarray(377, 381));
  return user === "copc";
}

function depthOf(key: string): number {
  return Number(key.split("-")[0] || 0);
}

export async function readCopc(source: ArrayBuffer | Uint8Array | string, name: string, options: CopcReadOptions = {}): Promise<CopcImport> {
  const getter = typeof source === "string" ? await getterFromUrl(source) : getterFromBuffer(source);
  const copc = await Copc.create(getter);
  const budget = options.pointBudget ?? DEFAULT_BUDGET;
  const lazPerf = await loadLazPerf();
  const pending = [copc.info.rootHierarchyPage];
  const nodes: { key: string; node: { pointCount: number; pointDataOffset: number; pointDataLength: number } }[] = [];
  while (pending.length) {
    const page = pending.shift()!;
    const subtree = await Copc.loadHierarchyPage(getter, page);
    for (const [key, node] of Object.entries(subtree.nodes)) {
      if (node && node.pointCount > 0) nodes.push({ key, node });
    }
    for (const child of Object.values(subtree.pages)) {
      if (child) pending.push(child);
    }
  }
  nodes.sort((a, b) => depthOf(a.key) - depthOf(b.key) || a.key.localeCompare(b.key));
  const maxDepth = options.maxDepth ?? Number.POSITIVE_INFINITY;
  const selected: typeof nodes = [];
  let planned = 0;
  for (const item of nodes) {
    if (depthOf(item.key) > maxDepth) continue;
    if (planned >= budget && selected.length) break;
    selected.push(item);
    planned += item.node.pointCount;
  }

  const raw: { x: number; y: number; z: number; class: number }[] = [];
  for (const item of selected) {
    const view = await Copc.loadPointDataView(getter, copc, item.node, {
      lazPerf,
      include: ["X", "Y", "Z", "Classification"],
    });
    const getX = view.getter("X");
    const getY = view.getter("Y");
    const getZ = view.getter("Z");
    let getC: ((i: number) => number) | null = null;
    try {
      getC = view.getter("Classification");
    } catch {
      getC = null;
    }
    for (let i = 0; i < view.pointCount; i++) {
      raw.push({ x: getX(i), y: getY(i), z: getZ(i), class: getC ? getC(i) : 0 });
    }
  }

  const ground = raw.filter((p) => p.class === 2);
  const sourcePts = ground.length >= 3 ? ground : raw;
  const step = Math.max(1, Math.ceil(sourcePts.length / budget));
  const crs = copc.wkt ? normalizeCrs(copc.wkt) : null;
  const epsg = copc.wkt ? epsgFromWkt(copc.wkt) : null;
  const reproject = Boolean(options.projectCrs && crs && options.projectCrs !== crs);
  const points = sourcePts
    .filter((_, i) => i % step === 0)
    .slice(0, budget)
    .map((p) => {
      const xy = reproject ? transformPoint(p, crs!, options.projectCrs!) : p;
      return { x: xy.x, y: xy.y, z: p.z, class: p.class };
    });
  if (points.length < 3) throw new Error("a nuvem tem menos de 3 pontos");
  return {
    name,
    crs: epsg ?? crs,
    wkt: copc.wkt ?? null,
    count: copc.header.pointCount,
    kept: points.length,
    loadedNodes: selected.length,
    totalNodes: nodes.length,
    maxDepth: selected.reduce((m, n) => Math.max(m, depthOf(n.key)), 0),
    points,
    ground: ground.length >= 3,
  };
}

export function isCopcName(name: string): boolean {
  return name.endsWith(".copc.laz") || name.endsWith(".copc");
}
