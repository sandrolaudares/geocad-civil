import type {
  CivilEngine,
  ContourLine,
  EarthworkResult,
  Memorial,
  ProfileResult,
  TinResult,
  XY,
  XYZ,
} from "../types";
import { createFallbackEngine } from "./fallback";

type WasmModule = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  engine_health: () => string;
  triangulate: (points: string) => string;
  contours: (points: string, interval: number) => string;
  profile: (points: string, axis: string, step: number) => string;
  earthwork: (body: string) => string;
  memorial_polygon: (points: string) => string;
  measure: (ax: number, ay: number, bx: number, by: number) => string;
  query_cached: (x: number, y: number) => string;
  query_elevation: (points: string, x: number, y: number) => string;
};

function parseOk<T>(raw: string): T {
  const data = JSON.parse(raw) as T & { ok?: boolean; error?: string };
  if (!data || data.ok === false) {
    throw new Error(data?.error || "falha no motor de cálculo");
  }
  return data;
}

function pointsJson(points: XYZ[]): string {
  return JSON.stringify(points.map((p) => ({ x: p.x, y: p.y, z: p.z })));
}

function xyJson(points: XY[]): string {
  return JSON.stringify(points.map((p) => ({ x: p.x, y: p.y })));
}

function createWasmEngine(wasm: WasmModule): CivilEngine {
  let cachedPoints = "";
  const ensure = (points: XYZ[]) => {
    const json = pointsJson(points);
    if (json !== cachedPoints) {
      parseOk(wasm.triangulate(json));
      cachedPoints = json;
    }
    return json;
  };
  return {
    kind: "rust-wasm",
    triangulate(points) {
      const data = parseOk<{
        points: XYZ[];
        triangles: [number, number, number][];
        minZ: number;
        maxZ: number;
        validTriangles: number;
      }>(wasm.triangulate(pointsJson(points)));
      cachedPoints = pointsJson(points);
      return {
        points: data.points,
        triangles: data.triangles,
        minZ: data.minZ,
        maxZ: data.maxZ,
        validTriangles: data.validTriangles,
      };
    },
    query(x, y) {
      const data = parseOk<{ hit: boolean; z: number }>(wasm.query_cached(x, y));
      return data.hit ? data.z : null;
    },
    contours(points, interval) {
      ensure(points);
      const data = parseOk<{ lines: ContourLine[] }>(wasm.contours(pointsJson(points), interval));
      return data.lines;
    },
    profile(points, axis, step) {
      ensure(points);
      const data = parseOk<ProfileResult & { samples: { station: number; x: number; y: number; terrainZ: number | null }[] }>(
        wasm.profile(pointsJson(points), xyJson(axis), step),
      );
      return {
        length: data.length,
        step,
        samples: data.samples.map((s) => ({
          station: s.station,
          x: s.x,
          y: s.y,
          terrainZ: s.terrainZ ?? null,
        })),
      };
    },
    earthwork(input) {
      ensure(input.points);
      const data = parseOk<EarthworkResult>(
        wasm.earthwork(
          JSON.stringify({
            points: input.points,
            polygon: input.polygon,
            z: input.z ?? null,
            axis: input.axis ?? [],
            grade: input.grade ?? [],
            cell: input.cell ?? 5,
          }),
        ),
      );
      return {
        cut: data.cut,
        fill: data.fill,
        net: data.net,
        conserved: data.conserved,
        cellArea: data.cellArea,
        cells: data.cells,
        samples: data.samples,
      };
    },
    memorial(ring) {
      const data = parseOk<Memorial>(wasm.memorial_polygon(xyJson(ring)));
      const closed = ring.length >= 2 && ring[0].x === ring[ring.length - 1].x && ring[0].y === ring[ring.length - 1].y
        ? ring.slice(0, -1)
        : ring;
      return { ...data, vertices: closed };
    },
    measure(a, b) {
      return parseOk(wasm.measure(a.x, a.y, b.x, b.y));
    },
  };
}

export async function loadEngine(): Promise<CivilEngine> {
  try {
    const wasm = (await import("../wasm/geocad_engine.js")) as unknown as WasmModule;
    const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
    await wasm.default({ module_or_path: wasmUrl });
    const health = JSON.parse(wasm.engine_health()) as { ok?: boolean };
    if (!health.ok) throw new Error("motor WASM não respondeu");
    return createWasmEngine(wasm);
  } catch {
    return createFallbackEngine();
  }
}

export type { TinResult };
