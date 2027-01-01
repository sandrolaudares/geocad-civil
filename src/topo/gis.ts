/** Intercâmbio QGIS, KML, Shapefile e CAR. */

import JSZip from "jszip";
import { geodeticToUtm } from "./geodesy";
import type { TopoState } from "./types";
import { qmlFill, qmlLine, qmlPoint, writeGeoPackage } from "./gpkg";

export function parcelKml(state: TopoState): string {
  const coords = state.vertices.map((v) => `${v.lon},${v.lat},${v.h}`).join(" ");
  const first = state.vertices[0];
  const closed = first ? `${coords} ${first.lon},${first.lat},${first.h}` : coords;
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${escapeXml(state.property.denominacao)}</name>
<Placemark><name>Perímetro</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${closed}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
${state.vertices.map((v) => `<Placemark><name>${escapeXml(v.code)}</name><Point><coordinates>${v.lon},${v.lat},${v.h}</coordinates></Point></Placemark>`).join("\n")}
</Document></kml>`;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function parseKml(text: string): { lon: number; lat: number; h: number }[] {
  const block = /<coordinates>([\s\S]*?)<\/coordinates>/.exec(text)?.[1] ?? "";
  return block
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const [lon, lat, h] = tok.split(",").map(Number);
      return { lon, lat, h: h || 0 };
    })
    .filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat));
}

function shpHeader(fileLengthWords: number, shapeType: number, box: number[]): ArrayBuffer {
  const buf = new ArrayBuffer(100);
  const v = new DataView(buf);
  v.setInt32(0, 9994, false);
  v.setInt32(24, fileLengthWords, false);
  v.setInt32(28, 1000, true);
  v.setInt32(32, shapeType, true);
  box.forEach((n, i) => v.setFloat64(36 + i * 8, n, true));
  return buf;
}

export function writePolygonShapefile(rings: { x: number; y: number }[][], prj: string): { shp: ArrayBuffer; shx: ArrayBuffer; dbf: ArrayBuffer; prj: string } {
  const records: ArrayBuffer[] = [];
  const index: { offset: number; length: number }[] = [];
  let offsetWords = 50;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  rings.forEach((ring, idx) => {
    const pts = ring[0] && (ring[0].x !== ring[ring.length - 1].x || ring[0].y !== ring[ring.length - 1].y) ? [...ring, ring[0]] : ring;
    pts.forEach((p) => {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    });
    const contentBytes = 4 + 32 + 4 + 4 + 4 + pts.length * 16;
    const rec = new ArrayBuffer(8 + contentBytes);
    const v = new DataView(rec);
    v.setInt32(0, idx + 1, false);
    v.setInt32(4, contentBytes / 2, false);
    v.setInt32(8, 5, true);
    v.setFloat64(12, Math.min(...pts.map((p) => p.x)), true);
    v.setFloat64(20, Math.min(...pts.map((p) => p.y)), true);
    v.setFloat64(28, Math.max(...pts.map((p) => p.x)), true);
    v.setFloat64(36, Math.max(...pts.map((p) => p.y)), true);
    v.setInt32(44, 1, true);
    v.setInt32(48, pts.length, true);
    v.setInt32(52, 0, true);
    pts.forEach((p, i) => {
      v.setFloat64(56 + i * 16, p.x, true);
      v.setFloat64(64 + i * 16, p.y, true);
    });
    records.push(rec);
    index.push({ offset: offsetWords, length: contentBytes / 2 });
    offsetWords += 4 + contentBytes / 2;
  });
  const shpBody = records.reduce((n, r) => n + r.byteLength, 0);
  const shp = new Uint8Array(100 + shpBody);
  shp.set(new Uint8Array(shpHeader(50 + shpBody / 2, 5, [minX, minY, maxX, maxY])), 0);
  let o = 100;
  for (const r of records) {
    shp.set(new Uint8Array(r), o);
    o += r.byteLength;
  }
  const shx = new Uint8Array(100 + index.length * 8);
  shx.set(new Uint8Array(shpHeader(50 + index.length * 4, 5, [minX, minY, maxX, maxY])), 0);
  const sv = new DataView(shx.buffer);
  index.forEach((rec, i) => {
    sv.setInt32(100 + i * 8, rec.offset, false);
    sv.setInt32(104 + i * 8, rec.length, false);
  });
  const dbf = writeDbf(rings.map((_, i) => String(i + 1)));
  return { shp: shp.buffer, shx: shx.buffer, dbf, prj };
}

function writeDbf(ids: string[]): ArrayBuffer {
  const headerLen = 32 + 32 + 1;
  const recLen = 1 + 10;
  const buf = new ArrayBuffer(headerLen + ids.length * recLen + 1);
  const v = new DataView(buf);
  const u = new Uint8Array(buf);
  u[0] = 3;
  v.setUint32(4, ids.length, true);
  v.setUint16(8, headerLen, true);
  v.setUint16(10, recLen, true);
  const name = "ID";
  for (let i = 0; i < name.length; i++) u[32 + i] = name.charCodeAt(i);
  u[32 + 11] = "C".charCodeAt(0);
  u[32 + 16] = 10;
  u[64] = 0x0d;
  ids.forEach((id, i) => {
    const start = headerLen + i * recLen;
    u[start] = 0x20;
    const text = id.padEnd(10, " ").slice(0, 10);
    for (let k = 0; k < 10; k++) u[start + 1 + k] = text.charCodeAt(k);
  });
  u[buf.byteLength - 1] = 0x1a;
  return buf;
}

export function readPolygonShapefile(shp: ArrayBuffer): { x: number; y: number }[][] {
  const v = new DataView(shp);
  const rings: { x: number; y: number }[][] = [];
  let offset = 100;
  while (offset + 8 <= shp.byteLength) {
    const contentWords = v.getInt32(offset + 4, false);
    const type = v.getInt32(offset + 8, true);
    if (type === 5) {
      const nParts = v.getInt32(offset + 44, true);
      const nPoints = v.getInt32(offset + 48, true);
      const ptsOff = offset + 52 + nParts * 4;
      const ring: { x: number; y: number }[] = [];
      for (let i = 0; i < nPoints; i++) {
        ring.push({ x: v.getFloat64(ptsOff + i * 16, true), y: v.getFloat64(ptsOff + i * 16 + 8, true) });
      }
      rings.push(ring);
    }
    offset += 8 + contentWords * 2;
  }
  return rings;
}

export async function exportQgisPackage(state: TopoState): Promise<Blob> {
  const zip = new JSZip();
  const verts = state.vertices.map((v) => {
    const utm = geodeticToUtm(v.lat, v.lon);
    return { ...v, e: utm.x, n: utm.y, zone: utm.zone };
  });
  const zone = verts[0]?.zone ?? 23;
  const crs = `EPSG:${31960 + zone}`;
  const geojson = (features: unknown[]) => JSON.stringify({ type: "FeatureCollection", crs: { type: "name", properties: { name: crs } }, features });
  zip.file(
    "vertices.geojson",
    geojson(verts.map((v) => ({ type: "Feature", properties: { codigo: v.code, tipo: v.kind, metodo: v.method, sigma_lat: v.sigmaLat, sigma_lon: v.sigmaLon }, geometry: { type: "Point", coordinates: [v.lon, v.lat, v.h] } }))),
  );
  const ring = state.vertices.map((v) => [v.lon, v.lat]);
  if (ring.length) ring.push(ring[0]);
  zip.file("parcela.geojson", geojson([{ type: "Feature", properties: { nome: state.property.denominacao }, geometry: { type: "Polygon", coordinates: [ring] } }]));
  zip.file(
    "limites.geojson",
    geojson(
      state.vertices.map((v, i) => {
        const n = state.vertices[(i + 1) % state.vertices.length];
        const nb = state.neighbours.find((x) => x.id === v.neighbourId);
        return { type: "Feature", properties: { limite: v.limit, confrontante: nb?.name ?? "" }, geometry: { type: "LineString", coordinates: [[v.lon, v.lat], [n.lon, n.lat]] } };
      }),
    ),
  );
  zip.file(
    "confrontantes.geojson",
    geojson(state.neighbours.map((n) => ({ type: "Feature", properties: { nome: n.name, documento: n.document, matricula: n.matricula, cns: n.cns }, geometry: { type: "Point", coordinates: [state.vertices[0]?.lon ?? 0, state.vertices[0]?.lat ?? 0] } }))),
  );
  const qgs = `<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>
<qgis version="3.34.0" projectname="GeoCAD Topo">
  <title>GeoCAD Topo — ${escapeXml(state.property.denominacao)}</title>
  <projectCrs><spatialrefsys><authid>EPSG:4674</authid></spatialrefsys></projectCrs>
  <layer-tree-group>
    <layer-tree-layer id="v" name="Vértices" source="./geocad-topo.gpkg|layername=vertices" providerKey="ogr" checked="Qt::Checked"/>
    <layer-tree-layer id="p" name="Parcela" source="./geocad-topo.gpkg|layername=parcela" providerKey="ogr" checked="Qt::Checked"/>
    <layer-tree-layer id="l" name="Limites" source="./geocad-topo.gpkg|layername=limites" providerKey="ogr" checked="Qt::Checked"/>
    <layer-tree-layer id="c" name="Confrontantes" source="./geocad-topo.gpkg|layername=confrontantes" providerKey="ogr" checked="Qt::Checked"/>
  </layer-tree-group>
</qgis>`;
  const gpkg = await writeGeoPackage([
    {
      name: "vertices",
      geometry: "POINT",
      srid: 4674,
      styleQml: qmlPoint("180,40,40,255"),
      features: state.vertices.map((v) => ({ geom: [[v.lon, v.lat]], props: { codigo: v.code, tipo: v.kind, metodo: v.method } })),
    },
    {
      name: "parcela",
      geometry: "POLYGON",
      srid: 4674,
      styleQml: qmlFill("40,120,70,80"),
      features: [{ geom: ring, props: { nome: state.property.denominacao } }],
    },
    {
      name: "limites",
      geometry: "LINESTRING",
      srid: 4674,
      styleQml: qmlLine("30,30,30,255"),
      features: state.vertices.map((v, i) => {
        const n = state.vertices[(i + 1) % state.vertices.length];
        return { geom: [[v.lon, v.lat], [n.lon, n.lat]], props: { limite: v.limit } };
      }),
    },
    {
      name: "confrontantes",
      geometry: "POINT",
      srid: 4674,
      styleQml: qmlPoint("40,70,160,255"),
      features: state.neighbours.map((n) => ({ geom: [[state.vertices[0]?.lon ?? 0, state.vertices[0]?.lat ?? 0]], props: { nome: n.name, matricula: n.matricula } })),
    },
  ]);
  zip.file("geocad-topo.gpkg", gpkg);
  zip.file("geocad-topo.qgs", qgs);
  const qgz = await zip.generateAsync({ type: "uint8array" });
  const out = new JSZip();
  out.file("geocad-topo.qgz", qgz);
  out.file("geocad-topo.gpkg", gpkg);
  out.file("LEIA-ME.txt", "Pacote QGIS do GeoCAD Topo. Abra geocad-topo.qgz. As camadas estão no GeoPackage geocad-topo.gpkg, em SIRGAS 2000, com estilos na tabela layer_styles.");
  out.file("geocad-topo.qgs", qgs);
  return out.generateAsync({ type: "blob" });
}

export async function exportCar(state: TopoState): Promise<Blob> {
  const ring = state.vertices.map((v) => {
    const u = geodeticToUtm(v.lat, v.lon);
    return { x: u.x, y: u.y };
  });
  const zone = geodeticToUtm(state.vertices[0].lat, state.vertices[0].lon).zone;
  const prj = `PROJCS["SIRGAS_2000_UTM_Zone_${zone}S",GEOGCS["SIRGAS 2000",DATUM["Sistema_de_Referencia_Geocentrico_para_las_AmericaS_2000",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",${(zone - 1) * 6 - 180 + 3}],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",10000000],UNIT["metre",1]]`;
  const files = writePolygonShapefile([ring], prj);
  const zip = new JSZip();
  zip.file("AREA_IMOVEL.shp", files.shp);
  zip.file("AREA_IMOVEL.shx", files.shx);
  zip.file("AREA_IMOVEL.dbf", files.dbf);
  zip.file("AREA_IMOVEL.prj", files.prj);
  zip.file("CAR.txt", `Imóvel: ${state.property.denominacao}\nMunicípio: ${state.property.municipio}/${state.property.uf}\nCamada: AREA_IMOVEL\n`);
  return zip.generateAsync({ type: "blob" });
}

export async function importCarOrShp(file: File): Promise<{ x: number; y: number }[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".zip")) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const shpName = Object.keys(zip.files).find((n) => n.toLowerCase().endsWith(".shp"));
    if (!shpName) throw new Error("ZIP sem shapefile");
    const rings = readPolygonShapefile(await zip.file(shpName)!.async("arraybuffer"));
    if (!rings[0]) throw new Error("shapefile sem polígono");
    return rings[0];
  }
  if (name.endsWith(".shp")) return readPolygonShapefile(await file.arrayBuffer())[0] ?? [];
  if (name.endsWith(".kml")) {
    const pts = parseKml(await file.text());
    return pts.map((p) => ({ x: p.lon, y: p.lat }));
  }
  throw new Error("use SHP, ZIP de shapefile/CAR ou KML");
}
