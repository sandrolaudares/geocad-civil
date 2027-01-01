import { fromArrayBuffer, fromBlob, fromUrl, type GeoTIFF, type GeoTIFFImage } from "geotiff";
import { crsFromWkt, normalizeCrsId } from "../crs";
import { parseWorldFile, siblingWorldUrls, worldFilePixelToMap, type WorldFile } from "./worldfile";

export interface RasterGeoref {
  originX: number;
  originY: number;
  pixelX: number;
  pixelY: number;
  source: "embedded" | "worldfile";
}

export interface RasterImport {
  kind: "dem" | "rgb";
  width: number;
  height: number;
  fullWidth: number;
  fullHeight: number;
  overview: number;
  overviewCount: number;
  cell: number;
  origin_x: number;
  origin_y: number;
  values: number[];
  nodata: number | null;
  crs: string | null;
  wkt: string | null;
  georef: RasterGeoref;
  usedWorldFile: boolean;
  compression: string;
  rgba?: Uint8ClampedArray;
  bbox: [number, number, number, number];
}

export interface RasterReadOptions {
  maxDim?: number;
  worldFileText?: string | null;
  projectExtent?: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

const COMPRESSION: Record<number, string> = {
  1: "none",
  5: "LZW",
  6: "JPEG",
  7: "JPEG",
  8: "Deflate",
  32773: "PackBits",
  34712: "JPEG2000",
  50001: "WebP",
};

function compressionName(image: GeoTIFFImage): string {
  const code = Number(image.fileDirectory.getValue("Compression") ?? 1);
  return COMPRESSION[code] ?? `code ${code}`;
}

function geoKeyCrs(image: GeoTIFFImage): { crs: string | null; wkt: string | null } {
  const keys = image.getGeoKeys() ?? {};
  const projected = Number(keys.ProjectedCSTypeGeoKey);
  const geographic = Number(keys.GeographicTypeGeoKey);
  const citation = String(keys.PCSCitationGeoKey || keys.GTCitationGeoKey || keys.GeogCitationGeoKey || "");
  let crs: string | null = null;
  if (Number.isFinite(projected) && projected > 0 && projected !== 32767) crs = `EPSG:${projected}`;
  else if (Number.isFinite(geographic) && geographic > 0 && geographic !== 32767) crs = `EPSG:${geographic}`;
  else crs = normalizeCrsId(citation) ?? crsFromWkt(citation);
  return { crs, wkt: citation || null };
}

function georefFromImage(image: GeoTIFFImage, full: GeoTIFFImage): RasterGeoref | null {
  try {
    const origin = image.getOrigin();
    const resolution = image.getResolution(full);
    if (![origin[0], origin[1], resolution[0], resolution[1]].every(Number.isFinite)) return null;
    if (resolution[0] === 0 || resolution[1] === 0) return null;
    return {
      originX: origin[0],
      originY: origin[1],
      pixelX: resolution[0],
      pixelY: resolution[1],
      source: "embedded",
    };
  } catch {
    return null;
  }
}

function georefFromWorld(world: WorldFile, overviewScaleX: number, overviewScaleY: number): RasterGeoref {
  const pixelCenter = worldFilePixelToMap(world, 0.5, 0.5);
  return {
    originX: pixelCenter.x,
    originY: pixelCenter.y,
    pixelX: world.pixelX * overviewScaleX,
    pixelY: world.pixelY * overviewScaleY,
    source: "worldfile",
  };
}

async function fetchWorldFile(url: string): Promise<string | null> {
  for (const candidate of siblingWorldUrls(url)) {
    try {
      const res = await fetch(candidate);
      if (res.ok) return await res.text();
    } catch {
      /* optional sidecar */
    }
  }
  return null;
}

async function pickImage(
  tiff: GeoTIFF,
  maxDim: number,
): Promise<{ image: GeoTIFFImage; full: GeoTIFFImage; index: number; count: number }> {
  const count = await tiff.getImageCount();
  const full = await tiff.getImage(0);
  let chosen = full;
  let index = 0;
  for (let i = 0; i < count; i++) {
    const image = await tiff.getImage(i);
    const dim = Math.max(image.getWidth(), image.getHeight());
    if (dim <= maxDim) {
      chosen = image;
      index = i;
      break;
    }
    chosen = image;
    index = i;
  }
  return { image: chosen, full, index, count };
}

function windowForExtent(
  image: GeoTIFFImage,
  full: GeoTIFFImage,
  georef: RasterGeoref,
  extent: { minX: number; minY: number; maxX: number; maxY: number } | null | undefined,
): [number, number, number, number] | undefined {
  if (!extent) return undefined;
  const fullW = full.getWidth();
  const fullH = full.getHeight();
  const scaleX = image.getWidth() / fullW;
  const scaleY = image.getHeight() / fullH;
  const col0 = (Math.min(extent.minX, extent.maxX) - georef.originX) / (georef.pixelX / scaleX);
  const col1 = (Math.max(extent.minX, extent.maxX) - georef.originX) / (georef.pixelX / scaleX);
  const row0 = (Math.max(extent.minY, extent.maxY) - georef.originY) / (georef.pixelY / scaleY);
  const row1 = (Math.min(extent.minY, extent.maxY) - georef.originY) / (georef.pixelY / scaleY);
  const x0 = Math.max(0, Math.floor(Math.min(col0, col1) * scaleX) - 1);
  const x1 = Math.min(image.getWidth(), Math.ceil(Math.max(col0, col1) * scaleX) + 1);
  const y0 = Math.max(0, Math.floor(Math.min(row0, row1) * scaleY) - 1);
  const y1 = Math.min(image.getHeight(), Math.ceil(Math.max(row0, row1) * scaleY) + 1);
  if (x1 - x0 < 2 || y1 - y0 < 2) return undefined;
  return [x0, y0, x1, y1];
}

function sampleStep(width: number, height: number, maxDim: number): number {
  return Math.max(1, Math.ceil(Math.max(width, height) / maxDim));
}

async function readRaster(tiff: GeoTIFF, options: RasterReadOptions, worldText: string | null): Promise<RasterImport> {
  const maxDim = options.maxDim ?? 192;
  const picked = await pickImage(tiff, maxDim);
  const { crs, wkt } = geoKeyCrs(picked.full);
  let georef = georefFromImage(picked.full, picked.full);
  if (georef) {
    georef = {
      ...georef,
      pixelX: georef.pixelX * (picked.full.getWidth() / picked.image.getWidth()),
      pixelY: georef.pixelY * (picked.full.getHeight() / picked.image.getHeight()),
    };
  }
  let usedWorldFile = false;
  if (!georef && worldText) {
    const world = parseWorldFile(worldText);
    georef = georefFromWorld(world, picked.full.getWidth() / picked.image.getWidth(), picked.full.getHeight() / picked.image.getHeight());
    usedWorldFile = true;
  }
  if (!georef) throw new Error("GeoTIFF sem georreferência embutida e sem arquivo de mundo");

  const samples = picked.image.getSamplesPerPixel();
  const photometric = Number(picked.image.fileDirectory.getValue("PhotometricInterpretation") ?? 1);
  const rgb = samples >= 3 && photometric !== 3;
  const nodata = picked.image.getGDALNoData();
  const window = windowForExtent(picked.image, picked.full, georef, options.projectExtent ?? null);
  const srcW = window ? window[2] - window[0] : picked.image.getWidth();
  const srcH = window ? window[3] - window[1] : picked.image.getHeight();
  const step = sampleStep(srcW, srcH, maxDim);
  const width = Math.max(1, Math.floor(srcW / step));
  const height = Math.max(1, Math.floor(srcH / step));
  const originShiftX = (window?.[0] ?? 0) * georef.pixelX;
  const originShiftY = (window?.[1] ?? 0) * georef.pixelY;

  if (rgb) {
    const data = (await picked.image.readRGB({
      window,
      width,
      height,
      interleave: true,
      pool: null,
    })) as Uint8Array;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, p = 0; i < width * height; i++, p += 3) {
      rgba[i * 4] = data[p] ?? 0;
      rgba[i * 4 + 1] = data[p + 1] ?? 0;
      rgba[i * 4 + 2] = data[p + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    const minX = georef.originX + originShiftX;
    const maxY = georef.originY + originShiftY;
    const maxX = minX + width * georef.pixelX * step;
    const minY = maxY + height * georef.pixelY * step;
    return {
      kind: "rgb",
      width,
      height,
      fullWidth: picked.full.getWidth(),
      fullHeight: picked.full.getHeight(),
      overview: picked.index,
      overviewCount: picked.count,
      cell: Math.abs(georef.pixelX * step),
      origin_x: Math.min(minX, maxX),
      origin_y: Math.min(minY, maxY),
      values: [],
      nodata,
      crs,
      wkt,
      georef,
      usedWorldFile,
      compression: compressionName(picked.image),
      rgba,
      bbox: [Math.min(minX, maxX), Math.min(minY, maxY), Math.max(minX, maxX), Math.max(minY, maxY)],
    };
  }

  const rasters = await picked.image.readRasters({
    window,
    width,
    height,
    samples: [0],
    interleave: false,
    pool: null,
  });
  const band = (Array.isArray(rasters) ? rasters[0] : rasters) as ArrayLike<number>;
  const values: number[] = [];
  let fill = 0;
  let seen = 0;
  for (let i = 0; i < width * height; i++) {
    const z = Number(band[i]);
    if (Number.isFinite(z) && (nodata == null || z !== nodata)) {
      values.push(z);
      fill += z;
      seen++;
    } else {
      values.push(Number.NaN);
    }
  }
  const mean = seen ? fill / seen : 0;
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) values[i] = mean;
  }
  const cell = Math.abs(georef.pixelX * step);
  const pixelIsArea = picked.image.pixelIsArea();
  const halfX = pixelIsArea ? georef.pixelX / 2 : 0;
  const halfY = pixelIsArea ? georef.pixelY / 2 : 0;
  const cornerX = georef.originX + originShiftX - halfX;
  const cornerY = georef.originY + originShiftY - halfY;
  const origin_x = georef.pixelX >= 0 ? cornerX : cornerX + srcW * georef.pixelX;
  const origin_y = georef.pixelY <= 0 ? cornerY + srcH * georef.pixelY : cornerY;
  const southUp: number[] = [];
  for (let r = height - 1; r >= 0; r--) {
    for (let c = 0; c < width; c++) southUp.push(values[r * width + c]);
  }
  return {
    kind: "dem",
    width,
    height,
    fullWidth: picked.full.getWidth(),
    fullHeight: picked.full.getHeight(),
    overview: picked.index,
    overviewCount: picked.count,
    cell,
    origin_x,
    origin_y,
    values: southUp,
    nodata,
    crs,
    wkt,
    georef,
    usedWorldFile,
    compression: compressionName(picked.image),
    bbox: [origin_x, origin_y, origin_x + width * cell, origin_y + height * cell],
  };
}

export async function readGeoTiffFile(file: Blob, options: RasterReadOptions = {}): Promise<RasterImport> {
  const tiff = await fromBlob(file);
  return readRaster(tiff, options, options.worldFileText ?? null);
}

export async function readGeoTiffBuffer(buffer: ArrayBuffer, options: RasterReadOptions = {}): Promise<RasterImport> {
  const tiff = await fromArrayBuffer(buffer);
  return readRaster(tiff, options, options.worldFileText ?? null);
}

export async function readGeoTiffUrl(url: string, options: RasterReadOptions = {}): Promise<RasterImport> {
  const tiff = await fromUrl(url, { allowFullFile: false });
  let world = options.worldFileText ?? null;
  try {
    const preview = await tiff.getImage(0);
    if (!georefFromImage(preview, preview) && !world) world = await fetchWorldFile(url);
  } catch {
    if (!world) world = await fetchWorldFile(url);
  }
  return readRaster(tiff, options, world);
}

export function isGeoTiffName(name: string): boolean {
  return /\.(tif|tiff|cog)$/i.test(name) || /\.cog\.tif$/i.test(name);
}
