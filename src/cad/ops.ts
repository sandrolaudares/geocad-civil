import type { XY } from "../types";

type WasmCad = {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  cad_edit: (body: string) => string;
};

let wasmReady: Promise<WasmCad | null> | null = null;

async function loadCadWasm(): Promise<WasmCad | null> {
  if (!wasmReady) {
    wasmReady = (async () => {
      try {
        const wasm = (await import("../wasm/geocad_engine.js")) as unknown as WasmCad;
        const wasmUrl = new URL("../wasm/geocad_engine_bg.wasm", import.meta.url);
        await wasm.default({ module_or_path: wasmUrl });
        if (typeof wasm.cad_edit !== "function") return null;
        return wasm;
      } catch {
        return null;
      }
    })();
  }
  return wasmReady;
}

function parseOk<T>(raw: string): T {
  const data = JSON.parse(raw) as T & { ok?: boolean; error?: string };
  if (!data || data.ok === false) throw new Error(data?.error || "falha na edição CAD");
  return data;
}

export async function cadEdit<T>(body: Record<string, unknown>): Promise<T> {
  const wasm = await loadCadWasm();
  if (wasm) return parseOk<T>(wasm.cad_edit(JSON.stringify(body)));
  return fallbackEdit<T>(body);
}

function dist(a: XY, b: XY): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function fallbackEdit<T>(body: Record<string, unknown>): T {
  const op = String(body.op ?? "");
  if (op === "offset") {
    const distOff = Number(body.dist);
    if (body.kind === "circle") {
      const radius = Number(body.radius) + distOff;
      if (!(radius > 0)) throw new Error("raio de offset inválido");
      return { ok: true, radius } as T;
    }
    const pts = body.pts as XY[];
    const closed = body.kind === "polygon" || body.closed === true;
    const out = pts.map((cur, i) => {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const next = pts[(i + 1) % pts.length];
      let nx = 0;
      let ny = 0;
      if (closed || i > 0) {
        const len = dist(prev, cur) || 1;
        nx += -(cur.y - prev.y) / len;
        ny += (cur.x - prev.x) / len;
      }
      if (closed || i < pts.length - 1) {
        const len = dist(cur, next) || 1;
        nx += -(next.y - cur.y) / len;
        ny += (next.x - cur.x) / len;
      }
      const nlen = Math.hypot(nx, ny) || 1;
      return { x: cur.x + (nx / nlen) * distOff, y: cur.y + (ny / nlen) * distOff };
    });
    return { ok: true, pts: out } as T;
  }
  throw new Error("edição CAD indisponível sem o motor Rust/WASM");
}

export function entitySegments(pts: XY[], closed: boolean): { a: XY; b: XY }[] {
  const segs: { a: XY; b: XY }[] = [];
  for (let i = 0; i < pts.length - 1; i++) segs.push({ a: pts[i], b: pts[i + 1] });
  if (closed && pts.length > 2) segs.push({ a: pts[pts.length - 1], b: pts[0] });
  return segs;
}
