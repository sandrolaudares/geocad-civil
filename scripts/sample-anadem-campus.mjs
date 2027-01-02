#!/usr/bin/env node
/** Sample ANADEM bare-earth DTM over a UTM grid using HTTP range requests. */
import { writeFileSync } from "node:fs";
import { fromUrl } from "geotiff";
import proj4 from "proj4";

const url = process.argv[2];
const outPath = process.argv[3];
const originE = Number(process.argv[4]);
const originN = Number(process.argv[5]);
const maxE = Number(process.argv[6]);
const maxN = Number(process.argv[7]);
const cell = Number(process.argv[8] || 10);

proj4.defs("EPSG:31983", "+proj=utm +zone=23 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:4326", "+proj=longlat +datum=WGS84 +no_defs");

const tiff = await fromUrl(url);
const image = await tiff.getImage();
const width = image.getWidth();
const height = image.getHeight();
const [west, south, east, north] = image.getBoundingBox();

function lonLatToPixel(lon, lat) {
  const x = Math.round(((lon - west) / (east - west)) * (width - 1));
  const y = Math.round(((north - lat) / (north - south)) * (height - 1));
  return [Math.max(0, Math.min(width - 1, x)), Math.max(0, Math.min(height - 1, y))];
}

const corners = [
  proj4("EPSG:31983", "EPSG:4326", [originE, originN]),
  proj4("EPSG:31983", "EPSG:4326", [maxE, originN]),
  proj4("EPSG:31983", "EPSG:4326", [originE, maxN]),
  proj4("EPSG:31983", "EPSG:4326", [maxE, maxN]),
];
const xs = corners.map(([lon, lat]) => lonLatToPixel(lon, lat)[0]);
const ys = corners.map(([lon, lat]) => lonLatToPixel(lon, lat)[1]);
const x0 = Math.max(0, Math.min(...xs) - 2);
const y0 = Math.max(0, Math.min(...ys) - 2);
const x1 = Math.min(width, Math.max(...xs) + 3);
const y1 = Math.min(height, Math.max(...ys) + 3);
const rasters = await image.readRasters({ window: [x0, y0, x1, y1] });
const band = rasters[0];
const ww = x1 - x0;
const hh = y1 - y0;

function sampleLonLat(lon, lat) {
  const [px, py] = lonLatToPixel(lon, lat);
  const lx = Math.max(0, Math.min(ww - 1, px - x0));
  const ly = Math.max(0, Math.min(hh - 1, py - y0));
  const v = Number(band[ly * ww + lx]);
  return Number.isFinite(v) && v > -1000 ? v : NaN;
}

const cols = Math.max(2, Math.ceil((maxE - originE) / cell) + 1);
const rows = Math.max(2, Math.ceil((maxN - originN) / cell) + 1);
const z = [];
for (let r = 0; r < rows; r++) {
  const n = originN + r * cell;
  for (let c = 0; c < cols; c++) {
    const e = originE + c * cell;
    const [lon, lat] = proj4("EPSG:31983", "EPSG:4326", [e, n]);
    const value = sampleLonLat(lon, lat);
    z.push(Number.isFinite(value) ? Math.round(value * 100) / 100 : 0);
  }
}
const finite = z.filter((v) => v > 0);
if (finite.length < 10) throw new Error("ANADEM sample too small");
writeFileSync(
  outPath,
  JSON.stringify({
    cell,
    cols,
    rows,
    originE,
    originN,
    minZ: Math.min(...finite),
    maxZ: Math.max(...finite),
    z,
    source: "anadem",
  }),
);
console.log(JSON.stringify({ cols, rows, minZ: Math.min(...finite), maxZ: Math.max(...finite), window: [x0, y0, x1, y1] }));
