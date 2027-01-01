import { methodOf, parseVertexCode, positionalSigma, precisionLimit } from "./codes";
import type { TopoState } from "./types";

export interface ValidationIssue {
  level: "erro" | "aviso";
  code: string;
  message: string;
}

export function validateSigef(state: TopoState): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const p = state.property;
  if (!p.denominacao.trim()) issues.push({ level: "erro", code: "ID", message: "Denominação do imóvel ausente." });
  if (!p.municipio.trim()) issues.push({ level: "erro", code: "ID", message: "Município ausente." });
  if (!p.ownerName.trim()) issues.push({ level: "erro", code: "ID", message: "Nome do detentor ausente." });
  if (!p.ownerDocument.trim()) issues.push({ level: "erro", code: "ID", message: "CPF/CNPJ do detentor ausente." });
  if (!p.credenciado.trim()) issues.push({ level: "erro", code: "ID", message: "Código do credenciado ausente." });
  if (state.vertices.length < 3) issues.push({ level: "erro", code: "GEO", message: "O perímetro precisa de pelo menos 3 vértices." });

  const seen = new Set<string>();
  state.vertices.forEach((v, i) => {
    const parsed = parseVertexCode(v.code);
    if (!parsed) issues.push({ level: "erro", code: v.code, message: `Código de vértice inválido na posição ${i + 1}.` });
    else if (parsed.kind !== v.kind) issues.push({ level: "erro", code: v.code, message: "O tipo no código não confere com o tipo M/P/V." });
    if (seen.has(v.code)) issues.push({ level: "erro", code: v.code, message: "Código de vértice repetido." });
    seen.add(v.code);
    if (![v.lat, v.lon, v.h, v.sigmaLat, v.sigmaLon, v.sigmaH].every(Number.isFinite)) {
      issues.push({ level: "erro", code: v.code, message: "Coordenada ou sigma não numérico." });
    }
    const method = methodOf(v.method);
    if (!method) issues.push({ level: "erro", code: v.code, message: `Método ${v.method} não consta da lista do SIGEF.` });
    else if (!method.vertices.includes(v.kind)) {
      issues.push({ level: "erro", code: v.code, message: `Método ${v.method} não se aplica ao vértice tipo ${v.kind}.` });
    }
    const sigma = positionalSigma(v.sigmaLat, v.sigmaLon);
    const limit = precisionLimit(v.method, v.limit, v.kind);
    if (limit > 0 && sigma > limit + 1e-9) {
      issues.push({ level: "erro", code: v.code, message: `Precisão ${sigma.toFixed(2)} m acima do limite ${limit.toFixed(2)} m.` });
    }
    if (!v.neighbourId) issues.push({ level: "aviso", code: v.code, message: "Confrontante do segmento não informado." });
    else if (!state.neighbours.some((n) => n.id === v.neighbourId)) {
      issues.push({ level: "erro", code: v.code, message: "Confrontante do segmento não está cadastrado." });
    }
  });

  if (state.vertices.length >= 3) {
    const north = state.vertices.reduce((best, v) => (v.lat > best.lat ? v : best), state.vertices[0]);
    if (state.vertices[0].code !== north.code) {
      issues.push({ level: "aviso", code: "SEQ", message: "O SIGEF pede início no vértice mais ao norte." });
    }
    let area = 0;
    for (let i = 0; i < state.vertices.length; i++) {
      const a = state.vertices[i];
      const b = state.vertices[(i + 1) % state.vertices.length];
      area += a.lon * b.lat - b.lon * a.lat;
    }
    if (area > 0) issues.push({ level: "aviso", code: "SEQ", message: "A sequência não está no sentido horário." });
  }
  return issues;
}
