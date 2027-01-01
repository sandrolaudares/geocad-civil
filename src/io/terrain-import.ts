import { canTransform, crsLabel, transformPoint } from "../crs";
import type { XYZ } from "../types";
import { readCopcFile, readCopcUrl, type CopcImport } from "./copc";
import { readGeoTiffFile, readGeoTiffUrl, type RasterImport } from "./geotiff";

export interface TerrainImportResult {
  kind: "cog-dem" | "cog-rgb" | "copc";
  source: string;
  sourceKind: "file" | "url";
  crs: string | null;
  crsLabel: string;
  projectCrs: string;
  reprojected: boolean;
  usedWorldFile: boolean;
  noWorldFile: boolean;
  points: XYZ[];
  demGrid: { width: number; height: number; origin_x: number; origin_y: number; cell: number; values: number[] } | null;
  underlay: { rgba: Uint8ClampedArray; width: number; height: number; bbox: [number, number, number, number] } | null;
  cloud: XYZ[] | null;
  summary: string;
  detail: Record<string, string | number | boolean>;
}

function projectExtent(points: XYZ[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (points.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

function reprojectPoints(points: XYZ[], from: string | null, to: string): { points: XYZ[]; reprojected: boolean } {
  if (!from || from === to) return { points, reprojected: false };
  if (!canTransform(from, to)) {
    throw new Error(`SRC do arquivo ${from} difere do projeto ${to} e não há transformação disponível`);
  }
  return {
    reprojected: true,
    points: points.map((p) => {
      const t = transformPoint(p, from, to);
      return { x: t.x, y: t.y, z: p.z };
    }),
  };
}

function demPoints(grid: { width: number; height: number; origin_x: number; origin_y: number; cell: number; values: number[] }, budget = 12000): XYZ[] {
  const total = grid.width * grid.height;
  const step = Math.max(1, Math.ceil(Math.sqrt(total / budget)));
  const pts: XYZ[] = [];
  for (let r = 0; r < grid.height; r += step) {
    for (let c = 0; c < grid.width; c += step) {
      pts.push({
        x: grid.origin_x + (c + 0.5) * grid.cell,
        y: grid.origin_y + (r + 0.5) * grid.cell,
        z: grid.values[r * grid.width + c],
      });
    }
  }
  return pts;
}

function rasterResult(
  raster: RasterImport,
  source: string,
  sourceKind: "file" | "url",
  projectCrs: string,
  adoptCrs: boolean,
): TerrainImportResult {
  const fileCrs = raster.crs;
  const targetCrs = adoptCrs && fileCrs ? fileCrs : projectCrs;
  if (raster.kind === "rgb") {
    if (!raster.rgba) throw new Error("imagem RGB vazia");
    return {
      kind: "cog-rgb",
      source,
      sourceKind,
      crs: fileCrs,
      crsLabel: fileCrs ? crsLabel(fileCrs) : "—",
      projectCrs: targetCrs,
      reprojected: Boolean(fileCrs && fileCrs !== targetCrs),
      usedWorldFile: raster.usedWorldFile,
      noWorldFile: !raster.usedWorldFile,
      points: [],
      demGrid: null,
      underlay: { rgba: raster.rgba, width: raster.width, height: raster.height, bbox: raster.bbox },
      cloud: null,
      summary: `${source}: RGB ${raster.width}×${raster.height}`,
      detail: {
        overview: raster.overview,
        compression: raster.compression,
        worldFile: raster.usedWorldFile,
      },
    };
  }
  const grid = {
    width: raster.width,
    height: raster.height,
    origin_x: raster.origin_x,
    origin_y: raster.origin_y,
    cell: raster.cell,
    values: raster.values,
  };
  let points = demPoints(grid);
  let demGrid: TerrainImportResult["demGrid"] = grid;
  let reprojected = false;
  if (fileCrs && fileCrs !== targetCrs) {
    const moved = reprojectPoints(points, fileCrs, targetCrs);
    points = moved.points;
    reprojected = moved.reprojected;
    demGrid = null;
  }
  return {
    kind: "cog-dem",
    source,
    sourceKind,
    crs: fileCrs,
    crsLabel: fileCrs ? crsLabel(fileCrs) : "—",
    projectCrs: targetCrs,
    reprojected,
    usedWorldFile: raster.usedWorldFile,
    noWorldFile: !raster.usedWorldFile,
    points,
    demGrid,
    underlay: null,
    cloud: null,
    summary: `${source}: DEM ${raster.width}×${raster.height}`,
    detail: {
      overview: raster.overview,
      overviewCount: raster.overviewCount,
      compression: raster.compression,
      nodata: raster.nodata ?? "none",
      worldFile: raster.usedWorldFile,
      cell: raster.cell,
    },
  };
}

function copcResult(cloud: CopcImport, source: string, sourceKind: "file" | "url", projectCrs: string, adoptCrs: boolean): TerrainImportResult {
  const fileCrs = cloud.crs;
  const targetCrs = adoptCrs && fileCrs ? fileCrs : projectCrs;
  const raw = cloud.points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const moved = reprojectPoints(raw, fileCrs, targetCrs);
  return {
    kind: "copc",
    source,
    sourceKind,
    crs: fileCrs,
    crsLabel: fileCrs ? crsLabel(fileCrs) : "—",
    projectCrs: targetCrs,
    reprojected: moved.reprojected,
    usedWorldFile: false,
    noWorldFile: true,
    points: moved.points,
    demGrid: null,
    underlay: null,
    cloud: moved.points,
    summary: `${source}: COPC ${cloud.kept} / ${cloud.filePoints}`,
    detail: {
      filePoints: cloud.filePoints,
      kept: cloud.kept,
      loadedNodes: cloud.loadedNodes,
      lod: cloud.loadedDepth,
      ground: cloud.usedGround,
    },
  };
}

export async function importCogSource(
  input: { file?: Blob; url?: string; worldFileText?: string | null },
  projectCrs: string,
  existingPoints: XYZ[],
): Promise<TerrainImportResult> {
  const adoptCrs = existingPoints.length === 0;
  const extent = adoptCrs ? null : projectExtent(existingPoints);
  const raster = input.url
    ? await readGeoTiffUrl(input.url, { worldFileText: input.worldFileText, projectExtent: extent, maxDim: 192 })
    : await readGeoTiffFile(input.file!, { worldFileText: input.worldFileText, projectExtent: extent, maxDim: 192 });
  return rasterResult(raster, input.url ?? (input.file instanceof File ? input.file.name : "GeoTIFF"), input.url ? "url" : "file", projectCrs, adoptCrs);
}

export async function importCopcSource(
  input: { file?: Blob; url?: string },
  projectCrs: string,
  existingPoints: XYZ[],
): Promise<TerrainImportResult> {
  const adoptCrs = existingPoints.length === 0;
  const cloud = input.url ? await readCopcUrl(input.url, { pointBudget: 12000, maxDepth: 6 }) : await readCopcFile(input.file!, { pointBudget: 12000, maxDepth: 6 });
  return copcResult(cloud, input.url ?? (input.file instanceof File ? input.file.name : "COPC"), input.url ? "url" : "file", projectCrs, adoptCrs);
}
