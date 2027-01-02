import { downloadBlob, downloadText, fmt } from "../format";
import { locale, t } from "../i18n";
import type { ChannelResult } from "../channel/engine";
import type { PipeResult } from "../site/engine";
import type { ContourLine, Project, TinResult } from "../types";
import {
  exportCivilIfc,
  bimCsv,
  bimGeoJson,
  bimGeoPackage,
  downloadGlb,
  downloadIfc,
  exportGltfTiles,
  type CivilExportHost,
} from "./export";
import { loadBimWasm, meshBatch, openIfc, sampleIfcText, twinThreshold, type IfcCatalog, type IfcMesh, type IfcTreeNode } from "./engine";
import { displayIfcName, displaySensorName } from "./names";
import { sampleTwinSensors } from "./sample";
import { parseSensorTable, timelineLength, valueAt, type TwinSensor } from "./twin";
import { BimView } from "./view";
import { bindCampus, campusActive, clearCampus, exposeCampus, relocalizeCampus, showCampus } from "./campus-ui";

function renderCampusSafe(): void {
  showCampus(true);
}

export interface BimHost {
  project: () => Project;
  tin: () => TinResult | null;
  contours: () => ContourLine[];
  corridor: () => { points: { x: number; y: number; z: number }[]; triangles: [number, number, number][] } | null;
  pipes: () => PipeResult | null;
  channel: () => ChannelResult | null;
  cloud: () => { x: number; y: number; z: number }[] | null;
  toast: (message: string) => void;
  exaggeration: () => number;
}

let host: BimHost | null = null;
let view: BimView | null = null;
let catalog: IfcCatalog | null = null;
const meshes = new Map<number, IfcMesh>();
let sensors: TwinSensor[] = [];
let selectedId: number | null = null;
let hidden = new Set<number>();
let isolated: Set<number> | null = null;
let timeIndex = 0;
let colorBySensor = true;
let section: number | null = null;
let filterClass = "";
let search = "";
let pollTimer = 0;
let bound = false;
let loadMs = 0;
let loadBytes = 0;
const manual = { eastings: 0, northings: 0, height: 0, rotationDeg: 0, scale: 1 };

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

export function bimCatalog(): IfcCatalog | null {
  return catalog;
}
export function bimSensors(): TwinSensor[] {
  return sensors;
}
export function bimLoadStats(): { ms: number; bytes: number; elements: number } {
  return { ms: loadMs, bytes: loadBytes, elements: catalog?.elementCount ?? 0 };
}

export function bindBim(next: BimHost): void {
  host = next;
  const host3d = document.getElementById("bim3d");
  if (host3d && !view) view = new BimView(host3d);
  bindCampus();
  if (view) {
    view.onPick = (id) => {
      selectedId = id;
      renderInspector();
      refreshScene();
    };
    view.onMeasure = (text) => {
      const el = document.getElementById("bim-measure");
      if (el) el.textContent = text;
    };
  }
  if (bound) return;
  bound = true;
  $("bim-import").addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      await loadIfcBytes(new Uint8Array(await file.arrayBuffer()), file.size);
      host?.toast(t("bim.imported", { name: file.name, n: catalog?.elementCount ?? 0 }));
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("bim.fail"));
    }
    (ev.target as HTMLInputElement).value = "";
  });
  $("btn-bim-sample-ifc").addEventListener("click", () => {
    loadSampleModel().catch((err) => host?.toast(err instanceof Error ? err.message : t("bim.fail")));
  });
  $("btn-bim-place").addEventListener("click", () => {
    manual.eastings = Number((document.querySelector("#bim-e") as HTMLInputElement).value);
    manual.northings = Number((document.querySelector("#bim-n") as HTMLInputElement).value);
    manual.height = Number((document.querySelector("#bim-h") as HTMLInputElement).value);
    manual.rotationDeg = Number((document.querySelector("#bim-rot") as HTMLInputElement).value);
    manual.scale = Number((document.querySelector("#bim-scale") as HTMLInputElement).value) || 1;
    refreshScene();
    host?.toast(t("bim.placed"));
  });
  $("bim-search").addEventListener("input", (ev) => {
    search = (ev.target as HTMLInputElement).value.toLowerCase();
    renderTree();
  });
  $("bim-class").addEventListener("change", (ev) => {
    filterClass = (ev.target as HTMLSelectElement).value;
    renderTree();
  });
  $("btn-bim-isolate").addEventListener("click", () => {
    if (selectedId == null) return;
    isolated = new Set([selectedId]);
    refreshScene();
  });
  $("btn-bim-hide").addEventListener("click", () => {
    if (selectedId == null) return;
    hidden.add(selectedId);
    refreshScene();
  });
  $("btn-bim-show").addEventListener("click", () => {
    hidden.clear();
    isolated = null;
    refreshScene();
  });
  $("btn-bim-measure").addEventListener("click", () => {
    if (view) view.measureMode = !view.measureMode;
    host?.toast(view?.measureMode ? t("bim.measureOn") : t("bim.measureOff"));
  });
  $("bim-section").addEventListener("input", (ev) => {
    const v = Number((ev.target as HTMLInputElement).value);
    section = Number.isFinite(v) ? v : null;
    refreshScene();
  });
  $("bim-time").addEventListener("input", (ev) => {
    timeIndex = Number((ev.target as HTMLInputElement).value) || 0;
    renderTwin();
    refreshScene();
  });
  $("bim-color").addEventListener("change", (ev) => {
    colorBySensor = (ev.target as HTMLInputElement).checked;
    refreshScene();
  });
  $("bim-sensors").addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      sensors = parseSensorTable(await file.text(), file.name.endsWith(".json") ? "json" : "csv");
      timeIndex = Math.max(0, timelineLength(sensors) - 1);
      renderTwin();
      refreshScene();
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("bim.sensorFail"));
    }
  });
  $("btn-bim-poll").addEventListener("click", () => startPoll());
  $("btn-bim-export-ifc").addEventListener("click", () => runExport("ifc"));
  $("btn-bim-export-gltf").addEventListener("click", () => runExport("gltf"));
  $("btn-bim-export-tiles").addEventListener("click", () => runExport("tiles"));
  $("btn-bim-export-geojson").addEventListener("click", () => runExport("geojson"));
  $("btn-bim-export-csv").addEventListener("click", () => runExport("csv"));
  $("btn-bim-export-gpkg").addEventListener("click", () => runExport("gpkg"));
  $("btn-bim-roundtrip").addEventListener("click", () => runRoundtrip());
}

export function showBim(on: boolean): void {
  const panel = document.getElementById("bim-panel");
  const side = document.getElementById("panel-bim");
  const cad = document.getElementById("cad");
  const view3d = document.getElementById("view3d");
  const bim3d = document.getElementById("bim3d");
  if (panel) panel.hidden = !on;
  if (side) side.hidden = !on;
  if (cad) cad.hidden = on;
  if (view3d && on) view3d.hidden = true;
  if (bim3d) bim3d.hidden = !on;
  if (campusActive()) {
    view?.setVisible(false);
    const bimCanvas = document.querySelector("#bim3d canvas:not(.campus-gl):not(.campus-mini)") as HTMLCanvasElement | null;
    if (bimCanvas) bimCanvas.hidden = on;
    showCampus(on);
    if (on) renderAllBim();
    return;
  }
  showCampus(false);
  const stale = document.querySelector("#bim3d canvas:not(.campus-gl):not(.campus-mini)") as HTMLCanvasElement | null;
  if (stale) stale.hidden = false;
  view?.setVisible(on);
  if (on) {
    view?.resize();
    renderAllBim();
    refreshScene();
  }
}

export async function loadSampleModel(): Promise<void> {
  await loadBimWasm();
  const text = await sampleIfcText();
  const bytes = new TextEncoder().encode(text);
  await loadIfcBytes(bytes, bytes.length);
  const g = catalog?.georef;
  const origin = {
    x: g?.eastings ?? host?.project().points[0]?.x ?? 0,
    y: g?.northings ?? host?.project().points[0]?.y ?? 0,
    z: g?.orthogonalHeight ?? 820,
  };
  sensors = sampleTwinSensors(origin);
  const pump = catalog?.elements.find((e) => e.name.includes("bombas") || e.name.toLowerCase().includes("pump"));
  const slab = catalog?.elements.find((e) => e.class.includes("SLAB"));
  if (pump) {
    const q = sensors.find((s) => s.id === "Q-01");
    if (q) q.elementId = pump.id;
  }
  if (slab) {
    const st = sensors.find((s) => s.id === "ST-01");
    if (st) st.elementId = slab.id;
  }
  timeIndex = Math.max(0, timelineLength(sensors) - 1);
  selectedId = catalog?.elements.find((e) => e.name.includes("Parede sul") || e.name.includes("South wall"))?.id ?? catalog?.elements.find((e) => !e.spatial)?.id ?? null;
  renderAllBim();
  refreshScene();
}

export async function importIfcBytes(bytes: Uint8Array, size = bytes.length): Promise<void> {
  await loadIfcBytes(bytes, size);
}

async function loadIfcBytes(bytes: Uint8Array, size: number): Promise<void> {
  const t0 = performance.now();
  catalog = await openViaWorker(bytes);
  meshes.clear();
  const ids = catalog.elements.filter((e) => !e.spatial || e.class === "IFCSPACE").map((e) => e.id);
  const lod = ids.length > 400 ? 0 : 1;
  const batch = 40;
  for (let i = 0; i < ids.length; i += batch) {
    const part = await meshViaWorker(ids.slice(i, i + batch), lod);
    for (const m of part) meshes.set(m.id, m);
    if (lod === 0) refreshScene();
  }
  if (lod === 0) {
    for (let i = 0; i < ids.length; i += batch) {
      const part = await meshViaWorker(ids.slice(i, i + batch), 1);
      for (const m of part) meshes.set(m.id, m);
    }
  }
  loadMs = performance.now() - t0;
  loadBytes = size;
  hidden = new Set();
  isolated = null;
  fillClassFilter();
  if (!catalog.georef.hasMapConversion) {
    const p = host?.project().points[0];
    if (p) {
      (document.querySelector("#bim-e") as HTMLInputElement).value = String(p.x);
      (document.querySelector("#bim-n") as HTMLInputElement).value = String(p.y);
      (document.querySelector("#bim-h") as HTMLInputElement).value = String(p.z);
      manual.eastings = p.x;
      manual.northings = p.y;
      manual.height = p.z;
    }
  }
}

async function openViaWorker(bytes: Uint8Array): Promise<IfcCatalog> {
  if (bytes.length < 1_500_000 || typeof Worker === "undefined") return openIfc(bytes);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev) => {
      if (ev.data?.type === "catalog") {
        resolve(ev.data.catalog as IfcCatalog);
        worker.terminate();
      } else if (ev.data?.type === "error") {
        reject(new Error(ev.data.error));
        worker.terminate();
      }
    };
    worker.postMessage({ type: "open", bytes: bytes.buffer }, [bytes.buffer]);
  });
}

async function meshViaWorker(ids: number[], lod: number): Promise<IfcMesh[]> {
  return meshBatch(ids, lod);
}

function fillClassFilter(): void {
  const sel = document.querySelector<HTMLSelectElement>("#bim-class");
  if (!sel || !catalog) return;
  const classes = [...new Set(catalog.elements.map((e) => e.class))].sort();
  sel.innerHTML = `<option value="">${t("bim.allClasses")}</option>` + classes.map((c) => `<option value="${c}">${c}</option>`).join("");
}

function renderAllBim(): void {
  if (campusActive()) {
    renderCampusSafe();
    return;
  }
  renderTree();
  renderInspector();
  renderTwin();
  const stats = document.getElementById("bim-stats");
  if (stats) {
    stats.innerHTML = catalog
      ? t("bim.stats", {
          schema: catalog.schema,
          n: catalog.elementCount,
          ents: catalog.entityCount,
          ms: fmt(loadMs, 0),
          kb: fmt(loadBytes / 1024, 1),
        })
      : t("bim.empty");
  }
}

function renderTree(): void {
  const hosts = [document.getElementById("bim-tree"), document.getElementById("bim-tree-main")].filter(Boolean) as HTMLElement[];
  if (!hosts.length) return;
  const hostEl = hosts[0];
  if (!catalog) {
    hostEl.innerHTML = `<p class="hint">${t("bim.empty")}</p>`;
    return;
  }
  const match = (node: IfcTreeNode): boolean => {
    const el = catalog!.elements.find((e) => e.id === node.id);
    const text = `${displayIfcName(node.name)} ${node.class}`.toLowerCase();
    const okSearch = !search || text.includes(search);
    const okClass = !filterClass || node.class === filterClass;
    const self = okSearch && okClass;
    return self || node.children.some(match);
  };
  const draw = (node: IfcTreeNode, depth: number): string => {
    if (!match(node)) return "";
    const el = catalog!.elements.find((e) => e.id === node.id);
    const hiddenCls = hidden.has(node.id) ? " muted" : "";
    const active = selectedId === node.id ? " active" : "";
    const kids = node.children.map((c) => draw(c, depth + 1)).join("");
    return `<div class="bim-node${active}${hiddenCls}" data-ifc="${node.id}" style="padding-left:${depth * 10}px"><b>${node.class.replace("IFC", "")}</b> ${displayIfcName(node.name || el?.name || "") || node.id}</div>${kids}`;
  };
  const html = draw(catalog.tree, 0);
  for (const host of hosts) {
    host.innerHTML = html;
    host.querySelectorAll<HTMLElement>("[data-ifc]").forEach((row) => {
      row.addEventListener("click", () => {
        selectedId = Number(row.dataset.ifc);
        renderInspector();
        renderTree();
        refreshScene();
      });
    });
  }
}

function renderInspector(): void {
  const hosts = [document.getElementById("bim-inspector"), document.getElementById("bim-inspector-main")].filter(Boolean) as HTMLElement[];
  if (!hosts.length) return;
  const item = catalog?.elements.find((e) => e.id === selectedId);
  if (!item) {
    for (const el of hosts) el.innerHTML = `<p class="hint">${t("bim.pick")}</p>`;
    return;
  }
  const psets = item.psets
    .map(
      (p) =>
        `<h3>${p.name}</h3><table>${p.properties.map((x) => `<tr><td>${x.name}</td><td>${x.value}</td></tr>`).join("")}</table>`,
    )
    .join("");
  const html = `<div class="stats"><strong>${displayIfcName(item.name) || item.class}</strong><br />${item.class}<br />GUID ${item.guid}<br />${t("bim.storey")}: ${displayIfcName(item.storey) || "—"}<br />${t("bim.triangles")}: ${item.triangles}</div>${psets || `<p class="hint">${t("bim.noPset")}</p>`}`;
  for (const el of hosts) el.innerHTML = html;
}

function renderTwin(): void {
  const dash = document.getElementById("bim-dash");
  const alert = document.getElementById("bim-alert");
  const slider = document.querySelector<HTMLInputElement>("#bim-time");
  const label = document.getElementById("bim-time-label");
  const n = timelineLength(sensors);
  if (slider) {
    slider.max = String(Math.max(0, n - 1));
    slider.value = String(Math.min(timeIndex, Math.max(0, n - 1)));
  }
  const stamp = sensors[0]?.series[timeIndex]?.t ?? "—";
  if (label) {
    const date = stamp === "—" ? null : new Date(stamp);
    label.textContent = date && !Number.isNaN(date.getTime()) ? date.toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) : stamp;
  }
  let worst: "ok" | "warn" | "alert" = "ok";
  const levels: Array<"ok" | "warn" | "alert"> = [];
  const cards = sensors.map((s) => {
    const v = valueAt(s, timeIndex);
    let level: "ok" | "warn" | "alert" = "ok";
    if (v != null) {
      if (s.rising) {
        if (s.alert != null && v >= s.alert) level = "alert";
        else if (s.warn != null && v >= s.warn) level = "warn";
      }
    }
    levels.push(level);
    const spark = sparkline(s);
    return `<article class="twin-card ${level}"><strong>${displaySensorName(s.id, s.name)}</strong><div class="twin-value">${v == null ? "—" : fmt(v, 2)} <small>${s.unit}</small></div>${spark}<p>${linkAnalysis(s, v)}</p></article>`;
  });
  if (dash) dash.innerHTML = cards.join("") || `<p class="hint">${t("bim.noSensor")}</p>`;
  if (levels.includes("alert")) worst = "alert";
  else if (levels.includes("warn")) worst = "warn";
  if (alert) {
    alert.hidden = worst === "ok";
    alert.className = `bim-alert ${worst}`;
    alert.textContent = worst === "alert" ? t("bim.alertOn") : worst === "warn" ? t("bim.warnOn") : "";
  }
}

function sparkline(sensor: TwinSensor): string {
  if (sensor.series.length < 2) return "";
  const vals = sensor.series.map((p) => p.value);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const w = 160;
  const h = 36;
  const pts = vals
    .map((v, i) => {
      const x = (i / (vals.length - 1)) * w;
      const y = h - ((v - min) / (max - min || 1)) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return `<svg viewBox="0 0 ${w} ${h}" class="spark"><polyline fill="none" stroke="currentColor" stroke-width="1.6" points="${pts}" /></svg>`;
}

function linkAnalysis(sensor: TwinSensor, value: number | null): string {
  if (value == null) return "";
  const channel = host?.channel();
  if (sensor.kind === "nivel" && channel) {
    const free = channel.channel.bankDepth - value;
    const ok = free >= channel.channel.freeboard;
    return t("bim.linkChannel", { free: fmt(free, 2), fb: fmt(channel.channel.freeboard, 2), ok: ok ? t("channel.checkOk") : t("channel.checkNok") });
  }
  const pipes = host?.pipes();
  if (sensor.kind === "vazao" && pipes?.pipes[0]) {
    const cap = pipes.pipes[0].qFull;
    return t("bim.linkPipe", { q: fmt(value, 3), cap: fmt(cap, 3), ok: value <= cap ? t("channel.checkOk") : t("channel.checkNok") });
  }
  return "";
}

function refreshScene(): void {
  if (campusActive()) return;
  if (!view || !host) return;
  const tin = host.tin();
  if (!tin) return;
  view.show({
    tin,
    contours: host.contours(),
    entities: host.project().entities,
    exaggeration: 1.15,
    catalog,
    meshes,
    hidden,
    isolated,
    selectedId,
    corridor: host.corridor(),
    pipes: host.pipes(),
    structures: host.project().site.structures,
    channel: host.channel(),
    cloud: host.cloud(),
    sensors,
    timeIndex,
    colorBySensor,
    section,
    georefManual: catalog?.georef.hasMapConversion ? null : manual,
  });
}

function exportHost(): CivilExportHost {
  return {
    project: host!.project(),
    tin: host!.tin(),
    catalog,
    meshes,
    sensors,
    channel: host!.channel(),
    pipes: host!.pipes(),
    corridor: host!.corridor(),
  };
}

async function runExport(kind: string): Promise<void> {
  try {
    const h = exportHost();
    if (kind === "ifc") downloadIfc(await exportCivilIfc(h));
    else if (kind === "gltf" || kind === "tiles") {
      const pack = exportGltfTiles(h);
      downloadGlb(pack.glb);
      if (kind === "tiles") downloadText(pack.tileset, "tileset.json", "application/json");
    } else if (kind === "geojson") downloadText(bimGeoJson(h), "geocad-bim.geojson", "application/geo+json");
    else if (kind === "csv") downloadText(bimCsv(h), "geocad-bim.csv", "text/csv");
    else if (kind === "gpkg") downloadBlob(new Blob([(await bimGeoPackage(h)).buffer as ArrayBuffer], { type: "application/geopackage+sqlite3" }), "geocad-bim.gpkg");
    host?.toast(t("bim.exported"));
  } catch (err) {
    host?.toast(err instanceof Error ? err.message : t("bim.fail"));
  }
}

async function runRoundtrip(): Promise<void> {
  try {
    const text = await exportCivilIfc(exportHost());
    const again = await openIfc(new TextEncoder().encode(text));
    host?.toast(t("bim.roundtripOk", { n: again.elementCount }));
  } catch (err) {
    host?.toast(err instanceof Error ? err.message : t("bim.fail"));
  }
}

function startPoll(): void {
  const url = (document.querySelector("#bim-url") as HTMLInputElement).value.trim();
  if (!url) return;
  window.clearInterval(pollTimer);
  const tick = async () => {
    try {
      const res = await fetch(url);
      const text = await res.text();
      sensors = parseSensorTable(text, url.startsWith("ws") ? "mqtt" : "http");
      timeIndex = Math.max(0, timelineLength(sensors) - 1);
      renderTwin();
      refreshScene();
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("bim.sensorFail"));
    }
  };
  void tick();
  pollTimer = window.setInterval(() => void tick(), 15000);
}

export function exposeBim(): void {
  (window as unknown as { geocadBim?: unknown }).geocadBim = {
    catalog: () => catalog,
    sensors: () => sensors,
    stats: () => bimLoadStats(),
    timeIndex: () => timeIndex,
    selected: () => selectedId,
    threshold: (body: { value: number; warn?: number; alert?: number }) => twinThreshold(body),
  };
  exposeCampus();
}

export function relocalizeBim(): void {
  if (sensors.some((s) => s.source === "sample")) {
    for (const sensor of sensors) sensor.name = displaySensorName(sensor.id, sensor.name);
  }
  if (catalog) renderAllBim();
  relocalizeCampus();
}

export function clearBim(): void {
  clearCampus();
  catalog = null;
  meshes.clear();
  sensors = [];
  selectedId = null;
  hidden.clear();
  isolated = null;
}
