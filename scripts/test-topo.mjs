import { readFileSync } from "node:fs";
import { geodeticToLtm, geodeticToUtm, ltmToGeodetic, sad69ToSirgas, sglArea, sirgasToSad69 } from "../src/topo/geodesy.ts";
import { applyNtv2Forward, parseNtv2 } from "../src/topo/ntv2.ts";
import { computeTraverse } from "../src/topo/traverse.ts";
import { detectAndParse, parseLeicaGsi } from "../src/topo/parsers.ts";
import { parseRinexObs, rinexQuality } from "../src/topo/rinex.ts";
import { parsePppText } from "../src/topo/ppp.ts";
import { exportSigefOds, importSigefOds } from "../src/topo/ods.ts";
import { fictitiousTopo, SAMPLE_RINEX } from "../src/topo/sample.ts";
import { validateSigef } from "../src/topo/validate.ts";
import { memorialText } from "../src/topo/documents.ts";
import { splitByArea } from "../src/topo/divide.ts";
import { precisionLimit, vertexCode } from "../src/topo/codes.ts";

let failed = 0;
function check(name, cond, detail = "") {
  if (!cond) {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  } else console.log(`ok ${name}`);
}

const chapecoSad = { lat: -27.137082111, lon: -52.598990861, h: 743.078 };
const sirgas = sad69ToSirgas(chapecoSad);
check("SAD69→SIRGAS ProGrid lat", Math.abs(sirgas.lat - -27.137565741) < 2e-6, String(sirgas.lat));
check("SAD69→SIRGAS ProGrid lon", Math.abs(sirgas.lon - -52.599506734) < 2e-6, String(sirgas.lon));
check("SAD69→SIRGAS ProGrid h", Math.abs(sirgas.h - 744.24) < 0.02, String(sirgas.h));
const back = sirgasToSad69(sirgas);
check("SIRGAS→SAD69 ida e volta", Math.abs(back.lat - chapecoSad.lat) < 1e-8);

const grid = parseNtv2(readFileSync(new URL("../public/grids/SAD69_003.GSB", import.meta.url)).buffer, "SAD69");
const shifted = applyNtv2Forward(grid, -19.9, -43.9);
check("grade SAD69 ProGrid", shifted && Math.abs(shifted.lat - -19.900468738) < 2e-8 && Math.abs(shifted.lon - -43.900428528) < 2e-8, JSON.stringify(shifted));

const ltm = geodeticToLtm(-19.9, -43.9);
const ltmBack = ltmToGeodetic(ltm.x, ltm.y, ltm.zone, true);
check("LTM ida e volta", Math.abs(ltmBack.lat - -19.9) < 1e-8 && Math.abs(ltmBack.lon - -43.9) < 1e-8, JSON.stringify({ ltm, ltmBack }));
check("LTM k0 e origem", ltm.lon0 === -43.5 && ltm.x > 200000 - 60000 && ltm.x < 200000 + 60000);

const square = [
  { lat: -19.9, lon: -43.9, h: 800 },
  { lat: -19.9, lon: -43.899, h: 800 },
  { lat: -19.901, lon: -43.899, h: 800 },
  { lat: -19.901, lon: -43.9, h: 800 },
];
const sgl = sglArea(square);
check("área SGL positiva", sgl.areaM2 > 10000 && sgl.perimeterM > 400, JSON.stringify(sgl));

const trav = computeTraverse({
  kind: "fechada",
  method: "bowditch",
  start: { id: "A", x: 1000, y: 1000, z: 0 },
  startAzimuth: 0,
  legs: [
    { hzDeg: 180, distance: 100, to: "B" },
    { hzDeg: 270, distance: 100, to: "C" },
    { hzDeg: 270, distance: 100, to: "D" },
    { hzDeg: 270, distance: 100.02, to: "A" },
  ],
});
check("poligonal fecha", Math.hypot(trav.points.at(-1).x - 1000, trav.points.at(-1).y - 1000) < 1e-6);
check("Bowditch reduz erro", trav.linearMisclosure > 0);

const gsi = parseLeicaGsi("110001+00000001 81..00+000123456 82..00+000654321 83..00+000012340\n");
check("GSI coordenadas", gsi.points.length === 1 && Math.abs(gsi.points[0].x - 123.456) < 1e-6);

const csv = detectAndParse("pontos.csv", "id,x,y,z\nP1,10,20,3\n");
check("CSV", csv.points[0].id === "P1" && csv.points[0].x === 10);

const obs = parseRinexObs(SAMPLE_RINEX);
const q = rinexQuality(obs);
check("RINEX épocas", q.epochs >= 1 && q.satellites >= 4, JSON.stringify(q));

const ppp = parsePppText("Latitude: -19 54 00,0000\nLongitude: -43 54 00,0000\nAltitude geométrica: 812,34\nSigma latitude: 0,012\nSigma longitude: 0,015\nSigma altitude: 0,030\n");
check("PPP", Math.abs(ppp.lat + 19.9) < 1e-6 && ppp.sigmaLat === 0.012);

const sample = fictitiousTopo();
check("amostra fictícia", sample.fictitious && sample.vertices.length >= 19);
const issues = validateSigef(sample);
check("amostra sem erro de código", !issues.some((i) => i.level === "erro" && i.message.includes("Código")), issues.filter((i) => i.level === "erro").map((i) => i.message).join(" | "));

const ods = await exportSigefOds(sample);
const round = await importSigefOds(await ods.arrayBuffer());
check("ODS ida e volta", round.vertices.length === sample.vertices.length && round.vertices[0].code === sample.vertices[0].code);

const memorial = memorialText(sample);
check("memorial INCRA", memorial.includes("MEMORIAL DESCRITIVO") && memorial.includes("SIRGAS 2000") && memorial.includes("FICTÍCIO"));

const ring = sample.vertices.map((v) => geodeticToUtm(v.lat, v.lon));
const split = splitByArea(ring, 20000);
check("divisão por área", split.left.length >= 3 && split.right.length >= 3);

check("código de vértice", vertexCode("GVSL", "M", 12) === "GVSL-M-12");
check("precisão LA", precisionLimit("PG1", "LA1", "M") === 0.5);
check("precisão LN", precisionLimit("PG4", "LN1", "P") === 3);

const { parseIdex, parseTrimbleDc, parseDbxSqlite } = await import("../src/topo/collectors.ts");
const idex = parseIdex(`HEADER\nDATABASE\nPOINTS(PointNo, PointID, East, North, Elevation, Code, Date, CLASS)\n1, "M1", 600000.1, 7800000.2, 810.5, "MARCO", 01-01-2026/10:00:00.0, MEAS;\nEND DATABASE\n`);
check("IDX/IDEX", idex.points[0].id === "M1" && Math.abs(idex.points[0].x - 600000.1) < 1e-6);

const dc = parseTrimbleDc(`69NM${"M1".padEnd(16)}${"7800000.200".padStart(16)}${"600000.100".padStart(16)}${"810.500".padStart(16)}${"MARCO".padEnd(16)}\n`);
check("DC 10.70", dc.points[0]?.id === "M1" && Math.abs((dc.points[0]?.x ?? 0) - 600000.1) < 1e-3, JSON.stringify(dc.points[0]));

const initSqlJs = (await import("sql.js")).default;
const SQL = await initSqlJs({ locateFile: (file) => new URL(`../node_modules/sql.js/dist/${file}`, import.meta.url).href });
const db = new SQL.Database();
db.run("CREATE TABLE Points (Name TEXT, East REAL, North REAL, Height REAL, Code TEXT)");
db.run("INSERT INTO Points VALUES ('M2', 600010, 7800010, 811, 'DIV')");
const sqliteBytes = db.export();
db.close();
const dbx = await parseDbxSqlite(sqliteBytes);
check("DBX SQLite", dbx.points[0]?.id === "M2" && dbx.points[0]?.x === 600010);

const { processStaticBaseline } = await import("../src/topo/gnss.ts");
const baseObs = parseRinexObs(readFileSync("tests/fixtures/rbmc/mgbh-2026341-20min.26o", "utf8"));
const roverObs = parseRinexObs(readFileSync("tests/fixtures/rbmc/mgjp-2026341-20min.26o", "utf8"));
const navText = readFileSync("tests/fixtures/rbmc/brdc-2026341.26n", "utf8");
check("RINEX RBMC tipos", baseObs.header.obsTypes.includes("L2") && baseObs.epochs.length === 80);
const fix = processStaticBaseline(baseObs, roverObs, navText, baseObs.header.approx);
const official = { x: 4320163.287 - 4320741.8192, y: -4166849.068 + 4161560.4725, z: -2152574.5377 + 2161984.2456 };
const baselineErr = Math.hypot(fix.baseline.x - official.x, fix.baseline.y - official.y, fix.baseline.z - official.z);
check("linha de base RBMC", baselineErr < 1.5 && (fix.status === "fixed" || fix.status === "float") && fix.dualFrequency, `${fix.status} erro ${baselineErr.toFixed(3)} m razão ${fix.ratio.toFixed(2)}`);
console.log(`RBMC MGBH-MGJP ${fix.status} erro ${baselineErr.toFixed(3)} m razão ${fix.ratio.toFixed(2)} sigma ${fix.sigmaM}`);

const { writeGeoPackage } = await import("../src/topo/gpkg.ts");
const gpkg = await writeGeoPackage([{ name: "vertices", geometry: "POINT", srid: 4674, styleQml: "<qgis/>", features: [{ geom: [[-43.9, -19.9]], props: { codigo: "M1" } }] }]);
const gdb = new SQL.Database(gpkg);
const styles = gdb.exec("SELECT f_table_name, useAsDefault FROM layer_styles");
const magic = String.fromCharCode(...gpkg.slice(0, 15));
gdb.close();
check("GeoPackage", magic === "SQLite format 3" && styles[0]?.values?.[0]?.[0] === "vertices");

const { incraPlanDwg } = await import("../src/topo/plan.ts");
const dwg = incraPlanDwg(sample);
check("DWG da planta INCRA", dwg.length > 200 && dwg[0] === 0x41 && dwg[1] === 0x43, `bytes ${dwg.length}`);

if (failed) {
  console.error(`${failed} testes falharam`);
  process.exit(1);
}
console.log("topo ok");
