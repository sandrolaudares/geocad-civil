import { azimuthDistance, dms, geodeticToUtm, sglArea } from "./geodesy";
import { limitOf } from "./codes";
import type { TopoState, TopoVertex } from "./types";
import { buildPdfPages, pdfText, type PdfPage } from "../io/pdf";
import JSZip from "jszip";

function neighbourOf(state: TopoState, v: TopoVertex) {
  return state.neighbours.find((n) => n.id === v.neighbourId);
}

export function memorialText(state: TopoState): string {
  const verts = state.vertices;
  if (verts.length < 3) throw new Error("memorial exige ao menos 3 vértices");
  const sgl = sglArea(verts.map((v) => ({ lat: v.lat, lon: v.lon, h: v.h })));
  const p = state.property;
  const lines = [
    "MEMORIAL DESCRITIVO",
    state.fictitious ? "PROJETO FICTÍCIO — NÃO É IMÓVEL REAL" : "",
    `Imóvel: ${p.denominacao}`,
    `Município/UF: ${p.municipio}/${p.uf}`,
    `Matrícula: ${p.matricula}    CNS: ${p.cns}    SNCR: ${p.sncr}`,
    `Proprietário: ${p.ownerName}    CPF/CNPJ: ${p.ownerDocument}`,
    `Sistema de referência: SIRGAS 2000`,
    `Área no Sistema Geodésico Local: ${sgl.areaHa.toFixed(4)} ha`,
    `Perímetro no SGL: ${sgl.perimeterM.toFixed(2)} m`,
    `Origem do SGL: ${dms(sgl.origin.lat)} , ${dms(sgl.origin.lon)}`,
    "",
    "DESCRIÇÃO DO PERÍMETRO",
  ].filter((l) => l !== "");
  const start = verts[0];
  lines.push(
    `Inicia-se a descrição deste perímetro no vértice ${start.code}, de coordenadas geodésicas ${dms(start.lat)} e ${dms(start.lon)}, altitude elipsoidal ${start.h.toFixed(2)} m.`,
  );
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const la = sgl.local[i];
    const lb = sgl.local[(i + 1) % verts.length];
    const { azimuth, distance } = azimuthDistance(la, lb);
    const nb = neighbourOf(state, a);
    const lim = limitOf(a.limit);
    lines.push(
      `Do vértice ${a.code} segue com azimute ${dms(azimuth, 2)} e distância ${distance.toFixed(2)} m, pelo limite ${a.limit} (${lim?.pt ?? ""}), confrontando com ${nb?.name ?? "confrontante não informado"}, até o vértice ${b.code}, de coordenadas ${dms(b.lat)} e ${dms(b.lon)}.`,
    );
  }
  lines.push("", `Responsável técnico: ${p.technicalName}    ART: ${p.art}    CREA: ${p.crea}`);
  return lines.join("\n");
}

export function cartaText(state: TopoState, neighbourId: string): string {
  const nb = state.neighbours.find((n) => n.id === neighbourId);
  if (!nb) throw new Error("confrontante não encontrado");
  const segs = state.vertices.filter((v) => v.neighbourId === neighbourId);
  return [
    "CARTA DE ANUÊNCIA / DECLARAÇÃO DE CONFRONTAÇÃO",
    state.fictitious ? "DOCUMENTO FICTÍCIO" : "",
    `Imóvel: ${state.property.denominacao}`,
    `Confrontante: ${nb.name}`,
    `CPF/CNPJ: ${nb.document}`,
    `Matrícula: ${nb.matricula}    CNS: ${nb.cns}    CCIR: ${nb.ccir}    SIGEF: ${nb.sigef}`,
    "",
    `Declaro, para fins de georreferenciamento, que reconheço os limites descritos pelos vértices: ${segs.map((v) => v.code).join(", ")}.`,
    nb.description,
    "",
    "Assinatura do confrontante: ______________________________",
  ]
    .filter(Boolean)
    .join("\n");
}

export function monografiaText(state: TopoState, code: string): string {
  const v = state.vertices.find((x) => x.code === code);
  if (!v) throw new Error("vértice não encontrado");
  const utm = geodeticToUtm(v.lat, v.lon);
  return [
    "MONOGRAFIA DE MARCO",
    state.fictitious ? "MARCO FICTÍCIO" : "",
    `Vértice: ${v.code}`,
    `Tipo: ${v.kind}`,
    `Método: ${v.method}`,
    `Latitude: ${dms(v.lat)}    Sigma: ${v.sigmaLat.toFixed(3)} m`,
    `Longitude: ${dms(v.lon)}    Sigma: ${v.sigmaLon.toFixed(3)} m`,
    `Altitude elipsoidal: ${v.h.toFixed(3)} m    Sigma h: ${v.sigmaH.toFixed(3)} m`,
    `UTM SIRGAS 2000 fuso ${utm.zone}: E ${utm.x.toFixed(3)}  N ${utm.y.toFixed(3)}`,
    `Imóvel: ${state.property.denominacao}`,
    `Município: ${state.property.municipio}/${state.property.uf}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function relatorioText(state: TopoState, extra: string[] = []): string {
  const sgl = state.vertices.length >= 3 ? sglArea(state.vertices.map((v) => ({ lat: v.lat, lon: v.lon, h: v.h }))) : null;
  return [
    "RELATÓRIO TÉCNICO DE GEORREFERENCIAMENTO",
    state.fictitious ? "PROJETO FICTÍCIO DEMONSTRATIVO" : "",
    `Imóvel: ${state.property.denominacao}`,
    `Responsável: ${state.property.technicalName}`,
    `Vértices: ${state.vertices.length}`,
    `Confrontantes: ${state.neighbours.length}`,
    sgl ? `Área SGL: ${sgl.areaHa.toFixed(4)} ha` : "",
    sgl ? `Perímetro SGL: ${sgl.perimeterM.toFixed(2)} m` : "",
    ...extra,
  ]
    .filter(Boolean)
    .join("\n");
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (!para) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/\s+/)) {
      if ((line + " " + word).trim().length > width) {
        out.push(line);
        line = word;
      } else line = (line + " " + word).trim();
    }
    if (line) out.push(line);
  }
  return out;
}

export function textPdf(title: string, body: string): Uint8Array {
  const lines = wrap(body, 92);
  const pages: PdfPage[] = [];
  for (let i = 0; i < lines.length; i += 48) {
    const chunk = lines.slice(i, i + 48);
    const commands = [pdfText(40, 800, 14, title)];
    chunk.forEach((line, k) => commands.push(pdfText(40, 770 - k * 14, 10, line)));
    pages.push({ widthMm: 210, heightMm: 297, commands });
  }
  return buildPdfPages(pages.length ? pages : [{ widthMm: 210, heightMm: 297, commands: [pdfText(40, 800, 12, title)] }]);
}

function docxXml(text: string): string {
  const paras = text.split("\n").map((line) => `<w:p><w:r><w:t xml:space="preserve">${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r></w:p>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}</w:body></w:document>`;
}

export async function textDocx(text: string): Promise<Blob> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml", docxXml(text));
  return zip.generateAsync({ type: "blob" });
}

export async function textOdt(text: string): Promise<Blob> {
  const paras = text.split("\n").map((line) => `<text:p>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text:p>`).join("");
  const zip = new JSZip();
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" });
  zip.file(
    "content.xml",
    `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2"><office:body><office:text>${paras}</office:text></office:body></office:document-content>`,
  );
  zip.file(
    "META-INF/manifest.xml",
    `<?xml version="1.0"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
  );
  return zip.generateAsync({ type: "blob" });
}
