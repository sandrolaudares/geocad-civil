/** PDF vetorial mínimo, em pontos tipográficos (1 mm = 72/25.4 pt). */

export const MM_TO_PT = 72 / 25.4;

export interface PdfPage {
  widthMm: number;
  heightMm: number;
  commands: string[];
}

const WINANSI: Record<string, number> = {
  "€": 0x80,
  "‚": 0x82,
  "ƒ": 0x83,
  "„": 0x84,
  "…": 0x85,
  "†": 0x86,
  "‡": 0x87,
  "ˆ": 0x88,
  "‰": 0x89,
  "Š": 0x8a,
  "‹": 0x8b,
  "Œ": 0x8c,
  "Ž": 0x8e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "˜": 0x98,
  "™": 0x99,
  "š": 0x9a,
  "›": 0x9b,
  "œ": 0x9c,
  "ž": 0x9e,
  "Ÿ": 0x9f,
};

function winAnsiByte(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code < 256) return code;
  return WINANSI[ch] ?? 0x3f;
}

function pdfEscape(text: string): string {
  let out = "";
  for (const ch of text) {
    const byte = winAnsiByte(ch);
    if (byte === 0x5c || byte === 0x28 || byte === 0x29) out += `\\${String.fromCharCode(byte)}`;
    else if (byte < 32 || byte > 126) out += `\\${byte.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(byte);
  }
  return out;
}

export function pdfLine(x1: number, y1: number, x2: number, y2: number): string {
  return `${x1.toFixed(3)} ${y1.toFixed(3)} m ${x2.toFixed(3)} ${y2.toFixed(3)} l S`;
}

export function pdfRect(x: number, y: number, w: number, h: number, fill = false): string {
  return `${x.toFixed(3)} ${y.toFixed(3)} ${w.toFixed(3)} ${h.toFixed(3)} re ${fill ? "f" : "S"}`;
}

export function pdfText(x: number, y: number, size: number, text: string): string {
  return `BT /F1 ${size.toFixed(2)} Tf ${x.toFixed(3)} ${y.toFixed(3)} Td (${pdfEscape(text)}) Tj ET`;
}

export function pdfPolyline(points: { x: number; y: number }[], close = false): string {
  if (points.length < 2) return "";
  const parts = [`${points[0].x.toFixed(3)} ${points[0].y.toFixed(3)} m`];
  for (let i = 1; i < points.length; i++) parts.push(`${points[i].x.toFixed(3)} ${points[i].y.toFixed(3)} l`);
  if (close) parts.push("h");
  parts.push("S");
  return parts.join(" ");
}

function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

export function buildPdf(page: PdfPage): Uint8Array {
  return buildPdfPages([page]);
}

export function buildPdfPages(pages: PdfPage[]): Uint8Array {
  if (!pages.length) throw new Error("PDF sem páginas");
  const fontId = 3 + pages.length * 2;
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
  ];
  for (const page of pages) {
    const w = page.widthMm * MM_TO_PT;
    const h = page.heightMm * MM_TO_PT;
    const stream = page.commands.join("\n");
    const pageId = objects.length + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w.toFixed(3)} ${h.toFixed(3)}] /Contents ${pageId + 1} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  void fontId;
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return latin1Bytes(body);
}
