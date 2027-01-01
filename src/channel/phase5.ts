import { downloadBlob, downloadText, fmt, formatStation } from "../format";
import { t } from "../i18n";
import { exportDwg } from "../io/dwg";
import { buildPdfPages, pdfLine, pdfPolyline, pdfRect, pdfText, type PdfPage } from "../io/pdf";
import type { Entity, Project, XY, XYZ } from "../types";
import { uid } from "../types";
import { liningLabel } from "../bim/names";
import { runOpenChannel, type ChannelResult } from "./engine";

export interface ChannelOverlay {
  ring: XY[];
  cells: { x: number; y: number; cell: number }[];
  path: XY[];
  axis: XY[];
  outlet: XY | null;
  sections: { a: XY; b: XY }[];
}

export interface ChannelHost {
  project: () => Project;
  points: () => XYZ[];
  selectedPolygon: () => XY[] | null;
  toast: (message: string) => void;
  pushUndo: () => void;
  refresh: () => void;
  fit: () => void;
}

export interface ChannelSeed {
  outlet: XY;
  axis: XY[];
  polygon?: XY[];
}

export interface LandUseRow {
  name: string;
  area: number;
  c: number;
  cn: number;
}

const IDF_PRESETS: Record<string, { k: number; a: number; b: number; c: number }> = {
  rmbh: { k: 1200, a: 0.15, b: 15, c: 0.75 },
  litoral: { k: 1800, a: 0.18, b: 12, c: 0.78 },
};

let host: ChannelHost | null = null;
let result: ChannelResult | null = null;
let bound = false;
let pick: "none" | "outlet" | "axis" = "none";
let outlet: XY | null = null;
let axis: XY[] = [];
let sectionIndex = 0;
let landuse: LandUseRow[] = defaultLanduse();

const LANDUSE_ALIASES: Record<string, string> = {
  pastagem: "channel.lu.pasture",
  pasture: "channel.lu.pasture",
  cultivo: "channel.lu.crop",
  crop: "channel.lu.crop",
  residencial: "channel.lu.residential",
  residential: "channel.lu.residential",
  "novo uso": "channel.luNew",
  "new use": "channel.luNew",
};

function localizeLanduseName(name: string): string {
  const key = LANDUSE_ALIASES[name.trim().toLowerCase()];
  return key ? t(key) : name;
}

function defaultLanduse(): LandUseRow[] {
  return [
    { name: t("channel.lu.pasture"), area: 18, c: 0.3, cn: 69 },
    { name: t("channel.lu.crop"), area: 8, c: 0.4, cn: 78 },
    { name: t("channel.lu.residential"), area: 4, c: 0.55, cn: 75 },
  ];
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function num(id: string): number {
  return Number((document.querySelector(`#${id}`) as HTMLInputElement).value);
}

function str(id: string): string {
  return (document.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement).value;
}

export function channelResult(): ChannelResult | null {
  return result;
}

export function channelOverlay(): ChannelOverlay | null {
  if (!result && !outlet && axis.length === 0) return null;
  const sections: { a: XY; b: XY }[] = [];
  if (result) {
    for (const s of result.sections) {
      const i = result.sections.indexOf(s);
      const prev = result.sections[Math.max(0, i - 1)];
      const next = result.sections[Math.min(result.sections.length - 1, i + 1)];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 8;
      const ny = (dx / len) * 8;
      sections.push({ a: { x: s.x - nx, y: s.y - ny }, b: { x: s.x + nx, y: s.y + ny } });
    }
  }
  return {
    ring: result?.catchment.ring ?? [],
    cells: result?.catchment.cells ?? [],
    path: result?.catchment.path ?? [],
    axis: result?.channel.axis ?? axis,
    outlet: result?.catchment.outlet ?? outlet,
    sections,
  };
}

export function clearChannelResult(): void {
  result = null;
  outlet = null;
  axis = [];
  pick = "none";
  sectionIndex = 0;
}

export function applyChannelSeed(seed: ChannelSeed): void {
  outlet = { ...seed.outlet };
  axis = seed.axis.map((p) => ({ ...p }));
  if (seed.polygon?.length) {
    const project = host?.project();
    if (project && !project.entities.some((e) => e.layer === "BACIA")) {
      project.entities.push({
        id: uid("bac"),
        kind: "polygon",
        layer: "BACIA",
        name: t("channel.catchmentName"),
        pts: seed.polygon.map((p) => ({ ...p })),
      });
    }
  }
}

function payload(): Record<string, unknown> {
  const project = host?.project();
  const polygon = host?.selectedPolygon() ?? project?.entities.find((e) => e.layer === "BACIA" && e.kind === "polygon")?.pts ?? [];
  const land = readLanduse();
  return {
    points: host?.points() ?? [],
    cell: num("ch-cell") || 8,
    outlet: outlet ? { x: outlet.x, y: outlet.y } : undefined,
    polygon: polygon.length >= 3 && (document.querySelector("#ch-use-poly") as HTMLInputElement | null)?.checked ? polygon : [],
    tc_method: str("ch-tc"),
    idf_k: num("ch-idf-k"),
    idf_a: num("ch-idf-a"),
    idf_b: num("ch-idf-b"),
    idf_c: num("ch-idf-c"),
    return_period: num("ch-tr"),
    rational_limit_km2: num("ch-limit") || 2,
    peak_method: str("ch-method"),
    landuse: land.map((r) => ({ name: r.name, area_m2: r.area * 10000, c: r.c, cn: r.cn })),
    runoff_c: num("ch-c") || 0.45,
    cn: num("ch-cn") || 75,
    axis: axis.map((p) => ({ x: p.x, y: p.y })),
    section: str("ch-section"),
    b: num("ch-b") || 1.2,
    z_side: num("ch-z") || 1.5,
    diameter: num("ch-d") || 1.5,
    compound: parseCompound(str("ch-compound")),
    lining: str("ch-lining"),
    freeboard: num("ch-fb") || 0.3,
    size_mode: str("ch-size"),
    design_depth: num("ch-y") || 0.9,
    station_step: num("ch-step") || 20,
    cut_slope: num("ch-cut") || 1,
  };
}

function parseCompound(text: string): { x: number; z: number }[] {
  return text
    .split(/[;\n]/)
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => {
      const [x, z] = row.split(/[,\s]+/).map(Number);
      return { x, z };
    })
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
}

function readLanduse(): LandUseRow[] {
  const rows: LandUseRow[] = [];
  document.querySelectorAll<HTMLTableRowElement>("#ch-landuse tr[data-lu]").forEach((row) => {
    const name = (row.querySelector("[data-k=name]") as HTMLInputElement | null)?.value ?? "";
    const area = Number((row.querySelector("[data-k=area]") as HTMLInputElement | null)?.value);
    const c = Number((row.querySelector("[data-k=c]") as HTMLInputElement | null)?.value);
    const cn = Number((row.querySelector("[data-k=cn]") as HTMLInputElement | null)?.value);
    if (area > 0) rows.push({ name, area, c, cn });
  });
  landuse = rows.length ? rows : landuse;
  return landuse;
}

function renderLanduse(): void {
  const table = document.getElementById("ch-landuse");
  if (!table) return;
  landuse = landuse.map((row) => ({ ...row, name: localizeLanduseName(row.name) }));
  const body = landuse
    .map(
      (r, i) =>
        `<tr data-lu="${i}"><td><input data-k="name" value="${r.name}" /></td><td><input data-k="area" type="number" step="0.1" value="${r.area}" /></td><td><input data-k="c" type="number" step="0.01" value="${r.c}" /></td><td><input data-k="cn" type="number" step="1" value="${r.cn}" /></td></tr>`,
    )
    .join("");
  table.innerHTML = `<table><thead><tr><th>${t("channel.luName")}</th><th>${t("channel.luArea")}</th><th>C</th><th>CN</th></tr></thead><tbody>${body}</tbody></table>`;
}

export async function computeChannel(showToast = true): Promise<ChannelResult> {
  if (!host) throw new Error(t("channel.panelMissing"));
  if ((host.points()?.length ?? 0) < 3) throw new Error(t("channel.needTerrain"));
  if (!outlet && axis.length < 2 && !(host.selectedPolygon()?.length)) {
    throw new Error(t("channel.needOutlet"));
  }
  const firstRun = !result;
  result = await runOpenChannel(payload());
  if (firstRun) sectionIndex = Math.floor(result.sections.length / 2);
  else sectionIndex = Math.min(sectionIndex, Math.max(0, result.sections.length - 1));
  syncChannelEntities();
  syncChannelPanel();
  const panel = document.getElementById("channel-panel");
  if (panel) panel.hidden = false;
  host.refresh();
  if (showToast) {
    host.toast(
      t("channel.done", {
        q: fmt(result.peak.qPeak, 3),
        method: methodLabel(result.peak.method),
        yn: fmt(result.channel.yn, 2),
      }),
    );
  }
  return result;
}

function methodLabel(method: string): string {
  if (method === "modified") return t("channel.method.modified");
  if (method === "scs") return t("channel.method.scs");
  return t("channel.method.rational");
}

function methodChoiceLine(areaKm2: number, peak: ChannelResult["peak"]): string {
  const limit = peak.limitKm2;
  const cmp = areaKm2 <= limit ? "≤" : ">";
  const key = areaKm2 <= limit ? "channel.methodBelow" : "channel.methodAbove";
  return t(key, {
    area: fmt(areaKm2, 3),
    cmp,
    limit: fmt(limit, 2),
    method: methodLabel(peak.method),
  });
}

function checkMark(ok: boolean): string {
  return ok ? t("channel.checkOk") : t("channel.checkNok");
}

function channelCheckLine(h: ChannelResult["channel"]): string {
  const vOk = h.velocityOk;
  const frOk = h.froudeOk;
  const tauOk = h.tau > 0;
  return [
    `V <strong>${fmt(h.velocity, 2)} m/s</strong> / ${fmt(h.permissibleVelocity, 2)} m/s · ${checkMark(vOk)}`,
    `Fr <strong>${fmt(h.froude, 2)}</strong> · ${checkMark(frOk)}`,
    `τ <strong>${fmt(h.tau, 1)} Pa</strong> · ${checkMark(tauOk)}`,
  ].join("<br />");
}

function syncChannelEntities(): void {
  if (!host || !result) return;
  const project = host.project();
  project.entities = project.entities.filter((e) => e.layer !== "BACIA" && e.layer !== "CANAL" && e.layer !== "SECAO");
  if (result.catchment.ring.length >= 3) {
    project.entities.push({
      id: uid("bac"),
      kind: "polygon",
      layer: "BACIA",
      name: t("channel.catchmentName"),
      pts: result.catchment.ring.map((p) => ({ ...p })),
    });
  }
  if (result.channel.axis.length >= 2) {
    project.entities.push({
      id: uid("can"),
      kind: "polyline",
      layer: "CANAL",
      name: t("channel.axisName"),
      pts: result.channel.axis.map((p) => ({ ...p })),
    });
    project.alignmentId = project.entities[project.entities.length - 1].id;
  }
  for (const s of result.sections) {
    const overlay = channelOverlay();
    const tick = overlay?.sections[result.sections.indexOf(s)];
    if (!tick) continue;
    project.entities.push({
      id: uid("sec"),
      kind: "line",
      layer: "SECAO",
      pts: [tick.a, tick.b],
    });
  }
}

export function syncChannelPanel(): void {
  renderLanduse();
  const stats = document.getElementById("ch-stats");
  const table = document.getElementById("ch-section-table");
  const panel = document.getElementById("channel-panel");
  if (panel && host) {
    const stepBtn = document.querySelector('#steps [data-step="12"]');
    if (stepBtn?.classList.contains("active") || result) panel.hidden = false;
  }
  if (!stats || !table) return;
  if (!result) {
    stats.textContent = t("channel.empty");
    table.innerHTML = "";
    drawChannelCharts();
    return;
  }
  const c = result.catchment;
  const p = result.peak;
  const h = result.channel;
  stats.innerHTML = [
    `${t("channel.area")} <strong>${fmt(c.areaHa, 2)} ha</strong> (${fmt(c.areaKm2, 3)} km²)`,
    `${t("channel.length")} <strong>${fmt(c.lengthM, 1)} m</strong> · ${t("channel.slope")} <strong>${fmt(c.slope * 100, 2)} %</strong>`,
    `${t("channel.drop")} <strong>${fmt(c.dropM, 2)} m</strong>`,
    `${t("channel.tc")} <strong>${fmt(result.tc.minutes, 1)} min</strong> (${result.tc.method})`,
    methodChoiceLine(c.areaKm2, p),
    `C <strong>${fmt(p.c, 3)}</strong> · i <strong>${fmt(result.idf.intensityMmH, 1)} mm/h</strong> · Q <strong>${fmt(p.qPeak, 3)} m³/s</strong>`,
    `${t("channel.yn")} <strong>${fmt(h.yn, 3)} m</strong> · ${t("channel.yc")} <strong>${fmt(h.yc, 3)} m</strong> · b <strong>${fmt(h.b, 2)} m</strong>`,
    channelCheckLine(h),
    `${t("channel.cut")} <strong>${fmt(result.earthwork.cutM3, 1)} m³</strong> · ${t("channel.fill")} <strong>${fmt(result.earthwork.fillM3, 1)} m³</strong>`,
    `<span class="hint">${t("channel.idfWarn")}</span>`,
  ].join("<br />");
  const rows = result.sections
    .map(
      (s) =>
        `<tr><td>${formatStation(s.station)}</td><td>${fmt(s.invert, 2)}</td><td>${fmt(s.ground, 2)}</td><td>${fmt(s.water, 2)}</td><td>${fmt(s.cutArea, 2)}</td><td>${fmt(s.fillArea, 2)}</td></tr>`,
    )
    .join("");
  table.innerHTML = `<table><thead><tr><th>${t("th.station")}</th><th>${t("channel.invert")}</th><th>${t("channel.ground")}</th><th>${t("channel.water")}</th><th>${t("channel.cutA")}</th><th>${t("channel.fillA")}</th></tr></thead><tbody>${rows}</tbody></table>`;
  const label = document.getElementById("ch-section-label");
  const sec = result.sections[sectionIndex];
  if (label && sec) label.textContent = `${t("th.station")} ${formatStation(sec.station)}`;
  drawChannelCharts();
}

function drawChannelCharts(): void {
  drawProfile();
  drawSection();
}

function drawProfile(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#channel-profile");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 160;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = "#f7f4ee";
  ctx.fillRect(0, 0, w, h);
  const sections = result?.sections ?? [];
  if (sections.length < 2) return;
  const zs = sections.flatMap((s) => [s.ground, s.invert, s.water]);
  const minZ = Math.min(...zs) - 0.4;
  const maxZ = Math.max(...zs) + 0.4;
  const maxS = sections[sections.length - 1].station || 1;
  const xOf = (s: number) => 40 + (s / maxS) * (w - 52);
  const yOf = (z: number) => h - 20 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 34);
  const stroke = (key: "ground" | "invert" | "water", color: string, dash = false) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.setLineDash(dash ? [4, 3] : []);
    ctx.beginPath();
    sections.forEach((s, i) => (i ? ctx.lineTo(xOf(s.station), yOf(s[key])) : ctx.moveTo(xOf(s.station), yOf(s[key]))));
    ctx.stroke();
    ctx.setLineDash([]);
  };
  stroke("ground", "#6d4c32");
  stroke("invert", "#1d4e89");
  stroke("water", "#2f7eb5", true);
}

function groundAt(terrain: { offset: number; z: number }[], offset: number): number {
  if (!terrain.length) return 0;
  if (offset <= terrain[0].offset) return terrain[0].z;
  if (offset >= terrain[terrain.length - 1].offset) return terrain[terrain.length - 1].z;
  for (let i = 0; i < terrain.length - 1; i++) {
    const a = terrain[i];
    const b = terrain[i + 1];
    if (offset >= a.offset && offset <= b.offset) {
      const t = (offset - a.offset) / ((b.offset - a.offset) || 1);
      return a.z + t * (b.z - a.z);
    }
  }
  return terrain[terrain.length - 1].z;
}

function drawSection(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#channel-section");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 210;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = "#f7f4ee";
  ctx.fillRect(0, 0, w, h);
  const sec = result?.sections[sectionIndex];
  if (!sec || !result) return;

  const ch = result.channel;
  const yn = ch.yn;
  const fb = ch.freeboard;
  const b = Math.max(ch.b, 0.2);
  const zSide = Math.max(ch.zSide, 0);
  const bank = yn + fb;
  const invert = sec.invert;
  const crest = invert + bank;
  const water = invert + yn;
  const bedHalf = ch.section === "triangular" ? 0 : b / 2;
  const crestHalf = ch.section === "triangular" ? zSide * bank : bedHalf + zSide * bank;
  const cut = 1;
  const leftCrest = -crestHalf;
  const rightCrest = crestHalf;
  const leftToe = leftCrest - Math.max(0, groundAt(sec.terrain, leftCrest) - crest) * cut;
  const rightToe = rightCrest + Math.max(0, groundAt(sec.terrain, rightCrest) - crest) * cut;

  const design = [
    { offset: sec.terrain[0]?.offset ?? leftToe - 2, z: groundAt(sec.terrain, sec.terrain[0]?.offset ?? leftToe - 2) },
    { offset: leftToe, z: groundAt(sec.terrain, leftToe) },
    { offset: leftCrest, z: crest },
    { offset: -bedHalf, z: invert },
    { offset: bedHalf, z: invert },
    { offset: rightCrest, z: crest },
    { offset: rightToe, z: groundAt(sec.terrain, rightToe) },
    { offset: sec.terrain[sec.terrain.length - 1]?.offset ?? rightToe + 2, z: groundAt(sec.terrain, sec.terrain[sec.terrain.length - 1]?.offset ?? rightToe + 2) },
  ];

  const xs = [...sec.terrain.map((p) => p.offset), ...design.map((p) => p.offset)];
  const zs = [...sec.terrain.map((p) => p.z), invert, water, crest, sec.ground];
  const minX = Math.min(...xs) - 0.4;
  const maxX = Math.max(...xs) + 0.4;
  const minZ = Math.min(...zs) - 0.25;
  const maxZ = Math.max(...zs) + 0.35;
  const xOf = (x: number) => 42 + ((x - minX) / (maxX - minX || 1)) * (w - 58);
  const yOf = (z: number) => h - 26 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 58);

  ctx.strokeStyle = "#8a5a2b";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  sec.terrain.forEach((p, i) => (i ? ctx.lineTo(xOf(p.offset), yOf(p.z)) : ctx.moveTo(xOf(p.offset), yOf(p.z))));
  ctx.stroke();

  const waterHalf = ch.section === "triangular" ? zSide * yn : bedHalf + zSide * yn;
  ctx.fillStyle = "rgba(47, 126, 181, 0.45)";
  ctx.beginPath();
  ctx.moveTo(xOf(-waterHalf), yOf(water));
  ctx.lineTo(xOf(-bedHalf), yOf(invert));
  ctx.lineTo(xOf(bedHalf), yOf(invert));
  ctx.lineTo(xOf(waterHalf), yOf(water));
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "#1d4e89";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  design.forEach((p, i) => (i ? ctx.lineTo(xOf(p.offset), yOf(p.z)) : ctx.moveTo(xOf(p.offset), yOf(p.z))));
  ctx.stroke();

  ctx.strokeStyle = "#1d6fa5";
  ctx.setLineDash([5, 3]);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(xOf(-waterHalf), yOf(water));
  ctx.lineTo(xOf(waterHalf), yOf(water));
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = "#0f6e56";
  ctx.beginPath();
  ctx.moveTo(xOf(rightCrest + 0.15), yOf(water));
  ctx.lineTo(xOf(rightCrest + 0.15), yOf(crest));
  ctx.stroke();

  ctx.fillStyle = "#1d3b34";
  ctx.font = "12px Outfit, sans-serif";
  ctx.fillText(
    `b ${fmt(b, 2)} m    y ${fmt(yn, 2)} m    z ${fmt(zSide, 2)}    ${t("channel.freeboard")} ${fmt(fb, 2)} m`,
    42,
    18,
  );
  ctx.fillStyle = "#1d6fa5";
  ctx.fillText(`${t("channel.water")} ${fmt(water, 2)} m`, xOf(-waterHalf), yOf(water) - 6);
  ctx.fillStyle = "#0f6e56";
  ctx.fillText(`FB ${fmt(fb, 2)} m`, xOf(rightCrest) + 8, (yOf(water) + yOf(crest)) / 2);
}

function csvSections(): string {
  if (!result) return "";
  const rows = ["station,x,y,invert,ground,water,cut_m2,fill_m2,yn,velocity,froude,q"];
  for (const s of result.sections) {
    rows.push(
      [s.station, s.x, s.y, s.invert, s.ground, s.water, s.cutArea, s.fillArea, result.channel.yn, result.channel.velocity, result.channel.froude, result.peak.qDesign]
        .map((v) => (typeof v === "number" ? v.toFixed(4) : v))
        .join(","),
    );
  }
  return rows.join("\n");
}

function geojsonChannel(): string {
  if (!result) return "";
  const features = [
    {
      type: "Feature",
      properties: { name: "catchment", area_km2: result.catchment.areaKm2 },
      geometry: { type: "Polygon", coordinates: [closeRing(result.catchment.ring)] },
    },
    {
      type: "Feature",
      properties: { name: "channel", q: result.peak.qDesign },
      geometry: { type: "LineString", coordinates: result.channel.axis.map((p) => [p.x, p.y]) },
    },
    {
      type: "Feature",
      properties: { name: "flowpath" },
      geometry: { type: "LineString", coordinates: result.catchment.path.map((p) => [p.x, p.y]) },
    },
  ];
  return JSON.stringify({ type: "FeatureCollection", features }, null, 2);
}

function closeRing(ring: XY[]): number[][] {
  const coords = ring.map((p) => [p.x, p.y]);
  if (coords.length && (coords[0][0] !== coords[coords.length - 1][0] || coords[0][1] !== coords[coords.length - 1][1])) {
    coords.push([...coords[0]]);
  }
  return coords;
}

function dxfChannel(): string {
  if (!result) return "";
  const lines = ["0", "SECTION", "2", "ENTITIES"];
  const poly = (pts: XY[], layer: string, close: boolean) => {
    lines.push("0", "LWPOLYLINE", "8", layer, "90", String(pts.length), "70", close ? "1" : "0");
    for (const p of pts) lines.push("10", String(p.x), "20", String(p.y));
  };
  if (result.catchment.ring.length) poly(result.catchment.ring, "BACIA", true);
  if (result.channel.axis.length) poly(result.channel.axis, "CANAL", false);
  for (const s of channelOverlay()?.sections ?? []) {
    lines.push("0", "LINE", "8", "SECAO", "10", String(s.a.x), "20", String(s.a.y), "11", String(s.b.x), "21", String(s.b.y));
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

function reportPdf(): Uint8Array {
  if (!result) throw new Error(t("channel.empty"));
  const pages: PdfPage[] = [];
  const page1: string[] = [];
  page1.push(pdfText(36, 560, 16, t("channel.reportTitle")));
  page1.push(pdfText(36, 542, 9, host?.project().name ?? "GeoCAD Civil"));
  page1.push(pdfText(36, 526, 8, t("channel.idfWarn")));
  const lines = [
    `${t("channel.area")}: ${fmt(result.catchment.areaHa, 2)} ha (${fmt(result.catchment.areaKm2, 3)} km²)`,
    `${t("channel.length")}: ${fmt(result.catchment.lengthM, 1)} m    ${t("channel.drop")}: ${fmt(result.catchment.dropM, 2)} m    ${t("channel.slope")}: ${fmt(result.catchment.slope * 100, 2)} %`,
    `${t("channel.tc")}: ${fmt(result.tc.minutes, 2)} min (${result.tc.method})  Kirpich ${fmt(result.tc.kirpich, 2)}  California ${fmt(result.tc.california, 2)}  Giandotti ${fmt(result.tc.giandotti, 2)}`,
    `IDF i = K T^a / (t+b)^c    K=${result.idf.k}  a=${result.idf.a}  b=${result.idf.b}  c=${result.idf.c}  T=${result.idf.returnPeriod}`,
    `${t("channel.intensity")}: ${fmt(result.idf.intensityMmH, 2)} mm/h`,
    `${t("channel.peak")}: ${fmt(result.peak.qPeak, 3)} m³/s    ${methodLabel(result.peak.method)}`,
    methodChoiceLine(result.catchment.areaKm2, result.peak),
    `C=${fmt(result.peak.c, 3)}  CN=${fmt(result.peak.cn, 1)}  Qrational=${fmt(result.peak.qRational, 3)}  Qmod=${fmt(result.peak.qModified, 3)}  Qscs=${fmt(result.peak.qScs, 3)}`,
    `${t("channel.yn")}: ${fmt(result.channel.yn, 3)} m  ${t("channel.yc")}: ${fmt(result.channel.yc, 3)} m  V=${fmt(result.channel.velocity, 2)} m/s  Fr=${fmt(result.channel.froude, 2)}  τ=${fmt(result.channel.tau, 1)} Pa`,
    `${t("channel.freeboard")}: ${fmt(result.channel.freeboard, 2)} m  ${t("channel.lining")}: ${liningLabel(result.channel.lining)}  n=${fmt(result.channel.n, 3)}`,
    `${t("channel.cut")}: ${fmt(result.earthwork.cutM3, 1)} m³  ${t("channel.fill")}: ${fmt(result.earthwork.fillM3, 1)} m³`,
  ];
  lines.forEach((line, i) => page1.push(pdfText(36, 500 - i * 16, 9, line)));
  page1.push(pdfText(36, 28, 8, `© 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas · ${t("sheet.license")}`));
  pages.push({ widthMm: 297, heightMm: 210, commands: page1 });

  const sec = result.sections[sectionIndex] ?? result.sections[0];
  if (sec) {
    const cmds: string[] = [pdfText(36, 560, 14, `${t("channel.sectionDraw")} ${formatStation(sec.station)}`)];
    const xs = sec.terrain.map((p) => p.offset);
    const zs = [...sec.terrain.map((p) => p.z), ...sec.template.map((p) => p.z)];
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    const X = (x: number) => 80 + ((x - minX) / (maxX - minX || 1)) * 640;
    const Y = (z: number) => 80 + ((z - minZ) / (maxZ - minZ || 1)) * 360;
    cmds.push(pdfPolyline(sec.terrain.map((p) => ({ x: X(p.offset), y: Y(p.z) }))));
    cmds.push(pdfPolyline(sec.template.map((p) => ({ x: X(p.offset), y: Y(p.z) }))));
    cmds.push(pdfLine(X(minX), Y(sec.water), X(maxX), Y(sec.water)));
    cmds.push(pdfRect(40, 40, 760, 500));
    cmds.push(pdfText(36, 28, 8, `© 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas · ${t("sheet.license")}`));
    pages.push({ widthMm: 297, heightMm: 210, commands: cmds });
  }
  return buildPdfPages(pages);
}

function dwgChannel(): Uint8Array {
  if (!host || !result) throw new Error(t("channel.empty"));
  syncChannelEntities();
  return exportDwg(host.project());
}

export function placeChannelPick(world: XY): boolean {
  if (pick === "none" || !host) return false;
  host.pushUndo();
  if (pick === "outlet") {
    outlet = { ...world };
    host.toast(t("channel.outletMarked"));
  } else {
    axis.push({ ...world });
    host.toast(t("channel.axisMarked", { n: axis.length }));
  }
  host.refresh();
  return true;
}

export function exposeChannel(): void {
  (window as unknown as { geocadChannel?: unknown }).geocadChannel = {
    result: () => result,
    overlay: () => channelOverlay(),
    compute: () => computeChannel(false),
  };
}

export function bindChannel(next: ChannelHost): void {
  host = next;
  renderLanduse();
  if (bound) return;
  bound = true;
  $("btn-ch-outlet").addEventListener("click", () => {
    pick = "outlet";
    host?.toast(t("channel.pickOutlet"));
  });
  $("btn-ch-axis").addEventListener("click", () => {
    pick = "axis";
    axis = [];
    host?.toast(t("channel.pickAxis"));
  });
  $("btn-ch-axis-done").addEventListener("click", () => {
    pick = "none";
    host?.toast(t("channel.axisDone", { n: axis.length }));
  });
  $("btn-ch-poly").addEventListener("click", () => {
    const poly = host?.selectedPolygon();
    if (!poly) {
      host?.toast(t("channel.needPoly"));
      return;
    }
    (document.querySelector("#ch-use-poly") as HTMLInputElement).checked = true;
    host?.toast(t("channel.polyReady"));
  });
  $("btn-ch-calc").addEventListener("click", () => {
    computeChannel().catch((err) => host?.toast(err instanceof Error ? err.message : t("channel.fail")));
  });
  $("ch-idf-preset").addEventListener("change", () => {
    const preset = IDF_PRESETS[str("ch-idf-preset")];
    if (!preset) return;
    (document.querySelector("#ch-idf-k") as HTMLInputElement).value = String(preset.k);
    (document.querySelector("#ch-idf-a") as HTMLInputElement).value = String(preset.a);
    (document.querySelector("#ch-idf-b") as HTMLInputElement).value = String(preset.b);
    (document.querySelector("#ch-idf-c") as HTMLInputElement).value = String(preset.c);
  });
  $("btn-ch-lu-add").addEventListener("click", () => {
    readLanduse();
    landuse.push({ name: t("channel.luNew"), area: 1, c: 0.4, cn: 75 });
    renderLanduse();
  });
  $("btn-ch-prev").addEventListener("click", () => {
    sectionIndex = Math.max(0, sectionIndex - 1);
    syncChannelPanel();
  });
  $("btn-ch-next").addEventListener("click", () => {
    sectionIndex = Math.min((result?.sections.length ?? 1) - 1, sectionIndex + 1);
    syncChannelPanel();
  });
  $("btn-ch-csv").addEventListener("click", () => {
    if (!result) return host?.toast(t("channel.empty"));
    downloadText(csvSections(), "canal-secoes.csv", "text/csv");
  });
  $("btn-ch-geojson").addEventListener("click", () => {
    if (!result) return host?.toast(t("channel.empty"));
    downloadText(geojsonChannel(), "canal-bacia.geojson", "application/geo+json");
  });
  $("btn-ch-dxf").addEventListener("click", () => {
    if (!result) return host?.toast(t("channel.empty"));
    downloadText(dxfChannel(), "canal-bacia.dxf", "application/dxf");
  });
  $("btn-ch-dwg").addEventListener("click", () => {
    try {
      downloadBlob(new Blob([dwgChannel().buffer as ArrayBuffer], { type: "application/acad" }), "canal-bacia.dwg");
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("channel.fail"));
    }
  });
  $("btn-ch-pdf").addEventListener("click", () => {
    try {
      downloadBlob(new Blob([reportPdf().buffer as ArrayBuffer], { type: "application/pdf" }), "relatorio-canal.pdf");
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("channel.fail"));
    }
  });
  document.querySelector("#ch-import-geo")?.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file || !host) return;
    try {
      const data = JSON.parse(await file.text()) as { features?: { geometry?: { type?: string; coordinates?: number[][] | number[][][] } }[]; type?: string; coordinates?: number[][] };
      let ring: XY[] = [];
      if (data.type === "Polygon" && Array.isArray(data.coordinates)) ring = (data.coordinates[0] as unknown as number[][]).map((c) => ({ x: c[0], y: c[1] }));
      const feat = data.features?.find((f) => f.geometry?.type === "Polygon");
      if (feat?.geometry?.coordinates) ring = (feat.geometry.coordinates[0] as number[][]).map((c) => ({ x: c[0], y: c[1] }));
      if (ring.length < 3) throw new Error(t("channel.needPoly"));
      host.pushUndo();
      const project = host.project();
      project.entities = project.entities.filter((e) => e.layer !== "BACIA");
      const entity: Entity = { id: uid("bac"), kind: "polygon", layer: "BACIA", name: t("channel.catchmentName"), pts: ring };
      project.entities.push(entity);
      (document.querySelector("#ch-use-poly") as HTMLInputElement).checked = true;
      host.refresh();
      host.toast(t("channel.polyImported"));
    } catch (err) {
      host.toast(err instanceof Error ? err.message : t("channel.fail"));
    }
    (ev.target as HTMLInputElement).value = "";
  });
}

export function channelNotesLines(): string[] {
  if (!result) return [];
  return [
    `${t("channel.peak")}: ${fmt(result.peak.qPeak, 3)} m³/s (${methodLabel(result.peak.method)})`,
    `${t("channel.yn")}: ${fmt(result.channel.yn, 3)} m`,
    t("channel.idfWarn"),
  ];
}

export function hideChannelPanel(hide: boolean): void {
  const panel = document.getElementById("channel-panel");
  if (panel) panel.hidden = hide;
}
