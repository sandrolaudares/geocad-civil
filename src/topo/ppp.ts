/** Importação de resultados IBGE-PPP em TXT, SUM e POS. PDF: extrai texto simples quando o arquivo já traz o relatório em texto. */

export interface PppResult {
  lat: number;
  lon: number;
  h: number;
  sigmaLat: number;
  sigmaLon: number;
  sigmaH: number;
  source: string;
  notes: string[];
}

function dmsToDeg(g: number, m: number, s: number, hemi: string): number {
  const sign = hemi === "S" || hemi === "W" || hemi === "O" || g < 0 ? -1 : 1;
  return sign * (Math.abs(g) + m / 60 + s / 3600);
}

export function parsePppText(text: string, source = "IBGE-PPP"): PppResult {
  const notes: string[] = [];
  let lat = NaN;
  let lon = NaN;
  let h = NaN;
  let sigmaLat = NaN;
  let sigmaLon = NaN;
  let sigmaH = NaN;

  const latDms = /(?:^|\n)\s*Latitude\s*[:=]?\s*(-?\d+)\s*[°º ]\s*(\d+)\s*['′ ]\s*([\d.,]+)/i.exec(text);
  const lonDms = /(?:^|\n)\s*Longitude\s*[:=]?\s*(-?\d+)\s*[°º ]\s*(\d+)\s*['′ ]\s*([\d.,]+)/i.exec(text);
  if (latDms) lat = dmsToDeg(Number(latDms[1]), Number(latDms[2]), Number(latDms[3].replace(",", ".")), Number(latDms[1]) < 0 ? "S" : "N");
  if (lonDms) lon = dmsToDeg(Number(lonDms[1]), Number(lonDms[2]), Number(lonDms[3].replace(",", ".")), Number(lonDms[1]) < 0 ? "W" : "E");

  const latDec = /(?:^|\n)\s*Latitude[^0-9+-]*([+-]?\d+[.,]\d+)/i.exec(text);
  const lonDec = /(?:^|\n)\s*Longitude[^0-9+-]*([+-]?\d+[.,]\d+)/i.exec(text);
  if (!Number.isFinite(lat) && latDec) lat = Number(latDec[1].replace(",", "."));
  if (!Number.isFinite(lon) && lonDec) lon = Number(lonDec[1].replace(",", "."));

  const alt = /(?:Altitude|Altura|h)\s*(?:geom[eé]trica|elipsoidal)?\s*[:=]?\s*([+-]?\d+[.,]\d+)/i.exec(text);
  if (alt) h = Number(alt[1].replace(",", "."));

  const sLat = /(?:Sigma|Desvio|σ)\s*(?:da\s*)?(?:latitude|Lat)[^0-9]*([0-9]+[.,][0-9]+)/i.exec(text);
  const sLon = /(?:Sigma|Desvio|σ)\s*(?:da\s*)?(?:longitude|Long)[^0-9]*([0-9]+[.,][0-9]+)/i.exec(text);
  const sH = /(?:Sigma|Desvio|σ)\s*(?:da\s*)?(?:altitude|h)[^0-9]*([0-9]+[.,][0-9]+)/i.exec(text);
  if (sLat) sigmaLat = Number(sLat[1].replace(",", "."));
  if (sLon) sigmaLon = Number(sLon[1].replace(",", "."));
  if (sH) sigmaH = Number(sH[1].replace(",", "."));

  // POS: colunas tempo, lat, lon, h
  if (![lat, lon, h].every(Number.isFinite)) {
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("%") || !line.trim()) continue;
      const cols = line.trim().split(/\s+/);
      const nums = cols.map(Number).filter(Number.isFinite);
      if (nums.length >= 5 && Math.abs(nums[2]) <= 90 && Math.abs(nums[3]) <= 180) {
        lat = nums[2];
        lon = nums[3];
        h = nums[4];
        notes.push("coordenadas lidas de arquivo .pos");
        break;
      }
    }
  }

  if (![lat, lon].every(Number.isFinite)) throw new Error("não foi possível ler latitude e longitude do resultado PPP");
  if (!Number.isFinite(h)) h = 0;
  if (!Number.isFinite(sigmaLat)) sigmaLat = 0.05;
  if (!Number.isFinite(sigmaLon)) sigmaLon = 0.05;
  if (!Number.isFinite(sigmaH)) sigmaH = 0.1;
  notes.push(`fonte ${source}`);
  return { lat, lon, h, sigmaLat, sigmaLon, sigmaH, source, notes };
}

export async function parsePppFile(file: File): Promise<PppResult> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) {
    const buf = new Uint8Array(await file.arrayBuffer());
    let text = "";
    for (let i = 0; i < buf.length; i++) {
      const c = buf[i];
      if (c >= 32 && c < 127) text += String.fromCharCode(c);
      else if (c === 10 || c === 13) text += "\n";
    }
    return parsePppText(text, "IBGE-PPP PDF");
  }
  return parsePppText(await file.text(), file.name);
}
