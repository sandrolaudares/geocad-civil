import { hypsometric, niceStep } from "../format";
import type {
  ContourLine,
  EarthworkResult,
  Entity,
  ProfileResult,
  Project,
  TinResult,
  ToolId,
  XY,
} from "../types";
import { layerOf } from "../types";
import { dimensionGraphics } from "./dims";
import { formatDnitStation } from "../format";
import type { RoadOverlay } from "../road/phase2";
import type { SiteOverlay } from "../site/phase3";
import type { HydroOverlay } from "../hydro/phase4";
import type { ChannelOverlay } from "../channel/phase5";

export interface SnapHit {
  point: XY;
  kind: "fim" | "vertice" | "meio";
}

export interface ViewportState {
  project: Project;
  tin: TinResult | null;
  contours: ContourLine[];
  earthwork: EarthworkResult | null;
  profile: ProfileResult | null;
  showTin: boolean;
  showContours: boolean;
  showHeat: boolean;
  selectedId: string | null;
  draft: XY[];
  cursor: XY | null;
  snap: SnapHit | null;
  measure: { a: XY; b: XY } | null;
  tool: ToolId;
  grid: boolean;
  road?: RoadOverlay | null;
  site?: SiteOverlay | null;
  hydro?: HydroOverlay | null;
  channel?: ChannelOverlay | null;
  underlay?: { image: CanvasImageSource; bbox: [number, number, number, number] } | null;
}

export class Viewport {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  scale = 1;
  originX = 0;
  originY = 0;
  width = 1;
  height = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2D indisponível");
    this.ctx = ctx;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  worldToScreen(p: XY): XY {
    return {
      x: (p.x - this.originX) * this.scale + this.width / 2,
      y: this.height / 2 - (p.y - this.originY) * this.scale,
    };
  }

  screenToWorld(x: number, y: number): XY {
    return {
      x: this.originX + (x - this.width / 2) / this.scale,
      y: this.originY - (y - this.height / 2) / this.scale,
    };
  }

  eventWorld(ev: PointerEvent | WheelEvent | MouseEvent): XY {
    const rect = this.canvas.getBoundingClientRect();
    return this.screenToWorld(ev.clientX - rect.left, ev.clientY - rect.top);
  }

  panBy(dx: number, dy: number): void {
    this.originX -= dx / this.scale;
    this.originY += dy / this.scale;
  }

  zoomAt(screenX: number, screenY: number, factor: number): void {
    const before = this.screenToWorld(screenX, screenY);
    this.scale = Math.min(80, Math.max(0.002, this.scale * factor));
    const after = this.screenToWorld(screenX, screenY);
    this.originX += before.x - after.x;
    this.originY += before.y - after.y;
  }

  fit(project: Project): void {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const p of project.points) {
      xs.push(p.x);
      ys.push(p.y);
    }
    for (const e of project.entities) {
      for (const p of e.pts) {
        xs.push(p.x);
        ys.push(p.y);
      }
      if (e.kind === "circle" && e.pts[0] && e.radius) {
        xs.push(e.pts[0].x - e.radius, e.pts[0].x + e.radius);
        ys.push(e.pts[0].y - e.radius, e.pts[0].y + e.radius);
      }
    }
    if (!xs.length) {
      this.originX = 0;
      this.originY = 0;
      this.scale = 1;
      return;
    }
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    this.originX = (minX + maxX) / 2;
    this.originY = (minY + maxY) / 2;
    const pad = 48;
    const sx = (this.width - pad * 2) / Math.max(1e-6, maxX - minX);
    const sy = (this.height - pad * 2) / Math.max(1e-6, maxY - minY);
    this.scale = Math.max(0.002, Math.min(sx, sy));
  }

  fitPoints(points: XY[]): void {
    if (points.length < 2) return;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    this.originX = (minX + maxX) / 2;
    this.originY = (minY + maxY) / 2;
    const pad = 56;
    const sx = (this.width - pad * 2) / Math.max(1e-6, maxX - minX);
    const sy = (this.height - pad * 2) / Math.max(1e-6, maxY - minY);
    this.scale = Math.max(0.002, Math.min(sx, sy));
  }

  snap(world: XY, project: Project, enabled: boolean, pixelTol = 12): SnapHit | null {
    if (!enabled) return null;
    const tol = pixelTol / this.scale;
    let best: SnapHit | null = null;
    let bestD = tol;
    const consider = (point: XY, kind: SnapHit["kind"]) => {
      const d = Math.hypot(point.x - world.x, point.y - world.y);
      if (d <= bestD) {
        bestD = d;
        best = { point, kind };
      }
    };
    for (const p of project.points) consider({ x: p.x, y: p.y }, "vertice");
    for (const e of project.entities) {
      const layer = layerOf(project, e.layer);
      if (layer && !layer.visible) continue;
      for (const p of e.pts) consider(p, e.kind === "line" || e.kind === "polyline" ? "fim" : "vertice");
      if (e.kind === "circle" && e.pts[0]) consider(e.pts[0], "vertice");
      const segs = segmentsOf(e);
      for (const [a, b] of segs) {
        consider({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, "meio");
      }
    }
    return best;
  }

  hitEntity(world: XY, project: Project, pixelTol = 8): Entity | null {
    const tol = pixelTol / this.scale;
    let best: Entity | null = null;
    let bestD = tol;
    for (let i = project.entities.length - 1; i >= 0; i--) {
      const e = project.entities[i];
      const layer = layerOf(project, e.layer);
      if (layer && (!layer.visible || layer.locked)) continue;
      if (e.kind === "circle" && e.pts[0] && e.radius) {
        const d = Math.abs(Math.hypot(world.x - e.pts[0].x, world.y - e.pts[0].y) - e.radius);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
        continue;
      }
      if ((e.kind === "polygon" || e.kind === "hatch") && pointIn(world, e.pts)) {
        return e;
      }
      if (e.kind === "insert" && e.pts[0]) {
        const d = Math.hypot(world.x - e.pts[0].x, world.y - e.pts[0].y);
        if (d < bestD * 2) {
          bestD = d;
          best = e;
        }
      }
      for (const [a, b] of segmentsOf(e)) {
        const d = distToSeg(world, a, b);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
      if (e.kind === "point" && e.pts[0]) {
        const d = Math.hypot(world.x - e.pts[0].x, world.y - e.pts[0].y);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
    }
    return best;
  }

  hitVertex(world: XY, entity: Entity, pixelTol = 10): number {
    const tol = pixelTol / this.scale;
    let best = -1;
    let bestD = tol;
    entity.pts.forEach((p, i) => {
      const d = Math.hypot(world.x - p.x, world.y - p.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  draw(state: ViewportState): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = "#e7efe8";
    ctx.fillRect(0, 0, this.width, this.height);
    if (state.grid) this.drawGrid();
    if (state.underlay) this.drawUnderlay(state.underlay);
    if (state.showHeat && state.earthwork) this.drawHeat(state.earthwork);
    if (state.showTin && state.tin) this.drawTin(state.tin);
    if (state.showContours) this.drawContours(state.contours);
    this.drawXrefs(state.project);
    this.drawEntities(state);
    this.drawPoints(state.project);
    if (state.profile) this.drawStations(state.profile);
    if (state.road) this.drawRoad(state.road);
    if (state.site) this.drawSite(state.site);
    if (state.hydro) this.drawHydro(state.hydro);
    if (state.channel) this.drawChannel(state.channel);
    this.drawDraft(state);
    if (state.measure) this.drawMeasure(state.measure);
    if (state.snap) this.drawSnap(state.snap);
    this.drawChrome();
  }

  private drawUnderlay(underlay: { image: CanvasImageSource; bbox: [number, number, number, number] }): void {
    const [minX, minY, maxX, maxY] = underlay.bbox;
    const nw = this.worldToScreen({ x: minX, y: maxY });
    const se = this.worldToScreen({ x: maxX, y: minY });
    this.ctx.save();
    this.ctx.globalAlpha = 0.92;
    this.ctx.drawImage(underlay.image, nw.x, nw.y, se.x - nw.x, se.y - nw.y);
    this.ctx.restore();
  }

  private drawSite(site: SiteOverlay): void {
    const ctx = this.ctx;
    const stroke = (pts: XY[], color: string, width: number, close = false) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      if (close) ctx.closePath();
      ctx.stroke();
    };
    stroke(site.daylight, "#9c3b2e", 1.8, true);
    for (const ring of site.benches ?? []) stroke(ring, "#6b4a1b", 1.4, false);
    stroke(site.pad, "#0f6e56", 2, true);
    ctx.strokeStyle = "#8a5a2b";
    ctx.lineWidth = 1;
    for (const t of site.tadpoles) {
      const a = this.worldToScreen({ x: t.x1, y: t.y1 });
      const b = this.worldToScreen({ x: t.x2, y: t.y2 });
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 4;
      const ny = (dx / len) * 4;
      for (let k = 1; k <= 4; k++) {
        const u = k / 5;
        const x = a.x + dx * u;
        const y = a.y + dy * u;
        ctx.beginPath();
        ctx.moveTo(x - nx, y - ny);
        ctx.lineTo(x + nx * 0.35, y + ny * 0.35);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = "#1d4e89";
    ctx.fillStyle = "#1d4e89";
    ctx.font = "10px Outfit, sans-serif";
    for (const pipe of site.pipes) {
      const a = this.worldToScreen(pipe.a);
      const b = this.worldToScreen(pipe.b);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.fillText(pipe.label, (a.x + b.x) / 2, (a.y + b.y) / 2 - 4);
    }
    for (const s of site.structures) {
      const p = this.worldToScreen(s);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillText(`${s.kind} ${s.id}`, p.x + 7, p.y - 6);
    }
  }

  private drawHydro(hydro: HydroOverlay): void {
    const ctx = this.ctx;
    const fillRing = (pts: XY[], fill: string, stroke: string, width: number) => {
      if (pts.length < 3) return;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    for (const dep of hydro.depressions) {
      const tone = dep.level >= 2 ? "rgba(29, 78, 137, 0.10)" : "rgba(15, 110, 86, 0.12)";
      fillRing(dep.ring, tone, dep.level >= 2 ? "#1d4e89" : "#0f6e56", dep.level >= 2 ? 2.2 : 1.4);
      if (dep.ring[0]) {
        const s = this.worldToScreen(dep.ring[0]);
        ctx.fillStyle = "#14352c";
        ctx.font = "11px Outfit, sans-serif";
        ctx.fillText(`D${dep.id} n${dep.level}`, s.x + 4, s.y - 4);
      }
    }
    for (const pond of hydro.ponds) fillRing(pond.ring, "rgba(46, 120, 196, 0.38)", "#1d4e89", 1.6);
    const strokePath = (pts: XY[], color: string, width: number) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      const a = this.worldToScreen(pts[pts.length - 2]);
      const b = this.worldToScreen(pts[pts.length - 1]);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 8 * Math.cos(ang - 0.4), b.y - 8 * Math.sin(ang - 0.4));
      ctx.lineTo(b.x - 8 * Math.cos(ang + 0.4), b.y - 8 * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    for (const path of hydro.fsmPaths) strokePath(path.points, "#8a5a2b", 1.4);
    for (const path of hydro.spillPaths) strokePath(path.points, "#9c3b2e", 2.4);
  }

  private drawChannel(channel: ChannelOverlay): void {
    const ctx = this.ctx;
    if (channel.cells?.length) {
      ctx.fillStyle = "rgba(29, 78, 137, 0.30)";
      for (const cell of channel.cells) {
        const nw = this.worldToScreen({ x: cell.x, y: cell.y + cell.cell });
        const se = this.worldToScreen({ x: cell.x + cell.cell, y: cell.y });
        ctx.fillRect(nw.x, nw.y, se.x - nw.x, se.y - nw.y);
      }
    }
    if (channel.ring.length >= 3 && !channel.cells?.length) {
      ctx.beginPath();
      channel.ring.forEach((p, i) => {
        const s = this.worldToScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fillStyle = "rgba(29, 78, 137, 0.16)";
      ctx.fill();
      ctx.strokeStyle = "#1d4e89";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (channel.cells?.length) {
      ctx.strokeStyle = "#0b3d6e";
      ctx.lineWidth = 2.6;
      const set = new Set(channel.cells.map((c) => `${c.x.toFixed(3)},${c.y.toFixed(3)}`));
      for (const cell of channel.cells) {
        const edges: [XY, XY, string][] = [
          [{ x: cell.x, y: cell.y }, { x: cell.x + cell.cell, y: cell.y }, `${cell.x.toFixed(3)},${(cell.y - cell.cell).toFixed(3)}`],
          [{ x: cell.x + cell.cell, y: cell.y }, { x: cell.x + cell.cell, y: cell.y + cell.cell }, `${(cell.x + cell.cell).toFixed(3)},${cell.y.toFixed(3)}`],
          [{ x: cell.x + cell.cell, y: cell.y + cell.cell }, { x: cell.x, y: cell.y + cell.cell }, `${cell.x.toFixed(3)},${(cell.y + cell.cell).toFixed(3)}`],
          [{ x: cell.x, y: cell.y + cell.cell }, { x: cell.x, y: cell.y }, `${(cell.x - cell.cell).toFixed(3)},${cell.y.toFixed(3)}`],
        ];
        for (const [a, b, key] of edges) {
          if (set.has(key)) continue;
          const sa = this.worldToScreen(a);
          const sb = this.worldToScreen(b);
          ctx.beginPath();
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
          ctx.stroke();
        }
      }
    }
    const stroke = (pts: XY[], color: string, width: number) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
    };
    stroke(channel.path, "#8a5a2b", 1.6);
    stroke(channel.axis, "#0f6e56", 2.6);
    ctx.strokeStyle = "#b86e2a";
    ctx.lineWidth = 1.1;
    for (const tick of channel.sections) {
      const a = this.worldToScreen(tick.a);
      const b = this.worldToScreen(tick.b);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    if (channel.outlet) {
      const p = this.worldToScreen(channel.outlet);
      ctx.fillStyle = "#9c3b2e";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawRoad(road: RoadOverlay): void {
    const ctx = this.ctx;
    const stroke = (pts: { x: number; y: number }[], color: string, width: number) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.worldToScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
    };
    stroke(road.leftDay, "#9c3b2e", 1.6);
    stroke(road.rightDay, "#9c3b2e", 1.6);
    stroke(road.leftEdge, "#1d4e89", 1.2);
    stroke(road.rightEdge, "#1d4e89", 1.2);
    stroke(road.center, "#b86e2a", 2.2);
    ctx.fillStyle = "#1d3b34";
    ctx.font = "10px Outfit, sans-serif";
    for (const st of road.stations) {
      const c = this.worldToScreen(st);
      const nx = Math.cos(st.heading);
      const ny = -Math.sin(st.heading);
      const tick = st.label ? 9 : 5;
      ctx.strokeStyle = st.label ? "#9c3b2e" : "#3d4f48";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(c.x - nx * tick, c.y - ny * tick);
      ctx.lineTo(c.x + nx * tick, c.y + ny * tick);
      ctx.stroke();
      const major = Math.abs(st.station / 40 - Math.round(st.station / 40)) < 1e-6;
      if (st.label || major || this.scale > 2.2) {
        const text = st.label ? `${formatDnitStation(st.station)} ${st.label}` : formatDnitStation(st.station);
        ctx.fillStyle = st.label ? "#9c3b2e" : "#1d3b34";
        ctx.fillText(text, c.x + 6, c.y - 4);
      }
    }
    for (const pi of road.pis) {
      const s = this.worldToScreen(pi);
      ctx.fillStyle = "#14352c";
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawGrid(): void {
    const ctx = this.ctx;
    const step = niceStep(80 / this.scale);
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(this.width, this.height);
    const minX = Math.min(tl.x, br.x);
    const maxX = Math.max(tl.x, br.x);
    const minY = Math.min(tl.y, br.y);
    const maxY = Math.max(tl.y, br.y);
    ctx.strokeStyle = "rgba(40, 70, 60, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x0 = Math.floor(minX / step) * step;
    for (let x = x0; x <= maxX; x += step) {
      const a = this.worldToScreen({ x, y: minY });
      const b = this.worldToScreen({ x, y: maxY });
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    const y0 = Math.floor(minY / step) * step;
    for (let y = y0; y <= maxY; y += step) {
      const a = this.worldToScreen({ x: minX, y });
      const b = this.worldToScreen({ x: maxX, y });
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  private drawTin(tin: TinResult): void {
    const ctx = this.ctx;
    const span = Math.max(1e-6, tin.maxZ - tin.minZ);
    for (const [ia, ib, ic] of tin.triangles) {
      const a = tin.points[ia];
      const b = tin.points[ib];
      const c = tin.points[ic];
      if (!a || !b || !c) continue;
      const z = (a.z + b.z + c.z) / 3;
      const pa = this.worldToScreen(a);
      const pb = this.worldToScreen(b);
      const pc = this.worldToScreen(c);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.lineTo(pc.x, pc.y);
      ctx.closePath();
      ctx.fillStyle = hypsometric((z - tin.minZ) / span);
      ctx.globalAlpha = 0.55;
      ctx.fill();
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = "rgba(30, 50, 44, 0.35)";
      ctx.lineWidth = 0.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  private drawContours(lines: ContourLine[]): void {
    const ctx = this.ctx;
    for (const line of lines) {
      if (line.points.length < 2) continue;
      ctx.beginPath();
      const p0 = this.worldToScreen(line.points[0]);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < line.points.length; i++) {
        const p = this.worldToScreen(line.points[i]);
        ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = line.master ? "#6d3f16" : "#a56b32";
      ctx.lineWidth = line.master ? 1.8 : 0.9;
      ctx.stroke();
      if (line.master && line.points.length > 2) {
        const mid = line.points[Math.floor(line.points.length / 2)];
        const s = this.worldToScreen(mid);
        ctx.fillStyle = "#5c3412";
        ctx.font = "11px 'IBM Plex Mono', monospace";
        ctx.fillText(line.elevation.toFixed(1), s.x + 3, s.y - 3);
      }
    }
  }

  private drawHeat(ew: EarthworkResult): void {
    const ctx = this.ctx;
    const side = Math.sqrt(Math.max(ew.cellArea, 1e-6));
    let maxAbs = 0.01;
    for (const c of ew.cells) maxAbs = Math.max(maxAbs, Math.abs(c.delta));
    for (const c of ew.cells) {
      const p = this.worldToScreen({ x: c.x - side / 2, y: c.y + side / 2 });
      const w = side * this.scale;
      const t = Math.min(1, Math.abs(c.delta) / maxAbs);
      ctx.fillStyle = c.delta >= 0 ? `rgba(168, 52, 42, ${0.18 + t * 0.55})` : `rgba(36, 92, 168, ${0.18 + t * 0.55})`;
      ctx.fillRect(p.x, p.y, w, w);
    }
  }

  private drawXrefs(project: Project): void {
    const ctx = this.ctx;
    for (const xref of project.xrefs) {
      if (!xref.visible) continue;
      ctx.save();
      ctx.globalAlpha = Math.min(1, Math.max(0.05, xref.opacity));
      ctx.strokeStyle = "#6d7f78";
      ctx.lineWidth = 1;
      for (const e of xref.entities) {
        const pts = e.pts.map((p) => ({ x: p.x + xref.dx, y: p.y + xref.dy }));
        if (e.kind === "circle" && pts[0] && e.radius) {
          const c = this.worldToScreen(pts[0]);
          ctx.beginPath();
          ctx.arc(c.x, c.y, e.radius * this.scale, 0, Math.PI * 2);
          ctx.stroke();
          continue;
        }
        if (pts.length < 2) continue;
        ctx.beginPath();
        const p0 = this.worldToScreen(pts[0]);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < pts.length; i++) {
          const p = this.worldToScreen(pts[i]);
          ctx.lineTo(p.x, p.y);
        }
        if (e.kind === "polygon") ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawEntities(state: ViewportState): void {
    const ctx = this.ctx;
    for (const e of state.project.entities) {
      const layer = layerOf(state.project, e.layer);
      if (layer && !layer.visible) continue;
      const selected = e.id === state.selectedId;
      ctx.strokeStyle = selected ? "#c45c26" : layer?.color ?? "#1d3b34";
      ctx.fillStyle = selected ? "rgba(196, 92, 38, 0.12)" : "rgba(15, 110, 86, 0.08)";
      ctx.lineWidth = (layer?.width ?? 1.4) + (selected ? 1.2 : 0);
      if (e.kind === "insert" && e.blockName && e.pts[0]) {
        const block = state.project.blocks.find((b) => b.name === e.blockName);
        if (block) {
          const scale = e.scale ?? 1;
          const rot = ((e.rotation ?? 0) * Math.PI) / 180;
          for (const part of block.entities) {
            const pts = part.pts.map((p) => {
              const x = (p.x - block.base.x) * scale;
              const y = (p.y - block.base.y) * scale;
              return {
                x: e.pts[0].x + x * Math.cos(rot) - y * Math.sin(rot),
                y: e.pts[0].y + x * Math.sin(rot) + y * Math.cos(rot),
              };
            });
            if (part.kind === "circle" && pts[0] && part.radius) {
              const c = this.worldToScreen(pts[0]);
              ctx.beginPath();
              ctx.arc(c.x, c.y, part.radius * scale * this.scale, 0, Math.PI * 2);
              ctx.stroke();
            } else if (pts.length) {
              ctx.beginPath();
              const p0 = this.worldToScreen(pts[0]);
              ctx.moveTo(p0.x, p0.y);
              for (let i = 1; i < pts.length; i++) {
                const p = this.worldToScreen(pts[i]);
                ctx.lineTo(p.x, p.y);
              }
              if (part.kind === "polygon") ctx.closePath();
              if (part.kind === "text") {
                ctx.fillStyle = ctx.strokeStyle;
                ctx.font = "12px Outfit, sans-serif";
                ctx.fillText(part.text ?? "", p0.x, p0.y);
              } else ctx.stroke();
            }
          }
        }
        continue;
      }
      if (e.kind === "hatch" && e.hatch) {
        ctx.save();
        ctx.globalAlpha = Math.max(0.05, 1 - e.hatch.transparency);
        if (e.hatch.solid && e.pts.length >= 3) {
          ctx.beginPath();
          const p0 = this.worldToScreen(e.pts[0]);
          ctx.moveTo(p0.x, p0.y);
          for (let i = 1; i < e.pts.length; i++) {
            const p = this.worldToScreen(e.pts[i]);
            ctx.lineTo(p.x, p.y);
          }
          ctx.closePath();
          ctx.fillStyle = "rgba(15, 110, 86, 0.28)";
          ctx.fill();
        }
        ctx.strokeStyle = selected ? "#c45c26" : "#5c6b64";
        ctx.lineWidth = 0.8;
        for (const seg of e.hatch.segments) {
          const a = this.worldToScreen(seg.a);
          const b = this.worldToScreen(seg.b);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.fillStyle = "#5c6b64";
        for (const d of e.hatch.dots) {
          const p = this.worldToScreen(d);
          ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
        }
        ctx.restore();
        continue;
      }
      if (e.kind === "dimension") {
        const gfx = dimensionGraphics(e, state.project.dimStyle);
        ctx.strokeStyle = selected ? "#c45c26" : "#1d4e89";
        ctx.fillStyle = "#1d4e89";
        ctx.lineWidth = 1.15;
        if (gfx) {
          for (const stroke of [...gfx.strokes, ...gfx.ticks]) {
            if (stroke.length < 2) continue;
            ctx.beginPath();
            const p0 = this.worldToScreen(stroke[0]);
            ctx.moveTo(p0.x, p0.y);
            for (let i = 1; i < stroke.length; i++) {
              const p = this.worldToScreen(stroke[i]);
              ctx.lineTo(p.x, p.y);
            }
            ctx.stroke();
          }
          const labelAt = this.worldToScreen(gfx.textAt);
          ctx.font = `${Math.max(12, state.project.dimStyle.textHeight * this.scale)}px Outfit, sans-serif`;
          ctx.fillText(gfx.text, labelAt.x + 3, labelAt.y - 3);
        }
        continue;
      }
      if (e.kind === "text" && e.pts[0]) {
        const p = this.worldToScreen(e.pts[0]);
        ctx.fillStyle = "#1d4e89";
        ctx.font = "12px Outfit, sans-serif";
        ctx.fillText(e.text ?? e.name ?? "", p.x, p.y);
        continue;
      }
      if (e.kind === "circle" && e.pts[0] && e.radius) {
        const c = this.worldToScreen(e.pts[0]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, e.radius * this.scale, 0, Math.PI * 2);
        ctx.stroke();
      } else if (e.pts.length) {
        ctx.beginPath();
        const p0 = this.worldToScreen(e.pts[0]);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < e.pts.length; i++) {
          const p = this.worldToScreen(e.pts[i]);
          ctx.lineTo(p.x, p.y);
        }
        if (e.kind === "polygon") {
          ctx.closePath();
          ctx.fill();
        }
        if (e.kind === "point") {
          ctx.fillStyle = ctx.strokeStyle;
          ctx.fillRect(p0.x - 3, p0.y - 3, 6, 6);
        } else {
          ctx.stroke();
        }
      }
      if (selected) {
        for (const p of e.pts) {
          const s = this.worldToScreen(p);
          ctx.fillStyle = "#fff";
          ctx.strokeStyle = "#c45c26";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.rect(s.x - 4, s.y - 4, 8, 8);
          ctx.fill();
          ctx.stroke();
        }
      }
      if (e.name && e.pts[0]) {
        const c = centroid(e.pts);
        const s = this.worldToScreen(c);
        ctx.fillStyle = "#24352f";
        ctx.font = "12px Outfit, sans-serif";
        ctx.fillText(e.name, s.x + 4, s.y - 4);
      }
    }
  }

  private drawPoints(project: Project): void {
    const layer = layerOf(project, "PONTOS");
    if (layer && !layer.visible) return;
    const ctx = this.ctx;
    ctx.fillStyle = layer?.color ?? "#1d4e89";
    ctx.font = "10px 'IBM Plex Mono', monospace";
    for (const p of project.points) {
      const s = this.worldToScreen(p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 2.4, 0, Math.PI * 2);
      ctx.fill();
      if (this.scale > 1.6) {
        ctx.fillStyle = "#1d4e89";
        ctx.fillText(p.z.toFixed(1), s.x + 4, s.y - 3);
        ctx.fillStyle = layer?.color ?? "#1d4e89";
      }
    }
  }

  private drawStations(profile: ProfileResult): void {
    const ctx = this.ctx;
    ctx.fillStyle = "#3d4f48";
    ctx.font = "10px 'IBM Plex Mono', monospace";
    for (const s of profile.samples) {
      const p = this.worldToScreen(s);
      ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
    }
  }

  private drawDraft(state: ViewportState): void {
    if (!state.draft.length) return;
    const ctx = this.ctx;
    ctx.strokeStyle = "#c45c26";
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const p0 = this.worldToScreen(state.draft[0]);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < state.draft.length; i++) {
      const p = this.worldToScreen(state.draft[i]);
      ctx.lineTo(p.x, p.y);
    }
    if (state.cursor) {
      const c = this.worldToScreen(state.cursor);
      ctx.lineTo(c.x, c.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawMeasure(m: { a: XY; b: XY }): void {
    const ctx = this.ctx;
    const a = this.worldToScreen(m.a);
    const b = this.worldToScreen(m.b);
    ctx.strokeStyle = "#1d4e89";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  private drawSnap(snap: SnapHit): void {
    const ctx = this.ctx;
    const s = this.worldToScreen(snap.point);
    ctx.strokeStyle = "#0f6e56";
    ctx.lineWidth = 1.6;
    ctx.strokeRect(s.x - 6, s.y - 6, 12, 12);
  }

  private drawChrome(): void {
    const ctx = this.ctx;
    const meters = niceStep(90 / this.scale);
    const px = meters * this.scale;
    const x = 16;
    const y = this.height - 22;
    ctx.strokeStyle = "#1d3b34";
    ctx.fillStyle = "#1d3b34";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + px, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.moveTo(x + px, y - 4);
    ctx.lineTo(x + px, y + 4);
    ctx.stroke();
    ctx.font = "11px 'IBM Plex Mono', monospace";
    ctx.fillText(`${meters} m`, x, y - 8);

    const nx = this.width - 28;
    const ny = 36;
    ctx.beginPath();
    ctx.moveTo(nx, ny + 16);
    ctx.lineTo(nx, ny - 14);
    ctx.lineTo(nx - 5, ny - 4);
    ctx.moveTo(nx, ny - 14);
    ctx.lineTo(nx + 5, ny - 4);
    ctx.stroke();
    ctx.fillText("N", nx - 4, ny + 28);
  }
}

function segmentsOf(e: Entity): [XY, XY][] {
  const segs: [XY, XY][] = [];
  if (e.kind === "circle") return segs;
  for (let i = 0; i < e.pts.length - 1; i++) segs.push([e.pts[i], e.pts[i + 1]]);
  if (e.kind === "polygon" && e.pts.length > 2) segs.push([e.pts[e.pts.length - 1], e.pts[0]]);
  if (e.kind === "line" && e.pts.length >= 2) return [[e.pts[0], e.pts[1]]];
  return segs;
}

function distToSeg(p: XY, a: XY, b: XY): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  const t = len2 < 1e-18 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function pointIn(p: XY, ring: XY[]): boolean {
  let inside = false;
  let j = ring.length - 1;
  for (let i = 0; i < ring.length; i++) {
    const yi = ring[i].y;
    const yj = ring[j].y;
    if (yi > p.y !== yj > p.y && p.x < ((ring[j].x - ring[i].x) * (p.y - yi)) / (yj - yi) + ring[i].x) {
      inside = !inside;
    }
    j = i;
  }
  return inside;
}

function centroid(pts: XY[]): XY {
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / pts.length, y: y / pts.length };
}
