import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readGeoTiffBuffer, readGeoTiffUrl } from "../src/io/geotiff.ts";
import { readCopcFile, readCopcUrl } from "../src/io/copc.ts";
import { canTransform, transformPoint } from "../src/crs.ts";
import { parseWorldFile } from "../src/io/worldfile.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
}

const demPath = path.join(root, "tests/fixtures/sample-dem-sirgas23s.tif");
const rgbPath = path.join(root, "tests/fixtures/sample-rgb-sirgas23s.tif");
const copcPath = path.join(root, "tests/fixtures/sample-cloud.copc.laz");

function asArrayBuffer(file) {
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

const dem = await readGeoTiffBuffer(asArrayBuffer(demPath), { maxDim: 64 });
check(dem.kind === "dem", `DEM kind ${dem.kind}`);
check(dem.crs === "EPSG:31983", `DEM CRS ${dem.crs}`);
check(dem.usedWorldFile === false, "DEM should not need a world file");
check(dem.width >= 8 && dem.height >= 8, `DEM size ${dem.width}x${dem.height}`);
check(dem.origin_x > 511000 && dem.origin_x < 513000, `DEM origin_x ${dem.origin_x}`);
check(dem.origin_y > 7810000 && dem.origin_y < 7813000, `DEM origin_y ${dem.origin_y}`);
check(dem.values.some((z) => z > 820), "DEM elevations missing");
check(Math.abs(dem.cell - 2) < 1e-6, `DEM cell ${dem.cell}`);

const rgb = await readGeoTiffBuffer(asArrayBuffer(rgbPath), { maxDim: 64 });
check(rgb.kind === "rgb", `RGB kind ${rgb.kind}`);
check(rgb.crs === "EPSG:31983", `RGB CRS ${rgb.crs}`);
check(Boolean(rgb.rgba && rgb.rgba.length === rgb.width * rgb.height * 4), "RGB pixels missing");
check(rgb.usedWorldFile === false, "RGB should not need a world file");

const world = parseWorldFile("2\n0\n0\n-2\n512001\n7811999\n");
check(world.pixelX === 2 && world.pixelY === -2, "world file parse");

check(canTransform("EPSG:31983", "EPSG:4326"), "SIRGAS to WGS84");
check(canTransform("EPSG:3089", "EPSG:4326"), "Kentucky to WGS84");
check(canTransform("EPSG:3857", "EPSG:4326"), "Web Mercator to WGS84");
check(canTransform("EPSG:4269", "EPSG:4326"), "NAD83 to WGS84");
const wgs = transformPoint({ x: 512000, y: 7812000 }, "EPSG:31983", "EPSG:4326");
check(wgs.x < -40 && wgs.x > -50 && wgs.y < -19 && wgs.y > -21, `SIRGAS lon/lat ${wgs.x},${wgs.y}`);
const back = transformPoint(wgs, "EPSG:4326", "EPSG:31983");
check(Math.hypot(back.x - 512000, back.y - 7812000) < 1, `roundtrip ${back.x},${back.y}`);

if (fs.existsSync(copcPath)) {
  const cloud = await readCopcFile(new Blob([fs.readFileSync(copcPath)]), { pointBudget: 4000, maxDepth: 5 });
  check(cloud.kept >= 3, `COPC kept ${cloud.kept}`);
  check(cloud.filePoints >= cloud.kept, "COPC file point count");
  check(cloud.loadedNodes >= 1, "COPC hierarchy nodes");
  check(cloud.crs === "EPSG:3089", `COPC CRS ${cloud.crs}`);
  check(cloud.loadedNodes >= 1, "COPC hierarchy nodes");
} else {
  errors.push("missing COPC fixture tests/fixtures/sample-cloud.copc.laz");
}

if (process.env.GEOCAD_LIVE === "1") {
  const cogUrl = "https://kyfromabove.s3.us-west-2.amazonaws.com/elevation/DEM/Phase2/N160E220_2023_DEM_Phase2_cog.tif";
  const liveDem = await readGeoTiffUrl(cogUrl, { maxDim: 96 });
  check(liveDem.kind === "dem", "live COG kind");
  check(liveDem.usedWorldFile === false, "live COG used a world file");
  check(liveDem.crs === "EPSG:3089" || liveDem.crs === "EPSG:3088", `live COG CRS ${liveDem.crs}`);
  const copcUrl = "https://kyfromabove.s3.us-west-2.amazonaws.com/elevation/PointCloud/Phase2/N160E220_LAS_Phase2.copc.laz";
  const liveCloud = await readCopcUrl(copcUrl, { pointBudget: 4000, maxDepth: 3 });
  check(liveCloud.kept >= 3, "live COPC points");
  check(liveCloud.loadedNodes >= 1, "live COPC nodes");
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("cog/copc fixtures ok");
