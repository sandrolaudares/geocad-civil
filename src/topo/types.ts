import type { LimitCode, VertexKind } from "./codes";

export interface TopoVertex {
  code: string;
  kind: VertexKind;
  lat: number;
  lon: number;
  h: number;
  sigmaLat: number;
  sigmaLon: number;
  sigmaH: number;
  method: string;
  limit: LimitCode;
  neighbourId: string;
}

export interface Neighbour {
  id: string;
  name: string;
  document: string;
  matricula: string;
  cns: string;
  ccir: string;
  sigef: string;
  description: string;
}

export interface PropertyInfo {
  denominacao: string;
  municipio: string;
  uf: string;
  naturezaServico: string;
  naturezaArea: string;
  situacao: string;
  matricula: string;
  cns: string;
  sncr: string;
  ownerName: string;
  ownerDocument: string;
  ownerKind: "Física" | "Jurídica";
  credenciado: string;
  technicalName: string;
  art: string;
  crea: string;
}

export interface FieldShot {
  station: string;
  backsight: string;
  foresight: string;
  hzDeg: number;
  vDeg: number;
  slopeDist: number;
  instrumentHeight: number;
  targetHeight: number;
  code: string;
  face: "D" | "E" | "";
}

export interface TraverseStation {
  id: string;
  x: number;
  y: number;
  z: number;
  fixed: boolean;
}

export interface TopoState {
  property: PropertyInfo;
  vertices: TopoVertex[];
  neighbours: Neighbour[];
  shots: FieldShot[];
  notes: string;
  fictitious: boolean;
}

export function emptyProperty(): PropertyInfo {
  return {
    denominacao: "",
    municipio: "",
    uf: "MG",
    naturezaServico: "Particular",
    naturezaArea: "Particular",
    situacao: "Imóvel Registrado",
    matricula: "",
    cns: "",
    sncr: "",
    ownerName: "",
    ownerDocument: "",
    ownerKind: "Física",
    credenciado: "",
    technicalName: "",
    art: "",
    crea: "",
  };
}

export function emptyTopo(): TopoState {
  return { property: emptyProperty(), vertices: [], neighbours: [], shots: [], notes: "", fictitious: false };
}
