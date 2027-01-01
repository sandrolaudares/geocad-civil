import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
const fixtures = join(root, "tests/fixtures");

function ensureFixtures() {
  const needed = ["dem-sirgas-cog.tif", "dem-sirgas-deflate.tif", "dem-sirgas-lzw.tif", "rgb-sirgas-jpeg.tif", "sample-sirgas.copc.laz"];
  if (needed.every((name) => existsSync(join(fixtures, name)))) return;
  const cog = spawnSync("python3", [join(root, "scripts/write-sample-cog.py")], { stdio: "inherit" });
  const copc = spawnSync("python3", [join(root, "scripts/write-sample-copc.py")], { stdio: "inherit" });
  if (cog.status !== 0 || copc.status !== 0) throw new Error("failed to generate fixtures");
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function rangeServer(dir) {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url || "/").split("?")[0].replace(/^\//, ""));
    const file = join(dir, name);
    if (!file.startsWith(dir) || !existsSync(file)) {
      res.writeHead(404);
      res.end("missing");
      return;
    }
    const data = readFileSync(file);
    const range = req.headers.range;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Accept-Ranges", "bytes");
    if (range) {
      const match = /bytes=(\d+)-(\d+)?/.exec(range);
      const start = Number(match?.[1] || 0);
      const end = match?.[2] ? Number(match[2]) : data.length - 1;
      const slice = data.subarray(start, end + 1);
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${start + slice.length - 1}/${data.length}`,
        "Content-Length": slice.length,
        "Content-Type": "application/octet-stream",
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { "Content-Length": data.length });
    res.end(data);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

ensureFixtures();

const { readGeoTiff } = await import("../src/io/geotiff-import.ts");
const { readCopc, looksLikeCopc } = await import("../src/io/copc-import.ts");
const { transformPoint, canTransform, epsgFromWkt, normalizeCrs } = await import("../src/crs.ts");
const { parseWorldFile } = await import("../src/io/worldfile.ts");

const cogPath = join(fixtures, "dem-sirgas-cog.tif");
const cogBytes = readFileSync(cogPath);
assert(!existsSync(cogPath.replace(/\.tif$/, ".tfw")), "fixture must not ship a world file");

const dem = await readGeoTiff(cogBytes.buffer.slice(cogBytes.byteOffset, cogBytes.byteOffset + cogBytes.byteLength), "dem-sirgas-cog.tif");
assert(dem.kind === "dem", "COG DEM kind");
assert(dem.crs === "EPSG:31983", `COG CRS ${dem.crs}`);
assert(dem.usedWorldFile === false, "COG must not need a world file");
assert(dem.imageCount >= 2, `COG overview count ${dem.imageCount}`);
assert(dem.points.length >= 3, "COG DEM points");
assert(Math.abs(dem.points[0].x - 500000) < 200, `COG easting ${dem.points[0].x}`);
assert(Math.abs(dem.bounds.minY - 7800000) < 5, `COG south ${dem.bounds.minY}`);
assert(dem.nodata === -9999, `nodata ${dem.nodata}`);
assert(dem.points.every((p) => p.z !== -9999), "nodata cells skipped");

for (const name of ["dem-sirgas-deflate.tif", "dem-sirgas-lzw.tif"]) {
  const bytes = readFileSync(join(fixtures, name));
  const loaded = await readGeoTiff(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), name);
  assert(loaded.kind === "dem" && loaded.crs === "EPSG:31983" && loaded.points.length >= 3, `${name} DEM`);
}

const rgbBytes = readFileSync(join(fixtures, "rgb-sirgas-jpeg.tif"));
const rgb = await readGeoTiff(rgbBytes.buffer.slice(rgbBytes.byteOffset, rgbBytes.byteOffset + rgbBytes.byteLength), "rgb-sirgas-jpeg.tif");
assert(rgb.kind === "rgb", "JPEG GeoTIFF is imagery");
assert(rgb.crs === "EPSG:31983", "JPEG CRS");
assert(rgb.bounds.maxX > rgb.bounds.minX, "JPEG bounds");

const copcBytes = readFileSync(join(fixtures, "sample-sirgas.copc.laz"));
assert(looksLikeCopc(copcBytes), "COPC info VLR");
const cloud = await readCopc(copcBytes, "sample-sirgas.copc.laz", { pointBudget: 80 });
assert(cloud.crs === "EPSG:31983", `COPC CRS ${cloud.crs}`);
assert(cloud.count === 180, `COPC count ${cloud.count}`);
assert(cloud.kept <= 80, `COPC budget ${cloud.kept}`);
assert(cloud.loadedNodes < cloud.totalNodes, `LOD loaded ${cloud.loadedNodes}/${cloud.totalNodes}`);
assert(cloud.ground, "ground class used");
assert(cloud.points.every((p) => p.x > 500000 && p.y > 7800000), "COPC coordinates");

const world = parseWorldFile("2\n0\n0\n-2\n500001\n7800127\n");
assert(world.pixelX === 2 && world.originY === 7800127, "world file parse");

assert(canTransform("EPSG:31983", "EPSG:4326"), "SIRGAS to WGS84");
assert(canTransform("EPSG:31978", "EPSG:31983"), "SIRGAS north to south");
assert(canTransform("EPSG:3857", "EPSG:4326"), "Web Mercator");
const wgs = transformPoint({ x: 500000, y: 7800000 }, "EPSG:31983", "EPSG:4326");
assert(Math.abs(wgs.x + 45) < 0.2 && wgs.y < 0, `UTM 23S origin ${wgs.x},${wgs.y}`);
const oregon = 'PROJCS["NAD83 / Oregon LCC (m)",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic_2SP"],PARAMETER["standard_parallel_1",43],PARAMETER["standard_parallel_2",45.5],PARAMETER["latitude_of_origin",41.75],PARAMETER["central_meridian",-120.5],PARAMETER["false_easting",400000],PARAMETER["false_northing",0],UNIT["metre",1]]';
assert(canTransform(oregon, "EPSG:4326"), "Oregon LCC WKT");
const autzenWkt = 'COMPD_CS["NAD83 / Oregon GIC Lambert (ft) + NAVD88 height (ftUS)",PROJCS["NAD83 / Oregon GIC Lambert (ft)",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],AUTHORITY["EPSG","6269"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4269"]],PROJECTION["Lambert_Conformal_Conic_2SP"],PARAMETER["latitude_of_origin",41.75],PARAMETER["central_meridian",-120.5],PARAMETER["standard_parallel_1",43],PARAMETER["standard_parallel_2",45.5],PARAMETER["false_easting",1312335.958],PARAMETER["false_northing",0],UNIT["foot",0.3048,AUTHORITY["EPSG","9002"]],AUTHORITY["EPSG","2992"]],VERT_CS["NAVD88 height (ftUS)",VERT_DATUM["North American Vertical Datum 1988",2005,AUTHORITY["EPSG","5103"]],UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]],AUTHORITY["EPSG","6360"]]]';
assert(epsgFromWkt(autzenWkt) === "EPSG:2992", `Autzen EPSG ${epsgFromWkt(autzenWkt)}`);
assert(canTransform(normalizeCrs(autzenWkt), "EPSG:4326"), "Autzen WKT reprojects");

const { server, port } = await rangeServer(fixtures);
try {
  const remoteDem = await readGeoTiff(`http://127.0.0.1:${port}/dem-sirgas-cog.tif`, "remote-cog");
  assert(remoteDem.crs === "EPSG:31983" && remoteDem.points.length >= 3, "remote COG");
  const remoteCloud = await readCopc(`http://127.0.0.1:${port}/sample-sirgas.copc.laz`, "remote-copc", { pointBudget: 60 });
  assert(remoteCloud.kept <= 60 && remoteCloud.crs === "EPSG:31983", "remote COPC");
} finally {
  server.close();
}

console.log("cog/copc ok", {
  demPoints: dem.points.length,
  overview: `${dem.overview + 1}/${dem.imageCount}`,
  copcKept: cloud.kept,
  copcNodes: `${cloud.loadedNodes}/${cloud.totalNodes}`,
});
