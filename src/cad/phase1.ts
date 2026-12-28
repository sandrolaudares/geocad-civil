import { cadEdit, entitySegments } from "./ops";
import { BLOCK_LABELS, BUILTIN_BLOCKS, explodeInsert } from "./blocks";
import { parseDwg, exportDwg, exportDxfModern } from "../io/dwg";
import { exportSheetPdf, drawSheetPreview, fitSheetScale } from "../plot/sheet";
import type { ContourLine, DimKind, Entity, HatchPattern, Project, TinResult, ToolId, XY } from "../types";
import { entityById, normalizeProject, uid } from "../types";
import type { Viewport } from "./viewport";

export interface Phase1Host {
  project: () => Project;
  setProject: (project: Project) => void;
  selectedId: () => string | null;
  setSelectedId: (id: string | null) => void;
  currentLayer: () => string;
  pushUndo: () => void;
  renderAll: () => void;
  toast: (message: string) => void;
  tool: () => ToolId;
  setTool: (tool: ToolId) => void;
  viewport: Viewport;
  tin: () => TinResult | null;
  contours: () => ContourLine[];
  downloadText: (text: string, name: string, mime: string) => void;
  downloadBlob: (blob: Blob, name: string) => void;
}

let pending: XY[] = [];
let filletFirst: Entity | null = null;

function num(id: string, fallback: number): number {
  const el = document.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`);
  const value = Number(String(el?.value ?? "").replace(",", "."));
  return Number.isFinite(value) ? value : fallback;
}

function text(id: string): string {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)?.value ?? "";
}

function selected(host: Phase1Host): Entity | undefined {
  return entityById(host.project(), host.selectedId());
}

function cuttingSegments(project: Project, exceptId?: string): { a: XY; b: XY }[] {
  const segs: { a: XY; b: XY }[] = [];
  for (const e of project.entities) {
    if (e.id === exceptId) continue;
    if (e.kind === "line" && e.pts.length >= 2) segs.push({ a: e.pts[0], b: e.pts[1] });
    else if (e.kind === "polyline" || e.kind === "polygon" || e.kind === "arc") {
      segs.push(...entitySegments(e.pts, e.kind === "polygon"));
    }
  }
  return segs;
}

function replaceEntity(host: Phase1Host, id: string, next: Entity[]): void {
  const project = host.project();
  project.entities = project.entities.flatMap((e) => (e.id === id ? next : [e]));
}

export async function applyOffset(host: Phase1Host): Promise<void> {
  const entity = selected(host);
  if (!entity) {
    host.toast("Selecione a geometria para o offset.");
    return;
  }
  const dist = num("offset-dist", 2);
  host.pushUndo();
  if (entity.kind === "circle" && entity.radius) {
    const result = await cadEdit<{ radius: number }>({ op: "offset", kind: "circle", radius: entity.radius, dist });
    host.project().entities.push({
      ...entity,
      id: uid("ent"),
      radius: result.radius,
      pts: entity.pts.map((p) => ({ ...p })),
    });
  } else {
    const result = await cadEdit<{ pts: XY[] }>({
      op: "offset",
      kind: entity.kind === "polygon" ? "polygon" : "polyline",
      pts: entity.pts,
      dist,
    });
    host.project().entities.push({
      id: uid("ent"),
      kind: entity.kind === "polygon" ? "polygon" : "polyline",
      layer: entity.layer,
      pts: result.pts,
    });
  }
  host.renderAll();
  host.toast("Offset criado.");
}

async function trimAt(host: Phase1Host, world: XY): Promise<void> {
  const hit = host.viewport.hitEntity(world, host.project());
  if (!hit || (hit.kind !== "line" && hit.kind !== "polyline")) {
    host.toast("Clique no trecho da linha que deve ser cortado.");
    return;
  }
  const target = hit.kind === "line" ? { a: hit.pts[0], b: hit.pts[1] } : nearestSegment(hit.pts, world, false);
  const result = await cadEdit<{ segments: { a: XY; b: XY }[] }>({
    op: "trim",
    target,
    cutters: cuttingSegments(host.project(), hit.id),
    pick: world,
  });
  host.pushUndo();
  replaceEntity(
    host,
    hit.id,
    result.segments.map((seg) => ({ id: uid("ent"), kind: "line", layer: hit.layer, pts: [seg.a, seg.b] })),
  );
  host.setSelectedId(null);
  host.renderAll();
  host.toast("Trecho cortado.");
}

async function extendAt(host: Phase1Host, world: XY): Promise<void> {
  const hit = host.viewport.hitEntity(world, host.project(), 14);
  if (!hit || hit.pts.length < 2) {
    host.toast("Clique perto da ponta que deve ser estendida.");
    return;
  }
  const target = hit.kind === "line" ? { a: hit.pts[0], b: hit.pts[hit.pts.length - 1] } : nearestSegment(hit.pts, world, hit.kind === "polygon");
  const result = await cadEdit<{ a: XY; b: XY }>({
    op: "extend",
    target,
    bounds: cuttingSegments(host.project(), hit.id),
    pick: world,
  });
  host.pushUndo();
  if (hit.kind === "line") hit.pts = [result.a, result.b];
  else {
    const d0 = Math.hypot(hit.pts[0].x - world.x, hit.pts[0].y - world.y);
    const d1 = Math.hypot(hit.pts[hit.pts.length - 1].x - world.x, hit.pts[hit.pts.length - 1].y - world.y);
    if (d0 < d1) hit.pts[0] = result.a.x === hit.pts[1]?.x && result.a.y === hit.pts[1]?.y ? result.b : result.a;
    else hit.pts[hit.pts.length - 1] = result.b;
  }
  host.renderAll();
  host.toast("Segmento estendido.");
}

function nearestSegment(pts: XY[], world: XY, closed: boolean): { a: XY; b: XY } {
  const segs = entitySegments(pts, closed);
  let best = segs[0];
  let bestD = Infinity;
  for (const seg of segs) {
    const d = distToSeg(world, seg.a, seg.b);
    if (d < bestD) {
      bestD = d;
      best = seg;
    }
  }
  return best;
}

function distToSeg(p: XY, a: XY, b: XY): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy || 1;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

async function filletOrChamfer(host: Phase1Host, world: XY, mode: "fillet" | "chamfer"): Promise<void> {
  const hit = host.viewport.hitEntity(world, host.project());
  if (!hit || hit.kind !== "line") {
    host.toast("Selecione duas linhas.");
    return;
  }
  if (!filletFirst) {
    filletFirst = hit;
    host.setSelectedId(hit.id);
    host.toast(mode === "fillet" ? "Selecione a segunda linha da concordância." : "Selecione a segunda linha do chanfro.");
    host.renderAll();
    return;
  }
  const first = filletFirst;
  filletFirst = null;
  host.pushUndo();
  if (mode === "fillet") {
    const radius = num("fillet-radius", 0);
    const result = await cadEdit<{
      kind: string;
      line1: { a: XY; b: XY };
      line2: { a: XY; b: XY };
      arc?: XY[];
    }>({
      op: "fillet",
      s1: { a: first.pts[0], b: first.pts[1] },
      s2: { a: hit.pts[0], b: hit.pts[1] },
      radius,
    });
    first.pts = [result.line1.a, result.line1.b];
    hit.pts = [result.line2.a, result.line2.b];
    if (result.arc?.length) {
      host.project().entities.push({ id: uid("ent"), kind: "arc", layer: first.layer, pts: result.arc, radius });
    }
    host.toast(radius === 0 ? "Canto vivo criado." : "Concordância criada.");
  } else {
    const d1 = num("chamfer-d1", 1);
    const d2 = num("chamfer-d2", d1);
    const result = await cadEdit<{
      line1: { a: XY; b: XY };
      line2: { a: XY; b: XY };
      chamfer: { a: XY; b: XY };
    }>({
      op: "chamfer",
      s1: { a: first.pts[0], b: first.pts[1] },
      s2: { a: hit.pts[0], b: hit.pts[1] },
      d1,
      d2,
    });
    first.pts = [result.line1.a, result.line1.b];
    hit.pts = [result.line2.a, result.line2.b];
    host.project().entities.push({
      id: uid("ent"),
      kind: "line",
      layer: first.layer,
      pts: [result.chamfer.a, result.chamfer.b],
    });
    host.toast("Chanfro criado.");
  }
  host.renderAll();
}

async function transformSelected(host: Phase1Host, kind: "move" | "copy" | "rotate" | "scale" | "mirror", a: XY, b?: XY): Promise<void> {
  const entity = selected(host);
  if (!entity) {
    host.toast("Selecione um objeto.");
    return;
  }
  const body: Record<string, unknown> = {
    op: "transform",
    kind,
    pts: entity.pts,
    origin: a,
    dx: b ? b.x - a.x : 0,
    dy: b ? b.y - a.y : 0,
    angle: num("xform-angle", 90),
    factor: num("xform-scale", 2),
    axisA: a,
    axisB: b ?? { x: a.x + 1, y: a.y },
  };
  const result = await cadEdit<{ pts: XY[] }>(body);
  host.pushUndo();
  if (kind === "copy") {
    host.project().entities.push({ ...entity, id: uid("ent"), pts: result.pts, radius: entity.radius });
  } else {
    entity.pts = result.pts;
    if (entity.radius && kind === "scale") entity.radius *= num("xform-scale", 2);
  }
  host.renderAll();
}

async function hatchSelected(host: Phase1Host): Promise<void> {
  const entity = selected(host);
  if (!entity || (entity.kind !== "polygon" && entity.kind !== "hatch")) {
    host.toast("Selecione um polígono fechado para hachurar.");
    return;
  }
  const pattern = (document.querySelector<HTMLSelectElement>("#hatch-pattern")?.value ?? "ANSI31") as HatchPattern;
  const scale = num("hatch-scale", 2);
  const angle = num("hatch-angle", 45);
  const transparency = Math.min(0.9, Math.max(0, num("hatch-alpha", 0.15)));
  const result = await cadEdit<{
    segments: { a: XY; b: XY }[];
    dots: XY[];
    solid: boolean;
  }>({ op: "hatch", ring: entity.pts, pattern, scale, angle });
  host.pushUndo();
  host.project().entities.push({
    id: uid("ent"),
    kind: "hatch",
    layer: "HACHURA",
    pts: entity.pts.map((p) => ({ ...p })),
    hatch: { pattern, scale, angle, transparency, segments: result.segments, dots: result.dots, solid: result.solid },
  });
  host.renderAll();
  host.toast("Hachura aplicada.");
}

function ensureBuiltins(project: Project): void {
  for (const block of BUILTIN_BLOCKS) {
    if (!project.blocks.some((b) => b.name === block.name)) project.blocks.push(structuredClone(block));
  }
}

function createBlock(host: Phase1Host): void {
  const entity = selected(host);
  const name = text("block-name").trim().toUpperCase();
  if (!entity || !name) {
    host.toast("Selecione um objeto e informe o nome do bloco.");
    return;
  }
  host.pushUndo();
  const base = entity.pts[0] ?? { x: 0, y: 0 };
  host.project().blocks = host.project().blocks.filter((b) => b.name !== name);
  host.project().blocks.push({
    name,
    base,
    attributes: [],
    entities: [{ ...entity, id: uid("blk"), pts: entity.pts.map((p) => ({ x: p.x - base.x, y: p.y - base.y })) }],
  });
  host.renderAll();
  host.toast(`Bloco ${name} criado.`);
}

function insertBlock(host: Phase1Host, world: XY): void {
  const name = document.querySelector<HTMLSelectElement>("#block-insert")?.value;
  const project = host.project();
  ensureBuiltins(project);
  const block = project.blocks.find((b) => b.name === name);
  if (!block) {
    host.toast("Escolha um bloco.");
    return;
  }
  host.pushUndo();
  const attr = text("block-attr").trim();
  project.entities.push({
    id: uid("ent"),
    kind: "insert",
    layer: "BLOCOS",
    pts: [world],
    blockName: block.name,
    scale: num("block-scale", 1),
    rotation: num("block-rot", 0),
    attributes: attr ? { NOME: attr, COTA: attr } : undefined,
    name: attr || BLOCK_LABELS[block.name] || block.name,
  });
  host.renderAll();
}

function explodeSelected(host: Phase1Host): void {
  const entity = selected(host);
  if (!entity || entity.kind !== "insert" || !entity.blockName) {
    host.toast("Selecione um bloco inserido.");
    return;
  }
  const block = host.project().blocks.find((b) => b.name === entity.blockName);
  if (!block) return;
  host.pushUndo();
  replaceEntity(host, entity.id, explodeInsert(block, entity));
  host.setSelectedId(null);
  host.renderAll();
  host.toast("Bloco explodido.");
}

async function addDimension(host: Phase1Host, world: XY): Promise<void> {
  const kind = (document.querySelector<HTMLSelectElement>("#dim-kind")?.value ?? "aligned") as DimKind;
  if (kind === "radius" || kind === "diameter") {
    const hit = host.viewport.hitEntity(world, host.project());
    if (!hit || hit.kind !== "circle" || !hit.pts[0] || !hit.radius) {
      host.toast("Clique em um círculo.");
      return;
    }
    const measure = kind === "radius" ? hit.radius : hit.radius * 2;
    const precision = host.project().dimStyle.precision;
    host.pushUndo();
    host.project().entities.push({
      id: uid("ent"),
      kind: "dimension",
      layer: "COTAS",
      pts: [hit.pts[0], { x: hit.pts[0].x + hit.radius, y: hit.pts[0].y }],
      dim: {
        kind,
        measure,
        text: `${kind === "radius" ? "R" : "Ø"} ${measure.toFixed(precision)} m`,
      },
    });
    host.renderAll();
    return;
  }
  pending.push(world);
  const need = kind === "angular" || kind === "leader" ? 3 : 2;
  if (pending.length < need) {
    host.toast(`Cota: ponto ${pending.length + 1} de ${need}.`);
    return;
  }
  const pts = pending.splice(0, pending.length);
  const precision = host.project().dimStyle.precision;
  let measure = 0;
  let label = "";
  if (kind === "angular") {
    const a1 = Math.atan2(pts[0].y - pts[1].y, pts[0].x - pts[1].x);
    const a2 = Math.atan2(pts[2].y - pts[1].y, pts[2].x - pts[1].x);
    measure = Math.abs(((a2 - a1) * 180) / Math.PI);
    if (measure > 180) measure = 360 - measure;
    label = `${measure.toFixed(precision)}°`;
  } else if (kind === "leader") {
    label = text("leader-text") || "Nota";
  } else if (kind === "linear") {
    const horizontal = Math.abs(pts[1].x - pts[0].x) >= Math.abs(pts[1].y - pts[0].y);
    measure = horizontal ? Math.abs(pts[1].x - pts[0].x) : Math.abs(pts[1].y - pts[0].y);
    label = `${measure.toFixed(precision)} m`;
  } else {
    measure = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    label = `${measure.toFixed(precision)} m`;
  }
  host.pushUndo();
  host.project().entities.push({
    id: uid("ent"),
    kind: "dimension",
    layer: "COTAS",
    pts,
    dim: { kind, measure, text: label },
    text: label,
  });
  host.renderAll();
  host.toast(`Cota ${label}`);
}

export async function handlePhase1Click(host: Phase1Host, world: XY): Promise<boolean> {
  const tool = host.tool();
  try {
    if (tool === "trim") {
      await trimAt(host, world);
      return true;
    }
    if (tool === "extend") {
      await extendAt(host, world);
      return true;
    }
    if (tool === "fillet" || tool === "chamfer") {
      await filletOrChamfer(host, world, tool);
      return true;
    }
    if (tool === "hatch") {
      const hit = host.viewport.hitEntity(world, host.project());
      if (hit) host.setSelectedId(hit.id);
      await hatchSelected(host);
      return true;
    }
    if (tool === "insert") {
      insertBlock(host, world);
      return true;
    }
    if (tool === "dim") {
      await addDimension(host, world);
      return true;
    }
    if (tool === "move" || tool === "copy" || tool === "rotate" || tool === "scale" || tool === "mirror") {
      pending.push(world);
      if (tool === "rotate" || tool === "scale") {
        await transformSelected(host, tool, world);
        pending = [];
        return true;
      }
      if (pending.length < 2) {
        host.toast(tool === "mirror" ? "Clique o segundo ponto do eixo." : "Clique o ponto de destino.");
        return true;
      }
      const [a, b] = pending;
      pending = [];
      await transformSelected(host, tool, a, b);
      return true;
    }
  } catch (err) {
    host.toast(err instanceof Error ? err.message : "falha na edição");
    return true;
  }
  return false;
}

export function syncPhase1Panel(host: Phase1Host): void {
  const project = normalizeProject(host.project());
  host.setProject(project);
  ensureBuiltins(project);
  const select = document.querySelector<HTMLSelectElement>("#block-insert");
  if (select) {
    select.innerHTML = project.blocks
      .map((b) => `<option value="${b.name}">${BLOCK_LABELS[b.name] ?? b.name}</option>`)
      .join("");
  }
  const xrefHost = document.querySelector("#xref-list");
  if (xrefHost) {
    xrefHost.innerHTML = project.xrefs
      .map(
        (x) => `<div class="xref" data-xref="${x.id}">
          <strong>${x.name}</strong>
          <label><input type="checkbox" data-xvis ${x.visible ? "checked" : ""} /> visível</label>
          <label><input type="checkbox" data-xlock ${x.locked ? "checked" : ""} /> travar</label>
          <label>opacidade <input type="range" data-xop min="0.1" max="1" step="0.05" value="${x.opacity}" /></label>
          <label>dX <input data-xdx type="number" step="0.01" value="${x.dx}" /></label>
          <label>dY <input data-xdy type="number" step="0.01" value="${x.dy}" /></label>
          <button type="button" data-xreload>Recarregar</button>
          <button type="button" data-xdetach>Desanexar</button>
        </div>`,
      )
      .join("") || `<p class="hint">Nenhuma referência externa.</p>`;
  }
  const sheet = project.sheet;
  const set = (id: string, value: string) => {
    const el = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`);
    if (el && document.activeElement !== el) el.value = value;
  };
  set("sheet-size", sheet.size);
  set("sheet-scale", String(sheet.scale));
  const preset = document.querySelector<HTMLSelectElement>("#sheet-scale-preset");
  if (preset && document.activeElement !== preset) {
    preset.value = ["100", "200", "250", "500", "1000", "2000"].includes(String(sheet.scale)) ? String(sheet.scale) : "custom";
  }
  set("sheet-project", sheet.projectName || project.name);
  set("sheet-name", sheet.sheetName);
  set("sheet-date", sheet.date);
  set("sheet-resp", sheet.responsible);
  set("sheet-notes", sheet.notes);
  const land = document.querySelector<HTMLInputElement>("#sheet-land");
  if (land) land.checked = sheet.landscape;
}

function readSheet(host: Phase1Host): void {
  const sheet = host.project().sheet;
  sheet.size = (document.querySelector<HTMLSelectElement>("#sheet-size")?.value ?? "A3") as Project["sheet"]["size"];
  sheet.landscape = Boolean(document.querySelector<HTMLInputElement>("#sheet-land")?.checked);
  sheet.scale = num("sheet-scale", 500);
  sheet.projectName = text("sheet-project");
  sheet.sheetName = text("sheet-name");
  sheet.date = text("sheet-date");
  sheet.responsible = text("sheet-resp");
  sheet.notes = text("sheet-notes");
  sheet.institution = "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas";
}

function openSheet(host: Phase1Host): void {
  readSheet(host);
  const modal = document.querySelector<HTMLElement>("#sheet-modal");
  const canvas = document.querySelector<HTMLCanvasElement>("#sheet-canvas");
  if (!modal || !canvas) return;
  modal.hidden = false;
  const preset = document.querySelector<HTMLSelectElement>("#sheet-scale-preset");
  if (preset) {
    const scale = String(host.project().sheet.scale);
    preset.value = ["100", "200", "250", "500", "1000", "2000"].includes(scale) ? scale : "custom";
  }
  const paint = () => drawSheetPreview(canvas, host.project(), host.tin(), host.contours());
  paint();
  requestAnimationFrame(paint);
}

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function readXrefFile(file: File): Promise<{
  entities: Entity[];
  points: Project["points"];
  sourceKind: "dxf" | "geojson" | "dwg";
  sourceData: string;
}> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".dwg")) {
    const buffer = await file.arrayBuffer();
    const parsed = parseDwg(buffer);
    return { ...parsed, sourceKind: "dwg", sourceData: bytesToBase64(buffer) };
  }
  const text = await file.text();
  if (name.endsWith(".dxf")) {
    const { parseDxf } = await import("../io/exchange");
    const parsed = parseDxf(text);
    return { entities: parsed.entities, points: parsed.points, sourceKind: "dxf", sourceData: text };
  }
  const { parseGeoJson } = await import("../io/exchange");
  const parsed = parseGeoJson(text);
  return { entities: parsed.entities, points: parsed.points, sourceKind: "geojson", sourceData: text };
}

async function reloadXref(host: Phase1Host, xref: Project["xrefs"][number]): Promise<void> {
  if (!xref.sourceData || !xref.sourceKind) throw new Error("esta XREF não guarda o arquivo original");
  host.pushUndo();
  if (xref.sourceKind === "dwg") {
    const parsed = parseDwg(base64ToBytes(xref.sourceData));
    xref.entities = parsed.entities;
    xref.points = parsed.points;
  } else if (xref.sourceKind === "dxf") {
    const { parseDxf } = await import("../io/exchange");
    const parsed = parseDxf(xref.sourceData);
    xref.entities = parsed.entities;
    xref.points = parsed.points;
  } else {
    const { parseGeoJson } = await import("../io/exchange");
    const parsed = parseGeoJson(xref.sourceData);
    xref.entities = parsed.entities;
    xref.points = parsed.points;
  }
  host.renderAll();
  host.toast(`XREF ${xref.name} recarregada.`);
}

export function bindPhase1(host: Phase1Host): void {
  const on = (id: string, ev: string, fn: (ev: Event) => void) => {
    document.querySelector(`#${id}`)?.addEventListener(ev, fn);
  };
  on("btn-hatch", "click", () => void hatchSelected(host).catch((err) => host.toast(String(err.message ?? err))));
  on("btn-block-create", "click", () => createBlock(host));
  on("btn-block-explode", "click", () => explodeSelected(host));
  on("btn-sheet", "click", () => openSheet(host));
  on("btn-sheet-close", "click", () => {
    const modal = document.querySelector<HTMLElement>("#sheet-modal");
    if (modal) modal.hidden = true;
  });
  on("btn-sheet-fit", "click", () => {
    host.project().sheet.panX = 0;
    host.project().sheet.panY = 0;
    const scale = fitSheetScale(host.project());
    host.project().sheet.scale = scale;
    const input = document.querySelector<HTMLInputElement>("#sheet-scale");
    if (input) input.value = String(scale);
    openSheet(host);
  });
  on("sheet-scale-preset", "change", () => {
    const preset = document.querySelector<HTMLSelectElement>("#sheet-scale-preset")?.value ?? "500";
    if (preset !== "custom") {
      const input = document.querySelector<HTMLInputElement>("#sheet-scale");
      if (input) input.value = preset;
    }
    openSheet(host);
  });
  on("btn-pdf-export", "click", () => {
    document.querySelector<HTMLButtonElement>("#btn-sheet-pdf")?.click();
  });
  on("btn-sheet-pdf", "click", () => {
    try {
      readSheet(host);
      const pdf = exportSheetPdf(host.project(), host.tin(), host.contours());
      host.downloadBlob(new Blob([pdf], { type: "application/pdf" }), "geocad-prancha.pdf");
      host.toast("PDF vetorial da prancha exportado.");
    } catch (err) {
      host.toast(err instanceof Error ? err.message : "falha no PDF");
    }
  });
  on("btn-dxf-r2010", "click", () => {
    try {
      host.downloadText(exportDxfModern(host.project()), "geocad-civil-r2010.dxf", "application/dxf");
    } catch (err) {
      host.toast(err instanceof Error ? err.message : "falha no DXF");
    }
  });
  on("btn-dwg", "click", () => {
    try {
      const bytes = exportDwg(host.project());
      host.downloadBlob(new Blob([bytes], { type: "application/acad" }), "geocad-civil.dwg");
      host.toast("DWG exportado.");
    } catch (err) {
      host.toast(err instanceof Error ? err.message : "falha ao gravar DWG");
    }
  });
  document.querySelector("#xref-file")?.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const name = file.name.toLowerCase();
      const attached = await readXrefFile(file);
      host.pushUndo();
      host.project().xrefs.push({
        id: uid("xref"),
        name: file.name,
        visible: true,
        locked: true,
        opacity: 0.55,
        dx: 0,
        dy: 0,
        entities: attached.entities,
        points: attached.points,
        sourceKind: attached.sourceKind,
        sourceData: attached.sourceData,
      });
      host.renderAll();
      host.toast(`XREF ${file.name} anexada.`);
    } catch (err) {
      host.toast(err instanceof Error ? err.message : "falha ao anexar XREF");
    }
    (ev.target as HTMLInputElement).value = "";
  });
  document.querySelector("#xref-list")?.addEventListener("input", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>("[data-xref]");
    if (!row) return;
    const xref = host.project().xrefs.find((x) => x.id === row.dataset.xref);
    if (!xref) return;
    xref.visible = Boolean(row.querySelector<HTMLInputElement>("[data-xvis]")?.checked);
    xref.locked = Boolean(row.querySelector<HTMLInputElement>("[data-xlock]")?.checked);
    xref.opacity = Number(row.querySelector<HTMLInputElement>("[data-xop]")?.value ?? 0.55);
    xref.dx = Number(row.querySelector<HTMLInputElement>("[data-xdx]")?.value ?? 0);
    xref.dy = Number(row.querySelector<HTMLInputElement>("[data-xdy]")?.value ?? 0);
    host.renderAll();
  });
  document.querySelector("#xref-list")?.addEventListener("click", (ev) => {
    const detach = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-xdetach]");
    const reload = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-xreload]");
    const row = (detach ?? reload)?.closest<HTMLElement>("[data-xref]");
    if (!row) return;
    const xref = host.project().xrefs.find((x) => x.id === row.dataset.xref);
    if (!xref) return;
    if (reload) {
      void reloadXref(host, xref).catch((err) => host.toast(err instanceof Error ? err.message : "falha ao recarregar XREF"));
      return;
    }
    host.pushUndo();
    host.project().xrefs = host.project().xrefs.filter((x) => x.id !== row.dataset.xref);
    host.renderAll();
  });
  for (const id of ["sheet-size", "sheet-scale", "sheet-land", "sheet-project", "sheet-name", "sheet-date", "sheet-resp", "sheet-notes"]) {
    document.querySelector(`#${id}`)?.addEventListener("change", () => openSheet(host));
  }
  const styleIds = ["dim-precision", "dim-arrow", "dim-height"];
  for (const id of styleIds) {
    document.querySelector(`#${id}`)?.addEventListener("change", () => {
      const style = host.project().dimStyle;
      style.precision = num("dim-precision", 2);
      style.arrow = (document.querySelector<HTMLSelectElement>("#dim-arrow")?.value as "seta" | "tick") ?? "tick";
      style.textHeight = num("dim-height", 2.5);
    });
  }
}

export function phase1Command(host: Phase1Host, raw: string): boolean {
  const upper = raw.trim().toUpperCase();
  const tools: Record<string, ToolId> = {
    TR: "trim",
    TRIM: "trim",
    EX: "extend",
    EXTEND: "extend",
    F: "fillet",
    FILLET: "fillet",
    CHA: "chamfer",
    CHAMFER: "chamfer",
    MI: "mirror",
    MIRROR: "mirror",
    RO: "rotate",
    ROTATE: "rotate",
    SC: "scale",
    SCALE: "scale",
    MOVE: "move",
    MV: "move",
    CO: "copy",
    COPY: "copy",
    H: "hatch",
    HATCH: "hatch",
    DIM: "dim",
    INSERT: "insert",
    I: "insert",
  };
  if (upper === "O" || upper === "OFFSET") {
    void applyOffset(host).catch((err) => host.toast(err instanceof Error ? err.message : "offset falhou"));
    return true;
  }
  if (upper === "X" || upper === "EXPLODE") {
    explodeSelected(host);
    return true;
  }
  if (upper === "PRANCHA" || upper === "PLOT") {
    openSheet(host);
    return true;
  }
  if (tools[upper]) {
    host.setTool(tools[upper]);
    host.toast(`Ferramenta ${upper}.`);
    return true;
  }
  return false;
}

export async function importDwgFile(buffer: ArrayBuffer): Promise<{ points: Project["points"]; entities: Entity[] }> {
  return parseDwg(buffer);
}

declare global {
  interface Window {
    geocadPhase1?: {
      trimDemo: () => Promise<string>;
      extendDemo: () => Promise<string>;
      offsetDemo: () => Promise<string>;
      filletDemo: () => Promise<string>;
      hatchDemo: () => Promise<string>;
      blockDemo: () => Promise<string>;
      dimDemo: () => Promise<string>;
      sheetPdf: () => string;
      counts: () => Record<string, number>;
      chamferDemo: () => Promise<string>;
      showcase: () => Promise<string>;
      dwgRoundtrip: () => string;
      fitView: () => void;
      openFittedSheet: () => string;
    };
  }
}

export function exposePhase1(host: Phase1Host): void {
  const addLine = (a: XY, b: XY) => {
    const ent: Entity = { id: uid("ent"), kind: "line", layer: "0", pts: [a, b] };
    host.project().entities.push(ent);
    return ent;
  };
  window.geocadPhase1 = {
    async trimDemo() {
      host.pushUndo();
      const target = addLine({ x: 0, y: 0 }, { x: 20, y: 0 });
      addLine({ x: 8, y: -4 }, { x: 8, y: 4 });
      host.setSelectedId(target.id);
      await trimAt(host, { x: 14, y: 0 });
      return `linhas ${host.project().entities.filter((e) => e.kind === "line").length}`;
    },
    async extendDemo() {
      host.pushUndo();
      const target = addLine({ x: 30, y: 0 }, { x: 36, y: 0 });
      addLine({ x: 42, y: -3 }, { x: 42, y: 3 });
      await extendAt(host, { x: 36, y: 0 });
      return `ponta ${target.pts[1].x.toFixed(2)}`;
    },
    async offsetDemo() {
      host.pushUndo();
      const poly: Entity = {
        id: uid("ent"),
        kind: "polygon",
        layer: "LOTES",
        pts: [
          { x: 50, y: 0 },
          { x: 62, y: 0 },
          { x: 62, y: 8 },
          { x: 50, y: 8 },
        ],
      };
      host.project().entities.push(poly);
      host.setSelectedId(poly.id);
      await applyOffset(host);
      return `entidades ${host.project().entities.length}`;
    },
    async filletDemo() {
      host.pushUndo();
      const a = addLine({ x: 70, y: 0 }, { x: 82, y: 0 });
      const b = addLine({ x: 82, y: 0 }, { x: 82, y: 10 });
      filletFirst = a;
      await filletOrChamfer(host, b.pts[0], "fillet");
      return `arcos ${host.project().entities.filter((e) => e.kind === "arc").length}`;
    },
    async hatchDemo() {
      const poly = [...host.project().entities].reverse().find((e) => e.kind === "polygon");
      if (!poly) throw new Error("sem polígono");
      host.setSelectedId(poly.id);
      await hatchSelected(host);
      return `hachuras ${host.project().entities.filter((e) => e.kind === "hatch").length}`;
    },
    async blockDemo() {
      ensureBuiltins(host.project());
      const select = document.querySelector<HTMLSelectElement>("#block-insert");
      if (select) select.value = "MARCO";
      insertBlock(host, { x: 10, y: 12 });
      return `blocos ${host.project().entities.filter((e) => e.kind === "insert").length}`;
    },
    async dimDemo() {
      pending = [];
      const select = document.querySelector<HTMLSelectElement>("#dim-kind");
      if (select) select.value = "aligned";
      await addDimension(host, { x: 0, y: 0 });
      await addDimension(host, { x: 12, y: 0 });
      return `cotas ${host.project().entities.filter((e) => e.kind === "dimension").length}`;
    },
    sheetPdf() {
      const pdf = exportSheetPdf(host.project(), host.tin(), host.contours());
      const textPdf = new TextDecoder().decode(pdf);
      return `${textPdf.startsWith("%PDF") ? "pdf" : "no"} ${textPdf.includes(" m ") || textPdf.includes(" l ") ? "vetor" : "sem-vetor"} ${pdf.length}`;
    },
    counts() {
      const ents = host.project().entities;
      return {
        hatch: ents.filter((e) => e.kind === "hatch").length,
        insert: ents.filter((e) => e.kind === "insert").length,
        dimension: ents.filter((e) => e.kind === "dimension").length,
        arc: ents.filter((e) => e.kind === "arc").length,
        xref: host.project().xrefs.length,
      };
    },
    async chamferDemo() {
      host.pushUndo();
      const a = addLine({ x: 90, y: 0 }, { x: 104, y: 0 });
      const b = addLine({ x: 104, y: 0 }, { x: 104, y: 12 });
      filletFirst = a;
      await filletOrChamfer(host, b.pts[0], "chamfer");
      return `chanfros ${host.project().entities.filter((e) => e.kind === "line").length}`;
    },
    async showcase() {
      const project = host.project();
      ensureBuiltins(project);
      const lot = project.entities.find((e) => e.name === "Lote 01" && e.kind === "polygon");
      if (!lot) throw new Error("lote de exemplo ausente");
      host.setSelectedId(lot.id);
      const pattern = document.querySelector<HTMLSelectElement>("#hatch-pattern");
      if (pattern) pattern.value = "ANSI31";
      const hatchScale = document.querySelector<HTMLInputElement>("#hatch-scale");
      if (hatchScale) hatchScale.value = "3";
      await hatchSelected(host);
      pending = [];
      const dimKind = document.querySelector<HTMLSelectElement>("#dim-kind");
      if (dimKind) dimKind.value = "aligned";
      await addDimension(host, lot.pts[0]);
      await addDimension(host, lot.pts[1]);
      const scaleInput = document.querySelector<HTMLInputElement>("#block-scale");
      if (scaleInput) scaleInput.value = "10";
      const places: { name: string; at: XY }[] = [
        { name: "NORTE", at: { x: lot.pts[0].x - 8, y: lot.pts[2].y + 10 } },
        { name: "MARCO", at: { x: lot.pts[1].x + 6, y: lot.pts[1].y - 6 } },
        { name: "POSTE", at: { x: lot.pts[0].x + 8, y: lot.pts[0].y - 8 } },
        { name: "ARVORE", at: { x: lot.pts[3].x - 6, y: lot.pts[3].y + 6 } },
        { name: "PV", at: { x: lot.pts[2].x + 8, y: lot.pts[2].y + 4 } },
        { name: "BOCA_LOBO", at: { x: lot.pts[1].x + 10, y: lot.pts[0].y + 8 } },
      ];
      for (const place of places) {
        const select = document.querySelector<HTMLSelectElement>("#block-insert");
        if (select) select.value = place.name;
        insertBlock(host, place.at);
      }
      host.viewport.fit(host.project());
      host.renderAll();
      return `vitrine ${host.project().entities.filter((e) => e.kind === "hatch" || e.kind === "insert" || e.kind === "dimension").length}`;
    },
    dwgRoundtrip() {
      const bytes = exportDwg(host.project());
      const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
      const parsed = parseDwg(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      return `${magic} ${parsed.entities.length + parsed.points.length}`;
    },
    fitView() {
      host.viewport.fit(host.project());
      host.renderAll();
    },
    openFittedSheet() {
      const scale = fitSheetScale(host.project());
      host.project().sheet.scale = scale;
      host.project().sheet.panX = 0;
      host.project().sheet.panY = 0;
      const input = document.querySelector<HTMLInputElement>("#sheet-scale");
      if (input) input.value = String(scale);
      openSheet(host);
      return `1:${host.project().sheet.scale}`;
    },
  };
}
