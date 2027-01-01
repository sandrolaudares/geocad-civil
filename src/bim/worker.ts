/// <reference lib="webworker" />
import { meshBatch, openIfc } from "./engine";

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type: string; bytes?: ArrayBuffer; ids?: number[]; lod?: number };
  try {
    if (msg.type === "open" && msg.bytes) {
      const catalog = await openIfc(new Uint8Array(msg.bytes));
      (self as DedicatedWorkerGlobalScope).postMessage({ type: "catalog", catalog });
      return;
    }
    if (msg.type === "mesh" && msg.ids) {
      const meshes = await meshBatch(msg.ids, msg.lod ?? 1);
      (self as DedicatedWorkerGlobalScope).postMessage({ type: "meshes", meshes });
      return;
    }
    throw new Error("mensagem BIM desconhecida");
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({
      type: "error",
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
