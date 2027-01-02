import "./styles.css";
import { getLang, initLang, setLang, t, type Lang } from "./i18n";
import { localizeError } from "./i18n/errors";
import geometrySrc from "../rattle-core/geometry.rattle?raw";
import tinSrc from "../rattle-core/tin.rattle?raw";
import earthworkSrc from "../rattle-core/earthwork.rattle?raw";
import editSrc from "../rattle-core/edit.rattle?raw";
import corridorSrc from "../rattle-core/corridor.rattle?raw";
import gradingSrc from "../rattle-core/grading_pipes.rattle?raw";
import topoSrc from "../rattle-core/topo.rattle?raw";
import channelSrc from "../rattle-core/channel.rattle?raw";
import bimSrc from "../rattle-core/bim.rattle?raw";
import {
  applyOffset,
  bindPhase1,
  exposePhase1,
  handlePhase1Click,
  importDwgFile,
  phase1Command,
  syncPhase1Panel,
  type Phase1Host,
} from "./cad/phase1";
import { Viewport } from "./cad/viewport";
import { crsUnit, transformPoint } from "./crs";
import { loadEngine } from "./engine/client";
import { azimuthDms, downloadBlob, downloadText, fmt, formatStation } from "./format";
import {
  ensureLayers,
  exportDxf,
  exportGeoJson,
  exportQgisZip,
  memorialCsv,
  parseDxf,
  parseGeoJson,
  parsePointsCsv,
} from "./io/exchange";
import { baciasAninhadas, canalDrenagemExemplo, canalDrenagemSeed, estradaDoParque, gemeoDigitalExemplo, loteamentoIndustrial, loteamentoSerraVerde, pointsToCsv, trechoMg010 } from "./samples";
import {
  bindBim,
  clearBim,
  exposeBim,
  importIfcBytes,
  loadSampleModel,
  relocalizeBim,
  showBim,
} from "./bim/ui";
import { loadCampusSample } from "./bim/campus-ui";
import { terrainSurveyPoints } from "./bim/campus-data";
import { defaultLayers, defaultRoad, defaultSite } from "./types";
import {
  applyChannelSeed,
  bindChannel,
  channelNotesLines,
  channelOverlay,
  channelResult,
  clearChannelResult,
  computeChannel,
  exposeChannel,
  hideChannelPanel,
  placeChannelPick,
  syncChannelPanel,
} from "./channel/phase5";
import {
  bindHydro,
  clearHydroResult,
  computeHydro,
  exposeHydro,
  hydroOverlay,
  hydroResult,
  importHydroFile,
  setHydroDemGrid,
  syncHydroPanel,
} from "./hydro/phase4";
import { isCopcName } from "./io/copc";
import { isGeoTiffName } from "./io/geotiff";
import { importCogSource, importCopcSource, type TerrainImportResult } from "./io/terrain-import";
import {
  bindSite,
  clearSiteResult,
  computeSite,
  exposeSite,
  placeStructure,
  siteGrade,
  siteNetwork,
  siteNotesLines,
  siteOverlay,
  syncSitePanel,
} from "./site/phase3";
import {
  bindRoad,
  bindRoadTabs,
  clearRoadResult,
  computeRoad,
  exposeRoad,
  placeRoadPi,
  roadNotesLines,
  roadOverlay,
  roadResult,
  syncRoadPanel,
} from "./road/phase2";
import { setSheetNotes } from "./plot/sheet";
import {
  closedRing,
  CRS_OPTIONS,
  emptyProject,
  entityById,
  layerOf,
  normalizeProject,
  uid,
  type CivilEngine,
  type ContourLine,
  type EarthworkResult,
  type Entity,
  type Memorial,
  type ProfileResult,
  type Project,
  type TinResult,
  type ToolId,
  type XY,
} from "./types";
import { TerrainView } from "./view3d";
import { bindShell, syncDockTool, syncFinishButton } from "./ui/shell";
import { bindTopo, setTopoState, showTopoPanel } from "./topo/ui";
import { fictitiousProject, fictitiousTopo } from "./topo/sample";
import { geodeticToUtm } from "./topo/geodesy";

const canvas = document.querySelector<HTMLCanvasElement>("#cad")!;
const viewport = new Viewport(canvas);
const view3dHost = document.querySelector<HTMLElement>("#view3d")!;
const terrain = new TerrainView(view3dHost);

let engine: CivilEngine;
let project: Project = emptyProject();
let tin: TinResult | null = null;
let contours: ContourLine[] = [];
let profile: ProfileResult | null = null;
let earthwork: EarthworkResult | null = null;
let memorial: Memorial | null = null;
let selectedId: string | null = null;
let tool: ToolId = "select";
let draft: XY[] = [];
let cursor: XY | null = null;
let measure: { a: XY; b: XY } | null = null;
let measureStart: XY | null = null;
let osnap = true;
let ortho = false;
let grid = true;
let showTin = false;
let showContours = false;
let showHeat = false;
let step = 1;
let spacePan = false;
let panning = false;
let lastPan = { x: 0, y: 0 };
let dragVertex: { id: string; index: number } | null = null;
let undoStack: string[] = [];
let redoStack: string[] = [];
let currentLayer = "0";
let nanCount = 0;
let lastPointerType: string = "mouse";
const activePointers = new Map<number, { x: number; y: number }>();
let pinchStart: { dist: number; cx: number; cy: number } | null = null;
let touchTap: { id: number; x: number; y: number; t: number } | null = null;
let longPressTimer = 0;
let touchMoved = false;
let rasterUnderlay: { image: HTMLCanvasElement; bbox: [number, number, number, number] } | null = null;
let cloudOverlay: { x: number; y: number; z: number }[] | null = null;
let lastImport: TerrainImportResult | null = null;

function stepHint(current: number): string {
  return t(`hint.${current}`);
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function toast(message: string): void {
  const el = $("toast");
  el.hidden = false;
  el.textContent = localizeError(message);
  window.setTimeout(() => {
    el.hidden = true;
  }, 6000);
}

function snapshot(): string {
  return JSON.stringify({ project, tin, contours, profile, earthwork, showTin, showContours, showHeat, selectedId });
}

function pushUndo(): void {
  undoStack.push(snapshot());
  if (undoStack.length > 40) undoStack.shift();
  redoStack = [];
}

function restore(raw: string): void {
  const data = JSON.parse(raw) as {
    project: Project;
    tin: TinResult | null;
    contours: ContourLine[];
    profile: ProfileResult | null;
    earthwork: EarthworkResult | null;
    showTin: boolean;
    showContours: boolean;
    showHeat: boolean;
    selectedId: string | null;
  };
  project = normalizeProject(data.project);
  tin = data.tin;
  contours = data.contours;
  profile = data.profile;
  earthwork = data.earthwork;
  showTin = data.showTin;
  showContours = data.showContours;
  showHeat = data.showHeat;
  selectedId = data.selectedId;
  if (tin) {
    try {
      engine.triangulate(project.points.map((p) => ({ x: p.x, y: p.y, z: p.z })));
    } catch {
      /* a malha anterior continua desenhável */
    }
  }
  refreshMemorial();
  renderAll();
}

function surveyXYZ() {
  return project.points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
}

function axisEntity(): Entity | undefined {
  return entityById(project, project.alignmentId) ?? project.entities.find((e) => e.layer === "EIXO");
}

function plateauEntity(): Entity | undefined {
  return (
    entityById(project, project.plateauId) ??
    entityById(project, selectedId) ??
    project.entities.find((e) => e.layer === "PLATO" && e.kind === "polygon")
  );
}

function applyOrtho(from: XY, to: XY): XY {
  if (!ortho) return to;
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  return dx >= dy ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
}

function pointerTol(): { snap: number; hit: number; vertex: number } {
  const coarse = lastPointerType === "touch" || lastPointerType === "pen" || window.matchMedia("(pointer: coarse)").matches;
  return coarse ? { snap: 22, hit: 18, vertex: 18 } : { snap: 12, hit: 8, vertex: 10 };
}

function pointerWorld(ev: PointerEvent): XY {
  let world = viewport.eventWorld(ev);
  const last = draft[draft.length - 1];
  if (last) world = applyOrtho(last, world);
  const snap = viewport.snap(world, project, osnap, pointerTol().snap);
  return snap ? snap.point : world;
}

function setTool(next: ToolId): void {
  tool = next;
  draft = [];
  measureStart = null;
  document.querySelectorAll<HTMLButtonElement>("#tools [data-tool]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tool === next);
  });
  syncDockTool(next);
  redraw();
}

function redraw(): void {
  const snap = cursor ? viewport.snap(cursor, project, osnap) : null;
  viewport.draw({
    project,
    tin,
    contours,
    earthwork,
    profile,
    showTin,
    showContours,
    showHeat,
    selectedId,
    draft,
    cursor,
    snap,
    measure,
    tool,
    grid,
    road: roadOverlay(),
    site: siteOverlay(),
    hydro: hydroOverlay(),
    channel: channelOverlay(),
    underlay: rasterUnderlay,
  });
  updateCoords();
  syncFinishButton((tool === "polyline" || tool === "polygon") && draft.length >= 2);
}

function updateCoords(): void {
  const unit = crsUnit(project.crs);
  if (!cursor) {
    $("coords").textContent = `X —  Y —  Z —`;
    const compactEmpty = document.getElementById("coords-compact");
    if (compactEmpty) compactEmpty.textContent = "X —  Y —  Z —";
    return;
  }
  let zText = "—";
  if (tin) {
    try {
      const z = engine.query(cursor.x, cursor.y);
      if (z != null && Number.isFinite(z)) zText = `${fmt(z, 2)} m`;
      else if (z != null) nanCount++;
    } catch {
      zText = "—";
    }
  }
  const text = `X ${fmt(cursor.x, 3)} ${unit}   Y ${fmt(cursor.y, 3)} ${unit}   Z ${zText}`;
  $("coords").textContent = text;
  const compact = document.getElementById("coords-compact");
  if (compact) compact.textContent = text;
}

const LAYER_LABEL_KEYS: Record<string, string> = {
  LOTES: "layer.lots",
  EIXO: "layer.axis",
  PONTOS: "layer.points",
  CURVAS: "layer.contours",
  PLATO: "layer.pad",
  ESTACAS: "layer.stations",
  COTAS: "layer.dims",
  HACHURA: "layer.hatch",
  BLOCOS: "layer.blocks",
  CORREDOR: "layer.corridor",
  REDE: "layer.network",
  BACIA: "layer.catchment",
  CANAL: "layer.channel",
  SECAO: "layer.section",
  TIN: "layer.tin",
  XREF: "layer.xref",
  OFFSET: "layer.offset",
  "0": "layer.zero",
  LOTS: "layer.lots",
  AXIS: "layer.axis",
  POINTS: "layer.points",
  CONTOURS: "layer.contours",
  PAD: "layer.pad",
  STATIONS: "layer.stations",
  DIMS: "layer.dims",
  HATCH: "layer.hatch",
  BLOCKS: "layer.blocks",
  CORRIDOR: "layer.corridor",
  NETWORK: "layer.network",
  CATCHMENT: "layer.catchment",
  CHANNEL: "layer.channel",
  SECTION: "layer.section",
};

function layerLabel(name: string): string {
  const key = LAYER_LABEL_KEYS[name];
  return key ? t(key) : name;
}

function renderLayers(): void {
  const host = $("layers");
  host.innerHTML = project.layers
    .map(
      (layer) => `
      <div class="layer" data-layer="${layer.name}">
        <input type="checkbox" data-vis ${layer.visible ? "checked" : ""} title="${t("layers.visible")}" />
        <input type="checkbox" data-lock ${layer.locked ? "checked" : ""} title="${t("layers.locked")}" />
        <span>${layerLabel(layer.name)}</span>
        <input type="color" data-color value="${layer.color}" />
        <input type="number" data-width min="0.4" max="6" step="0.2" value="${layer.width}" />
        <button type="button" data-del title="${t("layers.delete")}">×</button>
      </div>`,
    )
    .join("");
}

function renderPoints(): void {
  const host = $("points-table");
  if (!project.points.length) {
    host.innerHTML = `<p class="hint" style="padding:8px">${t("points.empty")}</p>`;
    return;
  }
  host.innerHTML = `<table><thead><tr><th>ID</th><th>X</th><th>Y</th><th>Z</th><th>${t("points.desc")}</th></tr></thead><tbody>
    ${project.points
      .map(
        (p, i) =>
          `<tr><td>${p.id}</td><td>${fmt(p.x, 2)}</td><td>${fmt(p.y, 2)}</td><td><input data-z="${i}" value="${p.z}" /></td><td>${p.desc}</td></tr>`,
      )
      .join("")}
  </tbody></table>`;
}

function refreshMemorial(): void {
  const entity = entityById(project, selectedId);
  const ring = entity ? closedRing(entity) : null;
  if (!ring) {
    memorial = null;
    $("memorial").innerHTML = `<p class="hint">${t("memorial.empty")}</p>`;
    return;
  }
  try {
    memorial = engine.memorial(ring);
    nanCount += [memorial.area, memorial.perimeter, ...memorial.sides.flatMap((s) => [s.length, s.azimuth])].filter(
      (n) => !Number.isFinite(n),
    ).length;
    $("memorial").innerHTML = `
      <div class="stats">
        ${t("memorial.area")} <strong>${fmt(memorial.area, 2)} m²</strong> · <strong>${fmt(memorial.hectares, 4)} ha</strong><br />
        ${t("memorial.perimeter")} <strong>${fmt(memorial.perimeter, 2)} m</strong>
      </div>
      <div class="table-wrap"><table><thead><tr><th>V</th><th>X</th><th>Y</th><th>${t("memorial.side")}</th><th>${t("memorial.azimuth")}</th></tr></thead><tbody>
      ${memorial.vertices
        .map((v, i) => {
          const side = memorial!.sides[i];
          return `<tr><td>${i + 1}</td><td>${fmt(v.x, 3)}</td><td>${fmt(v.y, 3)}</td><td>${fmt(side.length, 3)}</td><td>${azimuthDms(side.azimuth)}</td></tr>`;
        })
        .join("")}
      </tbody></table></div>
      <button type="button" id="btn-memorial-csv">${t("memorial.csv")}</button>`;
    $("btn-memorial-csv").addEventListener("click", () => {
      if (!memorial) return;
      downloadText(memorialCsv(memorial.vertices, memorial.sides), "memorial.csv", "text/csv");
    });
  } catch (err) {
    memorial = null;
    $("memorial").innerHTML = `<p class="hint">${localizeError(err instanceof Error ? err.message : t("memorial.fail"))}</p>`;
  }
}

function renderStats(): void {
  const bits: string[] = [];
  if (tin) bits.push(t("civil.tinStats", { n: tin.validTriangles, min: fmt(tin.minZ, 2), max: fmt(tin.maxZ, 2) }));
  if (contours.length) bits.push(t("civil.contourStats", { n: contours.length }));
  if (profile) bits.push(t("civil.axisStats", { len: fmt(profile.length, 2), n: profile.samples.length }));
  if (earthwork) {
    bits.push(t("civil.cut", { n: fmt(earthwork.cut, 1) }));
    bits.push(t("civil.fill", { n: fmt(earthwork.fill, 1) }));
    bits.push(t("civil.net", { n: fmt(earthwork.net, 1) }));
  }
  $("civil-stats").innerHTML = bits.join("<br />") || t("civil.empty");
  const zInput = document.querySelector<HTMLInputElement>("#plateau-z");
  if (zInput && project.plateauZ != null && !zInput.value) zInput.value = String(project.plateauZ);
}

function renderProfile(): void {
  const panel = $("profile-panel");
  panel.hidden = step !== 4;
  if (step !== 4 || !profile) return;
  const canvasP = document.querySelector<HTMLCanvasElement>("#profile-canvas")!;
  const rect = canvasP.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvasP.width = Math.round(rect.width * dpr);
  canvasP.height = Math.round(rect.height * dpr);
  const ctx = canvasP.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);
  const zs = profile.samples.map((s) => s.terrainZ).filter((z): z is number => z != null);
  const gz = project.grade.map((g) => g.z);
  const all = [...zs, ...gz];
  if (!all.length) return;
  const minZ = Math.min(...all) - 1;
  const maxZ = Math.max(...all) + 1;
  const maxS = Math.max(profile.length, 1);
  const X = (s: number) => 36 + (s / maxS) * (w - 48);
  const Y = (z: number) => h - 22 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 36);
  ctx.strokeStyle = "#9aa89f";
  ctx.beginPath();
  ctx.moveTo(36, 8);
  ctx.lineTo(36, h - 22);
  ctx.lineTo(w - 8, h - 22);
  ctx.stroke();
  ctx.strokeStyle = "#1d4e89";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  let started = false;
  for (const s of profile.samples) {
    if (s.terrainZ == null) continue;
    const x = X(s.station);
    const y = Y(s.terrainZ);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else ctx.lineTo(x, y);
  }
  ctx.stroke();
  if (project.grade.length) {
    ctx.strokeStyle = "#b86e2a";
    ctx.beginPath();
    project.grade.forEach((g, i) => {
      const x = X(g.station);
      const y = Y(g.z);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    for (const g of project.grade) {
      ctx.fillStyle = "#b86e2a";
      ctx.beginPath();
      ctx.arc(X(g.station), Y(g.z), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = "#3d4f48";
  ctx.font = "10px IBM Plex Mono, monospace";
  ctx.fillText(formatStation(0), 36, h - 8);
  ctx.fillText(formatStation(profile.length), w - 70, h - 8);

  const rows = profile.samples
    .map((s) => {
      const design = gradeAtLocal(s.station);
      const depth = s.terrainZ != null && design != null ? s.terrainZ - design : null;
      return `<tr><td>${formatStation(s.station)}</td><td>${s.terrainZ == null ? "—" : fmt(s.terrainZ, 2)}</td><td>${design == null ? "—" : fmt(design, 2)}</td><td>${depth == null ? "—" : fmt(depth, 2)}</td></tr>`;
    })
    .join("");
  $("profile-table").innerHTML = `<table><thead><tr><th>${t("th.station")}</th><th>${t("th.terrain")}</th><th>${t("th.grade")}</th><th>${t("th.cutFill")}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function gradeAtLocal(station: number): number | null {
  const g = [...project.grade].sort((a, b) => a.station - b.station);
  if (!g.length) return null;
  if (station <= g[0].station) return g[0].z;
  if (station >= g[g.length - 1].station) return g[g.length - 1].z;
  for (let i = 0; i < g.length - 1; i++) {
    if (station >= g[i].station && station <= g[i + 1].station) {
      const t = (station - g[i].station) / (g[i + 1].station - g[i].station || 1);
      return g[i].z + t * (g[i + 1].z - g[i].z);
    }
  }
  return g[g.length - 1].z;
}

function renderAll(): void {
  project = normalizeProject(project);
  syncPhase1Panel(phase1Host());
  exposePhase1(phase1Host());
  syncRoadPanel();
  exposeRoad();
  syncSitePanel();
  exposeSite();
  syncHydroPanel();
  exposeHydro();
  syncChannelPanel();
  exposeChannel();
  exposeBim();
  if (step === 6) {
    $("road-panel").hidden = true;
    $("site-panel").hidden = true;
    hideChannelPanel(true);
  }
  hideChannelPanel(step !== 12);
  if (step === 12) hideChannelPanel(false);
  showBim(step === 13);
  showTopoPanel(step === 11);
  if (step !== 11) {
    const topoPanel = document.getElementById("topo-panel");
    if (topoPanel) topoPanel.hidden = true;
  }
  renderLayers();
  renderPoints();
  renderStats();
  renderProfile();
  refreshMemorial();
  $("step-hint").textContent = stepHint(step);
  document.querySelectorAll<HTMLButtonElement>("#steps [data-step]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.step) === step);
  });
  const crs = document.querySelector<HTMLSelectElement>("#crs")!;
  const exportCrs = document.querySelector<HTMLSelectElement>("#export-crs")!;
  crs.value = project.crs;
  exportCrs.value = project.crs;
  if (step === 6) open3d();
  else terrain.setVisible(false);
  redraw();
}

function generateTin(): void {
  try {
    tin = engine.triangulate(surveyXYZ());
    showTin = true;
    nanCount = 0;
    toast(t("tin.done", { n: tin.validTriangles }));
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : t("tin.fail"));
  }
}

function generateContours(): void {
  try {
    const interval = Number((document.querySelector("#contour-interval") as HTMLSelectElement).value);
    project.contourInterval = interval;
    if (!tin) tin = engine.triangulate(surveyXYZ());
    contours = engine.contours(surveyXYZ(), interval);
    showContours = true;
    showTin = true;
    toast(t("contour.done", { n: contours.length }));
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : t("contour.fail"));
  }
}

function generateProfile(): void {
  const axis = axisEntity();
  if (!axis || axis.pts.length < 2) {
    toast(t("profile.needAxis"));
    return;
  }
  project.alignmentId = axis.id;
  const stepM = Number((document.querySelector("#station-step") as HTMLInputElement).value) || 20;
  project.stationStep = stepM;
  try {
    if (!tin) tin = engine.triangulate(surveyXYZ());
    profile = engine.profile(surveyXYZ(), axis.pts, stepM);
    if (!project.grade.length) resetGrade();
    toast(t("profile.done", { n: profile.samples.length }));
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : t("profile.fail"));
  }
}

function resetGrade(): void {
  if (!profile) return;
  const first = profile.samples.find((s) => s.terrainZ != null);
  const last = [...profile.samples].reverse().find((s) => s.terrainZ != null);
  if (!first || !last || first.terrainZ == null || last.terrainZ == null) return;
  project.grade = [
    { station: first.station, z: first.terrainZ + 0.8 },
    { station: last.station, z: last.terrainZ + 0.4 },
  ];
}

function runEarthwork(useGrade: boolean): void {
  const poly = useGrade
    ? entityById(project, project.corridorId) ?? plateauEntity()
    : plateauEntity();
  const ring = poly ? closedRing(poly) : null;
  if (!ring) {
    toast(t("earth.needPad"));
    return;
  }
  try {
    if (!tin) tin = engine.triangulate(surveyXYZ());
    if (useGrade) {
      const axis = axisEntity();
      if (!axis) throw new Error(t("earth.needAxis"));
      if (!profile) profile = engine.profile(surveyXYZ(), axis.pts, project.stationStep);
      if (!project.grade.length) resetGrade();
      earthwork = engine.earthwork({
        points: surveyXYZ(),
        polygon: ring,
        axis: axis.pts,
        grade: project.grade,
        cell: 4,
      });
    } else {
      const z = Number((document.querySelector("#plateau-z") as HTMLInputElement).value);
      if (!Number.isFinite(z)) throw new Error(t("earth.needZ"));
      project.plateauZ = z;
      project.plateauId = poly!.id;
      earthwork = engine.earthwork({ points: surveyXYZ(), polygon: ring, z, cell: 4 });
    }
    if (earthwork.cut < 0 || earthwork.fill < 0 || Math.abs(earthwork.net - (earthwork.cut - earthwork.fill)) > 1e-4) {
      throw new Error(t("earth.contract"));
    }
    showHeat = true;
    toast(t("earth.done", { cut: fmt(earthwork.cut, 1), fill: fmt(earthwork.fill, 1) }));
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : t("earth.fail"));
  }
}

function open3d(): void {
  try {
    if (!tin) tin = engine.triangulate(surveyXYZ());
    if (!contours.length) contours = engine.contours(surveyXYZ(), project.contourInterval);
    showTin = true;
    const ex = Number((document.querySelector("#exaggeration") as HTMLInputElement).value) || 6;
    terrain.setVisible(true);
    terrain.show(tin, contours, project.entities, ex, roadResult()?.corridor ?? null, siteGrade(), hydroOverlay(), cloudOverlay);
    if (!view3dHost.querySelector("canvas")) {
      toast(t("view3d.needGl"));
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : t("view3d.fail"));
  }
}

const SAMPLE_NAMES: Record<string, string[]> = {
  serra: ["Loteamento Serra Verde"],
  mg: ["Trecho Rodoviário MG-010"],
  parque: ["Rodovia Vicinal — Estrada do Parque (600 m)", "Rodovia Vicinal — Estrada do Parque"],
  industrial: ["Loteamento Completo — Platô Industrial + Rede de Drenagem"],
  bacias: ["Bacias Aninhadas — Depressões e Fill-Spill"],
  canal: ["Canal de drenagem — bacia exemplo"],
  gemeo: ["Gêmeo digital — drenagem e edificação exemplo"],
  pucminas: ["PUC Minas — Campus Coração Eucarístico"],
};

const SAMPLE_LABELS: [string, string][] = [
  ["Eixo da via", "label.axis"],
  ["Platô da edificação", "label.padBuilding"],
  ["Edificação A", "label.buildingA"],
  ["Edificação B", "label.buildingB"],
  ["Eixo MG-010", "label.axisMg"],
  ["Faixa de terraplenagem", "label.earthStrip"],
  ["Eixo pelos PIs", "label.axisPi"],
  ["Platô industrial", "label.padIndustrial"],
  ["Acesso", "label.access"],
  ["Eixo calculado", "road.axisComputed"],
  ["Bacia contribuinte", "channel.catchmentName"],
  ["Eixo do canal", "channel.axisName"],
];

function sampleKindOf(name: string): string | null {
  for (const [kind, names] of Object.entries(SAMPLE_NAMES)) {
    if (names.includes(name)) return kind;
    if (name === t(`sample.${kind}.name`) || name === t(`sample.${kind}.short`)) return kind;
  }
  // Also match the other language by comparing against both catalogs through known English names.
  const english: Record<string, string[]> = {
    serra: ["Serra Verde Subdivision"],
    mg: ["MG-010 Highway Segment"],
    parque: ["Local Road — Park Road (600 m)", "Local Road — Park Road"],
    industrial: ["Complete Subdivision — Industrial Pad + Drainage Network"],
    bacias: ["Nested Basins — Depressions and Fill-Spill"],
    canal: ["Drainage channel — sample catchment"],
    gemeo: ["Digital twin — drainage and sample building"],
    pucminas: ["PUC Minas — Coração Eucarístico campus"],
  };
  for (const [kind, names] of Object.entries(english)) {
    if (names.includes(name)) return kind;
  }
  return null;
}

function localizeLoadedProject(): void {
  const kind = sampleKindOf(project.name) ?? sampleKindOf(project.sheet.projectName);
  if (kind) {
    project.name = t(`sample.${kind}.name`);
    project.sheet.projectName = kind === "parque" ? t("sample.parque.project") : t(`sample.${kind}.name`);
    if (kind === "parque") project.sheet.notes = t("sample.parque.notes");
    if (kind === "industrial") project.sheet.notes = t("sample.industrial.notes");
    if (kind === "bacias") project.sheet.notes = t("sample.bacias.notes");
    if (kind === "canal") project.sheet.notes = t("sample.canal.notes");
    if (kind === "gemeo") project.sheet.notes = t("sample.gemeo.notes");
    if (kind === "pucminas") project.sheet.notes = t("sample.pucminas.notes");
  }
  const labelMap = new Map<string, string>();
  for (const [ptLabel, key] of SAMPLE_LABELS) {
    labelMap.set(ptLabel, t(key));
  }
  // English originals, so a second switch still finds the label.
  const englishLabels: Record<string, string> = {
    "Road axis": "label.axis",
    "Building pad": "label.padBuilding",
    "Building A": "label.buildingA",
    "Building B": "label.buildingB",
    "MG-010 axis": "label.axisMg",
    "Earthwork strip": "label.earthStrip",
    "Axis through PIs": "label.axisPi",
    "Industrial pad": "label.padIndustrial",
    Access: "label.access",
    "Computed axis": "road.axisComputed",
    "Contributing catchment": "channel.catchmentName",
    "Channel alignment": "channel.axisName",
  };
  for (const [enLabel, key] of Object.entries(englishLabels)) labelMap.set(enLabel, t(key));
  for (const entity of project.entities) {
    if (!entity.name) continue;
    const lot = /^(Lote|Lot) (\d+)$/.exec(entity.name);
    if (lot) entity.name = t("label.lot", { n: lot[2] });
    else if (labelMap.has(entity.name)) entity.name = labelMap.get(entity.name)!;
  }
  for (const point of project.points) {
    if (point.desc === "EIXO" || point.desc === "AXIS") point.desc = t("desc.axis");
    if (point.desc === "FAIXA" || point.desc === "STRIP") point.desc = t("desc.strip");
    if (point.desc === "MDT" || point.desc === "DEM") point.desc = t("desc.dem");
  }
}

function loadSample(kind: "serra" | "mg" | "parque" | "industrial" | "bacias" | "topo" | "canal" | "gemeo" | "pucminas"): void {
  pushUndo();
  clearRoadResult();
  clearSiteResult();
  clearHydroResult();
  clearChannelResult();
  clearBim();
  rasterUnderlay = null;
  cloudOverlay = null;
  lastImport = null;
  const status = document.getElementById("import-status");
  if (status) status.hidden = true;
  if (kind === "pucminas") {
    project = emptyProject(t("sample.pucminas.name"));
    project.crs = "EPSG:31983";
    project.layers = defaultLayers();
    project.road = defaultRoad();
    project.site = defaultSite();
    project.sheet.institution = "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas";
    project.sheet.projectName = project.name;
    project.sheet.notes = t("sample.pucminas.notes");
    project.contourInterval = 5;
  } else {
    project = kind === "serra" ? loteamentoSerraVerde() : kind === "mg" ? trechoMg010() : kind === "parque" ? estradaDoParque() : kind === "bacias" ? baciasAninhadas() : kind === "canal" || kind === "gemeo" ? (kind === "gemeo" ? gemeoDigitalExemplo() : canalDrenagemExemplo()) : kind === "topo" ? fictitiousProject() : loteamentoIndustrial();
  }
  if (kind === "topo") setTopoState(fictitiousTopo());
  localizeLoadedProject();
  tin = null;
  contours = [];
  profile = null;
  earthwork = null;
  selectedId = project.plateauId ?? project.alignmentId;
  showHeat = false;
  $("welcome").hidden = true;
  try {
    if (kind !== "pucminas") {
    tin = engine.triangulate(surveyXYZ());
    contours = engine.contours(surveyXYZ(), project.contourInterval);
    showTin = true;
    showContours = true;
    }
    if (kind === "mg") {
      const axis = axisEntity();
      if (axis) {
        profile = engine.profile(surveyXYZ(), axis.pts, project.stationStep);
      }
    }
    if (kind === "serra" && project.plateauZ != null) {
      (document.querySelector("#plateau-z") as HTMLInputElement).value = String(project.plateauZ);
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : t("sample.noTin"));
  }
  viewport.resize();
  viewport.fit(project);
  renderAll();
  if (kind === "industrial") {
    step = 9;
    computeSite(false)
      .then(() => {
        viewport.resize();
        const grade = siteGrade();
        const focus = [...(grade?.daylight ?? []), ...(grade?.pad ?? []), ...project.site.structures];
        if (focus.length >= 2) viewport.fitPoints(focus);
        else viewport.fit(project);
        renderAll();
        toast(t("sample.loaded", { name: project.name }));
      })
      .catch((err) => toast(err instanceof Error ? err.message : t("sample.siteFail")));
    return;
  }
  if (kind === "pucminas") {
    step = 13;
    loadCampusSample()
      .then((bundle) => {
        project.points = terrainSurveyPoints(bundle.terrain);
        project.entities = [
          {
            id: "campus-boundary",
            kind: "polygon",
            layer: "LOTES",
            pts: bundle.campus.ring.map((p) => ({ x: p[0], y: p[1] })),
            name: bundle.campus.name,
          },
        ];
        try {
          tin = engine.triangulate(surveyXYZ());
          contours = engine.contours(surveyXYZ(), project.contourInterval);
          showTin = true;
        } catch (err) {
          toast(err instanceof Error ? err.message : t("sample.noTin"));
        }
        localizeLoadedProject();
        viewport.resize();
        viewport.fit(project);
        renderAll();
        toast(t("sample.loaded", { name: project.name }));
      })
      .catch((err) => toast(err instanceof Error ? err.message : t("sample.campusFail")));
    return;
  }
  if (kind === "gemeo") {
    step = 13;
    applyChannelSeed(canalDrenagemSeed());
    const sizeMode = document.querySelector<HTMLSelectElement>("#ch-size");
    const lining = document.querySelector<HTMLSelectElement>("#ch-lining");
    const width = document.querySelector<HTMLInputElement>("#ch-b");
    if (sizeMode) sizeMode.value = "depth";
    if (lining) lining.value = "concreto";
    if (width) width.value = "1.80";
    computeChannel(false)
      .then(() => loadSampleModel())
      .then(() => {
        renderAll();
        viewport.resize();
        viewport.fit(project);
        toast(t("sample.loaded", { name: project.name }));
      })
      .catch((err) => toast(err instanceof Error ? err.message : t("sample.bimFail")));
    return;
  }
  if (kind === "canal") {
    step = 12;
    applyChannelSeed(canalDrenagemSeed());
    const sizeMode = document.querySelector<HTMLSelectElement>("#ch-size");
    const lining = document.querySelector<HTMLSelectElement>("#ch-lining");
    const width = document.querySelector<HTMLInputElement>("#ch-b");
    if (sizeMode) sizeMode.value = "depth";
    if (lining) lining.value = "concreto";
    if (width) width.value = "1.80";
    computeChannel(false)
      .then(() => {
        renderAll();
        viewport.resize();
        viewport.fit(project);
        redraw();
        toast(t("sample.loaded", { name: project.name }));
      })
      .catch((err) => toast(err instanceof Error ? err.message : t("sample.channelFail")));
    return;
  }
  if (kind === "bacias") {
    step = 10;
    computeHydro("simulate", true)
      .then(() => {
        viewport.resize();
        viewport.fit(project);
        renderAll();
        toast(t("sample.loaded", { name: project.name }));
      })
      .catch((err) => toast(err instanceof Error ? err.message : t("sample.hydroFail")));
    return;
  }
  if (kind === "topo") {
    step = 11;
    showTopoPanel(true);
    viewport.fit(project);
    renderAll();
    toast(t("sample.loaded", { name: project.name }));
    return;
  }
  if (kind === "parque") {
    step = 8;
    computeRoad(false)
      .then(() => {
        viewport.resize();
        viewport.fit(project);
        renderAll();
        toast(t("sample.loaded", { name: project.name }));
      })
      .catch((err) => toast(err instanceof Error ? err.message : t("sample.roadFail")));
    return;
  }
  toast(t("sample.loaded", { name: project.name }));
}

function finishDraft(closed: boolean): void {
  if (draft.length < 2) {
    draft = [];
    return;
  }
  pushUndo();
  const kind = closed ? "polygon" : tool === "line" ? "line" : "polyline";
  const entity: Entity = {
    id: uid("ent"),
    kind,
    layer: closed ? (currentLayer === "0" ? "LOTES" : currentLayer) : currentLayer === "0" ? "EIXO" : currentLayer,
    pts: draft.map((p) => ({ ...p })),
  };
  if (kind === "line") entity.pts = entity.pts.slice(0, 2);
  project.entities.push(entity);
  if (entity.layer === "EIXO") project.alignmentId = entity.id;
  if (entity.layer === "PLATO") project.plateauId = entity.id;
  selectedId = entity.id;
  draft = [];
  refreshMemorial();
  renderAll();
}

function addPoint(world: XY): void {
  pushUndo();
  const zField = Number((document.querySelector("#point-z") as HTMLInputElement).value);
  let z = Number.isFinite(zField) ? zField : 0;
  if (tin) {
    const q = engine.query(world.x, world.y);
    if (q != null && (!Number.isFinite(zField) || zField === 0)) z = q;
  }
  project.points.push({
    id: `P${project.points.length + 1}`,
    x: world.x,
    y: world.y,
    z,
    desc: "PT",
  });
  tin = null;
  renderAll();
}

function deleteSelected(): void {
  if (!selectedId) return;
  pushUndo();
  project.entities = project.entities.filter((e) => e.id !== selectedId);
  if (project.alignmentId === selectedId) project.alignmentId = null;
  if (project.plateauId === selectedId) project.plateauId = null;
  selectedId = null;
  renderAll();
}

function phase1Host(): Phase1Host {
  return {
    project: () => project,
    setProject: (next) => {
      project = next;
    },
    selectedId: () => selectedId,
    setSelectedId: (id) => {
      selectedId = id;
    },
    currentLayer: () => currentLayer,
    pushUndo,
    renderAll,
    toast,
    tool: () => tool,
    setTool,
    viewport,
    tin: () => tin,
    contours: () => contours,
    downloadText,
    downloadBlob,
  };
}

function offsetSelected(): void {
  void applyOffset(phase1Host()).catch((err) => toast(err instanceof Error ? err.message : t("offset.fail")));
}

function offsetPolyline(pts: XY[], dist: number, closed: boolean): XY[] {
  const ring = closed ? [...pts, pts[0]] : pts;
  const out: XY[] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const cur = pts[i];
    const next = pts[(i + 1) % pts.length];
    const a = closed || i > 0 ? prev : cur;
    const b = closed || i < pts.length - 1 ? next : cur;
    let nx = 0;
    let ny = 0;
    if (closed || i > 0) {
      const dx = cur.x - a.x;
      const dy = cur.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      nx += -dy / len;
      ny += dx / len;
    }
    if (closed || i < pts.length - 1) {
      const dx = b.x - cur.x;
      const dy = b.y - cur.y;
      const len = Math.hypot(dx, dy) || 1;
      nx += -dy / len;
      ny += dx / len;
    }
    const nlen = Math.hypot(nx, ny) || 1;
    out.push({ x: cur.x + (nx / nlen) * dist, y: cur.y + (ny / nlen) * dist });
  }
  void ring;
  return out;
}

function applyCommand(raw: string): void {
  const text = raw.trim();
  if (!text) return;
  const upper = text.toUpperCase();
  const tools: Record<string, ToolId> = {
    L: "line",
    PL: "polyline",
    POL: "polygon",
    C: "circle",
    R: "rect",
    PT: "point",
    M: "measure",
    O: "offset",
    DEL: "select",
  };
  if (phase1Command(phase1Host(), text)) return;
  if (tools[upper]) {
    if (upper === "DEL") deleteSelected();
    else if (upper === "O") offsetSelected();
    else setTool(tools[upper]);
    return;
  }
  const last = draft[draft.length - 1] ?? cursor;
  const polar = text.match(/^(-?\d+(?:[.,]\d+)?)\s*<\s*(-?\d+(?:[.,]\d+)?)$/);
  if (polar && last) {
    const dist = Number(polar[1].replace(",", "."));
    const ang = (Number(polar[2].replace(",", ".")) * Math.PI) / 180;
    const next = { x: last.x + Math.cos(ang) * dist, y: last.y + Math.sin(ang) * dist };
    acceptPoint(next);
    return;
  }
  const distOnly = text.match(/^-?\d+(?:[.,]\d+)?$/);
  if (distOnly && last && cursor) {
    const dist = Number(text.replace(",", "."));
    const dx = cursor.x - last.x;
    const dy = cursor.y - last.y;
    const len = Math.hypot(dx, dy) || 1;
    acceptPoint({ x: last.x + (dx / len) * dist, y: last.y + (dy / len) * dist });
    return;
  }
  const xy = text.match(/^(-?\d+(?:[.,]\d+)?)\s*[,; ]\s*(-?\d+(?:[.,]\d+)?)(?:\s*[,; ]\s*(-?\d+(?:[.,]\d+)?))?$/);
  if (xy) {
    const x = Number(xy[1].replace(",", "."));
    const y = Number(xy[2].replace(",", "."));
    if (xy[3]) (document.querySelector("#point-z") as HTMLInputElement).value = xy[3].replace(",", ".");
    acceptPoint({ x, y });
    return;
  }
  toast(t("cmd.unknown"));
}

function acceptPoint(world: XY): void {
  if (placeRoadPi(world)) return;
  if (placeChannelPick(world)) return;
  if (tool === "point") {
    addPoint(world);
    return;
  }
  if (tool === "measure") {
    if (!measureStart) measureStart = world;
    else {
      measure = { a: measureStart, b: world };
      const m = engine.measure(measure.a, measure.b);
      toast(t("measure.done", { d: fmt(m.distance, 3), az: azimuthDms(m.azimuth) }));
      measureStart = null;
    }
    redraw();
    return;
  }
  if (tool === "circle") {
    if (!draft.length) draft = [world];
    else {
      pushUndo();
      const r = Math.hypot(world.x - draft[0].x, world.y - draft[0].y);
      project.entities.push({ id: uid("ent"), kind: "circle", layer: currentLayer, pts: [draft[0]], radius: r });
      draft = [];
      renderAll();
    }
    return;
  }
  if (tool === "rect") {
    if (!draft.length) draft = [world];
    else {
      pushUndo();
      const a = draft[0];
      project.entities.push({
        id: uid("ent"),
        kind: "polygon",
        layer: currentLayer === "0" ? "LOTES" : currentLayer,
        pts: [
          { x: a.x, y: a.y },
          { x: world.x, y: a.y },
          { x: world.x, y: world.y },
          { x: a.x, y: world.y },
        ],
      });
      draft = [];
      renderAll();
    }
    return;
  }
  if (tool === "line") {
    draft.push(world);
    if (draft.length === 2) finishDraft(false);
    else redraw();
    return;
  }
  if (tool === "polyline" || tool === "polygon") {
    draft.push(world);
    redraw();
  }
}

function bind(): void {
  const onResize = () => {
    viewport.resize();
    terrain.resize();
    redraw();
    renderProfile();
  };
  window.addEventListener("resize", onResize);

  const canvasPoint = (ev: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  };

  const pinchMetrics = () => {
    const pts = [...activePointers.values()];
    if (pts.length < 2) return null;
    const dx = pts[0].x - pts[1].x;
    const dy = pts[0].y - pts[1].y;
    return {
      dist: Math.hypot(dx, dy) || 1,
      cx: (pts[0].x + pts[1].x) / 2,
      cy: (pts[0].y + pts[1].y) / 2,
    };
  };

  const clearLongPress = () => {
    if (longPressTimer) {
      window.clearTimeout(longPressTimer);
      longPressTimer = 0;
    }
  };

  async function applyCanvasAction(ev: PointerEvent): Promise<void> {
    const world = pointerWorld(ev);
    if (placeStructure(world)) return;
    if (placeRoadPi(world)) return;
    if (placeChannelPick(world)) return;
    if (await handlePhase1Click(phase1Host(), pointerWorld(ev))) return;
    if (tool === "select") {
      const hit = viewport.hitEntity(world, project, pointerTol().hit);
      selectedId = hit?.id ?? null;
      if (hit) {
        const vi = viewport.hitVertex(world, hit, pointerTol().vertex);
        const layer = layerOf(project, hit.layer);
        if (vi >= 0 && layer && !layer.locked) {
          pushUndo();
          dragVertex = { id: hit.id, index: vi };
        }
        if (hit.layer === "EIXO") project.alignmentId = hit.id;
        if (hit.kind === "polygon") {
          currentLayer = hit.layer;
        }
      }
      refreshMemorial();
      redraw();
      return;
    }
    if (tool === "offset") {
      const hit = viewport.hitEntity(world, project, pointerTol().hit);
      if (hit) selectedId = hit.id;
      offsetSelected();
      return;
    }
    acceptPoint(world);
  }

  canvas.addEventListener("pointerdown", async (ev) => {
    lastPointerType = ev.pointerType || "mouse";
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      /* o ponteiro pode já ter sido liberado */
    }
    const pt = canvasPoint(ev);
    activePointers.set(ev.pointerId, pt);

    if (ev.pointerType === "touch") {
      if (activePointers.size >= 2) {
        clearLongPress();
        touchTap = null;
        panning = false;
        dragVertex = null;
        pinchStart = pinchMetrics();
        return;
      }
      touchMoved = false;
      touchTap = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, t: Date.now() };
      const pan = tool === "pan" || spacePan;
      if (pan) {
        panning = true;
        lastPan = { x: ev.clientX, y: ev.clientY };
      }
      if (tool === "select") {
        const world = pointerWorld(ev);
        const hit = viewport.hitEntity(world, project, pointerTol().hit);
        if (hit) {
          const vi = viewport.hitVertex(world, hit, pointerTol().vertex);
          const layer = layerOf(project, hit.layer);
          if (vi >= 0 && layer && !layer.locked) {
            selectedId = hit.id;
            dragVertex = { id: hit.id, index: vi };
            pushUndo();
          }
        }
      }
      clearLongPress();
      longPressTimer = window.setTimeout(() => {
        longPressTimer = 0;
        if (touchMoved || activePointers.size !== 1) return;
        if ((tool === "polyline" || tool === "polygon") && draft.length >= 2) {
          finishDraft(tool === "polygon");
          touchTap = null;
        }
      }, 480);
      return;
    }

    const pan = tool === "pan" || ev.button === 1 || ev.button === 2 || spacePan;
    if (pan) {
      panning = true;
      lastPan = { x: ev.clientX, y: ev.clientY };
      return;
    }
    if (ev.button !== 0) return;
    await applyCanvasAction(ev);
  });

  canvas.addEventListener("pointermove", (ev) => {
    lastPointerType = ev.pointerType || lastPointerType;
    if (activePointers.has(ev.pointerId)) activePointers.set(ev.pointerId, canvasPoint(ev));

    if (ev.pointerType === "touch" && activePointers.size >= 2) {
      const now = pinchMetrics();
      if (now && pinchStart) {
        viewport.zoomAt(now.cx, now.cy, now.dist / pinchStart.dist);
        viewport.panBy(now.cx - pinchStart.cx, now.cy - pinchStart.cy);
        pinchStart = now;
        redraw();
      }
      return;
    }

    if (touchTap && ev.pointerId === touchTap.id) {
      const dist = Math.hypot(ev.clientX - touchTap.x, ev.clientY - touchTap.y);
      if (dist > 12) {
        touchMoved = true;
        clearLongPress();
      }
    }

    if (panning) {
      viewport.panBy(ev.clientX - lastPan.x, ev.clientY - lastPan.y);
      lastPan = { x: ev.clientX, y: ev.clientY };
      redraw();
      return;
    }
    cursor = pointerWorld(ev);
    if (dragVertex) {
      const entity = entityById(project, dragVertex.id);
      if (entity) entity.pts[dragVertex.index] = { ...cursor };
    }
    redraw();
  });

  canvas.addEventListener("pointerup", async (ev) => {
    lastPointerType = ev.pointerType || lastPointerType;
    activePointers.delete(ev.pointerId);
    if (activePointers.size < 2) pinchStart = null;
    clearLongPress();

    if (ev.pointerType === "touch") {
      const tap = touchTap;
      const dragged = dragVertex;
      panning = false;
      if (dragged && touchMoved) {
        dragVertex = null;
        tin = null;
        refreshMemorial();
        renderAll();
        touchTap = null;
        return;
      }
      if (dragged && !touchMoved) dragVertex = null;
      if (tap && tap.id === ev.pointerId && !touchMoved && Date.now() - tap.t < 450 && activePointers.size === 0) {
        await applyCanvasAction(ev);
      }
      touchTap = null;
      return;
    }

    panning = false;
    if (dragVertex) {
      dragVertex = null;
      tin = null;
      refreshMemorial();
      renderAll();
    }
  });

  canvas.addEventListener("pointercancel", (ev) => {
    activePointers.delete(ev.pointerId);
    pinchStart = null;
    touchTap = null;
    panning = false;
    dragVertex = null;
    clearLongPress();
  });

  canvas.addEventListener("dblclick", () => {
    if (tool === "polyline") finishDraft(false);
    if (tool === "polygon") finishDraft(true);
  });

  canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());

  canvas.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      viewport.zoomAt(ev.clientX - rect.left, ev.clientY - rect.top, ev.deltaY < 0 ? 1.12 : 1 / 1.12);
      redraw();
    },
    { passive: false },
  );

  window.addEventListener("keydown", (ev) => {
    const tag = (ev.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      if (ev.key === "Escape") (ev.target as HTMLElement).blur();
      return;
    }
    if (ev.code === "Space") {
      spacePan = true;
      ev.preventDefault();
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      const prev = undoStack.pop();
      if (prev) {
        redoStack.push(snapshot());
        restore(prev);
      }
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y") {
      ev.preventDefault();
      const next = redoStack.pop();
      if (next) {
        undoStack.push(snapshot());
        restore(next);
      }
      return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") deleteSelected();
    if (ev.key === "Escape") {
      draft = [];
      measureStart = null;
      redraw();
    }
    if (ev.key === "Enter") {
      if (tool === "polyline") finishDraft(false);
      if (tool === "polygon") finishDraft(true);
    }
    const map: Record<string, ToolId> = { l: "line", c: "circle", r: "rect", m: "measure", o: "offset" };
    if (!ev.ctrlKey && !ev.metaKey && map[ev.key.toLowerCase()] && ev.key.length === 1) setTool(map[ev.key.toLowerCase()]);
  });
  window.addEventListener("keyup", (ev) => {
    if (ev.code === "Space") spacePan = false;
  });

  document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => setTool(btn.dataset.tool as ToolId));
  });
  document.querySelectorAll<HTMLButtonElement>("[data-sample]").forEach((btn) => {
    btn.addEventListener("click", () => loadSample(btn.dataset.sample as "serra" | "mg" | "parque" | "industrial" | "bacias" | "topo" | "canal" | "gemeo" | "pucminas"));
  });
  document.querySelectorAll<HTMLButtonElement>("#steps [data-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      step = Number(btn.dataset.step);
      if (step === 2 && !tin && project.points.length >= 3) generateTin();
      else if (step === 3) generateContours();
      else if (step === 4) generateProfile();
      else if (step === 8) {
        const panel = document.getElementById("road-panel");
        if (panel) panel.hidden = false;
        if (project.road.pis.length >= 2) {
          computeRoad().catch((err) => toast(err instanceof Error ? err.message : t("road.failStep")));
        } else renderAll();
      } else if (step === 9) {
        const panel = document.getElementById("site-panel");
        if (panel) panel.hidden = false;
        if (project.site.pad || project.site.pipes.length) {
          computeSite().catch((err) => toast(err instanceof Error ? err.message : t("site.failStep")));
        } else renderAll();
      } else if (step === 10) {
        if (project.points.length >= 3 && !hydroResult()) {
          computeHydro("simulate").catch((err) => toast(err instanceof Error ? err.message : t("hydro.fail")));
        } else renderAll();
      } else if (step === 11) {
        showTopoPanel(true);
        renderAll();
      } else if (step === 12) {
        hideChannelPanel(false);
        if (project.points.length >= 3 && !channelResult()) {
          computeChannel().catch((err) => toast(err instanceof Error ? err.message : t("channel.fail")));
        } else renderAll();
      } else if (step === 13) {
        renderAll();
      } else renderAll();
    });
  });

  $("btn-blank").addEventListener("click", () => {
    $("welcome").hidden = true;
    rasterUnderlay = null;
    cloudOverlay = null;
    lastImport = null;
    const status = document.getElementById("import-status");
    if (status) status.hidden = true;
    project = emptyProject();
    viewport.fit(project);
    renderAll();
  });
  $("btn-delete").addEventListener("click", deleteSelected);
  $("btn-undo").addEventListener("click", () => {
    const prev = undoStack.pop();
    if (prev) {
      redoStack.push(snapshot());
      restore(prev);
    }
  });
  $("btn-redo").addEventListener("click", () => {
    const next = redoStack.pop();
    if (next) {
      undoStack.push(snapshot());
      restore(next);
    }
  });
  $("btn-fit").addEventListener("click", () => {
    viewport.fit(project);
    redraw();
  });
  $("btn-tin").addEventListener("click", generateTin);
  $("btn-contours").addEventListener("click", generateContours);
  $("btn-profile").addEventListener("click", generateProfile);
  $("btn-grade-reset").addEventListener("click", () => {
    pushUndo();
    resetGrade();
    renderAll();
  });
  $("btn-earth").addEventListener("click", () => runEarthwork(false));
  $("btn-earth-grade").addEventListener("click", () => runEarthwork(true));
  $("exaggeration").addEventListener("input", () => {
    if (step === 6) open3d();
    if (step === 13) showBim(true);
  });

  $("toggle-osnap").addEventListener("change", (ev) => {
    osnap = (ev.target as HTMLInputElement).checked;
  });
  $("toggle-ortho").addEventListener("change", (ev) => {
    ortho = (ev.target as HTMLInputElement).checked;
  });
  $("toggle-grid").addEventListener("change", (ev) => {
    grid = (ev.target as HTMLInputElement).checked;
    redraw();
  });

  $("layers").addEventListener("change", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".layer");
    if (!row) return;
    const layer = project.layers.find((l) => l.name === row.dataset.layer);
    if (!layer) return;
    const t = ev.target as HTMLInputElement;
    if (t.matches("[data-vis]")) layer.visible = t.checked;
    if (t.matches("[data-lock]")) layer.locked = t.checked;
    if (t.matches("[data-color]")) layer.color = t.value;
    if (t.matches("[data-width]")) layer.width = Number(t.value) || 1;
    if (t.matches("[data-vis]")) currentLayer = layer.name;
    redraw();
  });
  $("layers").addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-del]");
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".layer");
    if (!row) return;
    currentLayer = row.dataset.layer ?? "0";
    if (!btn) return;
    const name = row.dataset.layer!;
    if (["0", "TIN", "CURVAS"].includes(name)) {
      toast(t("layer.protected"));
      return;
    }
    pushUndo();
    project.layers = project.layers.filter((l) => l.name !== name);
    project.entities = project.entities.filter((e) => e.layer !== name);
    renderAll();
  });
  $("layer-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = document.querySelector<HTMLInputElement>("#layer-name")!;
    const name = input.value.trim().toUpperCase();
    if (!name) return;
    if (!project.layers.some((l) => l.name === name)) {
      project.layers.push({ name, visible: true, locked: false, color: "#1d3b34", width: 1.4 });
    }
    currentLayer = name;
    input.value = "";
    renderAll();
  });

  $("points-table").addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    if (!input.dataset.z) return;
    const i = Number(input.dataset.z);
    const z = Number(input.value.replace(",", "."));
    if (!project.points[i] || !Number.isFinite(z)) return;
    pushUndo();
    project.points[i].z = z;
    tin = null;
    renderAll();
  });

  $("cmd-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = document.querySelector<HTMLInputElement>("#cmd")!;
    applyCommand(input.value);
    input.value = "";
  });

  document.querySelector<HTMLSelectElement>("#crs")!.addEventListener("change", (ev) => {
    const next = (ev.target as HTMLSelectElement).value;
    if (next === project.crs) return;
    pushUndo();
    const from = project.crs;
    for (const p of project.points) {
      const t = transformPoint(p, from, next);
      p.x = t.x;
      p.y = t.y;
    }
    for (const e of project.entities) {
      e.pts = e.pts.map((p) => transformPoint(p, from, next));
      if (e.radius && from !== "EPSG:4326" && next === "EPSG:4326") e.radius = e.radius / 111320;
      if (e.radius && from === "EPSG:4326" && next !== "EPSG:4326") e.radius = e.radius * 111320;
    }
    project.crs = next;
    tin = null;
    contours = [];
    profile = null;
    earthwork = null;
    viewport.fit(project);
    renderAll();
  });

  document.querySelector("#file-import")!.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      pushUndo();
      const name = file.name.toLowerCase();
      if (isGeoTiffName(name) || isCopcName(name)) {
        await applyRemoteImport({ file });
        (ev.target as HTMLInputElement).value = "";
        return;
      }
      if (name.endsWith(".las") || name.endsWith(".laz") || name.endsWith(".copc.laz") || name.endsWith(".asc")) {
        const used = await importHydroFile(file);
        if (used) {
          await computeHydro("simulate", true);
          toast(t("import.done", { name: file.name }));
          (ev.target as HTMLInputElement).value = "";
          return;
        }
      }
      if (name.endsWith(".ifc")) {
        await importIfcBytes(new Uint8Array(await file.arrayBuffer()), file.size);
        step = 13;
        renderAll();
        toast(t("import.done", { name: file.name }));
        (ev.target as HTMLInputElement).value = "";
        return;
      }
      const text = name.endsWith(".dwg") ? "" : await file.text();
      if (name.endsWith(".csv") || name.endsWith(".txt")) {
        project.points.push(...parsePointsCsv(text));
      } else if (name.endsWith(".dwg")) {
        const parsed = await importDwgFile(await file.arrayBuffer());
        project.points.push(...parsed.points);
        project.entities.push(...parsed.entities);
      } else if (name.endsWith(".dxf")) {
        const parsed = parseDxf(text);
        project.points.push(...parsed.points);
        project.entities.push(...parsed.entities);
      } else {
        const parsed = parseGeoJson(text);
        project.points.push(...parsed.points);
        project.entities.push(...parsed.entities);
        if (parsed.crs && CRS_OPTIONS.some((c) => parsed.crs!.includes(c.id))) {
          const hit = CRS_OPTIONS.find((c) => parsed.crs!.includes(c.id));
          if (hit) project.crs = hit.id;
        }
      }
      ensureLayers(project);
      tin = null;
      viewport.fit(project);
      renderAll();
      toast(t("import.done", { name: file.name }));
    } catch (err) {
      toast(err instanceof Error ? err.message : t("import.fail"));
    }
    (ev.target as HTMLInputElement).value = "";
  });

  $("btn-geojson").addEventListener("click", () => {
    const crs = (document.querySelector("#export-crs") as HTMLSelectElement).value;
    const copy = structuredClone(project);
    if (crs !== project.crs) reproject(copy, project.crs, crs);
    downloadText(exportGeoJson(copy, tin, contours), "geocad-civil.geojson", "application/geo+json");
  });
  $("btn-dxf").addEventListener("click", () => {
    downloadText(exportDxf(project, tin, contours), "geocad-civil.dxf", "application/dxf");
  });
  $("btn-qgis").addEventListener("click", async () => {
    const blob = await exportQgisZip(project, tin, contours);
    downloadBlob(blob, "geocad-civil-qgis.zip");
  });
  $("btn-csv").addEventListener("click", () => {
    downloadText(pointsToCsv(project.points, getLang()), getLang() === "en" ? "points-xyz.csv" : "pontos-xyz.csv", "text/csv");
  });

  bindRemoteImport();
  bindPhase1(phase1Host());
  bindRoad({
    project: () => project,
    points: () => surveyXYZ(),
    toast,
    pushUndo,
    refresh: () => renderAll(),
    fit: () => viewport.fit(project),
  });
  bindRoadTabs();
  bindHydro({
    project: () => project,
    points: () => surveyXYZ(),
    gradedPoints: () => siteGrade()?.mesh.points ?? null,
    toast,
    pushUndo,
    refresh: () => renderAll(),
    applyTerrain: (pts, label) => {
      applyTerrainPoints(pts, label);
    },
  });
  bindSite({
    project: () => project,
    points: () => surveyXYZ(),
    selectedPolygon: () => {
      const ent = entityById(project, selectedId);
      return ent && ent.kind === "polygon" ? ent.pts : null;
    },
    toast,
    pushUndo,
    refresh: () => renderAll(),
  });
  bindChannel({
    project: () => project,
    points: () => surveyXYZ(),
    selectedPolygon: () => {
      const ent = entityById(project, selectedId);
      return ent && ent.kind === "polygon" ? ent.pts : null;
    },
    toast,
    pushUndo,
    refresh: () => renderAll(),
    fit: () => viewport.fit(project),
  });
  document.querySelectorAll<HTMLButtonElement>("#channel-tabs [data-ch-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll<HTMLButtonElement>("#channel-tabs [data-ch-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll<HTMLElement>("#channel-panel [data-ch-view]").forEach((el) => {
        el.hidden = el.dataset.chView !== btn.dataset.chTab;
      });
      syncChannelPanel();
      redraw();
    });
  });
  setSheetNotes(() => [...roadNotesLines(), ...siteNotesLines(), ...channelNotesLines()]);
  const sources: Record<string, string> = { geometry: geometrySrc, tin: tinSrc, earthwork: earthworkSrc, edit: editSrc, corridor: corridorSrc, grading: gradingSrc, topo: topoSrc, channel: channelSrc, bim: bimSrc };
  bindBim({
    project: () => project,
    tin: () => tin,
    contours: () => contours,
    corridor: () => roadResult()?.corridor ?? null,
    pipes: () => siteNetwork(),
    channel: () => channelResult(),
    cloud: () => cloudOverlay,
    toast,
    exaggeration: () => Number((document.querySelector("#exaggeration") as HTMLInputElement).value) || 6,
  });
  bindTopo({
    toast,
    openAbout: () => {
      $("credits-modal").hidden = false;
    },
    showParcel: (topo) => {
      project.points = topo.vertices.map((v) => {
        const u = geodeticToUtm(v.lat, v.lon);
        return { id: v.code, x: u.x, y: u.y, z: v.h, desc: v.kind };
      });
      project.entities = project.entities.filter((e) => e.layer !== "LOTES");
      project.entities.push({
        id: uid("per"),
        kind: "polygon",
        layer: "LOTES",
        name: topo.property.denominacao,
        pts: topo.vertices.map((v) => {
          const u = geodeticToUtm(v.lat, v.lon);
          return { x: u.x, y: u.y };
        }),
      });
      viewport.fit(project);
      renderAll();
    },
  });
  $("btn-credits").addEventListener("click", () => {
    $("credits-modal").hidden = false;
  });
  $("btn-credits-close").addEventListener("click", () => {
    $("credits-modal").hidden = true;
  });
  $("btn-rattle").addEventListener("click", () => {
    $("rattle-modal").hidden = false;
    updateRattleBadges();
    $("rattle-code").textContent = sources.geometry;
  });
  $("btn-rattle-close").addEventListener("click", () => {
    $("rattle-modal").hidden = true;
  });
  $("rattle-tabs").addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-file]");
    if (!btn) return;
    document.querySelectorAll("#rattle-tabs button").forEach((b) => b.classList.toggle("active", b === btn));
    $("rattle-code").textContent = sources[btn.dataset.file ?? "geometry"] ?? "";
  });

  const profileCanvas = document.querySelector<HTMLCanvasElement>("#profile-canvas")!;
  let dragGrade = -1;
  profileCanvas.addEventListener("pointerdown", (ev) => {
    if (!profile) return;
    const rect = profileCanvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const hit = hitGrade(x, y, rect.width, rect.height);
    if (hit >= 0) {
      dragGrade = hit;
      return;
    }
    const station = stationFromX(x, rect.width);
    const z = zFromY(y, rect.height);
    pushUndo();
    project.grade.push({ station, z });
    project.grade.sort((a, b) => a.station - b.station);
    renderAll();
  });
  profileCanvas.addEventListener("pointermove", (ev) => {
    if (dragGrade < 0 || !project.grade[dragGrade]) return;
    const rect = profileCanvas.getBoundingClientRect();
    project.grade[dragGrade].z = zFromY(ev.clientY - rect.top, rect.height);
    renderProfile();
  });
  profileCanvas.addEventListener("pointerup", () => {
    dragGrade = -1;
  });
}

function profileScale(width: number, height: number) {
  const zs = [
    ...(profile?.samples.map((s) => s.terrainZ).filter((z): z is number => z != null) ?? []),
    ...project.grade.map((g) => g.z),
  ];
  const minZ = Math.min(...zs) - 1;
  const maxZ = Math.max(...zs) + 1;
  return { minZ, maxZ, width, height, maxS: Math.max(profile?.length ?? 1, 1) };
}

function stationFromX(x: number, width: number): number {
  const maxS = Math.max(profile?.length ?? 1, 1);
  return Math.min(maxS, Math.max(0, ((x - 36) / (width - 48)) * maxS));
}

function zFromY(y: number, height: number): number {
  const sc = profileScale(0, height);
  const t = (height - 22 - y) / (height - 36);
  return sc.minZ + t * (sc.maxZ - sc.minZ);
}

function hitGrade(x: number, y: number, width: number, height: number): number {
  if (!profile) return -1;
  const sc = profileScale(width, height);
  for (let i = 0; i < project.grade.length; i++) {
    const g = project.grade[i];
    const sx = 36 + (g.station / sc.maxS) * (width - 48);
    const sy = height - 22 - ((g.z - sc.minZ) / (sc.maxZ - sc.minZ || 1)) * (height - 36);
    if (Math.hypot(sx - x, sy - y) < 8) return i;
  }
  return -1;
}

function reproject(target: Project, from: string, to: string): void {
  for (const p of target.points) {
    const t = transformPoint(p, from, to);
    p.x = t.x;
    p.y = t.y;
  }
  for (const e of target.entities) e.pts = e.pts.map((p) => transformPoint(p, from, to));
  target.crs = to;
}

function updateRattleBadges(): void {
  const valid = tin ? tin.validTriangles === tin.triangles.length : false;
  const conserved = earthwork ? earthwork.conserved && Math.abs(earthwork.net - (earthwork.cut - earthwork.fill)) < 1e-4 : false;
  const items = [
    nanCount === 0 ? t("rattle.nan0") : t("rattle.nanN", { n: nanCount }),
    tin ? (valid ? t("rattle.tinOk") : t("rattle.tinPending")) : t("rattle.tinNone"),
    earthwork
      ? conserved
        ? t("rattle.volOk")
        : t("rattle.volPending")
      : t("rattle.volNone"),
    engine.kind === "rust-wasm" ? t("engine.wasm") : t("engine.fallback"),
    roadResult()?.corridor ? t("rattle.roadOk") : t("rattle.roadNone"),
    siteGrade() ? t("rattle.padOk") : t("rattle.padNone"),
    siteNetwork() ? (siteNetwork()?.checksOk ? t("rattle.netOk") : t("rattle.netPending")) : t("rattle.netNone"),
    project.sheet.scale > 0 ? t("rattle.scaleOk") : t("rattle.scalePending"),
    project.entities.some((e) => e.kind === "hatch") ? t("rattle.hatchOk") : t("rattle.hatchNone"),
  ];
  const pending = new Set([
    t("rattle.tinPending"),
    t("rattle.tinNone"),
    t("rattle.volPending"),
    t("rattle.volNone"),
    t("engine.fallback"),
    t("rattle.roadNone"),
    t("rattle.padNone"),
    t("rattle.netPending"),
    t("rattle.netNone"),
    t("rattle.scalePending"),
    t("rattle.hatchNone"),
  ]);
  $("rattle-badges").innerHTML = items
    .map((text) => `<span class="${pending.has(text) || (nanCount > 0 && text === t("rattle.nanN", { n: nanCount })) ? "warn" : ""}">${text}</span>`)
    .join("");
}

function fillCrs(): void {
  const options = CRS_OPTIONS.map((c) => {
    const label = c.id === "EPSG:4326" ? t("crs.degrees") : c.label;
    return `<option value="${c.id}">${label} (${c.id})</option>`;
  }).join("");
  (document.querySelector("#crs") as HTMLSelectElement).innerHTML = options;
  (document.querySelector("#export-crs") as HTMLSelectElement).innerHTML = options;
}

function ensureCrsOption(id: string, label: string): void {
  for (const sel of ["#crs", "#export-crs"]) {
    const el = document.querySelector<HTMLSelectElement>(sel);
    if (!el) continue;
    if (![...el.options].some((opt) => opt.value === id)) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = `${label} (${id})`;
      el.appendChild(opt);
    }
  }
}

function applyTerrainPoints(pts: { x: number; y: number; z: number }[], label: string): void {
  project.points = pts.map((p, i) => ({
    id: `MDT-${String(i + 1).padStart(4, "0")}`,
    x: p.x,
    y: p.y,
    z: p.z,
    desc: label,
  }));
  tin = engine.triangulate(surveyXYZ());
  contours = engine.contours(surveyXYZ(), project.contourInterval);
  showTin = true;
  showContours = true;
  viewport.fit(project);
  renderAll();
}

function underlayCanvas(rgba: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement {
  const canvasEl = document.createElement("canvas");
  canvasEl.width = width;
  canvasEl.height = height;
  const ctx = canvasEl.getContext("2d");
  if (!ctx) throw new Error("canvas 2D indisponível");
  const image = ctx.createImageData(width, height);
  image.data.set(rgba);
  ctx.putImageData(image, 0, 0);
  return canvasEl;
}

function renderImportStatus(result: TerrainImportResult): void {
  const box = document.getElementById("import-status");
  if (!box) return;
  box.hidden = false;
  const world = result.noWorldFile ? t("import.noWorldFile") : t("import.worldFileUsed");
  const lod = result.kind === "copc" ? ` · LOD ${result.detail.lod} · ${result.detail.kept}/${result.detail.filePoints}` : "";
  const overview = result.kind !== "copc" ? ` · overview ${result.detail.overview}` : "";
  const source = result.source.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  box.innerHTML = [
    `<strong>${result.kind === "copc" ? "COPC" : "COG / GeoTIFF"}</strong>`,
    `<div>${t("import.source")}: ${source}</div>`,
    `<div>${t("import.crsFile")}: ${result.crs ?? "—"} · ${result.crsLabel}</div>`,
    `<div>${world}${overview}${lod}</div>`,
    result.reprojected ? `<div>${t("import.reprojected", { crs: result.projectCrs })}</div>` : "",
  ].join("");
}

async function applyRemoteImport(input: { file?: File; url?: string; worldFile?: File | null }): Promise<void> {
  const name = (input.file?.name || input.url || "").toLowerCase();
  const worldFileText = input.worldFile ? await input.worldFile.text() : null;
  const existing = surveyXYZ();
  const result = isCopcName(name) || name.includes(".copc")
    ? await importCopcSource({ file: input.file, url: input.url }, project.crs, existing)
    : await importCogSource({ file: input.file, url: input.url, worldFileText }, project.crs, existing);
  lastImport = result;
  if (result.crs && project.points.length === 0) {
    ensureCrsOption(result.crs, result.crsLabel);
    project.crs = result.crs;
  } else if (result.projectCrs !== project.crs) {
    ensureCrsOption(result.projectCrs, result.crsLabel);
    project.crs = result.projectCrs;
  }
  rasterUnderlay = result.underlay
    ? { image: underlayCanvas(result.underlay.rgba, result.underlay.width, result.underlay.height), bbox: result.underlay.bbox }
    : rasterUnderlay;
  cloudOverlay = result.cloud;
  setHydroDemGrid(result.demGrid);
  if (result.points.length >= 3) applyTerrainPoints(result.points, result.summary);
  else {
    viewport.fitPoints([
      { x: result.underlay?.bbox[0] ?? 0, y: result.underlay?.bbox[1] ?? 0 },
      { x: result.underlay?.bbox[2] ?? 1, y: result.underlay?.bbox[3] ?? 1 },
    ]);
    renderAll();
  }
  renderImportStatus(result);
  toast(t("import.done", { name: input.file?.name || input.url || "COG/COPC" }));
}

function bindRemoteImport(): void {
  const modal = document.getElementById("import-modal");
  $("btn-remote-import").addEventListener("click", () => {
    if (modal) modal.hidden = false;
  });
  $("btn-import-close").addEventListener("click", () => {
    if (modal) modal.hidden = true;
  });
  $("btn-import-url").addEventListener("click", async () => {
    const url = (document.querySelector("#import-url") as HTMLInputElement).value.trim();
    if (!url) return;
    try {
      pushUndo();
      $("import-progress").textContent = t("import.loading");
      await applyRemoteImport({ url });
      if (modal) modal.hidden = true;
    } catch (err) {
      toast(err instanceof Error ? err.message : t("import.fail"));
    } finally {
      $("import-progress").textContent = "";
    }
  });
  document.querySelector("#import-file")?.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    const world = (document.querySelector("#import-world") as HTMLInputElement).files?.[0] ?? null;
    if (!file) return;
    try {
      pushUndo();
      $("import-progress").textContent = t("import.loading");
      await applyRemoteImport({ file, worldFile: world });
      if (modal) modal.hidden = true;
    } catch (err) {
      toast(err instanceof Error ? err.message : t("import.fail"));
    } finally {
      $("import-progress").textContent = "";
      (ev.target as HTMLInputElement).value = "";
    }
  });
  (window as unknown as { geocadImport?: unknown }).geocadImport = {
    last: () => lastImport,
    fromUrl: (url: string) => applyRemoteImport({ url }),
  };

  bindShell({
    setTool: (next) => setTool(next as ToolId),
    fit: () => {
      viewport.fit(project);
      redraw();
    },
    finish: () => finishDraft(tool === "polygon"),
    resize: () => {
      viewport.resize();
      terrain.resize();
      redraw();
      renderProfile();
    },
  });
}

function refreshEngineBadge(): void {
  const badge = $("engine-badge");
  if (engine.kind === "rust-wasm") {
    badge.textContent = t("engine.wasm");
    badge.classList.remove("fallback");
  } else {
    badge.textContent = t("engine.fallback");
    badge.classList.add("fallback");
  }
}

function bindLanguage(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const lang = (btn.dataset.lang === "en" ? "en" : "pt") as Lang;
      setLang(lang);
      localizeLoadedProject();
      relocalizeBim();
      fillCrs();
      if (project.crs) ensureCrsOption(project.crs, project.crs);
      refreshEngineBadge();
      renderAll();
      if (lastImport) renderImportStatus(lastImport);
      if (!$("rattle-modal").hidden) updateRattleBadges();
    });
  });
}

async function boot(): Promise<void> {
  initLang();
  bindLanguage();
  fillCrs();
  engine = await loadEngine();
  refreshEngineBadge();
  bind();
  viewport.resize();
  renderAll();
  const sample = new URLSearchParams(window.location.search).get("sample");
  if (sample === "puc-minas" || sample === "pucminas") loadSample("pucminas");
}

boot();
