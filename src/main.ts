import "./styles.css";
import geometrySrc from "../rattle-core/geometry.rattle?raw";
import tinSrc from "../rattle-core/tin.rattle?raw";
import earthworkSrc from "../rattle-core/earthwork.rattle?raw";
import editSrc from "../rattle-core/edit.rattle?raw";
import corridorSrc from "../rattle-core/corridor.rattle?raw";
import gradingSrc from "../rattle-core/grading_pipes.rattle?raw";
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
import { baciasAninhadas, estradaDoParque, loteamentoIndustrial, loteamentoSerraVerde, pointsToCsv, trechoMg010 } from "./samples";
import {
  bindHydro,
  clearHydroResult,
  computeHydro,
  exposeHydro,
  hydroOverlay,
  hydroResult,
  importHydroFile,
  syncHydroPanel,
} from "./hydro/phase4";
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

const hints: Record<number, string> = {
  1: "Desenho CAD 2D: use as ferramentas ou digite L, PL, POL, C, R, PT. OSNAP e Ortho ficam na barra inferior.",
  2: "Topografia: importe CSV ou clique em Gerar malha TIN. A cota sob o cursor aparece na barra de status.",
  3: "Curvas de nível: escolha o intervalo e gere as isolinhas. As mestras saem mais escuras e cotadas.",
  4: "Alinhamento: selecione o eixo e gere o perfil. Clique no gráfico para ajustar o greide.",
  5: "Corte e aterro: selecione o platô, informe a cota Z, ou use o greide do eixo.",
  6: "Visão 3D: orbite com o mouse e ajuste o exagero vertical no painel.",
  7: "Exporte GeoJSON, DXF ou o pacote QGIS. O SRC escolhido vai nos arquivos.",
  8: "Projeto viário: marque os PIs, ajuste o greide e calcule o corredor, as seções e o diagrama de Bruckner.",
  9: "Platô e redes: calcule banquetas e daylight, marque PV e BL e confira Manning, recobrimento e quantitativos.",
  10: "Hidrologia: detecte depressões aninhadas, simule fill-and-spill e condicione o MDT com breach ou queima de bueiro.",
};

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function toast(message: string): void {
  const el = $("toast");
  el.hidden = false;
  el.textContent = message;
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

function pointerWorld(ev: PointerEvent): XY {
  let world = viewport.eventWorld(ev);
  const last = draft[draft.length - 1];
  if (last) world = applyOrtho(last, world);
  const snap = viewport.snap(world, project, osnap);
  return snap ? snap.point : world;
}

function setTool(next: ToolId): void {
  tool = next;
  draft = [];
  measureStart = null;
  document.querySelectorAll<HTMLButtonElement>("#tools [data-tool]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tool === next);
  });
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
  });
  updateCoords();
}

function updateCoords(): void {
  const unit = crsUnit(project.crs);
  if (!cursor) {
    $("coords").textContent = `X —  Y —  Z —`;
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
  $("coords").textContent = `X ${fmt(cursor.x, 3)} ${unit}   Y ${fmt(cursor.y, 3)} ${unit}   Z ${zText}`;
}

function renderLayers(): void {
  const host = $("layers");
  host.innerHTML = project.layers
    .map(
      (layer) => `
      <div class="layer" data-layer="${layer.name}">
        <input type="checkbox" data-vis ${layer.visible ? "checked" : ""} title="Visível" />
        <input type="checkbox" data-lock ${layer.locked ? "checked" : ""} title="Bloqueada" />
        <span>${layer.name}</span>
        <input type="color" data-color value="${layer.color}" />
        <input type="number" data-width min="0.4" max="6" step="0.2" value="${layer.width}" />
        <button type="button" data-del title="Apagar camada">×</button>
      </div>`,
    )
    .join("");
}

function renderPoints(): void {
  const host = $("points-table");
  if (!project.points.length) {
    host.innerHTML = `<p class="hint" style="padding:8px">Nenhum ponto. Importe CSV ou use a ferramenta PT.</p>`;
    return;
  }
  host.innerHTML = `<table><thead><tr><th>ID</th><th>X</th><th>Y</th><th>Z</th><th>Desc.</th></tr></thead><tbody>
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
    $("memorial").innerHTML = `<p class="hint">Clique em um lote ou polígono fechado para ver área, perímetro e azimutes.</p>`;
    return;
  }
  try {
    memorial = engine.memorial(ring);
    nanCount += [memorial.area, memorial.perimeter, ...memorial.sides.flatMap((s) => [s.length, s.azimuth])].filter(
      (n) => !Number.isFinite(n),
    ).length;
    $("memorial").innerHTML = `
      <div class="stats">
        Área <strong>${fmt(memorial.area, 2)} m²</strong> · <strong>${fmt(memorial.hectares, 4)} ha</strong><br />
        Perímetro <strong>${fmt(memorial.perimeter, 2)} m</strong>
      </div>
      <div class="table-wrap"><table><thead><tr><th>V</th><th>X</th><th>Y</th><th>Lado</th><th>Azimute</th></tr></thead><tbody>
      ${memorial.vertices
        .map((v, i) => {
          const side = memorial!.sides[i];
          return `<tr><td>${i + 1}</td><td>${fmt(v.x, 3)}</td><td>${fmt(v.y, 3)}</td><td>${fmt(side.length, 3)}</td><td>${azimuthDms(side.azimuth)}</td></tr>`;
        })
        .join("")}
      </tbody></table></div>
      <button type="button" id="btn-memorial-csv">Exportar memorial CSV</button>`;
    $("btn-memorial-csv").addEventListener("click", () => {
      if (!memorial) return;
      downloadText(memorialCsv(memorial.vertices, memorial.sides), "memorial.csv", "text/csv");
    });
  } catch (err) {
    memorial = null;
    $("memorial").innerHTML = `<p class="hint">${err instanceof Error ? err.message : "memorial indisponível"}</p>`;
  }
}

function renderStats(): void {
  const bits: string[] = [];
  if (tin) bits.push(`TIN: <strong>${tin.validTriangles}</strong> triângulos · cotas ${fmt(tin.minZ, 2)} a ${fmt(tin.maxZ, 2)} m`);
  if (contours.length) bits.push(`Curvas: <strong>${contours.length}</strong> isolinhas`);
  if (profile) bits.push(`Eixo: <strong>${fmt(profile.length, 2)} m</strong> · ${profile.samples.length} estacas`);
  if (earthwork) {
    bits.push(`Corte <strong>${fmt(earthwork.cut, 1)} m³</strong>`);
    bits.push(`Aterro <strong>${fmt(earthwork.fill, 1)} m³</strong>`);
    bits.push(`Saldo <strong>${fmt(earthwork.net, 1)} m³</strong>`);
  }
  $("civil-stats").innerHTML = bits.join("<br />") || "Gere a malha para começar o modelo do terreno.";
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
  $("profile-table").innerHTML = `<table><thead><tr><th>Estaca</th><th>Terreno</th><th>Greide</th><th>Corte+/Aterro−</th></tr></thead><tbody>${rows}</tbody></table>`;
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
  if (step === 6) {
    $("road-panel").hidden = true;
    $("site-panel").hidden = true;
  }
  renderLayers();
  renderPoints();
  renderStats();
  renderProfile();
  refreshMemorial();
  $("step-hint").textContent = hints[step] ?? "";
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
    toast(`Malha TIN gerada: ${tin.validTriangles} triângulos.`);
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : "não foi possível gerar a TIN");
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
    toast(`${contours.length} curvas de nível geradas.`);
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : "não foi possível gerar as curvas");
  }
}

function generateProfile(): void {
  const axis = axisEntity();
  if (!axis || axis.pts.length < 2) {
    toast("Selecione ou desenhe um eixo com a polilinha.");
    return;
  }
  project.alignmentId = axis.id;
  const stepM = Number((document.querySelector("#station-step") as HTMLInputElement).value) || 20;
  project.stationStep = stepM;
  try {
    if (!tin) tin = engine.triangulate(surveyXYZ());
    profile = engine.profile(surveyXYZ(), axis.pts, stepM);
    if (!project.grade.length) resetGrade();
    toast(`Perfil gerado com ${profile.samples.length} estacas.`);
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : "não foi possível gerar o perfil");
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
    toast("Selecione um polígono de platô ou carregue um exemplo.");
    return;
  }
  try {
    if (!tin) tin = engine.triangulate(surveyXYZ());
    if (useGrade) {
      const axis = axisEntity();
      if (!axis) throw new Error("não há eixo para o greide");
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
      if (!Number.isFinite(z)) throw new Error("informe a cota Z do platô");
      project.plateauZ = z;
      project.plateauId = poly!.id;
      earthwork = engine.earthwork({ points: surveyXYZ(), polygon: ring, z, cell: 4 });
    }
    if (earthwork.cut < 0 || earthwork.fill < 0 || Math.abs(earthwork.net - (earthwork.cut - earthwork.fill)) > 1e-4) {
      throw new Error("contrato de volume violado");
    }
    showHeat = true;
    toast(`Corte ${fmt(earthwork.cut, 1)} m³ · Aterro ${fmt(earthwork.fill, 1)} m³`);
    renderAll();
  } catch (err) {
    toast(err instanceof Error ? err.message : "falha no cálculo de volumes");
  }
}

function open3d(): void {
  try {
    if (!tin) tin = engine.triangulate(surveyXYZ());
    if (!contours.length) contours = engine.contours(surveyXYZ(), project.contourInterval);
    showTin = true;
    const ex = Number((document.querySelector("#exaggeration") as HTMLInputElement).value) || 6;
    terrain.setVisible(true);
    terrain.show(tin, contours, project.entities, ex, roadResult()?.corridor ?? null, siteGrade(), hydroOverlay());
    if (!view3dHost.querySelector("canvas")) {
      toast("A visão 3D precisa de WebGL neste navegador.");
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : "visão 3D indisponível");
  }
}

function loadSample(kind: "serra" | "mg" | "parque" | "industrial" | "bacias"): void {
  pushUndo();
  clearRoadResult();
  clearSiteResult();
  clearHydroResult();
  project = kind === "serra" ? loteamentoSerraVerde() : kind === "mg" ? trechoMg010() : kind === "parque" ? estradaDoParque() : kind === "bacias" ? baciasAninhadas() : loteamentoIndustrial();
  tin = null;
  contours = [];
  profile = null;
  earthwork = null;
  selectedId = project.plateauId ?? project.alignmentId;
  showHeat = false;
  $("welcome").hidden = true;
  try {
    tin = engine.triangulate(surveyXYZ());
    contours = engine.contours(surveyXYZ(), project.contourInterval);
    showTin = true;
    showContours = true;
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
    toast(err instanceof Error ? err.message : "exemplo carregado sem malha");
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
        toast(`${project.name} carregado.`);
      })
      .catch((err) => toast(err instanceof Error ? err.message : "não foi possível calcular o platô e a rede"));
    return;
  }
  if (kind === "bacias") {
    step = 10;
    computeHydro("simulate", true)
      .then(() => {
        viewport.resize();
        viewport.fit(project);
        renderAll();
        toast(`${project.name} carregado.`);
      })
      .catch((err) => toast(err instanceof Error ? err.message : "não foi possível calcular a hidrologia"));
    return;
  }
  if (kind === "parque") {
    step = 8;
    computeRoad(false)
      .then(() => {
        viewport.resize();
        viewport.fit(project);
        renderAll();
        toast(`${project.name} carregado.`);
      })
      .catch((err) => toast(err instanceof Error ? err.message : "não foi possível calcular o corredor"));
    return;
  }
  toast(`${project.name} carregado.`);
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
  void applyOffset(phase1Host()).catch((err) => toast(err instanceof Error ? err.message : "offset falhou"));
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
  toast("Comando não reconhecido. Use L, PL, POL, C, R, PT, M, O ou uma coordenada.");
}

function acceptPoint(world: XY): void {
  if (placeRoadPi(world)) return;
  if (tool === "point") {
    addPoint(world);
    return;
  }
  if (tool === "measure") {
    if (!measureStart) measureStart = world;
    else {
      measure = { a: measureStart, b: world };
      const m = engine.measure(measure.a, measure.b);
      toast(`Distância ${fmt(m.distance, 3)} m · Azimute ${azimuthDms(m.azimuth)}`);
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
  window.addEventListener("resize", () => {
    viewport.resize();
    terrain.resize();
    redraw();
    renderProfile();
  });

  canvas.addEventListener("pointerdown", async (ev) => {
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      /* o ponteiro pode já ter sido liberado */
    }
    const pan = tool === "pan" || ev.button === 1 || ev.button === 2 || spacePan;
    if (pan) {
      panning = true;
      lastPan = { x: ev.clientX, y: ev.clientY };
      return;
    }
    if (ev.button !== 0) return;
    const world = pointerWorld(ev);
    if (placeStructure(world)) return;
    if (placeRoadPi(world)) return;
    if (await handlePhase1Click(phase1Host(), pointerWorld(ev))) return;
    if (tool === "select") {
      const hit = viewport.hitEntity(world, project);
      selectedId = hit?.id ?? null;
      if (hit) {
        const vi = viewport.hitVertex(world, hit);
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
      const hit = viewport.hitEntity(world, project);
      if (hit) selectedId = hit.id;
      offsetSelected();
      return;
    }
    acceptPoint(world);
  });

  canvas.addEventListener("pointermove", (ev) => {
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

  canvas.addEventListener("pointerup", () => {
    panning = false;
    if (dragVertex) {
      dragVertex = null;
      tin = null;
      refreshMemorial();
      renderAll();
    }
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
    btn.addEventListener("click", () => loadSample(btn.dataset.sample as "serra" | "mg" | "parque" | "industrial" | "bacias"));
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
          computeRoad().catch((err) => toast(err instanceof Error ? err.message : "falha no projeto viário"));
        } else renderAll();
      } else if (step === 9) {
        const panel = document.getElementById("site-panel");
        if (panel) panel.hidden = false;
        if (project.site.pad || project.site.pipes.length) {
          computeSite().catch((err) => toast(err instanceof Error ? err.message : "falha no platô ou na rede"));
        } else renderAll();
      } else if (step === 10) {
        if (project.points.length >= 3 && !hydroResult()) {
          computeHydro("simulate").catch((err) => toast(err instanceof Error ? err.message : "falha na hidrologia"));
        } else renderAll();
      } else renderAll();
    });
  });

  $("btn-blank").addEventListener("click", () => {
    $("welcome").hidden = true;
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
      toast("Essa camada de base não pode ser apagada.");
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
      if (name.endsWith(".las") || name.endsWith(".laz") || name.endsWith(".copc.laz") || name.endsWith(".asc")) {
        const used = await importHydroFile(file);
        if (used) {
          await computeHydro("simulate", true);
          toast(`${file.name} importado.`);
          (ev.target as HTMLInputElement).value = "";
          return;
        }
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
      toast(`${file.name} importado.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "falha na importação");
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
    downloadText(pointsToCsv(project.points), "pontos-xyz.csv", "text/csv");
  });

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
  setSheetNotes(() => [...roadNotesLines(), ...siteNotesLines()]);
  const sources: Record<string, string> = { geometry: geometrySrc, tin: tinSrc, earthwork: earthworkSrc, edit: editSrc, corridor: corridorSrc, grading: gradingSrc };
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
    nanCount === 0 ? "0 NaN detectados" : `${nanCount} NaN detectados`,
    tin ? (valid ? "100% triângulos válidos" : "triângulos pendentes") : "TIN ainda não gerada",
    earthwork
      ? conserved
        ? "Conservação de volume corte/aterro verificada"
        : "Conservação de volume pendente"
      : "Volume ainda não calculado",
    engine.kind === "rust-wasm" ? "Motor Rust/WASM ativo" : "Motor TypeScript de reserva",
    roadResult()?.corridor ? "Corredor com offset fechado e raio mínimo conferido" : "Corredor ainda não calculado",
    siteGrade() ? "Platô com taludes positivos e daylight fechado" : "Platô ainda não calculado",
    siteNetwork() ? (siteNetwork()?.checksOk ? "Rede com recobrimento, Manning e tensão trativa conferidos" : "Rede calculada com verificação pendente") : "Rede ainda não calculada",
    project.sheet.scale > 0 ? "Escala ABNT da viewport válida" : "Escala ABNT pendente",
    project.entities.some((e) => e.kind === "hatch") ? "Hachura em polígono fechado verificada" : "Hachura ainda não aplicada",
  ];
  $("rattle-badges").innerHTML = items
    .map((text) => `<span class="${text.includes("pendente") || text.includes("reserva") || text.startsWith("TIN ainda") || text.startsWith("Volume") ? "warn" : ""}">${text}</span>`)
    .join("");
}

function fillCrs(): void {
  const options = CRS_OPTIONS.map((c) => `<option value="${c.id}">${c.label} (${c.id})</option>`).join("");
  (document.querySelector("#crs") as HTMLSelectElement).innerHTML = options;
  (document.querySelector("#export-crs") as HTMLSelectElement).innerHTML = options;
}

async function boot(): Promise<void> {
  fillCrs();
  engine = await loadEngine();
  const badge = $("engine-badge");
  if (engine.kind === "rust-wasm") {
    badge.textContent = "Motor Rust/WASM ativo";
    badge.classList.remove("fallback");
  } else {
    badge.textContent = "Motor TypeScript (reserva)";
    badge.classList.add("fallback");
  }
  bind();
  viewport.resize();
  renderAll();
}

boot();
