#!/usr/bin/env node
/** Sample Copernicus GLO-30 over a UTM grid. Used when PBH contour WFS is unreachable. */
import { readFileSync, writeFileSync } from "node:fs";
import { fromArrayBuffer } from "geotiff";
import proj4 from "proj4";

const tifPath = process.argv[2];
const outPath = process.argv[3];
const originE = Number(process.argv[4]);
const originN = Number(process.argv[5]);
const maxE = Number(process.argv[6]);
const maxN = Number(process.argv[7]);
const cell = Number(process.argv[8] || 10);

proj4.defs("EPSG:31983", "+proj=utm +zone=23 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:4326", "+proj=longlat +datum=WGS84 +no_defs");

const buf = readFileSync(tifPath);
const tiff = await fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const image = await tiff.getImage();
const width = image.getWidth();
const height = image.getHeight();
const [west, south, east, north] = image.getBoundingBox();
const rasters = await image.readRasters();
const band = rasters[0];

function sampleLonLat(lon, lat) {
  const fx = ((lon - west) / (east - west)) * (width - 1);
  const fy = ((north - lat) / (north - south)) * (height - 1);
  const x0 = Math.max(0, Math.min(width - 2, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(height - 2, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));
  const v = (x, y) => Number(band[y * width + x]);
  return v(x0, y0) * (1 - tx) * (1 - ty) + v(x0 + 1, y0) * tx * (1 - ty) + v(x0, y0 + 1) * (1 - tx) * ty + v(x0 + 1, y0 + 1) * tx * ty;
}

const cols = Math.max(2, Math.ceil((maxE - originE) / cell) + 1);
const rows = Math.max(2, Math.ceil((maxN - originN) / cell) + 1);
const z = [];
for (let r = 0; r < rows; r++) {
  const n = originN + r * cell;
  for (let c = 0; c < cols; c++) {
    const e = originE + c * cell;
    const [lon, lat] = proj4("EPSG:31983", "EPSG:4326", [e, n]);
    z.push(Math.round(sampleLonLat(lon, lat) * 100) / 100);
  }
}
const finite = z.filter((v) => Number.isFinite(v));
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
    source: "copernicus-glo30",
  }),
);
console.log(JSON.stringify({ cols, rows, minZ: Math.min(...finite), maxZ: Math.max(...finite), samples: z.length }));
