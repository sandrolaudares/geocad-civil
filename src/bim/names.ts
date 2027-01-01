import { getLang } from "../i18n";

const IFC_EN: Record<string, string> = {
  "Gemeo digital drenagem": "Digital twin drainage",
  "Sitio da bacia": "Catchment site",
  "Casa de operacao": "Operations building",
  Terreo: "Ground floor",
  "Pavimento 1": "Level 1",
  "Laje terreo": "Ground-floor slab",
  "Parede sul": "South wall",
  "Parede norte": "North wall",
  "Parede oeste": "West wall",
  "Parede leste": "East wall",
  "Porta principal": "Main door",
  "Janela sul A": "South window A",
  "Janela sul B": "South window B",
  "Pilar SO": "Southwest column",
  "Pilar SE": "Southeast column",
  "Laje piso 1": "Level 1 slab",
  "Parede sul P1": "South wall, level 1",
  "Parede norte P1": "North wall, level 1",
  "Parede oeste P1": "West wall, level 1",
  "Parede leste P1": "East wall, level 1",
  "Janela norte P1": "North window, level 1",
  Cobertura: "Roof",
  "Casa de bombas": "Pump house",
  "Terreno TIN": "TIN terrain",
  "Corredor viario": "Road corridor",
  "Corredor viário": "Road corridor",
  Alinhamento: "Alignment",
  "Canal de drenagem": "Drainage channel",
};

const SENSOR_EN: Record<string, string> = {
  "WL-01": "Channel water level",
  "Q-01": "Pump-house flow",
  "RN-01": "Cumulative rainfall",
  "ST-01": "Slab settlement",
};

const SENSOR_PT: Record<string, string> = {
  "WL-01": "Nível do canal",
  "Q-01": "Vazão da casa de bombas",
  "RN-01": "Chuva acumulada",
  "ST-01": "Recalque da laje",
};

export function displayIfcName(name: string): string {
  if (getLang() !== "en") return name;
  return IFC_EN[name] ?? name;
}

export function displaySensorName(id: string, fallback: string): string {
  const table = getLang() === "en" ? SENSOR_EN : SENSOR_PT;
  return table[id] ?? fallback;
}

export function liningLabel(code: string): string {
  const key = code.toLowerCase();
  if (getLang() !== "en") {
    const pt: Record<string, string> = {
      grama: "grama",
      solo: "solo",
      enrocamento: "enrocamento",
      gabiao: "gabião",
      concreto: "concreto",
    };
    return pt[key] ?? code;
  }
  const en: Record<string, string> = {
    grama: "grass",
    solo: "earth",
    enrocamento: "riprap",
    gabiao: "gabion",
    concreto: "concrete",
  };
  return en[key] ?? code;
}
