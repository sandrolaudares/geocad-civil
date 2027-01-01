import { fromArrayBuffer, fromBlob, fromUrl, type GeoTIFF, type GeoTIFFImage } from "geotiff";
import { crsFromEpsgCode, normalizeCrs, transformPoint } from "../crs";
import type { XY, XYZ } from "../types";
import type { DemGrid, RasterUnderlay } from "./raster";
import { parseWorldFile, worldFileToAffine } from "./worldfile";

export interface GeoTiffReadOptions {
  maxDim?: number;
  bbox?: [number, number, number, number];
  worldFileText?: string;
  prjText?: string;
  projectCrs?: string;
}

export interface GeoTiffImport {
  kind: "dem" | "rgb";
  name: string;
  crs: string | null;
  width: number;
  height: number;
  overview: number;
  imageCount: number;
  compression: number | null;
  nodata: number | null;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  points: XYZ[];
  dem: DemGrid | null;
  underlay: RasterUnderlay | null;
  usedWorldFile: boolean;
}

const DEM_MAX = 192;
const RGB_MAX = 1024;
const POINT_BUDGET = 12000;

function tag(image: GeoTIFFImage, name: string): unknown {
  const fd = image.fileDirectory as unknown as { getValue?: (key: string) => unknown } & Record<string, unknown>;
  return fd.getValue?.(name) ?? fd[name];
}

function affineFromImage(image: GeoTIFFImage): [number, number, number, number, number, number] | null {
  const transform = tag(image, "ModelTransformation") as number[] | undefined;
  if (transform && transform.length >= 16) {
    return [transform[0], transform[1], transform[3], transform[4], transform[5], transform[7]];
  }
  const scale = tag(image, "ModelPixelScale") as number[] | undefined;
  const tie = tag(image, "ModelTiepoint") as number[] | undefined;
  if (scale && tie && tie.length >= 6) {
    const pixelIsPoint = image.getGeoKeys()?.GTRasterTypeGeoKey === 2;
    const originX = tie[3] - tie[0] * scale[0] - (pixelIsPoint ? scale[0] / 2 : 0);
    const originY = tie[4] + tie[1] * scale[1] + (pixelIsPoint ? scale[1] / 2 : 0);
    return [scale[0], 0, originX, 0, -Math.abs(scale[1]), originY];
  }
  return null;
}

function crsFromImage(image: GeoTIFFImage, prjText?: string): string | null {
  const keys = image.getGeoKeys() ?? {};
  const projected = crsFromEpsgCode(keys.ProjectedCSTypeGeoKey);
  if (projected) return projected;
  const geographic = crsFromEpsgCode(keys.GeographicTypeGeoKey);
  if (geographic) return geographic;
  const citation = String(keys.PCSCitationGeoKey || keys.GTCitationGeoKey || keys.GeogCitationGeoKey || "");
  const fromCitation = normalizeCrs(citation);
  if (fromCitation?.startsWith("EPSG:")) return fromCitation;
  if (prjText) return normalizeCrs(prjText);
  return fromCitation;
}

function applyAffine(
  affine: [number, number, number, number, number, number],
  col: number,
  row: number,
): XY {
  return {
    x: affine[2] + col * affine[0] + row * affine[1],
    y: affine[5] + col * affine[3] + row * affine[4],
  };
}

function boundsOf(
  affine: [number, number, number, number, number, number],
  width: number,
  height: number,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const corners = [applyAffine(affine, 0, 0), applyAffine(affine, width, 0), applyAffine(affine, 0, height), applyAffine(affine, width, height)];
  return {
    minX: Math.min(...corners.map((p) => p.x)),
    minY: Math.min(...corners.map((p) => p.y)),
    maxX: Math.max(...corners.map((p) => p.x)),
    maxY: Math.max(...corners.map((p) => p.y)),
  };
}

async function pickImage(tiff: GeoTIFF, maxDim: number): Promise<{ image: GeoTIFFImage; index: number; count: number }> {
  const count = await tiff.getImageCount();
  let chosen = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const image = await tiff.getImage(i);
    const dim = Math.max(image.getWidth(), image.getHeight());
    const score = dim >= maxDim ? dim - maxDim : maxDim - dim + 100000;
    if (score < best) {
      best = score;
      chosen = i;
    }
  }
  return { image: await tiff.getImage(chosen), index: chosen, count };
}

function isNoData(value: number, nodata: number | null): boolean {
  if (!Number.isFinite(value)) return true;
  if (nodata == null) return false;
  return value === nodata || Math.abs(value - nodata) < 1e-6;
}

function stretch(value: number, min: number, max: number): number {
  if (!(max > min)) return 0;
  return Math.max(0, Math.min(255, Math.round(((value - min) / (max - min)) * 255)));
}

async function openTiff(source: ArrayBuffer | Blob | string): Promise<GeoTIFF> {
  if (typeof source === "string") return fromUrl(source);
  if (typeof Blob !== "undefined" && source instanceof Blob) return fromBlob(source);
  return fromArrayBuffer(source as ArrayBuffer);
}

export async function readGeoTiff(
  source: ArrayBuffer | Blob | string,
  name: string,
  options: GeoTiffReadOptions = {},
): Promise<GeoTiffImport> {
  const tiff = await openTiff(source);
  const full = await tiff.getImage(0);
  const samples = full.getSamplesPerPixel();
  const rgb = samples >= 3;
  const maxDim = options.maxDim ?? (rgb ? RGB_MAX : DEM_MAX);
  const picked = await pickImage(tiff, maxDim);
  const image = picked.image;
  let affine = affineFromImage(full) ?? affineFromImage(image);
  let usedWorldFile = false;
  if (!affine && options.worldFileText) {
    affine = worldFileToAffine(parseWorldFile(options.worldFileText));
    usedWorldFile = true;
  }
  if (!affine) throw new Error("GeoTIFF sem georreferência embutida e sem world file");

  const scaleX = full.getWidth() / image.getWidth();
  const scaleY = full.getHeight() / image.getHeight();
  const levelAffine: [number, number, number, number, number, number] = [
    affine[0] * scaleX,
    affine[1] * scaleY,
    affine[2],
    affine[3] * scaleX,
    affine[4] * scaleY,
    affine[5],
  ];

  const rasters = await image.readRasters();
  const width = rasters.width;
  const height = rasters.height;
  const nodata = image.getGDALNoData() ?? full.getGDALNoData();
  const crs = crsFromImage(full, options.prjText) ?? crsFromImage(image, options.prjText);
  const compression = (tag(full, "Compression") as number | undefined) ?? null;
  let bounds = boundsOf(levelAffine, width, height);

  const reproject = Boolean(options.projectCrs && crs && options.projectCrs !== crs);
  const mapXY = (p: XY): XY => (reproject ? transformPoint(p, crs!, options.projectCrs!) : p);

  if (rgb) {
    const r = rasters[0] as ArrayLike<number>;
    const g = rasters[1] as ArrayLike<number>;
    const b = rasters[2] as ArrayLike<number>;
    let canvas: HTMLCanvasElement | null = null;
    if (typeof document !== "undefined") {
      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas 2D indisponível");
      const pixels = ctx.createImageData(width, height);
      let min = Infinity;
      let max = -Infinity;
      if (rasters[0] instanceof Float32Array || rasters[0] instanceof Float64Array || rasters[0] instanceof Uint16Array) {
        for (let i = 0; i < width * height; i++) {
          min = Math.min(min, r[i], g[i], b[i]);
          max = Math.max(max, r[i], g[i], b[i]);
        }
      }
      for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        if (Number.isFinite(min) && max > 255) {
          pixels.data[o] = stretch(r[i], min, max);
          pixels.data[o + 1] = stretch(g[i], min, max);
          pixels.data[o + 2] = stretch(b[i], min, max);
        } else {
          pixels.data[o] = r[i];
          pixels.data[o + 1] = g[i];
          pixels.data[o + 2] = b[i];
        }
        pixels.data[o + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
    }
    if (reproject) {
      const corners = [
        mapXY({ x: bounds.minX, y: bounds.minY }),
        mapXY({ x: bounds.minX, y: bounds.maxY }),
        mapXY({ x: bounds.maxX, y: bounds.minY }),
        mapXY({ x: bounds.maxX, y: bounds.maxY }),
      ];
      bounds = {
        minX: Math.min(...corners.map((p) => p.x)),
        minY: Math.min(...corners.map((p) => p.y)),
        maxX: Math.max(...corners.map((p) => p.x)),
        maxY: Math.max(...corners.map((p) => p.y)),
      };
    }
    return {
      kind: "rgb",
      name,
      crs,
      width,
      height,
      overview: picked.index,
      imageCount: picked.count,
      compression,
      nodata,
      bounds,
      points: [],
      dem: null,
      underlay: canvas ? { canvas, ...bounds, name } : null,
      usedWorldFile,
    };
  }

  const band = rasters[0] as ArrayLike<number>;
  const cellX = Math.hypot(levelAffine[0], levelAffine[3]);
  const cellY = Math.hypot(levelAffine[1], levelAffine[4]);
  const cell = (cellX + cellY) / 2 || 1;
  const values: number[] = [];
  const points: XYZ[] = [];
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / POINT_BUDGET)));
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const z = Number(band[row * width + col]);
      const valid = !isNoData(z, nodata);
      values.push(valid ? z : 0);
      if (!valid) continue;
      if (row % step || col % step) continue;
      const world = applyAffine(levelAffine, col + 0.5, row + 0.5);
      const mapped = mapXY(world);
      points.push({ x: mapped.x, y: mapped.y, z });
    }
  }
  if (points.length < 3) throw new Error("o MDT GeoTIFF tem menos de 3 células válidas");

  const origin = mapXY(applyAffine(levelAffine, 0, height));
  const dem: DemGrid = {
    width,
    height,
    origin_x: origin.x,
    origin_y: origin.y,
    cell: reproject ? cell : cell,
    values: flipRows(values, width, height),
  };
  if (reproject) {
    const corners = [
      mapXY({ x: bounds.minX, y: bounds.minY }),
      mapXY({ x: bounds.minX, y: bounds.maxY }),
      mapXY({ x: bounds.maxX, y: bounds.minY }),
      mapXY({ x: bounds.maxX, y: bounds.maxY }),
    ];
    bounds = {
      minX: Math.min(...corners.map((p) => p.x)),
      minY: Math.min(...corners.map((p) => p.y)),
      maxX: Math.max(...corners.map((p) => p.x)),
      maxY: Math.max(...corners.map((p) => p.y)),
    };
  }

  return {
    kind: "dem",
    name,
    crs,
    width,
    height,
    overview: picked.index,
    imageCount: picked.count,
    compression,
    nodata,
    bounds,
    points,
    dem,
    underlay: null,
    usedWorldFile,
  };
}

function flipRows(values: number[], width: number, height: number): number[] {
  const out: number[] = [];
  for (let r = height - 1; r >= 0; r--) {
    for (let c = 0; c < width; c++) out.push(values[r * width + c]);
  }
  return out;
}

export function isGeoTiffName(name: string): boolean {
  return /\.(tif|tiff|cog)$/i.test(name) || /\.tif\.cog$/i.test(name);
}
