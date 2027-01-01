/** Códigos oficiais do SIGEF / manuais do INCRA. */

export type VertexKind = "M" | "P" | "V";
export type LimitCode =
  | "LA1" | "LA2" | "LA3" | "LA4" | "LA5" | "LA6" | "LA7"
  | "LN1" | "LN2" | "LN3" | "LN4" | "LN5" | "LN6";

export const LIMITS: { code: LimitCode; pt: string; en: string; group: "LA" | "LN" }[] = [
  { code: "LA1", pt: "Cerca", en: "Fence", group: "LA" },
  { code: "LA2", pt: "Muro", en: "Wall", group: "LA" },
  { code: "LA3", pt: "Estrada", en: "Road", group: "LA" },
  { code: "LA4", pt: "Vala", en: "Ditch", group: "LA" },
  { code: "LA5", pt: "Canal", en: "Canal", group: "LA" },
  { code: "LA6", pt: "Linha ideal", en: "Ideal line", group: "LA" },
  { code: "LA7", pt: "Limite artificial não tipificado", en: "Untyped artificial limit", group: "LA" },
  { code: "LN1", pt: "Corpo d'água ou curso d'água", en: "Water body or watercourse", group: "LN" },
  { code: "LN2", pt: "Linha de cumeada", en: "Ridge line", group: "LN" },
  { code: "LN3", pt: "Grota", en: "Gully", group: "LN" },
  { code: "LN4", pt: "Crista de encosta", en: "Slope crest", group: "LN" },
  { code: "LN5", pt: "Pé de encosta", en: "Slope toe", group: "LN" },
  { code: "LN6", pt: "Limite natural não tipificado", en: "Untyped natural limit", group: "LN" },
];

export interface MethodDef {
  code: string;
  pt: string;
  en: string;
  vertices: VertexKind[];
  limits: Array<"LA" | "LN">;
}

/** Manual Técnico de Posicionamento, 1ª ed., e lista da planilha SIGEF 1.4. */
export const METHODS: MethodDef[] = [
  { code: "PG1", pt: "Relativo estático", en: "Static relative", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PG2", pt: "Relativo estático-rápido", en: "Fast static relative", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PG3", pt: "Relativo semicinemático", en: "Semi-kinematic relative", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PG4", pt: "Relativo cinemático", en: "Kinematic relative", vertices: ["P"], limits: ["LA", "LN"] },
  { code: "PG5", pt: "Relativo a partir do código C/A", en: "Code C/A relative", vertices: ["P"], limits: ["LN"] },
  { code: "PG6", pt: "RTK convencional", en: "Conventional RTK", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PG7", pt: "RTK em rede", en: "Network RTK", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PG8", pt: "DGPS", en: "DGPS", vertices: ["P"], limits: ["LN"] },
  { code: "PG9", pt: "Posicionamento por ponto preciso", en: "Precise point positioning", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT1", pt: "Poligonação", en: "Traverse", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT2", pt: "Triangulação", en: "Triangulation", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT3", pt: "Trilateração", en: "Trilateration", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT4", pt: "Triangulateração", en: "Triangulateration", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT5", pt: "Irradiação", en: "Radiation", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT6", pt: "Interseção linear", en: "Linear intersection", vertices: ["M", "P", "V"], limits: ["LA", "LN"] },
  { code: "PT7", pt: "Interseção angular", en: "Angular intersection", vertices: ["M", "P", "V"], limits: ["LA", "LN"] },
  { code: "PT8", pt: "Alinhamento", en: "Alignment", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PT9", pt: "Estação livre", en: "Free station", vertices: ["M", "P"], limits: ["LA", "LN"] },
  { code: "PA1", pt: "Paralela", en: "Parallel", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PA2", pt: "Interseção de retas", en: "Line intersection", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PA3", pt: "Projeção técnica", en: "Technical projection", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PS1", pt: "Aerofotogrametria", en: "Aerial photogrammetry", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PS2", pt: "Radar aerotransportado", en: "Airborne radar", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PS3", pt: "Laser scanner aerotransportado", en: "Airborne lidar", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PS4", pt: "Sensores orbitais", en: "Orbital sensors", vertices: ["V"], limits: ["LA", "LN"] },
  { code: "PB1", pt: "Base cartográfica com precisão conhecida", en: "Cartographic base, known accuracy", vertices: ["P", "V"], limits: ["LA", "LN"] },
  { code: "PB2", pt: "Base cartográfica sem precisão conhecida", en: "Cartographic base, unknown accuracy", vertices: ["P", "V"], limits: ["LA", "LN"] },
];

export function limitGroup(code: string): "LA" | "LN" | null {
  if (code.startsWith("LA")) return "LA";
  if (code.startsWith("LN")) return "LN";
  return null;
}

/** Precisão posicional máxima (m) pela Norma Técnica 3ª ed. e pela planilha SIGEF 1.4. */
export function precisionLimit(method: string, limit: string, vertex: VertexKind): number {
  const group = limitGroup(limit);
  if (method === "PA3" || method === "PB2") return 0;
  if ((method === "PS1" || method === "PS2" || method === "PS3" || method === "PS4" || method === "PB1") && group === "LN") return 7.5;
  if (group === "LN" && vertex !== "M") return 3;
  return 0.5;
}

export function positionalSigma(sigmaLat: number, sigmaLon: number): number {
  return Math.hypot(sigmaLat, sigmaLon);
}

export function vertexCode(credenciado: string, kind: VertexKind, sequence: number): string {
  const code = credenciado.trim().toUpperCase();
  if (!/^[A-Z]{3,4}$/.test(code) && !/^[A-Z0-9]{3,4}$/.test(code)) {
    throw new Error("código do credenciado deve ter 3 ou 4 caracteres");
  }
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 9999999) throw new Error("sequencial do vértice inválido");
  return `${code}-${kind}-${sequence}`;
}

export function parseVertexCode(code: string): { credenciado: string; kind: VertexKind; sequence: number } | null {
  const m = /^([A-Z0-9]{3,4})-([MPV])-(\d{1,7})$/.exec(code.trim().toUpperCase());
  if (!m) return null;
  return { credenciado: m[1], kind: m[2] as VertexKind, sequence: Number(m[3]) };
}

export function methodOf(code: string): MethodDef | undefined {
  return METHODS.find((m) => m.code === code);
}

export function limitOf(code: string) {
  return LIMITS.find((l) => l.code === code);
}
