import { fmt } from "../format";
import type { Project, XY, XYZ } from "../types";
import { parseAsciiDem, readPointCloud, runHydrology, type HydroResult } from "./engine";
import { t } from "../i18n";
import { importTerrainFile, importTerrainUrl } from "../io/terrain-import";
import { ensureCrsOption } from "../types";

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
  fit?: () => void;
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

export function setHydroDemGrid(grid: typeof demGrid): void {
  demGrid = grid;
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
    host.toast(t("hydro.needTerrain"));
    return;
  }
  if (mode === "burn" && !culvertsFromProject().length) {
    host.toast(t("hydro.noCulvert"));
    return;
  }
  if (useGrade && !(host.gradedPoints()?.length)) {
    host.toast(t("hydro.needGrade"));
    return;
  }
  result = await runHydrology(body(mode, useGrade));
  syncHydroPanel();
  host.refresh();
  if (mode === "fill" || mode === "breach" || mode === "burn") {
    host.applyTerrain(
      result.points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
      mode === "fill" ? t("hydro.filled") : mode === "breach" ? t("hydro.breached") : t("hydro.burned"),
    );
  }
  if (!quiet) {
    const n = result.depressions.length;
    const spills = result.spillPaths.length;
    host.toast(t("hydro.summary", { n, level: result.maxLevel, spills }));
  }
}

export function syncHydroPanel(): void {
  const table = document.getElementById("hydro-dep-table");
  const stats = document.getElementById("hydro-stats");
  if (!table || !stats) return;
  if (!result) {
    table.innerHTML = "";
    stats.textContent = t("hydro.empty");
    return;
  }
  const pond = result.depressions.reduce((s, d) => s + d.pondVolume, 0);
  stats.innerHTML = [
    `${t("hydro.count")} <strong>${result.depressions.length}</strong>`,
    `${t("hydro.maxLevel")} <strong>${result.maxLevel}</strong>`,
    `${t("hydro.ponding")} <strong>${fmt(pond, 1)} m³</strong>`,
    `${t("hydro.spills")} <strong>${result.spillPaths.length}</strong>`,
    `${t("hydro.fsm")} <strong>${(result.fsmPaths ?? []).length}</strong>`,
  ].join("<br />");
  const rows = result.depressions
    .slice()
    .sort((a, b) => b.level - a.level || a.id - b.id)
    .map(
      (d) =>
        `<tr><td>${d.id}</td><td>${d.parent ?? "—"}</td><td>${d.level}</td><td>${fmt(d.area, 0)}</td><td>${fmt(d.depth, 2)}</td><td>${fmt(d.volume, 1)}</td><td>${fmt(d.fillHours, 2)}</td><td>${fmt(d.pondVolume, 1)}</td></tr>`,
    )
    .join("");
  table.innerHTML = `<table><thead><tr><th>${t("th.id")}</th><th>${t("th.parent")}</th><th>${t("th.level")}</th><th>${t("th.area")}</th><th>${t("th.depth")}</th><th>${t("th.volume")}</th><th>${t("th.fillH")}</th><th>${t("th.pond")}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

export function exposeHydro(): void {
  (window as unknown as { geocadHydro?: unknown }).geocadHydro = {
    result: () => result,
    overlay: () => hydroOverlay(),
  };
}

async function importCloud(file: File): Promise<void> {
  if (!host) return;
  const project = host.project();
  const world = (document.querySelector("#world-file") as HTMLInputElement | null)?.files?.[0];
  const worldFileText = world ? await world.text() : undefined;
  const imported = await importTerrainFile(file, { project, worldFileText });
  if (imported) {
    if (imported.crs?.startsWith("EPSG:")) ensureCrsOption(imported.crs);
    if (imported.kind === "rgb") {
      host.fit?.();
      host.refresh();
      host.toast(imported.warning ? `${imported.label}. ${imported.warning}` : imported.label);
      return;
    }
    demGrid = imported.dem;
    host.applyTerrain(imported.points, imported.label);
    if (imported.warning) host.toast(imported.warning);
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const cloud = await readPointCloud(bytes);
  demGrid = null;
  host.applyTerrain(
    cloud.points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
    `${file.name}: ${cloud.count} pontos, ${cloud.kept} no terreno`,
  );
}

async function importRemote(url: string): Promise<void> {
  if (!host) return;
  const imported = await importTerrainUrl(url, { project: host.project() });
  if (imported.crs?.startsWith("EPSG:")) ensureCrsOption(imported.crs);
  if (imported.kind === "rgb") {
    host.fit?.();
    host.refresh();
    host.toast(imported.warning ? `${imported.label}. ${imported.warning}` : imported.label);
    return;
  }
  demGrid = imported.dem;
  host.applyTerrain(imported.points, imported.label);
  if (imported.warning) host.toast(imported.warning);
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
    computeHydro("simulate").catch((err) => host?.toast(err instanceof Error ? err.message : t("hydro.fail")));
  });
  $("btn-hydro-fill").addEventListener("click", () => {
    computeHydro("fill").catch((err) => host?.toast(err instanceof Error ? err.message : t("hydro.fillFail")));
  });
  $("btn-hydro-breach").addEventListener("click", () => {
    computeHydro("breach").catch((err) => host?.toast(err instanceof Error ? err.message : t("hydro.breachFail")));
  });
  $("btn-hydro-burn").addEventListener("click", () => {
    computeHydro("burn").catch((err) => host?.toast(err instanceof Error ? err.message : t("hydro.burnFail")));
  });
  $("btn-hydro-grade").addEventListener("click", () => {
    computeHydro("simulate", false, true).catch((err) => host?.toast(err instanceof Error ? err.message : t("hydro.pondFail")));
  });
  document.querySelector("#btn-remote-import")?.addEventListener("click", async () => {
    const url = (document.querySelector("#remote-url") as HTMLInputElement | null)?.value.trim();
    if (!url) {
      host?.toast(t("import.urlMissing"));
      return;
    }
    try {
      host?.pushUndo();
      await importRemote(url);
      if (host?.points().length) await computeHydro("simulate", true);
      host?.toast(t("hydro.imported", { name: url }));
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("hydro.importFail"));
    }
  });
  document.querySelector("#hydro-import")?.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      host?.pushUndo();
      const name = file.name.toLowerCase();
      if (name.endsWith(".asc") || name.endsWith(".txt") || name.endsWith(".dem")) await importAscii(file);
      else await importCloud(file);
      if (host?.points().length) await computeHydro("simulate", true);
      host?.toast(t("hydro.imported", { name: file.name }));
    } catch (err) {
      host?.toast(err instanceof Error ? err.message : t("hydro.importFail"));
    }
    (ev.target as HTMLInputElement).value = "";
  });
}

export async function importHydroFile(file: File): Promise<boolean> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".las") || name.endsWith(".laz") || name.endsWith(".copc.laz") || name.endsWith(".tif") || name.endsWith(".tiff") || name.endsWith(".cog")) {
    await importCloud(file);
    return true;
  }
  if (name.endsWith(".asc")) {
    await importAscii(file);
    return true;
  }
  return false;
}
