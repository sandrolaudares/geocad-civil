import { getLang } from "./index";

/** Portuguese engine and import messages mapped to English when the UI is in English. */
const EN: Record<string, string> = {
  "MDT pequeno demais para delinear depressões": "DEM is too small to delineate depressions",
  "intervalo, profundidade e área mínima devem ser positivos": "interval, depth and minimum area must be positive",
  "são necessários pontos do terreno": "terrain points are required",
  "a célula do MDT deve ser positiva": "DEM cell size must be positive",
  "grade do MDT inválida": "invalid DEM grid",
  "a nuvem tem menos de 3 pontos": "the cloud has fewer than 3 points",
  "NaN na malha": "NaN in the mesh",
  "NaN nas curvas": "NaN in the contours",
  "contrato de volume violado": "volume contract violated",
  "contrato de área violado": "area contract violated",
  "malha ainda não gerada": "mesh has not been generated yet",
  "o talude sai da TIN antes de encontrar o terreno": "the slope leaves the TIN before meeting the ground",
  "saia de aterro ou crista de corte não fecha no terreno": "fill toe or cut crest does not close on the ground",
  "volume de platô negativo": "negative pad volume",
  "talude de corte e de aterro devem ser positivos": "cut and fill slopes must be positive",
  "banqueta exige altura e largura positivas": "a bench requires positive height and width",
  "platô precisa de um polígono fechado": "the pad needs a closed polygon",
  "platô sem área": "pad has no area",
  "encontro do talude com o terreno incompleto": "slope intersection with the ground is incomplete",
  "informe a cota do platô ou o equilíbrio corte=aterro": "enter the pad elevation or balance cut = fill",
  "contrato de volume do platô violado": "pad volume contract violated",
  "diâmetro e rugosidade devem ser positivos": "diameter and roughness must be positive",
  "declividade deve ser positiva no sentido do escoamento": "slope must be positive in the flow direction",
  "vazão negativa": "negative discharge",
  "vala com dimensão inválida": "ditch has an invalid size",
  "rede com ciclo: o escoamento precisa ser acíclico": "network has a cycle: flow must be acyclic",
  "a rede precisa de estruturas e tubulações": "the network needs structures and pipes",
  "DN deve estar entre 150 mm e 1500 mm": "DN must be between 150 mm and 1500 mm",
  "cadeia da rede excessiva": "network chain is too long",
  "PI coincidente": "coincident PI",
  "raio da clotoide inválido": "invalid clothoid radius",
  "série de Fresnel não finita": "Fresnel series is not finite",
  "distância inválida": "invalid distance",
  "segmento de comprimento nulo": "zero-length segment",
  "azimute fora de [0, 360)": "azimuth outside [0, 360)",
  "polígono precisa de pelo menos 3 vértices": "polygon needs at least 3 vertices",
  "polígono degenerado": "degenerate polygon",
  "área inválida": "invalid area",
  "são necessários pelo menos 3 pontos": "at least 3 points are required",
  "pontos insuficientes depois de remover duplicados": "not enough points after removing duplicates",
  "índice de triângulo fora dos pontos": "triangle index outside the points",
  "triangulação vazia": "empty triangulation",
  "índice fora do intervalo": "index out of range",
  "interpolação produziu valor não finito": "interpolation produced a non-finite value",
  "intervalo de curva deve ser positivo": "contour interval must be positive",
  "passo de estaqueamento deve ser positivo": "station step must be positive",
  "o eixo precisa de pelo menos 2 vértices": "the axis needs at least 2 vertices",
  "eixo com comprimento nulo": "axis has zero length",
  "greide vazio": "empty grade",
  "tamanho da célula deve ser positivo": "cell size must be positive",
  "polígono de platô inválido": "invalid pad polygon",
  "informe a cota do platô ou um greide sobre o eixo": "enter the pad elevation or a grade along the axis",
  "nenhuma célula do platô caiu sobre a malha": "no pad cell fell on the mesh",
  "volume negativo": "negative volume",
  "conservação de volume violada": "volume conservation violated",
  "o motor Rust/WASM não expõe a hidrologia": "the Rust/WASM engine does not expose hydrology",
  "falha no cálculo hidrológico": "hydrology calculation failed",
  "cabeçalho ASCII do MDT inválido": "invalid ASCII DEM header",
  "grade ASCII incompleta": "incomplete ASCII grid",
  "origem do MDT ASCII ausente": "ASCII DEM origin missing",
  "o motor Rust/WASM não expõe terraplenagem e redes": "the Rust/WASM engine does not expose grading and networks",
  "falha no cálculo": "calculation failed",
  "o motor Rust/WASM não expõe o projeto viário": "the Rust/WASM engine does not expose road design",
  "falha no projeto viário": "road design failed",
  "escala da viewport ABNT inválida": "invalid ABNT viewport scale",
  "PDF sem páginas": "PDF has no pages",
  "esta XREF não guarda o arquivo original": "this XREF does not keep the original file",
  "sem polígono": "no polygon",
  "lote de exemplo ausente": "sample lot missing",
  "DWG sem espaço do modelo": "DWG has no model space",
  "DWG sem entidades reconhecidas": "DWG has no recognized entities",
  "falha ao gravar DXF R2010": "failed to write DXF R2010",
  "falha na edição CAD": "CAD edit failed",
  "raio de offset inválido": "invalid offset radius",
  "edição CAD indisponível sem o motor Rust/WASM": "CAD editing unavailable without the Rust/WASM engine",
  "arquivo de pontos vazio": "point file is empty",
  "nenhum ponto XYZ válido no arquivo": "no valid XYZ point in the file",
  "DXF sem entidades reconhecidas": "DXF has no recognized entities",
  "falha no motor de cálculo": "calculation engine failed",
  "motor WASM não respondeu": "WASM engine did not respond",
  "canvas 2D indisponível": "2D canvas unavailable",
  "memorial indisponível": "report unavailable",
  "não é um número finito": "is not a finite number",
  "arquivo de mundo inválido": "invalid world file",
  "GeoTIFF sem georreferência embutida e sem arquivo de mundo": "GeoTIFF has no embedded georeference and no world file",
  "o arquivo não contém o VLR COPC": "the file does not contain the COPC VLR",
  "imagem RGB vazia": "empty RGB image",
  "o GeoTIFF RGB entra como fundo na planta; use um MDT de elevação na hidrologia": "an RGB GeoTIFF is a plan underlay; use an elevation DEM for hydrology",
};

const PREFIX: [string, string][] = [
  ["JSON de hidrologia inválido:", "Invalid hydrology JSON:"],
  ["não foi possível ler LAS/LAZ:", "could not read LAS/LAZ:"],
  ["não foi possível reprojetar de ", "could not reproject from "],
  ["SRC do arquivo ", "file CRS "],
  ["falha HTTP ", "HTTP failure "],
  ["ponto LAS inválido:", "invalid LAS point:"],
  ["JSON de pontos inválido:", "invalid point JSON:"],
  ["JSON inválido:", "invalid JSON:"],
  ["JSON de terraplenagem inválido:", "invalid grading JSON:"],
  ["JSON de platô inválido:", "invalid pad JSON:"],
  ["JSON da rede inválido:", "invalid network JSON:"],
  ["material não reconhecido:", "unrecognized material:"],
  ["estrutura ", "structure "],
  ["tubo ", "pipe "],
  ["elemento ausente:", "missing element:"],
];

export function localizeError(message: string): string {
  if (getLang() !== "en" || !message) return message;
  if (EN[message]) return EN[message];
  for (const [pt, en] of PREFIX) {
    if (message.startsWith(pt)) return en + message.slice(pt.length);
  }
  if (message.endsWith(" não é um número finito")) {
    return message.replace(" não é um número finito", " is not a finite number");
  }
  if (message.includes(" com tipo inválido")) return message.replace(" com tipo inválido", " has an invalid type");
  if (message.includes(" com profundidade não positiva")) {
    return message.replace(" com profundidade não positiva", " has a non-positive depth");
  }
  if (message.includes(" com comprimento insuficiente")) {
    return message.replace(" com comprimento insuficiente", " is too short");
  }
  return message;
}
