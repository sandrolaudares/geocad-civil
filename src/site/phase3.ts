import { downloadText, fmt } from "../format";
import type { PipeLink, PipeStructure, Project, XY, XYZ } from "../types";
import { gradePad, pipeNetwork, type GradeResult, type PipeResult } from "./engine";

export interface SiteOverlay {
  pad: XY[];
  daylight: XY[];
  benches: XY[][];
  tadpoles: { x1: number; y1: number; x2: number; y2: number }[];
  structures: { x: number; y: number; id: string; kind: string }[];
  pipes: { a: XY; b: XY; label: string }[];
}

export interface SiteHost {
  project: () => Project;
  points: () => XYZ[];
  selectedPolygon: () => XY[] | null;
  toast: (message: string) => void;
  pushUndo: () => void;
  refresh: () => void;
}

let host: SiteHost | null = null;
let grade: GradeResult | null = null;
let network: PipeResult | null = null;
let pick: "none" | "pv" | "bl" | "cl" = "none";
let bound = false;

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function num(id: string): number {
  return Number((document.querySelector(`#${id}`) as HTMLInputElement).value);
}

export function siteGrade(): GradeResult | null {
  return grade;
}

export function siteNetwork(): PipeResult | null {
  return network;
}

export function siteOverlay(): SiteOverlay | null {
  if (!grade && !network) return null;
  const project = host?.project();
  const structures = network?.structures ?? project?.site.structures ?? [];
  const byId = new Map(structures.map((s) => [s.id, s]));
  return {
    pad: grade?.pad ?? project?.site.pad?.polygon ?? [],
    daylight: grade?.daylight ?? [],
    benches: grade?.benches ?? [],
    tadpoles: grade?.tadpoles ?? [],
    structures: structures.map((s) => ({ x: s.x, y: s.y, id: s.id, kind: s.kind })),
    pipes: (project?.site.pipes ?? []).flatMap((p) => {
      const a = byId.get(p.from);
      const b = byId.get(p.to);
      if (!a || !b) return [];
      return [{ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, label: `DN ${p.dn}` }];
    }),
  };
}

export function siteNotesLines(): string[] {
  const lines: string[] = [];
  if (grade) {
    lines.push(`Platô cota ${fmt(grade.elevation, 2)} m  corte ${fmt(grade.cut, 1)} m³  aterro ${fmt(grade.fill, 1)} m³  saldo ${fmt(grade.net, 1)} m³`);
    lines.push(`Área do platô ${fmt(grade.padArea, 1)} m²  footprint ${fmt(grade.footprint, 1)} m²  altura máxima ${fmt(grade.maxHeight, 2)} m`);
  }
  if (network) {
    lines.push(`Rede: ${fmt(network.quantities.pipeLength, 1)} m  escavação ${fmt(network.quantities.excavation, 1)} m³  berço ${fmt(network.quantities.bedding, 1)} m³  reaterro ${fmt(network.quantities.backfill, 1)} m³`);
    for (const p of network.pipes) {
      lines.push(`${p.id} ${p.from}-${p.to} DN ${p.dn} ${p.material} i=${fmt(p.slopePercent, 2)}% V=${fmt(p.velocity, 2)} m/s y/D=${fmt(p.yRatio, 2)} ${p.ok ? "OK" : "verificar"}`);
    }
  }
  return lines;
}

function quantitiesCsv(): string {
  const rows = ["grupo,comprimento_m"];
  for (const g of network?.quantities.lengths ?? []) rows.push(`${g.group},${g.length}`);
  rows.push(`escavacao_m3,${network?.quantities.excavation ?? 0}`);
  rows.push(`berco_m3,${network?.quantities.bedding ?? 0}`);
  rows.push(`reaterro_m3,${network?.quantities.backfill ?? 0}`);
  const depth = network?.quantities.depthClasses;
  rows.push(`estruturas_ate_1_5m,${depth?.ate1_5 ?? 0}`);
  rows.push(`estruturas_1_5_a_3m,${depth?.de1_5a3 ?? 0}`);
  rows.push(`estruturas_3_a_5m,${depth?.de3a5 ?? 0}`);
  rows.push(`estruturas_acima_5m,${depth?.acima5 ?? 0}`);
  return rows.join("\n");
}

function networkGeoJson(): string {
  const features: unknown[] = [];
  if (grade) {
    features.push({
      type: "Feature",
      properties: { nome: "Daylight", cota: grade.elevation },
      geometry: { type: "Polygon", coordinates: [[...grade.daylight.map((p) => [p.x, p.y]), [grade.daylight[0].x, grade.daylight[0].y]]] },
    });
  }
  for (const s of network?.structures ?? []) {
    features.push({
      type: "Feature",
      properties: { id: s.id, tipo: s.kind, tampa: s.rim, fundo: s.invert },
      geometry: { type: "Point", coordinates: [s.x, s.y] },
    });
  }
  const byId = new Map((network?.structures ?? []).map((s) => [s.id, s]));
  for (const p of network?.pipes ?? []) {
    const a = byId.get(p.from);
    const b = byId.get(p.to);
    if (!a || !b) continue;
    features.push({
      type: "Feature",
      properties: { id: p.id, dn: p.dn, material: p.material, declividade: p.slopePercent },
      geometry: { type: "LineString", coordinates: [[a.x, a.y], [b.x, b.y]] },
    });
  }
  return JSON.stringify({ type: "FeatureCollection", features }, null, 2);
}

function networkDxf(): string {
  const lines = ["0", "SECTION", "2", "ENTITIES"];
  const ring = grade?.daylight ?? [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    lines.push("0", "LINE", "8", "OFFSET", "10", String(a.x), "20", String(a.y), "11", String(b.x), "21", String(b.y));
  }
  const byId = new Map((network?.structures ?? []).map((s) => [s.id, s]));
  for (const s of network?.structures ?? []) {
    lines.push("0", "CIRCLE", "8", "REDE", "10", String(s.x), "20", String(s.y), "40", String(s.diameter / 2));
    lines.push("0", "TEXT", "8", "REDE", "10", String(s.x), "20", String(s.y + 1.5), "40", "1.5", "1", s.id);
  }
  for (const p of network?.pipes ?? []) {
    const a = byId.get(p.from);
    const b = byId.get(p.to);
    if (!a || !b) continue;
    lines.push("0", "LINE", "8", "REDE", "10", String(a.x), "20", String(a.y), "11", String(b.x), "21", String(b.y));
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

function renderTables(): void {
  const project = host?.project();
  if (!project) return;
  const computed = new Map((network?.structures ?? []).map((s) => [s.id, s]));
  $("structure-table").innerHTML = project.site.structures.length
    ? `<table><thead><tr><th>Id</th><th>Tipo</th><th>X</th><th>Y</th><th>Tampa</th><th>Fundo</th><th>Prof.</th><th>Ø</th></tr></thead><tbody>${project.site.structures
        .map((s, i) => {
          const hit = computed.get(s.id);
          return `<tr data-st="${i}"><td>${s.id}</td><td>${s.kind}</td><td><input data-k="x" value="${s.x}" /></td><td><input data-k="y" value="${s.y}" /></td><td>${hit ? fmt(hit.rim, 2) : "—"}</td><td><input data-k="invert" value="${s.invert}" /></td><td>${hit ? fmt(hit.depth, 2) : "—"}</td><td>${fmt(s.diameter, 2)}</td></tr>`;
        })
        .join("")}</tbody></table>`
    : `<p class="hint">Marque PV, BL ou caixa no mapa.</p>`;
  $("pipe-table").innerHTML = project.site.pipes.length
    ? `<table><thead><tr><th>Tubo</th><th>De</th><th>Para</th><th>DN</th><th>Material</th><th>Q</th><th>Sistema</th></tr></thead><tbody>${project.site.pipes
        .map((p, i) => `<tr data-pipe="${i}"><td>${p.id}</td><td><input data-k="from" value="${p.from}" /></td><td><input data-k="to" value="${p.to}" /></td><td><input data-k="dn" value="${p.dn}" /></td><td><input data-k="material" value="${p.material}" /></td><td><input data-k="flow" value="${p.flow}" /></td><td><input data-k="system" value="${p.system}" /></td></tr>`)
        .join("")}</tbody></table>`
    : "";
  const checks = network?.pipes ?? [];
  $("hydro-table").innerHTML = checks.length
    ? `<table><thead><tr><th>Tubo</th><th>Qfull</th><th>Vfull</th><th>y/D</th><th>V</th><th>τ</th><th>Recobr.</th><th>Situação</th></tr></thead><tbody>${checks
        .map((p) => `<tr><td>${p.id}</td><td>${fmt(p.qFull, 1)}</td><td>${fmt(p.vFull, 2)}</td><td>${fmt(p.yRatio, 2)}</td><td>${fmt(p.velocity, 2)}</td><td>${fmt(p.tau, 2)}</td><td>${fmt(p.coverMin, 2)}</td><td>${p.ok ? "atende" : "fora"}</td></tr>`)
        .join("")}</tbody></table>`
    : "";
  if (grade) {
    $("grade-stats").textContent = `Cota ${fmt(grade.elevation, 2)} m · Corte ${fmt(grade.cut, 1)} m³ · Aterro ${fmt(grade.fill, 1)} m³ · Saldo ${fmt(grade.net, 1)} m³ · Footprint ${fmt(grade.footprint, 1)} m² · Altura máx. ${fmt(grade.maxHeight, 2)} m`;
  }
  if (network) {
    const q = network.quantities;
    const depth = q.depthClasses;
    const qty = `Extensão ${fmt(q.pipeLength, 1)} m · Escavação ${fmt(q.excavation, 1)} m³ · Berço ${fmt(q.bedding, 1)} m³ · Reaterro ${fmt(q.backfill, 1)} m³ · Estruturas ${q.structureCount} · Prof. ≤1,5 m: ${depth.ate1_5 ?? 0} · 1,5–3 m: ${depth.de1_5a3 ?? 0} · 3–5 m: ${depth.de3a5 ?? 0} · >5 m: ${depth.acima5 ?? 0}`;
    $("pipe-stats").textContent = qty;
    const siteQty = document.getElementById("site-qty");
    if (siteQty) siteQty.textContent = qty;
  }
}

function drawProfile(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#pipe-profile");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 180;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = "#f7f4ee";
  ctx.fillRect(0, 0, w, h);
  const profile = network?.profile ?? [];
  if (profile.length < 2) return;
  const zs = profile.flatMap((p) => [p.ground, p.invert]);
  const minZ = Math.min(...zs) - 0.6;
  const maxZ = Math.max(...zs) + 0.6;
  const maxS = profile[profile.length - 1].station || 1;
  const xOf = (s: number) => 40 + (s / maxS) * (w - 52);
  const yOf = (z: number) => h - 20 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 34);
  ctx.strokeStyle = "#6d4c32";
  ctx.beginPath();
  profile.forEach((p, i) => (i ? ctx.lineTo(xOf(p.station), yOf(p.ground)) : ctx.moveTo(xOf(p.station), yOf(p.ground))));
  ctx.stroke();
  ctx.strokeStyle = "#1d4e89";
  ctx.beginPath();
  profile.forEach((p, i) => (i ? ctx.lineTo(xOf(p.station), yOf(p.invert)) : ctx.moveTo(xOf(p.station), yOf(p.invert))));
  ctx.stroke();
  const pipes = network?.pipes ?? [];
  const structures = network?.structures ?? [];
  const marks = profile.filter((p) => p.structure);
  ctx.strokeStyle = "#2f7eb5";
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  let waterStarted = false;
  for (let i = 0; i < marks.length - 1; i++) {
    const a = marks[i];
    const b = marks[i + 1];
    const pipe = pipes.find((p) => p.from === a.structure && p.to === b.structure);
    const depth = pipe ? pipe.yRatio * (pipe.dn / 1000) : 0;
    const za = a.invert + depth;
    const zb = b.invert + depth;
    if (!waterStarted) {
      ctx.moveTo(xOf(a.station), yOf(za));
      waterStarted = true;
    }
    ctx.lineTo(xOf(b.station), yOf(zb));
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#1d3b34";
  ctx.font = "10px Outfit, sans-serif";
  for (const p of profile) {
    if (!p.structure) continue;
    const st = structures.find((s) => s.id === p.structure);
    if (!st) continue;
    const x = xOf(p.station);
    ctx.strokeStyle = "#14352c";
    ctx.beginPath();
    ctx.moveTo(x, yOf(st.rim));
    ctx.lineTo(x, yOf(st.invert));
    ctx.stroke();
    ctx.fillText(st.id, x - 10, yOf(st.rim) - 4);
  }
  ctx.fillStyle = "#1d4e89";
  for (let i = 0; i < marks.length - 1; i++) {
    const a = marks[i];
    const b = marks[i + 1];
    const pipe = pipes.find((p) => p.from === a.structure && p.to === b.structure);
    if (!pipe) continue;
    const mid = (a.station + b.station) / 2;
    const z = (a.invert + b.invert) / 2;
    ctx.fillText(`${pipe.id} DN${pipe.dn} ${fmt(pipe.slopePercent, 2)}%`, xOf(mid) - 28, yOf(z) + 12);
  }
}

function applyEdits(): void {
  if (!host) return;
  const project = host.project();
  document.querySelectorAll<HTMLTableRowElement>("#structure-table tr[data-st]").forEach((row) => {
    const s = project.site.structures[Number(row.dataset.st)];
    if (!s) return;
    row.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
      const key = input.dataset.k as "x" | "y" | "invert";
      s[key] = Number(input.value);
    });
  });
  document.querySelectorAll<HTMLTableRowElement>("#pipe-table tr[data-pipe]").forEach((row) => {
    const p = project.site.pipes[Number(row.dataset.pipe)];
    if (!p) return;
    row.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
      const key = input.dataset.k as keyof PipeLink;
      if (key === "dn" || key === "flow") p[key] = Number(input.value);
      else if (key === "from" || key === "to" || key === "material" || key === "system" || key === "id") {
        (p[key] as string) = input.value;
      }
    });
  });
}

export async function computeSite(showToast = true): Promise<void> {
  if (!host) throw new Error("painel de terraplenagem indisponível");
  applyEdits();
  const project = host.project();
  const points = host.points();
  if (points.length < 3) throw new Error("carregue o terreno antes de calcular");
  const pad = project.site.pad;
  if (pad && pad.polygon.length >= 3) {
    pad.cutSlope = num("pad-cut");
    pad.fillSlope = num("pad-fill");
    pad.bench = (document.querySelector("#pad-bench") as HTMLInputElement).checked;
    pad.benchHeight = num("pad-bench-h");
    pad.benchWidth = num("pad-bench-w");
    pad.benchDrain = num("pad-bench-d") / 100;
    pad.balance = (document.querySelector("#pad-balance") as HTMLInputElement).checked;
    const elev = num("pad-z");
    pad.elevation = pad.balance ? null : elev;
    grade = await gradePad({
      points,
      polygon: pad.polygon,
      elevation: pad.elevation,
      balance: pad.balance,
      cutSlope: pad.cutSlope,
      fillSlope: pad.fillSlope,
      bench: pad.bench,
      benchHeight: pad.benchHeight,
      benchWidth: pad.benchWidth,
      benchDrain: pad.benchDrain,
    });
    (document.querySelector("#pad-z") as HTMLInputElement).value = String(Math.round(grade.elevation * 1000) / 1000);
  }
  if (project.site.structures.length >= 2 && project.site.pipes.length) {
    network = await pipeNetwork({ points, structures: project.site.structures, pipes: project.site.pipes });
  }
  const panel = document.getElementById("site-panel");
  if (panel) panel.hidden = false;
  renderTables();
  drawProfile();
  host.refresh();
  if (showToast) host.toast(network?.checksOk === false ? "Rede calculada com verificações pendentes." : "Platô e rede calculados.");
}

export function placeStructure(world: XY): boolean {
  if (pick === "none" || !host) return false;
  host.pushUndo();
  const project = host.project();
  const kind = pick === "pv" ? "PV" : pick === "bl" ? "BL" : "CL";
  const n = project.site.structures.length + 1;
  const structure: PipeStructure = {
    id: `${kind}-${String(n).padStart(2, "0")}`,
    kind,
    x: world.x,
    y: world.y,
    invert: 0,
    diameter: kind === "PV" ? 1.2 : 1.0,
  };
  project.site.structures.push(structure);
  renderTables();
  host.refresh();
  host.toast(`${structure.id} marcado. Informe a cota de fundo e calcule.`);
  return true;
}

export function clearSiteResult(): void {
  grade = null;
  network = null;
}

export function syncSitePanel(): void {
  renderTables();
  drawProfile();
}

export function bindSite(next: SiteHost): void {
  host = next;
  if (bound) return;
  bound = true;
  $("btn-site-calc").addEventListener("click", () => {
    computeSite().catch((err) => host?.toast(err instanceof Error ? err.message : "falha no cálculo"));
  });
  $("btn-pad-from-sel").addEventListener("click", () => {
    if (!host) return;
    const poly = host.selectedPolygon();
    if (!poly || poly.length < 3) {
      host.toast("Selecione um polígono fechado para o platô.");
      return;
    }
    host.pushUndo();
    host.project().site.pad = {
      polygon: poly,
      elevation: num("pad-z"),
      balance: (document.querySelector("#pad-balance") as HTMLInputElement).checked,
      cutSlope: num("pad-cut"),
      fillSlope: num("pad-fill"),
      bench: (document.querySelector("#pad-bench") as HTMLInputElement).checked,
      benchHeight: num("pad-bench-h"),
      benchWidth: num("pad-bench-w"),
      benchDrain: num("pad-bench-d") / 100,
    };
    host.toast("Platô definido pelo polígono selecionado.");
  });
  const setPick = (mode: "pv" | "bl" | "cl") => {
    pick = pick === mode ? "none" : mode;
    host?.toast(pick === "none" ? "Marcação de estrutura encerrada." : "Clique no mapa para marcar a estrutura.");
  };
  $("btn-add-pv").addEventListener("click", () => setPick("pv"));
  $("btn-add-bl").addEventListener("click", () => setPick("bl"));
  $("btn-add-cl").addEventListener("click", () => setPick("cl"));
  $("btn-add-pipe").addEventListener("click", () => {
    if (!host) return;
    const structures = host.project().site.structures;
    if (structures.length < 2) {
      host.toast("Marque pelo menos duas estruturas.");
      return;
    }
    host.pushUndo();
    const a = structures[structures.length - 2];
    const b = structures[structures.length - 1];
    host.project().site.pipes.push({
      id: `T-${host.project().site.pipes.length + 1}`,
      from: a.id,
      to: b.id,
      dn: 400,
      material: "Concreto",
      flow: 30,
      system: "drenagem",
    });
    renderTables();
  });
  $("btn-qty-csv").addEventListener("click", () => downloadText(quantitiesCsv(), "quantitativos-rede.csv", "text/csv"));
  $("btn-site-geojson").addEventListener("click", () => downloadText(networkGeoJson(), "plato-rede.geojson", "application/geo+json"));
  $("btn-site-dxf").addEventListener("click", () => downloadText(networkDxf(), "plato-rede.dxf", "application/dxf"));
  window.addEventListener("resize", () => drawProfile());
}

export function exposeSite(): void {
  const api = {
    grade: () => grade,
    network: () => network,
    compute: () => computeSite(false),
    quantitiesCsv,
    geojson: networkGeoJson,
  };
  (window as unknown as { geocadPhase3: typeof api }).geocadPhase3 = api;
}
