import { downloadBlob, downloadText, fmt, formatDnitStation } from "../format";
import { buildPdf, pdfText } from "../io/pdf";
import type { Project, RoadAssembly, RoadPi, RoadPiv, XY, XYZ } from "../types";
import { roadDesign, type RoadResult, type RoadSection } from "./engine";
import { getLang, t } from "../i18n";

export interface RoadOverlay {
  center: XY[];
  stations: { x: number; y: number; heading: number; station: number; label: string }[];
  pis: XY[];
  leftDay: XY[];
  rightDay: XY[];
  leftEdge: XY[];
  rightEdge: XY[];
}

export interface RoadHost {
  project: () => Project;
  points: () => XYZ[];
  toast: (message: string) => void;
  pushUndo: () => void;
  refresh: () => void;
  fit: () => void;
}

let host: RoadHost | null = null;
let result: RoadResult | null = null;
let sectionIndex = 0;
let pickPi = false;
let bound = false;

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function num(id: string): number {
  return Number((document.querySelector(`#${id}`) as HTMLInputElement).value);
}

export function roadResult(): RoadResult | null {
  return result;
}

export function roadPicking(): boolean {
  return pickPi;
}

export function roadOverlay(): RoadOverlay | null {
  if (!result) return null;
  const notes = result.notes ?? [];
  const align = result.alignment;
  const edge = (side: "left" | "right"): XY[] => {
    if (!notes.length) return [];
    return notes.map((n) => {
      const st = align.stations.find((s) => Math.abs(s.station - n.station) < 1e-6) ?? align.points[0];
      const off = side === "left" ? n.leftEdgeOffset : n.rightEdgeOffset;
      const nx = -Math.sin(st.heading);
      const ny = Math.cos(st.heading);
      return { x: st.x - nx * off, y: st.y - ny * off };
    });
  };
  return {
    center: align.points.map((p) => ({ x: p.x, y: p.y })),
    stations: align.stations.map((s) => ({ x: s.x, y: s.y, heading: s.heading, station: s.station, label: s.label })),
    pis: host?.project().road.pis.map((p) => ({ x: p.x, y: p.y })) ?? [],
    leftDay: (result.corridor?.leftDaylight ?? []).map((p) => ({ x: p.x, y: p.y })),
    rightDay: (result.corridor?.rightDaylight ?? []).map((p) => ({ x: p.x, y: p.y })),
    leftEdge: edge("left"),
    rightEdge: edge("right"),
  };
}

export function roadNotesLines(): string[] {
  if (!result?.notes?.length) return [];
  return result.notes.map((n) => {
    const red = n.red >= 0 ? `A ${fmt(n.red, 2)}` : `C ${fmt(-n.red, 2)}`;
    return `${formatDnitStation(n.station)}  TN ${fmt(n.terrainZ, 2)}  Proj ${fmt(n.designZ, 2)}  ${red}  BE ${fmt(n.leftEdgeOffset, 2)}/${fmt(n.leftEdgeZ, 2)}  BD ${fmt(n.rightEdgeOffset, 2)}/${fmt(n.rightEdgeZ, 2)}  OE ${fmt(n.leftDayOffset, 2)}/${fmt(n.leftDayZ, 2)}  OD ${fmt(n.rightDayOffset, 2)}/${fmt(n.rightDayZ, 2)}`;
  });
}

export function notesCsv(): string {
  const rows = [
    getLang() === "en"
      ? "station,axis_ground_z,axis_design_z,cut_fill,left_edge_offset,left_edge_z,right_edge_offset,right_edge_z,left_daylight_offset,left_daylight_z,right_daylight_offset,right_daylight_z,cut_area,fill_area,superelevation"
      : "estaca,eixo_cota_tn,eixo_cota_projeto,vermelha,borda_esq_offset,borda_esq_cota,borda_dir_offset,borda_dir_cota,offset_esq,cota_offset_esq,offset_dir,cota_offset_dir,area_corte,area_aterro,superelevacao",
  ];
  for (const n of result?.notes ?? []) {
    rows.push(
      [
        formatDnitStation(n.station),
        n.terrainZ,
        n.designZ,
        n.red,
        n.leftEdgeOffset,
        n.leftEdgeZ,
        n.rightEdgeOffset,
        n.rightEdgeZ,
        n.leftDayOffset,
        n.leftDayZ,
        n.rightDayOffset,
        n.rightDayZ,
        n.cutArea,
        n.fillArea,
        n.e,
      ].join(","),
    );
  }
  return rows.join("\n");
}

function curveCsv(): string {
  const rows = [getLang() === "en" ? "pi,type,radius,delta_deg,tangent,length,external,ls_in,ls_out,theta_in,theta_out,shift_in,throw_in,pc,pt" : "pi,tipo,raio,delta_g,tangente,desenvolvimento,afastamento,ls_entrada,ls_saida,theta_entrada,theta_saida,p_entrada,k_entrada,pc,pt"];
  for (const c of result?.alignment.curves ?? []) {
    rows.push(
      [c.pi, c.kind, c.radius, c.deltaDeg, c.tangent, c.length, c.external, c.lsIn, c.lsOut, c.thetaInDeg, c.thetaOutDeg, c.shiftIn, c.throwIn, c.pc, c.pt].join(","),
    );
  }
  return rows.join("\n");
}

function curveDxf(): string {
  const lines = ["0", "SECTION", "2", "ENTITIES"];
  let y = 0;
  const text = (value: string) => {
    lines.push("0", "TEXT", "8", "CURVAS", "10", "0", "20", String(y), "40", "2.5", "1", value);
    y -= 4;
  };
  text(t("road.curveTitle"));
  text(`PI  ${t("th.kindCurve")}  R  Delta  T  D  E  Ls  PC  PT`);
  for (const c of result?.alignment.curves ?? []) {
    text(
      `${c.pi}  ${c.kind}  ${c.radius.toFixed(2)}  ${c.deltaDeg.toFixed(3)}  ${c.tangent.toFixed(2)}  ${c.length.toFixed(2)}  ${c.external.toFixed(2)}  ${c.lsIn.toFixed(1)}/${c.lsOut.toFixed(1)}  ${formatDnitStation(c.pc)}  ${formatDnitStation(c.pt)}`,
    );
  }
  for (const p of result?.alignment.points ?? []) {
    lines.push("0", "LINE", "8", "EIXO", "10", String(p.x), "20", String(p.y), "11", String(p.x), "21", String(p.y));
  }
  const pts = result?.alignment.points ?? [];
  for (let i = 1; i < pts.length; i++) {
    lines.push("0", "LINE", "8", "EIXO", "10", String(pts[i - 1].x), "20", String(pts[i - 1].y), "11", String(pts[i].x), "21", String(pts[i].y));
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

function curvePdf(): Uint8Array {
  const cmds = [pdfText(36, 560, 14, t("road.curveTitle")), pdfText(36, 542, 9, host?.project().name ?? "GeoCAD Civil")];
  let y = 520;
  cmds.push(pdfText(36, y, 8, getLang() === "en" ? "PI   Type        R        Delta      T        D        E       Ls      PC        PT" : "PI   Tipo        R        Delta      T        D        E       Ls      PC        PT"));
  y -= 14;
  for (const c of result?.alignment.curves ?? []) {
    cmds.push(
      pdfText(
        36,
        y,
        8,
        `${c.pi}   ${c.kind}   ${c.radius.toFixed(1)}   ${c.deltaDeg.toFixed(2)}   ${c.tangent.toFixed(2)}   ${c.length.toFixed(2)}   ${c.external.toFixed(2)}   ${c.lsIn.toFixed(0)}/${c.lsOut.toFixed(0)}   ${formatDnitStation(c.pc)}   ${formatDnitStation(c.pt)}`,
      ),
    );
    y -= 12;
  }
  cmds.push(pdfText(36, 28, 8, `© 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas · ${t("sheet.license")}`));
  return buildPdf({ widthMm: 297, heightMm: 210, commands: cmds });
}

function centerlineGeoJson(): string {
  const coords = (result?.alignment.points ?? []).map((p) => [p.x, p.y]);
  return JSON.stringify(
    {
      type: "FeatureCollection",
      crs: { type: "name", properties: { name: host?.project().crs ?? "EPSG:31983" } },
      features: [
        {
          type: "Feature",
          properties: { nome: "Eixo", comprimento: result?.alignment.length ?? 0 },
          geometry: { type: "LineString", coordinates: coords },
        },
      ],
    },
    null,
    2,
  );
}

function readAssembly(): RoadAssembly {
  return {
    laneLeft: num("asm-lane-l"),
    laneRight: num("asm-lane-r"),
    crown: num("asm-crown") / 100,
    shoulder: num("asm-shoulder"),
    shoulderSlope: num("asm-sh-slope") / 100,
    cutSlope: num("asm-cut"),
    fillSlope: num("asm-fill"),
    pavement: num("asm-pave"),
    emax: num("asm-emax") / 100,
    designSpeed: num("asm-speed"),
    swell: num("asm-swell"),
    ditchWidth: num("asm-ditch-w"),
    ditchDepth: num("asm-ditch-d"),
  };
}

function writeAssembly(a: RoadAssembly): void {
  (document.querySelector("#asm-lane-l") as HTMLInputElement).value = String(a.laneLeft);
  (document.querySelector("#asm-lane-r") as HTMLInputElement).value = String(a.laneRight);
  (document.querySelector("#asm-crown") as HTMLInputElement).value = String(a.crown * 100);
  (document.querySelector("#asm-shoulder") as HTMLInputElement).value = String(a.shoulder);
  (document.querySelector("#asm-sh-slope") as HTMLInputElement).value = String(a.shoulderSlope * 100);
  (document.querySelector("#asm-cut") as HTMLInputElement).value = String(a.cutSlope);
  (document.querySelector("#asm-fill") as HTMLInputElement).value = String(a.fillSlope);
  (document.querySelector("#asm-pave") as HTMLInputElement).value = String(a.pavement);
  (document.querySelector("#asm-emax") as HTMLInputElement).value = String(a.emax * 100);
  (document.querySelector("#asm-speed") as HTMLInputElement).value = String(a.designSpeed);
  (document.querySelector("#asm-swell") as HTMLInputElement).value = String(a.swell);
  (document.querySelector("#asm-ditch-w") as HTMLInputElement).value = String(a.ditchWidth);
  (document.querySelector("#asm-ditch-d") as HTMLInputElement).value = String(a.ditchDepth);
}

function renderTables(): void {
  const project = host?.project();
  if (!project) return;
  const piRows = project.road.pis
    .map(
      (p, i) =>
        `<tr data-pi="${i}"><td>${i}</td><td><input data-k="x" value="${p.x}" /></td><td><input data-k="y" value="${p.y}" /></td><td><input data-k="radius" value="${p.radius}" /></td><td><input data-k="lsIn" value="${p.lsIn}" /></td><td><input data-k="lsOut" value="${p.lsOut}" /></td></tr>`,
    )
    .join("");
  $("pi-table").innerHTML = `<table><thead><tr><th>PI</th><th>X</th><th>Y</th><th>R</th><th>${t("th.lsIn")}</th><th>${t("th.lsOut")}</th></tr></thead><tbody>${piRows}</tbody></table>`;
  const pivRows = project.road.pivs
    .map(
      (p, i) =>
        `<tr data-piv="${i}"><td><input data-k="station" value="${p.station}" /></td><td><input data-k="z" value="${p.z}" /></td><td><input data-k="lv" value="${p.lv}" /></td></tr>`,
    )
    .join("");
  $("piv-table").innerHTML = `<table><thead><tr><th>${t("th.stationM")}</th><th>${t("th.elev")}</th><th>Lv</th></tr></thead><tbody>${pivRows}</tbody></table>`;
  writeAssembly(project.road.assembly);
  const curves = result?.alignment.curves ?? [];
  $("curve-table").innerHTML = curves.length
    ? `<table><thead><tr><th>PI</th><th>${t("th.kindCurve")}</th><th>R</th><th>Δ</th><th>T</th><th>D</th><th>E</th><th>Ls</th><th>θs</th><th>p</th><th>k</th><th>PC/TS</th><th>PT/ST</th></tr></thead><tbody>${curves
        .map(
          (c) =>
            `<tr><td>${c.pi}</td><td>${c.kind}</td><td>${fmt(c.radius, 2)}</td><td>${fmt(c.deltaDeg, 3)}</td><td>${fmt(c.tangent, 2)}</td><td>${fmt(c.length, 2)}</td><td>${fmt(c.external, 2)}</td><td>${fmt(c.lsIn, 1)}/${fmt(c.lsOut, 1)}</td><td>${fmt(c.thetaInDeg, 2)}/${fmt(c.thetaOutDeg, 2)}</td><td>${fmt(c.shiftIn, 3)}</td><td>${fmt(c.throwIn, 3)}</td><td>${formatDnitStation(c.pc)}</td><td>${formatDnitStation(c.pt)}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : `<p class="hint">${t("road.needCurves")}</p>`;
  const notes = result?.notes ?? [];
  $("notes-table").innerHTML = notes.length
    ? `<table><thead><tr><th>${t("th.station")}</th><th>TN</th><th>${t("th.design")}</th><th>${t("th.red")}</th><th>${t("th.edgeL")}</th><th>${t("th.edgeR")}</th><th>${t("th.offL")}</th><th>${t("th.offR")}</th></tr></thead><tbody>${notes
        .map((n) => {
          const red = n.red >= 0 ? `A ${fmt(n.red, 2)}` : `C ${fmt(-n.red, 2)}`;
          return `<tr><td>${formatDnitStation(n.station)}</td><td>${fmt(n.terrainZ, 2)}</td><td>${fmt(n.designZ, 2)}</td><td>${red}</td><td>${fmt(n.leftEdgeOffset, 2)} / ${fmt(n.leftEdgeZ, 2)}</td><td>${fmt(n.rightEdgeOffset, 2)} / ${fmt(n.rightEdgeZ, 2)}</td><td>${fmt(n.leftDayOffset, 2)} / ${fmt(n.leftDayZ, 2)}</td><td>${fmt(n.rightDayOffset, 2)} / ${fmt(n.rightDayZ, 2)}</td></tr>`;
        })
        .join("")}</tbody></table>`
    : "";
  const vols = result?.volumes ?? [];
  const last = vols[vols.length - 1];
  $("volume-table").innerHTML = vols.length
    ? `<p class="hint">${t("road.cum", { cut: fmt(last.cumCut, 1), fill: fmt(last.cumFill, 1), net: fmt(last.cumCut - last.cumFill * (project.road.assembly.swell || 1), 1), swell: fmt(project.road.assembly.swell, 2) })}</p><table><thead><tr><th>${t("th.station")}</th><th>Ac</th><th>Aa</th><th>Vc</th><th>Va</th><th>Prism. C</th><th>Prism. A</th><th>Massa</th></tr></thead><tbody>${vols
        .map(
          (v) =>
            `<tr><td>${formatDnitStation(v.station)}</td><td>${fmt(v.cutArea, 2)}</td><td>${fmt(v.fillArea, 2)}</td><td>${fmt(v.cutVol, 1)}</td><td>${fmt(v.fillVol, 1)}</td><td>${fmt(v.prismCut, 1)}</td><td>${fmt(v.prismFill, 1)}</td><td>${fmt(v.mass, 1)}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : "";
  const vertical = result?.vertical ?? [];
  $("vertical-table").innerHTML = vertical.length
    ? `<table><thead><tr><th>PIV</th><th>i1</th><th>i2</th><th>A</th><th>Lv</th><th>K</th><th>PCV</th><th>PTV</th><th>${t("th.highLow")}</th></tr></thead><tbody>${vertical
        .map(
          (c) =>
            `<tr><td>${formatDnitStation(c.pivStation)}</td><td>${fmt(c.i1 * 100, 2)}%</td><td>${fmt(c.i2 * 100, 2)}%</td><td>${fmt(c.aPercent, 2)}%</td><td>${fmt(c.lv, 1)}</td><td>${fmt(c.k, 2)}</td><td>${formatDnitStation(c.pcv)}</td><td>${formatDnitStation(c.ptv)}</td><td>${c.extremumStation == null ? "—" : `${formatDnitStation(c.extremumStation)} / ${fmt(c.extremumZ ?? 0, 2)}`}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : "";
}

function drawProfile(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#road-profile");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 180;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = "#f7f4ee";
  ctx.fillRect(0, 0, w, h);
  const profile = result?.profile ?? [];
  if (profile.length < 2) return;
  const zs = profile.flatMap((p) => [p.terrainZ ?? p.designZ, p.designZ]);
  const minZ = Math.min(...zs) - 1;
  const maxZ = Math.max(...zs) + 1;
  const maxS = result?.alignment.length || 1;
  const xOf = (s: number) => 42 + (s / maxS) * (w - 54);
  const yOf = (z: number) => h - 22 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 36);
  ctx.strokeStyle = "#d5ddd6";
  ctx.fillStyle = "#5c6b64";
  ctx.font = "10px Outfit, sans-serif";
  for (let s = 0; s <= maxS; s += 20) {
    const x = xOf(s);
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x, h - 18);
    ctx.stroke();
    if (s % 40 === 0) ctx.fillText(formatDnitStation(s), x - 12, h - 6);
  }
  for (let i = 0; i < profile.length - 1; i++) {
    const a = profile[i];
    const b = profile[i + 1];
    if (a.terrainZ == null || b.terrainZ == null) continue;
    ctx.beginPath();
    ctx.moveTo(xOf(a.station), yOf(a.terrainZ));
    ctx.lineTo(xOf(b.station), yOf(b.terrainZ));
    ctx.lineTo(xOf(b.station), yOf(b.designZ));
    ctx.lineTo(xOf(a.station), yOf(a.designZ));
    ctx.closePath();
    ctx.fillStyle = a.designZ >= a.terrainZ ? "rgba(46, 120, 84, 0.22)" : "rgba(168, 72, 52, 0.22)";
    ctx.fill();
  }
  const stroke = (pick: (p: (typeof profile)[number]) => number | null, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    for (const p of profile) {
      const z = pick(p);
      if (z == null) continue;
      if (!started) {
        ctx.moveTo(xOf(p.station), yOf(z));
        started = true;
      } else ctx.lineTo(xOf(p.station), yOf(z));
    }
    ctx.stroke();
  };
  stroke((p) => p.terrainZ, "#6d4c32");
  stroke((p) => p.designZ, "#b86e2a");
  ctx.fillStyle = "#1d3b34";
  for (const c of result?.vertical ?? []) {
    ctx.fillText(`PCV ${formatDnitStation(c.pcv)}`, xOf(c.pcv), 16);
    ctx.fillText(`PIV K=${fmt(c.k, 1)}`, xOf(c.pivStation) - 16, 28);
    ctx.fillText(`PTV ${formatDnitStation(c.ptv)}`, xOf(c.ptv), 16);
  }
}

function drawSection(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#road-section");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 420;
  const h = canvas.clientHeight || 180;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = "#f4f7f4";
  ctx.fillRect(0, 0, w, h);
  const sections = result?.sections ?? [];
  const sec = sections[sectionIndex];
  if (!sec) return;
  $("section-label").textContent = `${formatDnitStation(sec.station)} · Ac ${fmt(sec.cutArea, 2)} m² · Aa ${fmt(sec.fillArea, 2)} m² · e ${fmt(sec.e * 100, 2)}%`;
  const offs = [...sec.ground.map((p) => p.offset), ...sec.design.map((p) => p.offset)];
  const zs = [...sec.ground.map((p) => p.z), ...sec.design.map((p) => p.z), sec.subgradeZ];
  const minO = Math.min(...offs) - 1;
  const maxO = Math.max(...offs) + 1;
  const minZ = Math.min(...zs) - 0.4;
  const maxZ = Math.max(...zs) + 0.4;
  const xOf = (o: number) => 28 + ((o - minO) / (maxO - minO || 1)) * (w - 40);
  const yOf = (z: number) => h - 18 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 32);
  const line = (pts: { offset: number; z: number }[], color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(xOf(p.offset), yOf(p.z)) : ctx.moveTo(xOf(p.offset), yOf(p.z))));
    ctx.stroke();
  };
  line(sec.ground, "#6d4c32");
  line(sec.design, "#1d4e89");
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = "#8a5a2b";
  ctx.beginPath();
  ctx.moveTo(xOf(sec.design[1]?.offset ?? -5), yOf(sec.subgradeZ));
  ctx.lineTo(xOf(sec.design[sec.design.length - 2]?.offset ?? 5), yOf(sec.subgradeZ));
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawChart(id: string, series: { x: number; y: number }[], color: string, zero = false): void {
  const canvas = document.querySelector<HTMLCanvasElement>(`#${id}`);
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 420;
  const h = canvas.clientHeight || 140;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = "#f7f4ee";
  ctx.fillRect(0, 0, w, h);
  if (series.length < 2) return;
  const minX = series[0].x;
  const maxX = series[series.length - 1].x || 1;
  const ys = series.map((p) => p.y);
  let minY = Math.min(...ys);
  let maxY = Math.max(...ys);
  if (zero) {
    minY = Math.min(minY, 0);
    maxY = Math.max(maxY, 0);
  }
  const pad = (maxY - minY) * 0.08 || 1;
  minY -= pad;
  maxY += pad;
  const xOf = (x: number) => 36 + ((x - minX) / (maxX - minX || 1)) * (w - 48);
  const yOf = (y: number) => h - 16 - ((y - minY) / (maxY - minY || 1)) * (h - 28);
  if (zero) {
    ctx.strokeStyle = "#c5cec8";
    ctx.beginPath();
    ctx.moveTo(36, yOf(0));
    ctx.lineTo(w - 8, yOf(0));
    ctx.stroke();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  series.forEach((p, i) => (i ? ctx.lineTo(xOf(p.x), yOf(p.y)) : ctx.moveTo(xOf(p.x), yOf(p.y))));
  ctx.stroke();
}

function drawRoadCharts(): void {
  drawProfile();
  drawSection();
  drawChart(
    "road-super",
    (result?.superelevation ?? []).map((p) => ({ x: p.station, y: p.e * 100 })),
    "#1d4e89",
    true,
  );
  drawChart(
    "road-bruckner",
    (result?.volumes ?? []).map((p) => ({ x: p.station, y: p.mass })),
    "#9c3b2e",
    true,
  );
}

function syncAxis(project: Project): void {
  if (!result) return;
  const pts = result.alignment.points.map((p) => ({ x: p.x, y: p.y }));
  const axisNames = new Set(["Eixo calculado", "Computed axis", t("road.axisComputed")]);
  const existing = project.entities.find((e) => e.layer === "EIXO" && e.name && axisNames.has(e.name));
  if (existing) {
    existing.pts = pts;
    existing.name = t("road.axisComputed");
  } else project.entities.push({ id: `eixo-${Date.now()}`, kind: "polyline", layer: "EIXO", pts, name: t("road.axisComputed") });
  project.alignmentId = project.entities.find((e) => e.layer === "EIXO" && e.name && axisNames.has(e.name))?.id ?? project.alignmentId;
}

export async function computeRoad(showToast = true): Promise<RoadResult> {
  if (!host) throw new Error(t("road.panelMissing"));
  const project = host.project();
  project.road.assembly = readAssembly();
  if (project.road.pis.length < 2) throw new Error(t("road.needPi"));
  const points = host.points();
  let pivs = project.road.pivs;
  const first = await roadDesign({
    pis: project.road.pis,
    points,
    pivs,
    assembly: project.road.assembly,
    step: 20,
  });
  if ((!first.sections || !first.sections.length) && points.length >= 3) {
    const length = first.alignment.length;
    pivs = [
      { station: 0, z: 0, lv: 0 },
      { station: length, z: 0, lv: 0 },
    ];
    project.road.pivs = pivs;
  }
  const data =
    first.sections && first.sections.length
      ? first
      : await roadDesign({ pis: project.road.pis, points, pivs: project.road.pivs, assembly: project.road.assembly, step: 20 });
  result = data;
  sectionIndex = Math.min(sectionIndex, Math.max(0, (data.sections?.length ?? 1) - 1));
  syncAxis(project);
  if (project.road.pivs.length) {
    const last = project.road.pivs[project.road.pivs.length - 1];
    if (last.station > data.alignment.length) last.station = Math.round(data.alignment.length * 1000) / 1000;
  }
  const panel = document.getElementById("road-panel");
  if (panel) panel.hidden = false;
  renderTables();
  drawRoadCharts();
  host.refresh();
  if (showToast) host.toast(t("road.done", { len: fmt(data.alignment.length, 1), n: data.sections?.length ?? 0 }));
  return data;
}

export function placeRoadPi(world: XY): boolean {
  if (!pickPi || !host) return false;
  host.pushUndo();
  const pis = host.project().road.pis;
  pis.push({ x: world.x, y: world.y, radius: pis.length >= 1 ? 160 : 0, lsIn: 0, lsOut: 0 });
  if (pis.length >= 2) {
    pis[0].radius = 0;
    pis[pis.length - 1].radius = 0;
  }
  renderTables();
  host.refresh();
  host.toast(t("road.piMarked", { n: pis.length - 1 }));
  return true;
}

export function syncRoadPanel(): void {
  if (!host) return;
  renderTables();
  drawRoadCharts();
  const panel = document.getElementById("road-panel");
  if (panel) panel.hidden = !result && host.project().road.pis.length === 0;
}

export function clearRoadResult(): void {
  result = null;
  sectionIndex = 0;
}

function applyTableEdits(): void {
  if (!host) return;
  const project = host.project();
  document.querySelectorAll<HTMLTableRowElement>("#pi-table tr[data-pi]").forEach((row) => {
    const i = Number(row.dataset.pi);
    const pi = project.road.pis[i];
    if (!pi) return;
    row.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
      const key = input.dataset.k as keyof RoadPi;
      pi[key] = Number(input.value);
    });
  });
  document.querySelectorAll<HTMLTableRowElement>("#piv-table tr[data-piv]").forEach((row) => {
    const i = Number(row.dataset.piv);
    const piv = project.road.pivs[i];
    if (!piv) return;
    row.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
      const key = input.dataset.k as keyof RoadPiv;
      piv[key] = Number(input.value);
    });
  });
}

export function bindRoad(next: RoadHost): void {
  host = next;
  if (bound) return;
  bound = true;
  $("btn-road-calc").addEventListener("click", () => {
    applyTableEdits();
    computeRoad().catch((err) => host?.toast(err instanceof Error ? err.message : t("road.fail")));
  });
  $("btn-road-pi").addEventListener("click", () => {
    pickPi = !pickPi;
    $("btn-road-pi").classList.toggle("active", pickPi);
    host?.toast(pickPi ? t("road.pickOn") : t("road.pickOff"));
  });
  $("btn-road-pi-add").addEventListener("click", () => {
    if (!host) return;
    host.pushUndo();
    host.project().road.pis.push({ x: 0, y: 0, radius: 0, lsIn: 0, lsOut: 0 });
    renderTables();
  });
  $("btn-piv-add").addEventListener("click", () => {
    if (!host) return;
    const station = result?.alignment.length ?? 0;
    host.project().road.pivs.push({ station, z: 0, lv: 0 });
    renderTables();
  });
  $("btn-section-prev").addEventListener("click", () => {
    sectionIndex = Math.max(0, sectionIndex - 1);
    drawSection();
  });
  $("btn-section-next").addEventListener("click", () => {
    sectionIndex = Math.min((result?.sections?.length ?? 1) - 1, sectionIndex + 1);
    drawSection();
  });
  $("btn-curve-csv").addEventListener("click", () => downloadText(curveCsv(), "tabela-curvas-horizontais.csv", "text/csv"));
  $("btn-curve-dxf").addEventListener("click", () => downloadText(curveDxf(), "tabela-curvas-horizontais.dxf", "application/dxf"));
  $("btn-curve-pdf").addEventListener("click", () => downloadBlob(new Blob([curvePdf().buffer as ArrayBuffer], { type: "application/pdf" }), "tabela-curvas-horizontais.pdf"));
  $("btn-axis-geojson").addEventListener("click", () => downloadText(centerlineGeoJson(), "eixo-alinhamento.geojson", "application/geo+json"));
  $("btn-notes-csv").addEventListener("click", () => downloadText(notesCsv(), "notas-de-servico.csv", "text/csv"));
  window.addEventListener("resize", () => drawRoadCharts());
}

export function exposeRoad(): void {
  const api = {
    result: () => result,
    notesCsv,
    compute: () => computeRoad(false),
    section: (): RoadSection | null => result?.sections?.[sectionIndex] ?? null,
  };
  (window as unknown as { geocadPhase2: typeof api }).geocadPhase2 = api;
}

export function showRoadPanel(tab: string): void {
  const panel = document.getElementById("road-panel");
  if (panel) panel.hidden = false;
  document.querySelectorAll<HTMLElement>("#road-panel [data-road-view]").forEach((el) => {
    el.hidden = el.dataset.roadView !== tab;
  });
  document.querySelectorAll<HTMLButtonElement>("#road-tabs button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.roadTab === tab);
  });
  drawRoadCharts();
}

export function bindRoadTabs(): void {
  $("road-tabs").addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-road-tab]");
    if (!btn?.dataset.roadTab) return;
    showRoadPanel(btn.dataset.roadTab);
  });
}

