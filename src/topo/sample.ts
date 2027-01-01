import { geodeticToUtm } from "./geodesy";
import type { FieldShot, Neighbour, TopoState, TopoVertex } from "./types";
import { emptyProject, uid, type Project } from "../types";

/** Imóvel fictício em Minas Gerais, só para demonstração. */
export function fictitiousTopo(): TopoState {
  const cred = "GVSL";
  const origin = { lat: -19.4685, lon: -43.9124 };
  const ring: [number, number, TopoVertex["kind"], string, TopoVertex["limit"], string][] = [
    [0, 420, "M", "PG1", "LA1", "n1"],
    [180, 400, "M", "PG1", "LA1", "n1"],
    [340, 310, "P", "PG6", "LA1", "n1"],
    [460, 180, "M", "PT1", "LA6", "n2"],
    [500, 20, "V", "PA1", "LN1", "n2"],
    [470, -140, "P", "PG2", "LN1", "n2"],
    [360, -280, "M", "PG1", "LN1", "n3"],
    [180, -360, "P", "PT5", "LA1", "n3"],
    [0, -390, "M", "PG1", "LA1", "n3"],
    [-170, -340, "M", "PT1", "LA3", "n4"],
    [-320, -220, "P", "PG6", "LA3", "n4"],
    [-410, -60, "M", "PG1", "LA1", "n4"],
    [-430, 90, "V", "PS1", "LN2", "n5"],
    [-380, 230, "P", "PG9", "LN2", "n5"],
    [-250, 340, "M", "PG1", "LA1", "n5"],
    [-90, 400, "P", "PT1", "LA1", "n1"],
    [40, 455, "M", "PG1", "LA1", "n1"],
    [220, 470, "M", "PG2", "LA2", "n1"],
    [390, 430, "P", "PG6", "LA2", "n1"],
  ];
  const perimeter = ring;
  const vertices: TopoVertex[] = perimeter.map((p, i) => {
    const lat = origin.lat + p[1] / 111320;
    const lon = origin.lon + p[0] / (111320 * Math.cos((origin.lat * Math.PI) / 180));
    return {
      code: `${cred}-${p[2]}-${i + 1}`,
      kind: p[2],
      lat,
      lon,
      h: 812 + (i % 5) * 1.4,
      sigmaLat: p[2] === "V" ? 1.2 : 0.08,
      sigmaLon: p[2] === "V" ? 1.1 : 0.07,
      sigmaH: 0.15,
      method: p[3],
      limit: p[4],
      neighbourId: p[5],
    };
  });
  let sum = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    sum += a.lon * b.lat - b.lon * a.lat;
  }
  const clockwise = sum > 0 ? [vertices[0], ...vertices.slice(1).reverse()] : vertices;
  let northIdx = 0;
  clockwise.forEach((v, i) => {
    if (v.lat > clockwise[northIdx].lat) northIdx = i;
  });
  const ringVerts = clockwise.slice(northIdx).concat(clockwise.slice(0, northIdx));

  const neighbours: Neighbour[] = [
    { id: "n1", name: "Espólio fictício de Ana Ribeiro", document: "000.000.000-00", matricula: "12.345", cns: "12.345-6", ccir: "000.000.000.000-0", sigef: "ficticio-aaa", description: "Cerca de divisa norte" },
    { id: "n2", name: "Fazenda Fictícia das Águas", document: "00.000.000/0001-00", matricula: "22.100", cns: "12.345-6", ccir: "000.000.000.001-0", sigef: "ficticio-bbb", description: "Córrego da divisa leste" },
    { id: "n3", name: "João Fictício de Almeida", document: "111.111.111-11", matricula: "18.002", cns: "12.345-6", ccir: "000.000.000.002-0", sigef: "", description: "Cerca sul" },
    { id: "n4", name: "Estrada municipal fictícia", document: "", matricula: "", cns: "", ccir: "", sigef: "", description: "Faixa de domínio" },
    { id: "n5", name: "Reserva fictícia da Serra", document: "22.222.222/0001-22", matricula: "9.901", cns: "12.345-6", ccir: "", sigef: "ficticio-ccc", description: "Cumeada oeste" },
  ];

  const shots: FieldShot[] = [
    { station: "E1", backsight: "E0", foresight: "E2", hzDeg: 180.002, vDeg: 90.0, slopeDist: 120.0, instrumentHeight: 1.52, targetHeight: 1.52, code: "POL", face: "D" },
    { station: "E2", backsight: "E1", foresight: "E3", hzDeg: 270.001, vDeg: 90.0, slopeDist: 120.0, instrumentHeight: 1.48, targetHeight: 1.48, code: "POL", face: "D" },
    { station: "E3", backsight: "E2", foresight: "E4", hzDeg: 269.998, vDeg: 90.0, slopeDist: 120.0, instrumentHeight: 1.5, targetHeight: 1.5, code: "POL", face: "D" },
    { station: "E4", backsight: "E3", foresight: "E1", hzDeg: 270.003, vDeg: 90.0, slopeDist: 120.012, instrumentHeight: 1.51, targetHeight: 1.51, code: "POL", face: "D" },
    { station: "E1", backsight: "E4", foresight: "E2", hzDeg: 269.996, vDeg: 90.0, slopeDist: 0.001, instrumentHeight: 1.52, targetHeight: 1.52, code: "FECHA", face: "D" },
  ];

  return {
    fictitious: true,
    notes: "Projeto fictício da Fazenda Boa Vista, em Minas Gerais, criado só para demonstrar o GeoCAD Topo. Não corresponde a imóvel real.",
    property: {
      denominacao: "Fazenda Fictícia Boa Vista",
      municipio: "Santana do Riacho",
      uf: "MG",
      naturezaServico: "Particular",
      naturezaArea: "Particular",
      situacao: "Imóvel Registrado",
      matricula: "45.678",
      cns: "12.345-6",
      sncr: "000.000.000.000-0",
      ownerName: "Maria Fictícia de Souza",
      ownerDocument: "333.333.333-33",
      ownerKind: "Física",
      credenciado: cred,
      technicalName: "Responsável fictício",
      art: "MG0000000000",
      crea: "000000/D",
    },
    vertices: ringVerts,
    neighbours,
    shots,
  };
}

export function fictitiousProject(): Project {
  const topo = fictitiousTopo();
  const project = emptyProject("Fazenda Fictícia Boa Vista — GeoCAD Topo");
  project.crs = "EPSG:31983";
  project.sheet.projectName = project.name;
  project.sheet.notes = topo.notes;
  for (const v of topo.vertices) {
    const u = geodeticToUtm(v.lat, v.lon);
    project.points.push({ id: v.code, x: u.x, y: u.y, z: v.h, desc: v.kind });
  }
  project.entities.push({
    id: uid("per"),
    kind: "polygon",
    layer: "LOTES",
    name: topo.property.denominacao,
    pts: topo.vertices.map((v) => {
      const u = geodeticToUtm(v.lat, v.lon);
      return { x: u.x, y: u.y };
    }),
  });
  return project;
}

export const SAMPLE_RINEX = `     2.11           OBSERVATION DATA    G                   RINEX VERSION / TYPE
GeoCAD Topo                                         MARKER NAME
GVSL                                                MARKER NUMBER
ficticio            PUC MINAS                       OBSERVER / AGENCY
REC1                LEICA GX1230                    REC # / TYPE / VERS
ANT1                LEIAX1202                       ANT # / TYPE
  4045123.1234 -4123456.2345 -2112345.3456                  APPROX POSITION XYZ
        1.2345        0.0000        0.0000                  ANTENNA: DELTA H/E/N
     1     1     0     0     0                              WAVELENGTH FACT L1/2
     4    L1    L2    C1    P2                              # / TYPES OF OBSERV
    15.0000                                                 INTERVAL
  2026     6    12    12    0    0.0000000     GPS         TIME OF FIRST OBS
                                                            END OF HEADER
 26  6 12 12  0  0.0000000  0  4G12G14G22G25
  12345678.123   9623456.234   22345678.345   22345670.111
  12345680.123   9623458.234   22345680.345   22345672.111
  12345682.123   9623460.234   22345682.345   22345674.111
  12345684.123   9623462.234   22345684.345   22345676.111
`;

export const SAMPLE_FIELD_BOOK = `STN E1 1.520
BS E0
SS E2 148.221 182.3310 89.1200 1.600 POL
SS E3 132.008 176.4420 90.4400 1.600 POL
SS V1 40.200 95.1000 88.5000 1.500 CERCA
`;
