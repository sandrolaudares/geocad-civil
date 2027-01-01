import { writeArrayBuffer } from "geotiff";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "tests/fixtures");
fs.mkdirSync(dir, { recursive: true });

const width = 32;
const height = 32;
const values = new Float32Array(width * height);
for (let r = 0; r < height; r++) {
  for (let c = 0; c < width; c++) {
    const dx = c - 16;
    const dy = r - 16;
    values[r * width + c] = 820 + 18 * Math.exp(-(dx * dx + dy * dy) / 40) + 0.15 * c;
  }
}

const dem = writeArrayBuffer(values, {
  width,
  height,
  ModelTiepoint: [0, 0, 0, 512000, 7812000, 0],
  ModelPixelScale: [2, 2, 0],
  ProjectedCSTypeGeoKey: 31983,
  GTModelTypeGeoKey: 1,
  GTRasterTypeGeoKey: 1,
  GeographicTypeGeoKey: 4674,
  GDAL_NODATA: "-9999",
  SampleFormat: [3],
  BitsPerSample: [32],
});
fs.writeFileSync(path.join(dir, "sample-dem-sirgas23s.tif"), Buffer.from(dem));

const rgb = new Uint8Array(width * height * 3);
for (let i = 0; i < width * height; i++) {
  rgb[i * 3] = 40 + (i % width) * 4;
  rgb[i * 3 + 1] = 90 + Math.floor(i / width) * 3;
  rgb[i * 3 + 2] = 70;
}
const image = writeArrayBuffer(rgb, {
  width,
  height,
  SamplesPerPixel: [3],
  PhotometricInterpretation: 2,
  ModelTiepoint: [0, 0, 0, 512000, 7812000, 0],
  ModelPixelScale: [2, 2, 0],
  ProjectedCSTypeGeoKey: 31983,
  GTModelTypeGeoKey: 1,
  GTRasterTypeGeoKey: 1,
});
fs.writeFileSync(path.join(dir, "sample-rgb-sirgas23s.tif"), Buffer.from(image));
console.log("wrote GeoTIFF fixtures");
