import { defaultAssembly, defaultLayers, defaultRoad, uid, type Entity, type Project, type SurveyPoint, type XY } from "./types";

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

export function pointsToCsv(points: SurveyPoint[]): string {
  const rows = ["id,X,Y,Z,descricao"];
  for (const p of points) {
    rows.push(`${p.id},${p.x},${p.y},${p.z},${p.desc}`);
  }
  return rows.join("\n");
}
