/** Planilha ODS do SIGEF, modelo 1.4: abas identificacao e perimetro_1. */

import JSZip from "jszip";
import type { TopoState, TopoVertex } from "./types";

function xmlEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cell(value: string | number): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const text = String(value).replace(".", ",");
    return `<table:table-cell office:value-type="float" office:value="${value}"><text:p>${xmlEscape(text)}</text:p></table:table-cell>`;
  }
  return `<table:table-cell office:value-type="string"><text:p>${xmlEscape(String(value ?? ""))}</text:p></table:table-cell>`;
}

function row(values: (string | number)[]): string {
  return `<table:table-row>${values.map(cell).join("")}</table:table-row>`;
}

function sheet(name: string, rows: (string | number)[][]): string {
  return `<table:table table:name="${xmlEscape(name)}">${rows.map(row).join("")}</table:table>`;
}

function geo(n: number, digits: number): string {
  return n.toFixed(digits).replace(".", ",");
}

export async function exportSigefOds(state: TopoState): Promise<Blob> {
  const p = state.property;
  const ident: (string | number)[][] = [
    ["Identificação do Serviço de Georreferenciamento"],
    ["Natureza do serviço:", p.naturezaServico || "Particular"],
    ["Identificação do Detentor"],
    ["Tipo pessoa:", p.ownerKind],
    ["Nome:", p.ownerName],
    [p.ownerKind === "Jurídica" ? "CNPJ:" : "CPF:", p.ownerDocument],
    ["Identificação da Área"],
    ["Denominação:", p.denominacao],
    ["Situação:", p.situacao],
    ["Natureza da área:", p.naturezaArea],
    ["Código do Imóvel(SNCR/INCRA):", p.sncr],
    ["Código do cartório (CNS):", p.cns],
    ["Matrícula:", p.matricula],
    ["Município(s):", `${p.municipio}-${p.uf}`],
  ];
  const peri: (string | number)[][] = [
    ["Denominação:", p.denominacao],
    ["Parcela número:", "001"],
    ["Lado:", "Externo"],
    ["Sistema de referência SIRGAS2000"],
    ["Tipo de Coordenada:", "Geográfica", "Meridiano Central (°):", "", "Hemisfério:", ""],
    ["", "", "", "", "", "", "", "", "Confrontante"],
    ["Vértice", "E/Long", "Sigma long", "N/Lat", "Sigma lat", "h", "Sigma h", "Método Posicionamento", "Tipo Limite", "CNS", "Matrícula", "Descritivo"],
  ];
  for (const v of state.vertices) {
    const nb = state.neighbours.find((n) => n.id === v.neighbourId);
    peri.push([
      v.code,
      geo(v.lon, 7),
      geo(v.sigmaLon, 2),
      geo(v.lat, 7),
      geo(v.sigmaLat, 2),
      geo(v.h, 2),
      geo(v.sigmaH, 2),
      v.method,
      v.limit,
      nb?.cns ?? "",
      nb?.matricula ?? "",
      nb ? `${nb.name} — ${nb.description}` : "",
    ]);
  }
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2">
<office:body><office:spreadsheet>
${sheet("identificacao", ident)}
${sheet("perimetro_1", peri)}
${sheet("sobre", [["Planilha gerada pelo GeoCAD Topo a partir do modelo público do SIGEF 1.4. Não inclui a macro oficial."]])}
</office:spreadsheet></office:body></office:document-content>`;
  const zip = new JSZip();
  zip.file("mimetype", "application/vnd.oasis.opendocument.spreadsheet", { compression: "STORE" });
  zip.file("content.xml", content);
  zip.file(
    "META-INF/manifest.xml",
    `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
  );
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.oasis.opendocument.spreadsheet" });
}

function textOf(cellXml: string): string {
  const texts = [...cellXml.matchAll(/<text:p[^>]*>([\s\S]*?)<\/text:p>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
  );
  return texts.join(" ").trim();
}

function parseSheet(xml: string): string[][] {
  const rows: string[][] = [];
  for (const rowMatch of xml.matchAll(/<table:table-row[\s\S]*?<\/table:table-row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[0].matchAll(/<table:table-cell\b([^>]*)\/>|<table:table-cell\b([^>]*)>([\s\S]*?)<\/table:table-cell>/g)) {
      const attrs = cellMatch[1] || cellMatch[2] || "";
      const repeat = Number(/table:number-columns-repeated="(\d+)"/.exec(attrs)?.[1] ?? "1");
      const value = cellMatch[3] ? textOf(cellMatch[3]) : "";
      for (let i = 0; i < Math.min(repeat, 40); i++) cells.push(value);
    }
    rows.push(cells);
  }
  return rows;
}

function parseNum(text: string): number {
  return Number(text.replace(/\./g, "").replace(",", "."));
}

export async function importSigefOds(data: ArrayBuffer): Promise<Partial<TopoState> & { vertices: TopoVertex[] }> {
  const zip = await JSZip.loadAsync(data);
  const xml = await zip.file("content.xml")?.async("string");
  if (!xml) throw new Error("ODS sem content.xml");
  const tables = [...xml.matchAll(/<table:table\b[^>]*table:name="([^"]+)"[\s\S]*?<\/table:table>/g)];
  const byName = new Map(tables.map((t) => [t[1], parseSheet(t[0])]));
  const ident = byName.get("identificacao") ?? [];
  const find = (label: string) => {
    for (const r of ident) {
      const i = r.findIndex((c) => c.replace(":", "").toLowerCase().startsWith(label.toLowerCase()));
      if (i >= 0) return r[i + 1] ?? "";
    }
    return "";
  };
  const periName = [...byName.keys()].find((k) => k.startsWith("perimetro")) ?? "perimetro_1";
  const peri = byName.get(periName) ?? [];
  const headerIdx = peri.findIndex((r) => r.some((c) => c === "Vértice" || c === "Vertice"));
  const vertices: TopoVertex[] = [];
  if (headerIdx >= 0) {
    for (const r of peri.slice(headerIdx + 1)) {
      if (!r[0] || !r[0].includes("-")) continue;
      const kind = (r[0].split("-")[1] as TopoVertex["kind"]) || "M";
      vertices.push({
        code: r[0],
        kind,
        lon: parseNum(r[1] ?? ""),
        sigmaLon: parseNum(r[2] ?? "0"),
        lat: parseNum(r[3] ?? ""),
        sigmaLat: parseNum(r[4] ?? "0"),
        h: parseNum(r[5] ?? "0"),
        sigmaH: parseNum(r[6] ?? "0"),
        method: r[7] ?? "",
        limit: (r[8] as TopoVertex["limit"]) || "LA1",
        neighbourId: "",
      });
    }
  }
  const municipio = find("Município");
  return {
    property: {
      denominacao: find("Denominação"),
      municipio: municipio.split("-")[0] ?? municipio,
      uf: municipio.split("-")[1] ?? "",
      naturezaServico: find("Natureza do serviço") || "Particular",
      naturezaArea: find("Natureza da área") || "Particular",
      situacao: find("Situação") || "Imóvel Registrado",
      matricula: find("Matrícula"),
      cns: find("Código do cartório"),
      sncr: find("Código do Imóvel"),
      ownerName: find("Nome"),
      ownerDocument: find("CPF") || find("CNPJ"),
      ownerKind: find("Tipo pessoa") === "Jurídica" ? "Jurídica" : "Física",
      credenciado: vertices[0]?.code.split("-")[0] ?? "",
      technicalName: "",
      art: "",
      crea: "",
    },
    vertices,
  };
}
