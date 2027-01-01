import { canTransform, normalizeCrs } from "../crs";
import type { Project, XYZ } from "../types";
import { readCopc, isCopcName, looksLikeCopc } from "./copc-import";
import { isGeoTiffName, readGeoTiff, type GeoTiffImport } from "./geotiff-import";
import { setRasterUnderlay, type DemGrid } from "./raster";

export interface TerrainImportResult {
  kind: "dem" | "rgb" | "cloud";
  name: string;
  label: string;
  crs: string | null;
  points: XYZ[];
  dem: DemGrid | null;
  warning?: string;
}

export interface TerrainImportOptions {
  project: Project;
  worldFileText?: string;
  prjText?: string;
}

function adoptOrCheckCrs(project: Project, fileCrs: string | null): { projectCrs: string; warning?: string } {
  if (!fileCrs) return { projectCrs: project.crs, warning: "SRC do arquivo ausente; as coordenadas foram usadas como estão." };
  const empty = project.points.length === 0 && project.entities.length === 0;
  if (empty && fileCrs.startsWith("EPSG:")) {
    project.crs = fileCrs;
    return { projectCrs: fileCrs };
  }
  if (fileCrs === project.crs) return { projectCrs: project.crs };
  if (canTransform(fileCrs, project.crs)) return { projectCrs: project.crs };
  return {
    projectCrs: project.crs,
    warning: `SRC ${fileCrs} difere do projeto (${project.crs}) e não pôde ser reprojetado.`,
  };
}

export async function importGeoTiffSource(
  source: ArrayBuffer | Blob | string,
  name: string,
  options: TerrainImportOptions,
): Promise<TerrainImportResult> {
  const preview = await readGeoTiff(source, name, {
    worldFileText: options.worldFileText,
    prjText: options.prjText,
  });
  const crsPlan = adoptOrCheckCrs(options.project, preview.crs);
  const loaded: GeoTiffImport =
    crsPlan.projectCrs !== preview.crs && preview.crs && canTransform(preview.crs, crsPlan.projectCrs)
      ? await readGeoTiff(source, name, {
          worldFileText: options.worldFileText,
          prjText: options.prjText,
          projectCrs: crsPlan.projectCrs,
        })
      : preview;
  if (loaded.kind === "rgb") {
    setRasterUnderlay(loaded.underlay);
    return {
      kind: "rgb",
      name,
      label: `${name}: imagem ${loaded.width}×${loaded.height}, overview ${loaded.overview + 1}/${loaded.imageCount}`,
      crs: loaded.crs,
      points: [],
      dem: null,
      warning: crsPlan.warning,
    };
  }
  setRasterUnderlay(null);
  return {
    kind: "dem",
    name,
    label: `${name}: MDT ${loaded.width}×${loaded.height}, overview ${loaded.overview + 1}/${loaded.imageCount}`,
    crs: loaded.crs,
    points: loaded.points,
    dem: loaded.dem,
    warning: crsPlan.warning,
  };
}

export async function importCopcSource(
  source: ArrayBuffer | Uint8Array | string,
  name: string,
  options: TerrainImportOptions,
): Promise<TerrainImportResult> {
  const preview = await readCopc(source, name);
  const fileCrs = preview.crs ? normalizeCrs(preview.crs) : null;
  const crsPlan = adoptOrCheckCrs(options.project, fileCrs);
  const loaded =
    crsPlan.projectCrs !== fileCrs && fileCrs && canTransform(fileCrs, crsPlan.projectCrs)
      ? await readCopc(source, name, { projectCrs: crsPlan.projectCrs })
      : preview;
  setRasterUnderlay(null);
  return {
    kind: "cloud",
    name,
    label: `${name}: ${loaded.count} pontos, ${loaded.kept} no terreno, ${loaded.loadedNodes}/${loaded.totalNodes} nós`,
    crs: loaded.crs,
    points: loaded.points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
    dem: null,
    warning: crsPlan.warning,
  };
}

export function isRasterOrCloudName(name: string): boolean {
  const lower = name.toLowerCase();
  return isGeoTiffName(lower) || isCopcName(lower) || lower.endsWith(".las") || lower.endsWith(".laz") || lower.endsWith(".asc");
}

export async function importTerrainFile(file: File, options: TerrainImportOptions): Promise<TerrainImportResult | null> {
  const name = file.name.toLowerCase();
  if (isGeoTiffName(name)) return importGeoTiffSource(file, file.name, options);
  if (name.endsWith(".laz") || name.endsWith(".las") || isCopcName(name)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (looksLikeCopc(bytes) || isCopcName(name)) return importCopcSource(bytes, file.name, options);
  }
  return null;
}

export async function importTerrainUrl(url: string, options: TerrainImportOptions): Promise<TerrainImportResult> {
  const clean = url.trim();
  if (!/^https?:\/\//i.test(clean)) throw new Error("informe uma URL HTTPS do COG ou COPC");
  const lower = clean.toLowerCase();
  if (lower.includes(".copc") || lower.endsWith(".laz")) return importCopcSource(clean, clean.split("/").pop() || clean, options);
  return importGeoTiffSource(clean, clean.split("/").pop() || clean, options);
}
