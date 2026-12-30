import { fmt } from "../format";
import type { Project, XY, XYZ } from "../types";
import { parseAsciiDem, readPointCloud, runHydrology, type HydroResult } from "./engine";

export interface HydroOverlay {
  depressions: { id: number; level: number; ring: XY[] }[];
  ponds: { id: number; water: number; ring: XY[] }[];
  spillPaths: { points: XY[] }[];
  fsmPaths: { points: XY[] }[];
}

export interface HydroHost {
  project: () => Project;
  points: () => XYZ[];
  gradedPoints: () => XYZ[] | null;
  toast: (message: string) => void;
  pushUndo: () => void;
  refresh: () => void;
  applyTerrain: (points: XYZ[], label: string) => void;
}

let host: HydroHost | null = null;
let result: HydroResult | null = null;
let bound = false;
let demGrid: { width: number; height: number; origin_x: number; origin_y: number; cell: number; values: number[] } | null = null;

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function num(id: string): number {
  return Number((document.querySelector(`#${id}`) as HTMLInputElement).value);
}

export function hydroResult(): HydroResult | null {
  return result;
}

export function hydroOverlay(): HydroOverlay | null {
  if (!result) return null;
  return {
    depressions: result.depressions.map((d) => ({ id: d.id, level: d.level, ring: d.ring })),
    ponds: result.ponds,
    spillPaths: result.spillPaths,
    fsmPaths: result.fsmPaths ?? [],
  };
}

export function clearHydroResult(): void {
  result = null;
  demGrid = null;
}

function culvertsFromProject(): { x1: number; y1: number; x2: number; y2: number; z1: number; z2: number }[] {
  const project = host?.project();
  if (!project) return [];
  const byId = new Map(project.site.structures.map((s) => [s.id, s]));
  return project.site.pipes
    .filter((p) => p.system === "drenagem")
    .flatMap((p) => {
      const a = byId.get(p.from);
      const b = byId.get(p.to);
      if (!a || !b) return [];
      return [{ x1: a.x, y1: a.y, x2: b.x, y2: b.y, z1: a.invert, z2: b.invert }];
    });
}

function body(mode: string, useGrade: boolean): Record<string, unknown> {
  const cell = num("hydro-cell") || 4;
  const payload: Record<string, unknown> = {
    cell,
    min_size: Math.max(2, Math.round(num("hydro-size") || 4)),
    min_depth: num("hydro-depth") || 0.25,
    interval: num("hydro-interval") || 0.25,
    rain_mm: num("hydro-rain") || 80,
    intensity_mm_h: num("hydro-intensity") || 10,
    mode,
    culverts: mode === "burn" ? culvertsFromProject() : [],
  };
  if (demGrid && !useGrade) payload.dem = demGrid;
  else {
    const graded = useGrade ? host?.gradedPoints() : null;
    payload.points = graded && graded.length >= 3 ? graded : host?.points() ?? [];
  }
  return payload;
}

export async function computeHydro(mode = "simulate", quiet = false, useGrade = false): Promise<void> {
  if (!host) return;
  const pts = host.points();
  if (!demGrid && pts.length < 3) {
    host.toast("Carregue pontos, um MDT ou uma nuvem LAS/LAZ antes da hidrologia.");
    return;
  }
  if (mode === "burn" && !culvertsFromProject().length) {
    host.toast("Não há tubulação de drenagem para queimar no MDT.");
    return;
  }
  if (useGrade && !(host.gradedPoints()?.length)) {
    host.toast("Calcule o platô antes de analisar o empoçamento após a terraplenagem.");
    return;
  }
  result = await runHydrology(body(mode, useGrade));
  syncHydroPanel();
  host.refresh();
  if (mode === "fill" || mode === "breach" || mode === "burn") {
    host.applyTerrain(
      result.points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
      mode === "fill" ? "MDT preenchido" : mode === "breach" ? "MDT com breach" : "MDT com bueiro queimado",
    );
  }
  if (!quiet) {
    const n = result.depressions.length;
    const spills = result.spillPaths.length;
    host.toast(`${n} depressões · nível máximo ${result.maxLevel} · ${spills} caminhos de extravasamento`);
  }
}

export function syncHydroPanel(): void {
  const table = document.getElementById("hydro-dep-table");
  const stats = document.getElementById("hydro-stats");
  if (!table || !stats) return;
  if (!result) {
    table.innerHTML = "";
    stats.textContent = "Detecte as depressões do MDT ou da nuvem para ver a hierarquia.";
    return;
  }
  const pond = result.depressions.reduce((s, d) => s + d.pondVolume, 0);
  stats.innerHTML = [
    `Depressões <strong>${result.depressions.length}</strong>`,
    `Nível máximo <strong>${result.maxLevel}</strong>`,
    `Empoçamento <strong>${fmt(pond, 1)} m³</strong>`,
    `Extravasamentos <strong>${result.spillPaths.length}</strong>`,
    `Rotas Fill-Spill-Merge <strong>${(result.fsmPaths ?? []).length}</strong>`,
  ].join("<br />");
  const rows = result.depressions
    .slice()
    .sort((a, b) => b.level - a.level || a.id - b.id)
    .map(
      (d) =>
        `<tr><td>${d.id}</td><td>${d.parent ?? "—"}</td><td>${d.level}</td><td>${fmt(d.area, 0)}</td><td>${fmt(d.depth, 2)}</td><td>${fmt(d.volume, 1)}</td><td>${fmt(d.fillHours, 2)}</td><td>${fmt(d.pondVolume, 1)}</td></tr>`,
    )
    .join("");
  table.innerHTML = `<table><thead><tr><th>Id</th><th>Pai</th><th>Nível</th><th>Área m²</th><th>Prof. m</th><th>Vol. m³</th><th>Ench. h</th><th>Lâmina m³</th></tr></thead><tbody>${rows}</tbody></table>`;
}

export function exposeHydro(): void {
  (window as unknown as { geocadHydro?: unknown }).geocadHydro = {
    result: () => result,
    overlay: () => hydroOverlay(),
  };
}

async function importCloud(file: File): Promise<void> {
  if (!host) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const cloud = await readPointCloud(bytes);
  demGrid = null;
  host.applyTerrain(
    cloud.points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
    `${file.name}: ${cloud.count} pontos, ${cloud.kept} no terreno`,
  );
}

async function importAscii(file: File): Promise<void> {
  if (!host) return;
  demGrid = parseAsciiDem(await file.text());
  const pts: XYZ[] = [];
  for (let r = 0; r < demGrid.height; r++) {
    for (let c = 0; c < demGrid.width; c++) {
      pts.push({
        x: demGrid.origin_x + (c + 0.5) * demGrid.cell,
        y: demGrid.origin_y + (r + 0.5) * demGrid.cell,
        z: demGrid.values[r * demGrid.width + c],
      });
    }
  }
  host.applyTerrain(pts, `${file.name}: MDT ${demGrid.width}×${demGrid.height}`);
}

export function bindHydro(next: HydroHost): void {
  host = next;
  if (bound) return;
  bound = true;
  $("btn-hydro-detect").addEventListener("click", () => {
    computeHydro("simulate").catch((err) => host?.toast(err instanceof Error ? err.message : "falha na hidrologia"));
  });
  $("btn-hydro-fill").addEventListener("click", () => {
    computeHydro("fill").catch((err) => host?.toast(err instanceof Error ? err.message : "falha no preenchimento"));
  });
  $("btn-hydro-breach").addEventListener("click", () => {
    computeHydro("breach").catch((err) => host?.toast(err instanceof Error ? err.message : "falha no breach"));
  });
  $("btn-hydro-burn").addEventListener("click", () => {
    computeHydro("burn").catch((err) => host?.toast(err instanceof Error ? err.message : "falha na queima de bueiro"));
  });
  $("btn-hydro-grade").addEventListener("click", () => {
    computeHydro("simulate", false, true).catch((err) => host?.toast(err instanceof Error ? err.message : "falha no empoçamento"));
  });
  document.querySelector("#hydro-import")?.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      host?.pushUndo();
      const name = file.name.toLowerCase();
      if (name.endsWith(".asc") || name.endsWith(".txt") || name.endsWith(".dem")) await importAscii(file);
      else await importCloud(file);
      await computeHydro("simulate", true);
      host?.toast(`${file.name} importado para a hidrologia.`);
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : "falha na importação hidrológica");
    }
    (ev.target as HTMLInputElement).value = "";
  });
}

export async function importHydroFile(file: File): Promise<boolean> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".las") || name.endsWith(".laz") || name.endsWith(".copc.laz")) {
    await importCloud(file);
    return true;
  }
  if (name.endsWith(".asc")) {
    await importAscii(file);
    return true;
  }
  return false;
}
