import { defaultAssembly, defaultLayers, defaultRoad, defaultSite, uid, type Entity, type Project, type SurveyPoint, type XY } from "./types";

function round(n: number, d = 3): number {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

function serraZ(x: number, y: number, x0: number, y0: number): number {
  const dx = x - x0;
  const dy = y - y0;
  return (
    842 +
    11 * Math.sin(dx / 85) * Math.cos(dy / 70) +
    5.5 * Math.sin((dx + dy) / 42) +
    2.4 * Math.cos((dx - dy) / 28) +
    dy * 0.012
  );
}

function rect(x: number, y: number, w: number, h: number): XY[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function poly(layer: string, pts: XY[], name?: string): Entity {
  return { id: uid("ent"), kind: "polygon", layer, pts, name };
}

function line(layer: string, pts: XY[], name?: string): Entity {
  return { id: uid("ent"), kind: "polyline", layer, pts, name };
}

export function loteamentoSerraVerde(): Project {
  const x0 = 612280;
  const y0 = 7798420;
  const points: SurveyPoint[] = [];
  let n = 1;
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 11; j++) {
      const x = x0 + i * 28;
      const y = y0 + j * 26;
      points.push({
        id: `SV-${String(n).padStart(3, "0")}`,
        x: round(x, 3),
        y: round(y, 3),
        z: round(serraZ(x, y, x0, y0), 3),
        desc: "MDT",
      });
      n++;
    }
  }

  const lots: Entity[] = [
    poly("LOTES", rect(x0 + 20, y0 + 30, 52, 38), "Lote 01"),
    poly("LOTES", rect(x0 + 78, y0 + 30, 52, 38), "Lote 02"),
    poly("LOTES", rect(x0 + 136, y0 + 30, 52, 38), "Lote 03"),
    poly("LOTES", rect(x0 + 194, y0 + 30, 58, 38), "Lote 04"),
    poly("LOTES", rect(x0 + 20, y0 + 78, 52, 40), "Lote 05"),
    poly("LOTES", rect(x0 + 78, y0 + 78, 52, 40), "Lote 06"),
    poly("LOTES", rect(x0 + 194, y0 + 78, 58, 40), "Lote 07"),
    poly("LOTES", rect(x0 + 20, y0 + 150, 70, 46), "Lote 08"),
    poly("LOTES", rect(x0 + 100, y0 + 150, 70, 46), "Lote 09"),
    poly("LOTES", rect(x0 + 180, y0 + 150, 72, 46), "Lote 10"),
  ];

  const axis = line(
    "EIXO",
    [
      { x: x0 + 8, y: y0 + 128 },
      { x: x0 + 90, y: y0 + 132 },
      { x: x0 + 170, y: y0 + 126 },
      { x: x0 + 250, y: y0 + 134 },
      { x: x0 + 330, y: y0 + 130 },
    ],
    "Eixo da via",
  );

  const plateauPts = rect(x0 + 136, y0 + 74, 52, 48);
  const plateau = poly("PLATO", plateauPts, "Platô da edificação");
  const zs = plateauPts.map((p) => serraZ(p.x, p.y, x0, y0));
  const plateauZ = round(zs.reduce((a, b) => a + b, 0) / zs.length - 0.4, 2);

  const buildings: Entity[] = [
    poly("0", rect(x0 + 146, y0 + 84, 14, 10), "Edificação A"),
    poly("0", rect(x0 + 166, y0 + 86, 12, 12), "Edificação B"),
  ];

  return {
    name: "Loteamento Serra Verde",
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [...lots, axis, plateau, ...buildings],
    points,
    stationStep: 20,
    contourInterval: 1,
    plateauZ,
    plateauId: plateau.id,
    alignmentId: axis.id,
    grade: [],
    corridorId: null,
    road: defaultRoad(),
    site: defaultSite(),
    blocks: [],
    xrefs: [],
    dimStyle: { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" },
    sheet: {
      size: "A3",
      landscape: true,
      scale: 500,
      institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
      projectName: "Loteamento Serra Verde",
      sheetName: "01",
      date: new Date().toISOString().slice(0, 10),
      responsible: "",
      notes: "",
      panX: 0,
      panY: 0,
    },
  };
}

function headingPoint(x: number, y: number, headingDeg: number, dist: number): XY {
  const a = (headingDeg * Math.PI) / 180;
  return { x: x + Math.sin(a) * dist, y: y + Math.cos(a) * dist };
}

function appendTangent(pts: XY[], heading: number, length: number, step: number): void {
  const start = pts[pts.length - 1];
  const n = Math.max(1, Math.round(length / step));
  for (let i = 1; i <= n; i++) {
    pts.push(headingPoint(start.x, start.y, heading, (length * i) / n));
  }
}

function appendCurve(pts: XY[], heading: number, radius: number, deltaDeg: number, step: number): number {
  const start = pts[pts.length - 1];
  const sign = deltaDeg >= 0 ? 1 : -1;
  const rad = (heading * Math.PI) / 180;
  const cx = start.x + Math.cos(rad) * radius * sign;
  const cy = start.y - Math.sin(rad) * radius * sign;
  const a0 = Math.atan2(start.y - cy, start.x - cx);
  const sweep = (deltaDeg * Math.PI) / 180;
  const arcLen = Math.abs(sweep) * radius;
  const n = Math.max(4, Math.round(arcLen / step));
  for (let i = 1; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return heading + deltaDeg;
}

function roadTerrain(station: number, lateral: number): number {
  const along =
    918 -
    station * 0.018 +
    7.5 * Math.sin(station / 140) +
    3.2 * Math.cos(station / 55);
  const cross = lateral * 0.045 + 1.6 * Math.sin(lateral / 6);
  return along + cross;
}

export function trechoMg010(): Project {
  const axisPts: XY[] = [{ x: 623140, y: 7818650 }];
  let heading = 58;
  appendTangent(axisPts, heading, 180, 20);
  heading = appendCurve(axisPts, heading, 220, 32, 12);
  appendTangent(axisPts, heading, 160, 20);
  heading = appendCurve(axisPts, heading, 180, -24, 12);
  appendTangent(axisPts, heading, 200, 20);

  const axis = line("EIXO", axisPts.map((p) => ({ x: round(p.x), y: round(p.y) })), "Eixo MG-010");

  const points: SurveyPoint[] = [];
  let station = 0;
  let id = 1;
  for (let i = 0; i < axisPts.length; i++) {
    if (i > 0) {
      const dx = axisPts[i].x - axisPts[i - 1].x;
      const dy = axisPts[i].y - axisPts[i - 1].y;
      station += Math.hypot(dx, dy);
    }
    const prev = axisPts[Math.max(0, i - 1)];
    const next = axisPts[Math.min(axisPts.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len;
    const ny = tx / len;
    for (const lat of [-18, -10, -4, 0, 4, 10, 18]) {
      const x = axisPts[i].x + nx * lat;
      const y = axisPts[i].y + ny * lat;
      points.push({
        id: `MG-${String(id).padStart(3, "0")}`,
        x: round(x),
        y: round(y),
        z: round(roadTerrain(station, lat), 3),
        desc: lat === 0 ? "EIXO" : "FAIXA",
      });
      id++;
    }
  }

  const left: XY[] = [];
  const right: XY[] = [];
  for (let i = 0; i < axisPts.length; i++) {
    const prev = axisPts[Math.max(0, i - 1)];
    const next = axisPts[Math.min(axisPts.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len;
    const ny = tx / len;
    left.push({ x: axisPts[i].x + nx * 8, y: axisPts[i].y + ny * 8 });
    right.push({ x: axisPts[i].x - nx * 8, y: axisPts[i].y - ny * 8 });
  }
  const corridor = poly("PLATO", [...left, ...right.reverse()], "Faixa de terraplenagem");

  let total = 0;
  for (let i = 1; i < axisPts.length; i++) {
    total += Math.hypot(axisPts[i].x - axisPts[i - 1].x, axisPts[i].y - axisPts[i - 1].y);
  }
  const z0 = roadTerrain(0, 0) + 1.4;
  const z1 = roadTerrain(total, 0) + 0.6;
  const grade = [
    { station: 0, z: round(z0, 3) },
    { station: round(total * 0.35, 3), z: round(z0 + (z1 - z0) * 0.28 - 1.1, 3) },
    { station: round(total * 0.7, 3), z: round(z0 + (z1 - z0) * 0.72 + 0.4, 3) },
    { station: round(total, 3), z: round(z1, 3) },
  ];

  return {
    name: "Trecho Rodoviário MG-010",
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [axis, corridor],
    points,
    stationStep: 20,
    contourInterval: 1,
    plateauZ: null,
    plateauId: null,
    alignmentId: axis.id,
    grade,
    corridorId: corridor.id,
    road: defaultRoad(),
    site: defaultSite(),
    blocks: [],
    xrefs: [],
    dimStyle: { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" },
    sheet: {
      size: "A3",
      landscape: true,
      scale: 1000,
      institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
      projectName: "Trecho Rodoviário MG-010",
      sheetName: "01",
      date: new Date().toISOString().slice(0, 10),
      responsible: "",
      notes: "",
      panX: 0,
      panY: 0,
    },
  };
}

function parkZ(x: number, y: number, x0: number, y0: number): number {
  const dx = x - x0;
  const dy = y - y0;
  return 818 + 0.01 * dx + 1.8 * Math.sin(dx / 78) + 1.1 * Math.cos(dy / 62) - 0.003 * dy;
}

export function estradaDoParque(): Project {
  const x0 = 612480;
  const y0 = 7798680;
  const p0 = { x: x0, y: y0 + 60 };
  const p1 = { x: x0 + 190, y: y0 + 60 };
  const p2 = { x: p1.x + 170 * Math.cos((30 * Math.PI) / 180), y: p1.y + 170 * Math.sin((30 * Math.PI) / 180) };
  const p3 = { x: p2.x + 250 * Math.cos((70 * Math.PI) / 180), y: p2.y + 250 * Math.sin((70 * Math.PI) / 180) };
  const points: SurveyPoint[] = [];
  let n = 1;
  for (let i = 0; i < 28; i++) {
    for (let j = 0; j < 24; j++) {
      const x = x0 - 40 + i * 20;
      const y = y0 - 20 + j * 20;
      points.push({
        id: `EP-${String(n).padStart(3, "0")}`,
        x: round(x),
        y: round(y),
        z: round(parkZ(x, y, x0, y0), 3),
        desc: "MDT",
      });
      n++;
    }
  }
  const pis = [
    { x: round(p0.x), y: round(p0.y), radius: 0, lsIn: 0, lsOut: 0 },
    { x: round(p1.x), y: round(p1.y), radius: 200, lsIn: 0, lsOut: 0 },
    { x: round(p2.x), y: round(p2.y), radius: 160, lsIn: 40, lsOut: 40 },
    { x: round(p3.x), y: round(p3.y), radius: 0, lsIn: 0, lsOut: 0 },
  ];
  const zAt = (x: number, y: number) => parkZ(x, y, x0, y0);
  return {
    name: "Rodovia Vicinal — Estrada do Parque (600 m)",
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [
      line("EIXO", pis.map((p) => ({ x: p.x, y: p.y })), "Eixo pelos PIs"),
    ],
    points,
    stationStep: 20,
    contourInterval: 1,
    plateauZ: null,
    plateauId: null,
    alignmentId: null,
    grade: [],
    corridorId: null,
    site: defaultSite(),
    road: {
      pis,
      pivs: [
        { station: 0, z: round(zAt(p0.x, p0.y) + 0.6, 3), lv: 0 },
        { station: 180, z: round(zAt(p1.x, p1.y) + 1.4, 3), lv: 80 },
        { station: 380, z: round(zAt(p2.x, p2.y) - 0.4, 3), lv: 70 },
        { station: 560, z: round(zAt(p3.x, p3.y) + 0.5, 3), lv: 0 },
      ],
      assembly: defaultAssembly(),
    },
    blocks: [],
    xrefs: [],
    dimStyle: { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" },
    sheet: {
      size: "A3",
      landscape: true,
      scale: 1000,
      institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
      projectName: "Rodovia Vicinal — Estrada do Parque",
      sheetName: "01",
      date: new Date().toISOString().slice(0, 10),
      responsible: "",
      notes: "Notas de serviço de terraplenagem na prancha complementar.",
      panX: 0,
      panY: 0,
    },
  };
}

function industrialZ(x: number, y: number, x0: number, y0: number): number {
  const dx = x - x0;
  const dy = y - y0;
  const regional = 836 - 0.008 * dx - 0.005 * dy;
  const cutHill = 13.6 * Math.exp(-((dx - 148) ** 2) / 640 - ((dy - 99) ** 2) / 480);
  const fillBowl = -12.8 * Math.exp(-((dx - 56) ** 2) / 600 - ((dy - 99) ** 2) / 460);
  return regional + cutHill + fillBowl;
}

function fallingInverts(
  structures: { id: string; x: number; y: number; invert: number }[],
  chain: string[],
  zOf: (x: number, y: number) => number,
  startDepth: number,
  slope: number,
  minDepth: number,
): void {
  const byId = new Map(structures.map((s) => [s.id, s]));
  const first = byId.get(chain[0]);
  if (!first) return;
  first.invert = round(zOf(first.x, first.y) - startDepth);
  for (let i = 1; i < chain.length; i++) {
    const a = byId.get(chain[i - 1]);
    const b = byId.get(chain[i]);
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const dropped = a.invert - slope * length;
    const covered = zOf(b.x, b.y) - minDepth;
    b.invert = round(Math.min(dropped, covered));
  }
}

export function loteamentoIndustrial(): Project {
  const x0 = 612620;
  const y0 = 7799020;
  const points: SurveyPoint[] = [];
  let n = 1;
  for (let i = 0; i < 22; i++) {
    for (let j = 0; j < 16; j++) {
      const x = x0 + i * 12;
      const y = y0 + j * 12;
      points.push({
        id: `PI-${String(n).padStart(3, "0")}`,
        x: round(x),
        y: round(y),
        z: round(industrialZ(x, y, x0, y0), 3),
        desc: "MDT",
      });
      n++;
    }
  }
  const pad = [
    { x: x0 + 72, y: y0 + 78 },
    { x: x0 + 132, y: y0 + 78 },
    { x: x0 + 132, y: y0 + 120 },
    { x: x0 + 72, y: y0 + 120 },
  ];
  const zMean = pad.reduce((sum, p) => sum + industrialZ(p.x, p.y, x0, y0), 0) / pad.length;
  const zOf = (x: number, y: number) => industrialZ(x, y, x0, y0);
  const structures = [
    { id: "BL-01", kind: "BL" as const, x: x0 + 36, y: y0 + 42, invert: 0, diameter: 1.0 },
    { id: "PV-01", kind: "PV" as const, x: x0 + 84, y: y0 + 42, invert: 0, diameter: 1.2 },
    { id: "PV-02", kind: "PV" as const, x: x0 + 140, y: y0 + 42, invert: 0, diameter: 1.2 },
    { id: "PV-03", kind: "PV" as const, x: x0 + 198, y: y0 + 48, invert: 0, diameter: 1.2 },
    { id: "CL-01", kind: "CL" as const, x: x0 + 84, y: y0 + 60, invert: 0, diameter: 0.8 },
    { id: "PV-E1", kind: "PV" as const, x: x0 + 48, y: y0 + 158, invert: 0, diameter: 1.0 },
    { id: "PV-E2", kind: "PV" as const, x: x0 + 108, y: y0 + 158, invert: 0, diameter: 1.0 },
    { id: "PV-E3", kind: "PV" as const, x: x0 + 168, y: y0 + 162, invert: 0, diameter: 1.0 },
  ];
  fallingInverts(structures, ["BL-01", "PV-01", "PV-02", "PV-03"], zOf, 1.85, 0.007, 1.7);
  fallingInverts(structures, ["PV-E1", "PV-E2", "PV-E3"], zOf, 1.55, 0.009, 1.45);
  const pv01 = structures.find((s) => s.id === "PV-01");
  const cl = structures.find((s) => s.id === "CL-01");
  if (pv01 && cl) {
    const length = Math.hypot(cl.x - pv01.x, cl.y - pv01.y);
    cl.invert = round(Math.min(pv01.invert + 0.008 * length, zOf(cl.x, cl.y) - 1.45));
    if (cl.invert <= pv01.invert) cl.invert = round(pv01.invert + 0.12);
  }
  return {
    name: "Loteamento Completo — Platô Industrial + Rede de Drenagem",
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [poly("PLATO", pad, "Platô industrial")],
    points,
    stationStep: 20,
    contourInterval: 1,
    plateauZ: round(zMean, 2),
    plateauId: null,
    alignmentId: null,
    grade: [],
    corridorId: null,
    road: defaultRoad(),
    site: {
      pad: {
        polygon: pad,
        elevation: null,
        balance: true,
        cutSlope: 1,
        fillSlope: 1.5,
        bench: true,
        benchHeight: 6,
        benchWidth: 2.5,
        benchDrain: 0.02,
      },
      structures,
      pipes: [
        { id: "D-01", from: "BL-01", to: "PV-01", dn: 400, material: "Concreto", flow: 45, system: "drenagem" },
        { id: "D-02", from: "CL-01", to: "PV-01", dn: 300, material: "Concreto", flow: 18, system: "drenagem" },
        { id: "D-03", from: "PV-01", to: "PV-02", dn: 500, material: "Concreto", flow: 70, system: "drenagem" },
        { id: "D-04", from: "PV-02", to: "PV-03", dn: 600, material: "Concreto", flow: 95, system: "drenagem" },
        { id: "E-01", from: "PV-E1", to: "PV-E2", dn: 150, material: "PVC", flow: 8, system: "esgoto" },
        { id: "E-02", from: "PV-E2", to: "PV-E3", dn: 150, material: "PVC", flow: 12, system: "esgoto" },
      ],
    },
    blocks: [],
    xrefs: [],
    dimStyle: { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" },
    sheet: {
      size: "A3",
      landscape: true,
      scale: 500,
      institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
      projectName: "Loteamento Completo — Platô Industrial + Rede de Drenagem",
      sheetName: "01",
      date: new Date().toISOString().slice(0, 10),
      responsible: "",
      notes: "Quantitativos da rede e do platô na prancha complementar.",
      panX: 0,
      panY: 0,
    },
  };
}

function basinZ(x: number, y: number, x0: number, y0: number): number {
  const cx = x0 + 160;
  const cy = y0 + 128;
  let z = 88 - 0.006 * (x - x0) + 0.003 * (y - y0);
  const r = Math.hypot(x - cx, y - cy);
  if (r < 92) z -= 2.6 * (1 - r / 92) ** 1.15;
  const p1 = Math.hypot(x - (cx - 32), y - cy);
  const p2 = Math.hypot(x - (cx + 34), y - (cy + 8));
  if (p1 < 22) z -= 1.55 * (1 - p1 / 22);
  if (p2 < 20) z -= 1.35 * (1 - p2 / 20);
  if (x > x0 + 248 && x < x0 + 270) z += 1.7;
  return z;
}

export function baciasAninhadas(): Project {
  const x0 = 612400;
  const y0 = 7798600;
  const points: SurveyPoint[] = [];
  let n = 1;
  for (let i = 0; i < 42; i++) {
    for (let j = 0; j < 34; j++) {
      const x = x0 + i * 8;
      const y = y0 + j * 8;
      points.push({
        id: `BA-${String(n).padStart(3, "0")}`,
        x: round(x, 3),
        y: round(y, 3),
        z: round(basinZ(x, y, x0, y0), 3),
        desc: "MDT",
      });
      n++;
    }
  }
  const zOf = (x: number, y: number) => basinZ(x, y, x0, y0);
  const structures = [
    { id: "BL-01", kind: "BL" as const, x: x0 + 236, y: y0 + 128, invert: round(zOf(x0 + 236, y0 + 128) - 1.4), diameter: 1.0 },
    { id: "PV-01", kind: "PV" as const, x: x0 + 284, y: y0 + 128, invert: round(zOf(x0 + 284, y0 + 128) - 1.6), diameter: 1.2 },
  ];
  return {
    name: "Bacias Aninhadas — Depressões e Fill-Spill",
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [
      line("EIXO", [
        { x: x0 + 24, y: y0 + 40 },
        { x: x0 + 300, y: y0 + 48 },
      ], "Acesso"),
    ],
    points,
    stationStep: 20,
    contourInterval: 0.5,
    plateauZ: null,
    plateauId: null,
    alignmentId: null,
    grade: [],
    corridorId: null,
    road: defaultRoad(),
    site: {
      pad: null,
      structures,
      pipes: [{ id: "D-01", from: "BL-01", to: "PV-01", dn: 600, material: "Concreto", flow: 80, system: "drenagem" }],
    },
    blocks: [],
    xrefs: [],
    dimStyle: { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" },
    sheet: {
      size: "A3",
      landscape: true,
      scale: 500,
      institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
      projectName: "Bacias Aninhadas — Depressões e Fill-Spill",
      sheetName: "01",
      date: new Date().toISOString().slice(0, 10),
      responsible: "",
      notes: "Depressões aninhadas, tempo de enchimento e caminhos de extravasamento.",
      panX: 0,
      panY: 0,
    },
  };
}

function canalZ(x: number, y: number, x0: number, y0: number): number {
  const cx = x0 + 288;
  const outletY = y0 + 36;
  const dx = x - cx;
  const up = y - outletY;
  const head = 390;
  let half = 0;
  if (up >= 0 && up <= head) {
    half = 36 + 132 * Math.sin((Math.PI * up) / head) ** 0.72;
  }
  if (up >= -8 && up <= head && Math.abs(dx) <= half) {
    return 815 + 0.028 * Math.max(up, 0) + 0.032 * Math.abs(dx) + 0.25 * Math.sin(dx / 55);
  }
  const divide = Math.max(half, 24);
  const away = Math.max(0, Math.abs(dx) - divide) + Math.max(0, -up) + Math.max(0, up - head);
  return 828 + 0.018 * away - 0.01 * Math.max(up, 0);
}

export function gemeoDigitalExemplo(): Project {
  const project = canalDrenagemExemplo();
  project.name = "Gêmeo digital — drenagem e edificação exemplo";
  project.sheet.projectName = project.name;
  project.sheet.notes = "Modelo IFC aberto, canal de drenagem e série temporal de sensores.";
  return project;
}

export function canalDrenagemExemplo(): Project {
  const x0 = 612140;
  const y0 = 7798120;
  const points: SurveyPoint[] = [];
  let n = 1;
  for (let i = 0; i < 36; i++) {
    for (let j = 0; j < 28; j++) {
      const x = x0 + i * 16;
      const y = y0 + j * 16;
      points.push({
        id: `CD-${String(n).padStart(3, "0")}`,
        x: round(x, 3),
        y: round(y, 3),
        z: round(canalZ(x, y, x0, y0), 3),
        desc: "MDT",
      });
      n++;
    }
  }
  return {
    name: "Canal de drenagem — bacia exemplo",
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [],
    points,
    stationStep: 20,
    contourInterval: 1,
    plateauZ: null,
    plateauId: null,
    alignmentId: null,
    grade: [],
    corridorId: null,
    road: defaultRoad(),
    site: defaultSite(),
    blocks: [],
    xrefs: [],
    dimStyle: { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" },
    sheet: {
      size: "A3",
      landscape: true,
      scale: 1000,
      institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
      projectName: "Canal de drenagem — bacia exemplo",
      sheetName: "01",
      date: new Date().toISOString().slice(0, 10),
      responsible: "",
      notes: "Bacia contribuinte, tempo de concentração, IDF de exemplo, vazão de pico e canal trapezoidal.",
      panX: 0,
      panY: 0,
    },
  };
}

export function canalDrenagemSeed(): { outlet: XY; axis: XY[] } {
  const x0 = 612140;
  const y0 = 7798120;
  return {
    outlet: { x: x0 + 288, y: y0 + 36 },
    axis: [],
  };
}

export function pointsToCsv(points: SurveyPoint[], lang: "pt" | "en" = "pt"): string {
  const rows = [lang === "en" ? "id,X,Y,Z,description" : "id,X,Y,Z,descricao"];
  for (const p of points) {
    rows.push(`${p.id},${p.x},${p.y},${p.z},${p.desc}`);
  }
  return rows.join("\n");
}
