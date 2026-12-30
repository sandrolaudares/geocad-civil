import type { ContourLine, Entity, Project, TinResult, XY } from "../types";
import { explodeInsert } from "../cad/blocks";
import { dimensionGraphics } from "../cad/dims";
import { MM_TO_PT, buildPdfPages, pdfLine, pdfPolyline, pdfRect, pdfText } from "../io/pdf";
import { t } from "../i18n";

let sheetNotes: () => string[] = () => [];

export function setSheetNotes(provider: () => string[]): void {
  sheetNotes = provider;
}

export const ABNT_MM: Record<string, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
  A2: { w: 420, h: 594 },
  A1: { w: 594, h: 841 },
  A0: { w: 841, h: 1189 },
};

const TITLE_H = 48;
const SCALE_PRESETS = [100, 200, 250, 500, 1000, 2000];

export function sheetSizeMm(project: Project): { w: number; h: number } {
  const base = ABNT_MM[project.sheet.size] ?? ABNT_MM.A3;
  return project.sheet.landscape ? { w: base.h, h: base.w } : { w: base.w, h: base.h };
}

function visibleEntities(project: Project): Entity[] {
  const out: Entity[] = [];
  for (const e of project.entities) {
    const layer = project.layers.find((l) => l.name === e.layer);
    if (layer && !layer.visible) continue;
    if (e.kind === "insert" && e.blockName) {
      const block = project.blocks.find((b) => b.name === e.blockName);
      if (block) out.push(...explodeInsert(block, e));
      continue;
    }
    out.push(e);
  }
  for (const xref of project.xrefs) {
    if (!xref.visible) continue;
    for (const e of xref.entities) {
      out.push({
        ...e,
        pts: e.pts.map((p) => ({ x: p.x + xref.dx, y: p.y + xref.dy })),
      });
    }
  }
  return out;
}

function boundsOf(project: Project): { minX: number; minY: number; maxX: number; maxY: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of project.points) {
    xs.push(p.x);
    ys.push(p.y);
  }
  for (const e of visibleEntities(project)) {
    for (const p of e.pts) {
      xs.push(p.x);
      ys.push(p.y);
    }
    if (e.radius && e.pts[0]) {
      xs.push(e.pts[0].x - e.radius, e.pts[0].x + e.radius);
      ys.push(e.pts[0].y - e.radius, e.pts[0].y + e.radius);
    }
  }
  if (!xs.length) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function viewBox(project: Project) {
  const size = sheetSizeMm(project);
  const left = 25;
  const other = 10;
  return {
    size,
    left,
    other,
    view: {
      x: left,
      y: other + TITLE_H,
      w: size.w - left - other,
      h: size.h - other - TITLE_H - other,
    },
  };
}

export function fitSheetScale(project: Project): number {
  const { view } = viewBox(project);
  const b = boundsOf(project);
  const dx = Math.max(1, b.maxX - b.minX);
  const dy = Math.max(1, b.maxY - b.minY);
  const need = Math.max((dx * 1000) / (view.w * 0.84), (dy * 1000) / (view.h * 0.84));
  return SCALE_PRESETS.find((scale) => scale >= need) ?? Math.max(1, Math.ceil(need));
}

function scaleBarMeters(scale: number): number {
  if (scale >= 2000) return 100;
  if (scale >= 1000) return 50;
  if (scale >= 500) return 20;
  return 10;
}

export function exportSheetPdf(project: Project, tin: TinResult | null, contours: ContourLine[]): Uint8Array {
  const scale = project.sheet.scale;
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error(t("err.sheetScale"));
  const { size, left, other, view } = viewBox(project);
  const b = boundsOf(project);
  const cx = (b.minX + b.maxX) / 2 + project.sheet.panX;
  const cy = (b.minY + b.maxY) / 2 + project.sheet.panY;
  const toPaper = (p: XY) => ({
    x: (view.x + view.w / 2 + ((p.x - cx) * 1000) / scale) * MM_TO_PT,
    y: (view.y + view.h / 2 + ((p.y - cy) * 1000) / scale) * MM_TO_PT,
  });

  const cmds: string[] = ["0.2 w", "0 0 0 RG", "0 0 0 rg"];
  cmds.push(pdfRect(left * MM_TO_PT, other * MM_TO_PT, (size.w - left - other) * MM_TO_PT, (size.h - 2 * other) * MM_TO_PT));
  cmds.push(pdfRect(view.x * MM_TO_PT, view.y * MM_TO_PT, view.w * MM_TO_PT, view.h * MM_TO_PT));
  cmds.push("q");
  cmds.push(`${(view.x * MM_TO_PT).toFixed(3)} ${(view.y * MM_TO_PT).toFixed(3)} ${(view.w * MM_TO_PT).toFixed(3)} ${(view.h * MM_TO_PT).toFixed(3)} re W n`);

  const drawEnt = (e: Entity) => {
    if (e.kind === "circle" && e.pts[0] && e.radius) {
      const c = toPaper(e.pts[0]);
      const r = ((e.radius * 1000) / scale) * MM_TO_PT;
      cmds.push(`${c.x.toFixed(3)} ${c.y.toFixed(3)} ${r.toFixed(3)} 0 360 arc S`);
      return;
    }
    if (e.kind === "hatch" && e.hatch) {
      cmds.push("0.15 w");
      if (e.hatch.solid) cmds.push(pdfPolyline(e.pts.map(toPaper), true));
      for (const seg of e.hatch.segments) cmds.push(pdfLine(toPaper(seg.a).x, toPaper(seg.a).y, toPaper(seg.b).x, toPaper(seg.b).y));
      cmds.push("0.2 w");
      return;
    }
    if (e.kind === "dimension") {
      const gfx = dimensionGraphics(e, project.dimStyle);
      if (gfx) {
        for (const stroke of [...gfx.strokes, ...gfx.ticks]) {
          if (stroke.length >= 2) cmds.push(pdfPolyline(stroke.map(toPaper)));
        }
        const p = toPaper(gfx.textAt);
        cmds.push(pdfText(p.x, p.y, 8, gfx.text));
      }
      return;
    }
    if (e.kind === "text" && e.pts[0]) {
      const p = toPaper(e.pts[0]);
      cmds.push(pdfText(p.x, p.y, 8, e.text ?? e.name ?? ""));
      return;
    }
    if (e.pts.length >= 2) cmds.push(pdfPolyline(e.pts.map(toPaper), e.kind === "polygon"));
    else if (e.pts[0] && e.kind === "point") {
      const p = toPaper(e.pts[0]);
      cmds.push(pdfRect(p.x - 1.2, p.y - 1.2, 2.4, 2.4, true));
    }
  };

  if (tin) {
    cmds.push("0.1 w 0.45 0.5 0.47 RG");
    for (const [ia, ib, ic] of tin.triangles) {
      const a = tin.points[ia];
      const bpt = tin.points[ib];
      const c = tin.points[ic];
      if (!a || !bpt || !c) continue;
      cmds.push(pdfPolyline([toPaper(a), toPaper(bpt), toPaper(c)], true));
    }
    cmds.push("0.2 w 0 0 0 RG");
  }
  for (const line of contours) {
    if (line.points.length >= 2) cmds.push(pdfPolyline(line.points.map(toPaper), false));
  }
  for (const e of visibleEntities(project)) drawEnt(e);
  for (const p of project.points) {
    const s = toPaper(p);
    cmds.push(pdfRect(s.x - 0.8, s.y - 0.8, 1.6, 1.6, true));
  }
  cmds.push("Q");

  const nx = (size.w - other - 14) * MM_TO_PT;
  const ny = (view.y + view.h - 18) * MM_TO_PT;
  cmds.push(pdfLine(nx, ny - 12, nx, ny + 10));
  cmds.push(pdfLine(nx, ny + 10, nx - 4, ny + 2));
  cmds.push(pdfLine(nx, ny + 10, nx + 4, ny + 2));
  cmds.push(pdfText(nx - 3, ny + 13, 8, "N"));

  const barM = scaleBarMeters(scale);
  const barMm = (barM * 1000) / scale;
  const bx = (left + 6) * MM_TO_PT;
  const by = (view.y + 7) * MM_TO_PT;
  cmds.push(pdfLine(bx, by, bx + barMm * MM_TO_PT, by));
  cmds.push(pdfLine(bx, by - 2, bx, by + 2));
  cmds.push(pdfLine(bx + barMm * MM_TO_PT, by - 2, bx + barMm * MM_TO_PT, by + 2));
  cmds.push(pdfText(bx, by + 4, 7, `${barM} m`));

  const tx = left * MM_TO_PT;
  const ty = other * MM_TO_PT;
  const tw = (size.w - left - other) * MM_TO_PT;
  const th = TITLE_H * MM_TO_PT;
  cmds.push(pdfRect(tx, ty, tw, th));
  cmds.push(pdfLine(tx, ty + th * 0.62, tx + tw, ty + th * 0.62));
  cmds.push(pdfLine(tx + tw * 0.62, ty, tx + tw * 0.62, ty + th * 0.62));
  cmds.push(pdfText(tx + 6, ty + th - 14, 9, project.sheet.institution));
  cmds.push(pdfText(tx + 6, ty + th * 0.62 + 8, 8, `${t("sheet.projectLabel")} ${project.sheet.projectName || project.name}`));
  cmds.push(pdfText(tx + 6, ty + 18, 8, t("sheet.stampPdf", { name: project.sheet.sheetName, scale, date: project.sheet.date })));
  cmds.push(pdfText(tx + 6, ty + 7, 8, `${t("sheet.respLabel")} ${project.sheet.responsible || "—"}`));
  cmds.push(pdfText(tx + tw * 0.62 + 6, ty + 18, 8, `${t("sheet.notesLabel")} ${project.sheet.notes || "—"}`));
  cmds.push(pdfText(tx + tw * 0.62 + 6, ty + 7, 7, t("sheet.license")));

  const pages = [{ widthMm: size.w, heightMm: size.h, commands: cmds }];
  const notes = sheetNotes();
  if (notes.length) {
    const noteCmds = [
      pdfText(36, size.h * MM_TO_PT - 36, 12, t("sheet.notesTitle")),
      pdfText(36, size.h * MM_TO_PT - 52, 8, project.sheet.institution),
    ];
    let y = size.h * MM_TO_PT - 70;
    for (const line of notes.slice(0, 36)) {
      noteCmds.push(pdfText(28, y, 7, line));
      y -= 11;
    }
    noteCmds.push(pdfText(28, 24, 7, `© 2026 Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas · ${t("sheet.license")}`));
    pages.push({ widthMm: size.w, heightMm: size.h, commands: noteCmds });
  }
  return buildPdfPages(pages);
}

export function drawSheetPreview(canvas: HTMLCanvasElement, project: Project, tin: TinResult | null = null, contours: ContourLine[] = []): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { size, left, other, view } = viewBox(project);
  const cssW = Math.max(1, canvas.clientWidth || 900);
  const cssH = Math.max(1, canvas.clientHeight || 640);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#d9d3c7";
  ctx.fillRect(0, 0, cssW, cssH);
  const pad = 18;
  const s = Math.min((cssW - pad * 2) / size.w, (cssH - pad * 2) / size.h);
  const ox = (cssW - size.w * s) / 2;
  const oy = (cssH - size.h * s) / 2;
  const X = (mm: number) => ox + mm * s;
  const Y = (mm: number) => oy + (size.h - mm) * s;
  ctx.fillStyle = "#fff";
  ctx.fillRect(X(0), Y(size.h), size.w * s, size.h * s);
  ctx.strokeStyle = "#1a2420";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(X(left), Y(size.h - other), (size.w - left - other) * s, (size.h - 2 * other) * s);
  ctx.strokeRect(X(view.x), Y(view.y + view.h), view.w * s, view.h * s);

  const b = boundsOf(project);
  const cx = (b.minX + b.maxX) / 2 + project.sheet.panX;
  const cy = (b.minY + b.maxY) / 2 + project.sheet.panY;
  const scale = project.sheet.scale > 0 ? project.sheet.scale : 500;
  const to = (p: XY) => ({
    x: X(view.x + view.w / 2 + ((p.x - cx) * 1000) / scale),
    y: Y(view.y + view.h / 2 + ((p.y - cy) * 1000) / scale),
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(X(view.x), Y(view.y + view.h), view.w * s, view.h * s);
  ctx.clip();

  if (tin) {
    ctx.strokeStyle = "rgba(70, 90, 82, 0.35)";
    ctx.lineWidth = 0.6;
    for (const [ia, ib, ic] of tin.triangles) {
      const a = tin.points[ia];
      const bp = tin.points[ib];
      const c = tin.points[ic];
      if (!a || !bp || !c) continue;
      const pa = to(a);
      const pb = to(bp);
      const pc = to(c);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.lineTo(pc.x, pc.y);
      ctx.closePath();
      ctx.stroke();
    }
  }
  for (const line of contours) {
    if (line.points.length < 2) continue;
    ctx.beginPath();
    const p0 = to(line.points[0]);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < line.points.length; i++) {
      const p = to(line.points[i]);
      ctx.lineTo(p.x, p.y);
    }
    ctx.strokeStyle = line.master ? "#6d3f16" : "#a56b32";
    ctx.lineWidth = line.master ? 1.3 : 0.7;
    ctx.stroke();
  }

  for (const e of visibleEntities(project)) {
    if (e.kind === "hatch" && e.hatch) {
      ctx.globalAlpha = 1 - e.hatch.transparency;
      if (e.hatch.solid && e.pts.length >= 3) {
        ctx.beginPath();
        const p0 = to(e.pts[0]);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < e.pts.length; i++) {
          const p = to(e.pts[i]);
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.fillStyle = "rgba(15, 110, 86, 0.22)";
        ctx.fill();
      }
      ctx.strokeStyle = "#5c6b64";
      ctx.lineWidth = 0.7;
      for (const seg of e.hatch.segments) {
        const a = to(seg.a);
        const c = to(seg.b);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(c.x, c.y);
        ctx.stroke();
      }
      ctx.fillStyle = "#5c6b64";
      for (const d of e.hatch.dots) {
        const p = to(d);
        ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
      }
      ctx.globalAlpha = 1;
    }
    if (e.kind === "circle" && e.pts[0] && e.radius) {
      const c = to(e.pts[0]);
      ctx.strokeStyle = "#14352c";
      ctx.beginPath();
      ctx.arc(c.x, c.y, ((e.radius * 1000) / scale) * s, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }
    if (e.kind === "dimension") {
      const gfx = dimensionGraphics(e, project.dimStyle);
      if (!gfx) continue;
      ctx.strokeStyle = "#1d4e89";
      ctx.fillStyle = "#1d4e89";
      ctx.lineWidth = 1;
      for (const stroke of [...gfx.strokes, ...gfx.ticks]) {
        if (stroke.length < 2) continue;
        ctx.beginPath();
        const p0 = to(stroke[0]);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < stroke.length; i++) {
          const p = to(stroke[i]);
          ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
      const label = to(gfx.textAt);
      ctx.font = "11px Outfit, sans-serif";
      ctx.fillText(gfx.text, label.x + 2, label.y - 2);
      continue;
    }
    if (e.pts.length >= 2) {
      ctx.beginPath();
      const p0 = to(e.pts[0]);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < e.pts.length; i++) {
        const p = to(e.pts[i]);
        ctx.lineTo(p.x, p.y);
      }
      if (e.kind === "polygon") ctx.closePath();
      ctx.strokeStyle = "#14352c";
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    if (e.kind === "text" && e.pts[0]) {
      const p = to(e.pts[0]);
      ctx.fillStyle = "#1d4e89";
      ctx.font = "11px Outfit, sans-serif";
      ctx.fillText(e.text ?? "", p.x, p.y);
    }
  }
  ctx.restore();

  const nx = X(size.w - other - 14);
  const ny = Y(view.y + view.h - 16);
  ctx.strokeStyle = "#14352c";
  ctx.fillStyle = "#14352c";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(nx, ny + 12);
  ctx.lineTo(nx, ny - 12);
  ctx.lineTo(nx - 4, ny - 4);
  ctx.moveTo(nx, ny - 12);
  ctx.lineTo(nx + 4, ny - 4);
  ctx.stroke();
  ctx.font = "11px Outfit, sans-serif";
  ctx.fillText("N", nx - 4, ny + 24);

  const barM = scaleBarMeters(scale);
  const barPx = ((barM * 1000) / scale) * s;
  const bx = X(left + 6);
  const by = Y(view.y + 8);
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx + barPx, by);
  ctx.moveTo(bx, by - 4);
  ctx.lineTo(bx, by + 4);
  ctx.moveTo(bx + barPx, by - 4);
  ctx.lineTo(bx + barPx, by + 4);
  ctx.stroke();
  ctx.fillText(`${barM} m`, bx, by - 6);

  const titleLeft = X(left);
  const titleRight = X(size.w - other);
  const titleTop = Y(other + TITLE_H);
  const titleBottom = Y(other);
  const titleMid = titleTop + (titleBottom - titleTop) * 0.38;
  const splitX = titleLeft + (titleRight - titleLeft) * 0.62;
  ctx.strokeRect(titleLeft, titleTop, titleRight - titleLeft, titleBottom - titleTop);
  ctx.beginPath();
  ctx.moveTo(titleLeft, titleMid);
  ctx.lineTo(titleRight, titleMid);
  ctx.moveTo(splitX, titleMid);
  ctx.lineTo(splitX, titleBottom);
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.rect(titleLeft, titleTop, titleRight - titleLeft, titleBottom - titleTop);
  ctx.clip();
  ctx.fillStyle = "#1a2420";
  const titleW = titleRight - titleLeft - 16;
  let instSize = Math.max(11, Math.min(15, 3.4 * s));
  ctx.font = `${instSize}px Outfit, sans-serif`;
  while (instSize > 9 && ctx.measureText(project.sheet.institution).width > titleW) {
    instSize -= 0.5;
    ctx.font = `${instSize}px Outfit, sans-serif`;
  }
  ctx.fillText(project.sheet.institution, titleLeft + 8, titleTop + (titleMid - titleTop) * 0.62);
  ctx.font = `${Math.max(10, Math.min(13, 2.8 * s))}px Outfit, sans-serif`;
  ctx.fillText(`${t("sheet.projectLabel")} ${project.sheet.projectName || project.name}`, titleLeft + 8, titleMid + 16);
  ctx.fillText(t("sheet.stamp", { name: project.sheet.sheetName, scale, date: project.sheet.date }), titleLeft + 8, titleMid + 32);
  ctx.fillText(`${t("sheet.respLabel")} ${project.sheet.responsible || "—"}`, titleLeft + 8, titleBottom - 8);
  ctx.fillText(`${t("sheet.notesLabel")} ${project.sheet.notes || "—"}`, splitX + 8, titleMid + 16);
  ctx.fillText(t("sheet.license"), splitX + 8, titleBottom - 8);
  ctx.restore();
}
