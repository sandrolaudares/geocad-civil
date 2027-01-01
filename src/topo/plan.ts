import { dms, geodeticToUtm, sglArea } from "./geodesy";
import type { TopoState } from "./types";
import { buildPdfPages, MM_TO_PT, pdfLine, pdfPolyline, pdfRect, pdfText, type PdfPage } from "../io/pdf";
import { ACadVersion, CadDocument, DwgWriter, Line, LwPolyline, LwPolylineVertex, TextEntity, XY as CadXY, XYZ } from "@node-projects/acad-ts";

export function incraPlanPdf(state: TopoState): Uint8Array {
  const verts = state.vertices;
  if (verts.length < 3) throw new Error("planta exige vértices");
  const utm = verts.map((v) => ({ v, u: geodeticToUtm(v.lat, v.lon) }));
  const xs = utm.map((p) => p.u.x);
  const ys = utm.map((p) => p.u.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const sgl = sglArea(verts.map((v) => ({ lat: v.lat, lon: v.lon, h: v.h })));
  const pageW = 420;
  const pageH = 297;
  const pt = (mm: number) => mm * MM_TO_PT;
  const commands: string[] = [];
  commands.push(pdfRect(pt(8), pt(8), pt(404), pt(281)));
  commands.push(pdfText(pt(14), pt(278), 11, "PLANTA DE GEORREFERENCIAMENTO - MODELO INCRA"));
  if (state.fictitious) commands.push(pdfText(pt(14), pt(272), 8, "PROJETO FICTICIO - NAO E IMOVEL REAL"));
  commands.push(pdfText(pt(14), pt(266), 8, `${state.property.denominacao} - ${state.property.municipio}/${state.property.uf}`));

  const map = { x: 14, y: 28, w: 230, h: 228 };
  commands.push(pdfRect(pt(map.x), pt(map.y), pt(map.w), pt(map.h)));
  const sx = (map.w - 16) / Math.max(maxX - minX, 1);
  const sy = (map.h - 16) / Math.max(maxY - minY, 1);
  const s = Math.min(sx, sy);
  const X = (x: number) => pt(map.x + 8 + (x - minX) * s);
  const Y = (y: number) => pt(map.y + 8 + (y - minY) * s);
  const ring = utm.map((p) => ({ x: X(p.u.x), y: Y(p.u.y) }));
  commands.push(pdfPolyline(ring, true));
  utm.forEach((p) => commands.push(pdfText(X(p.u.x) + 2, Y(p.u.y) + 2, 5, p.v.code)));
  for (let i = 0; i <= 4; i++) {
    const gx = pt(map.x + (map.w * i) / 4);
    const gy = pt(map.y + (map.h * i) / 4);
    commands.push(pdfLine(gx, pt(map.y), gx, pt(map.y + map.h)));
    commands.push(pdfLine(pt(map.x), gy, pt(map.x + map.w), gy));
  }
  commands.push(pdfText(pt(map.x + map.w - 12), pt(map.y + map.h - 8), 10, "N"));
  commands.push(pdfLine(pt(map.x + map.w - 10), pt(map.y + map.h - 16), pt(map.x + map.w - 10), pt(map.y + map.h - 4)));

  commands.push(pdfText(pt(14), pt(20), 7, `Area SGL: ${sgl.areaHa.toFixed(4)} ha   Perimetro: ${sgl.perimeterM.toFixed(2)} m   SIRGAS 2000 / UTM`));
  commands.push(pdfText(pt(14), pt(14), 7, `Responsavel: ${state.property.technicalName}   ART: ${state.property.art}   CREA: ${state.property.crea}`));

  let ty = 258;
  commands.push(pdfText(pt(252), pt(ty), 8, "QUADRO DE COORDENADAS"));
  ty -= 6;
  commands.push(pdfText(pt(252), pt(ty), 6, "Codigo   Lat   Long   E   N   sLat  sLon"));
  verts.forEach((v) => {
    ty -= 5.2;
    const u = geodeticToUtm(v.lat, v.lon);
    commands.push(pdfText(pt(252), pt(ty), 5, `${v.code}  ${dms(v.lat, 1)}  ${dms(v.lon, 1)}  ${u.x.toFixed(1)}  ${u.y.toFixed(1)}  ${v.sigmaLat.toFixed(2)}  ${v.sigmaLon.toFixed(2)}`));
  });
  ty -= 8;
  commands.push(pdfText(pt(252), pt(ty), 8, "CONFRONTANTES"));
  state.neighbours.forEach((n) => {
    ty -= 5;
    commands.push(pdfText(pt(252), pt(ty), 6, `${n.name}  Mat. ${n.matricula}  CNS ${n.cns}`));
  });
  commands.push(pdfRect(pt(252), pt(16), pt(150), pt(42)));
  commands.push(pdfText(pt(256), pt(52), 7, "Croqui de situacao"));
  commands.push(pdfText(pt(256), pt(46), 6, `${state.property.municipio}/${state.property.uf}`));
  const page: PdfPage = { widthMm: pageW, heightMm: pageH, commands };
  return buildPdfPages([page]);
}

export function incraPlanDwg(state: TopoState): Uint8Array {
  const verts = state.vertices;
  if (verts.length < 3) throw new Error("planta exige vértices");
  const doc = new CadDocument();
  if (doc.header) doc.header.version = ACadVersion.AC1024;
  const space = doc.modelSpace;
  if (!space) throw new Error("DWG sem espaço do modelo");
  const addText = (x: number, y: number, height: number, value: string) => {
    const text = new TextEntity();
    text.insertPoint = new XYZ(x, y, 0);
    text.height = height;
    text.value = value;
    space.entities.add(text);
  };
  const addLine = (x1: number, y1: number, x2: number, y2: number) => {
    space.entities.add(new Line(new XYZ(x1, y1, 0), new XYZ(x2, y2, 0)));
  };
  // Folha A3 em milímetros, mesmo arranjo da planta PDF.
  addLine(8, 8, 412, 8);
  addLine(412, 8, 412, 289);
  addLine(412, 289, 8, 289);
  addLine(8, 289, 8, 8);
  addText(14, 278, 4, "PLANTA DE GEORREFERENCIAMENTO - MODELO INCRA");
  if (state.fictitious) addText(14, 272, 3, "PROJETO FICTICIO - NAO E IMOVEL REAL");
  addText(14, 266, 3, `${state.property.denominacao} - ${state.property.municipio}/${state.property.uf}`);
  const utm = verts.map((v) => ({ v, u: geodeticToUtm(v.lat, v.lon) }));
  const minX = Math.min(...utm.map((p) => p.u.x));
  const maxX = Math.max(...utm.map((p) => p.u.x));
  const minY = Math.min(...utm.map((p) => p.u.y));
  const maxY = Math.max(...utm.map((p) => p.u.y));
  const map = { x: 14, y: 28, w: 230, h: 228 };
  addLine(map.x, map.y, map.x + map.w, map.y);
  addLine(map.x + map.w, map.y, map.x + map.w, map.y + map.h);
  addLine(map.x + map.w, map.y + map.h, map.x, map.y + map.h);
  addLine(map.x, map.y + map.h, map.x, map.y);
  const s = Math.min((map.w - 16) / Math.max(maxX - minX, 1), (map.h - 16) / Math.max(maxY - minY, 1));
  const X = (x: number) => map.x + 8 + (x - minX) * s;
  const Y = (y: number) => map.y + 8 + (y - minY) * s;
  const ring = utm.map((p) => new LwPolylineVertex(new CadXY(X(p.u.x), Y(p.u.y))));
  const poly = new LwPolyline(ring);
  poly.isClosed = true;
  space.entities.add(poly);
  utm.forEach((p) => addText(X(p.u.x) + 1, Y(p.u.y) + 1, 1.6, p.v.code));
  addText(map.x + map.w - 12, map.y + map.h - 8, 3.5, "N");
  const sgl = sglArea(verts.map((v) => ({ lat: v.lat, lon: v.lon, h: v.h })));
  addText(14, 20, 2.4, `Area SGL: ${sgl.areaHa.toFixed(4)} ha   Perimetro: ${sgl.perimeterM.toFixed(2)} m   SIRGAS 2000 / UTM`);
  addText(14, 14, 2.4, `Responsavel: ${state.property.technicalName}   ART: ${state.property.art}   CREA: ${state.property.crea}`);
  let ty = 258;
  addText(252, ty, 3, "QUADRO DE COORDENADAS");
  verts.forEach((v) => {
    ty -= 5.2;
    const u = geodeticToUtm(v.lat, v.lon);
    addText(252, ty, 1.8, `${v.code}  ${u.x.toFixed(1)}  ${u.y.toFixed(1)}`);
  });
  addText(256, 52, 2.4, "Croqui de situacao");
  addText(256, 46, 2.2, `${state.property.municipio}/${state.property.uf}`);
  return DwgWriter.writeToBuffer(doc);
}

export function incraPlanDxf(state: TopoState): string {
  const lines = ["0", "SECTION", "2", "ENTITIES"];
  const pts = state.vertices.map((v) => geodeticToUtm(v.lat, v.lon));
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    lines.push("0", "LINE", "8", "PERIMETRO", "10", String(a.x), "20", String(a.y), "11", String(b.x), "21", String(b.y));
    lines.push("0", "TEXT", "8", "VERTICES", "10", String(a.x), "20", String(a.y), "40", "2", "1", state.vertices[i].code);
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}
