import type { DimStyle, Entity, XY } from "../types";

export interface DimGraphics {
  strokes: XY[][];
  ticks: XY[][];
  text: string;
  textAt: XY;
}

function add(a: XY, b: XY): XY {
  return { x: a.x + b.x, y: a.y + b.y };
}

function mul(a: XY, s: number): XY {
  return { x: a.x * s, y: a.y * s };
}

function norm(dx: number, dy: number): XY {
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

export function dimensionGraphics(entity: Entity, style: DimStyle): DimGraphics | null {
  if (entity.kind !== "dimension" || !entity.pts.length) return null;
  const text = entity.dim?.text ?? entity.text ?? "";
  const kind = entity.dim?.kind ?? "aligned";
  const pts = entity.pts;

  if (kind === "leader") {
    return {
      strokes: [pts],
      ticks: [],
      text,
      textAt: pts[pts.length - 1],
    };
  }

  if ((kind === "radius" || kind === "diameter") && pts.length >= 2) {
    return {
      strokes: [[pts[0], pts[1]]],
      ticks: [],
      text,
      textAt: pts[1],
    };
  }

  if (kind === "angular" && pts.length >= 3) {
    const vertex = pts[1];
    const a = norm(pts[0].x - vertex.x, pts[0].y - vertex.y);
    const b = norm(pts[2].x - vertex.x, pts[2].y - vertex.y);
    const radius = Math.max(4, Math.hypot(pts[0].x - vertex.x, pts[0].y - vertex.y) * 0.35);
    const start = Math.atan2(a.y, a.x);
    let end = Math.atan2(b.y, b.x);
    let sweep = end - start;
    while (sweep <= -Math.PI) sweep += Math.PI * 2;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    const arc: XY[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const ang = start + (sweep * i) / steps;
      arc.push({ x: vertex.x + Math.cos(ang) * radius, y: vertex.y + Math.sin(ang) * radius });
    }
    const mid = start + sweep / 2;
    return {
      strokes: [
        [vertex, add(vertex, mul(a, radius * 1.15))],
        [vertex, add(vertex, mul(b, radius * 1.15))],
        arc,
      ],
      ticks: [],
      text,
      textAt: { x: vertex.x + Math.cos(mid) * (radius + 1.2), y: vertex.y + Math.sin(mid) * (radius + 1.2) },
    };
  }

  if (pts.length < 2) return null;
  let a = pts[0];
  let b = pts[1];
  if (kind === "linear") {
    const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    b = horizontal ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
  }
  const dir = norm(b.x - a.x, b.y - a.y);
  const perp = { x: -dir.y, y: dir.x };
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  const off = Math.max(style.textHeight * 1.6, span * 0.08, 2.2);
  const a2 = add(a, mul(perp, off));
  const b2 = add(b, mul(perp, off));
  const ext = mul(perp, off + style.textHeight * 0.45);
  const tick = style.arrow === "seta" ? style.textHeight * 0.7 : style.textHeight * 0.55;
  const tickDir = style.arrow === "seta" ? dir : norm(dir.x + perp.x, dir.y + perp.y);
  return {
    strokes: [
      [a, add(a, ext)],
      [b, add(b, ext)],
      [a2, b2],
    ],
    ticks: [
      [add(a2, mul(tickDir, -tick)), add(a2, mul(tickDir, tick))],
      [add(b2, mul(tickDir, -tick)), add(b2, mul(tickDir, tick))],
    ],
    text,
    textAt: {
      x: (a2.x + b2.x) / 2 + perp.x * style.textHeight * 0.35,
      y: (a2.y + b2.y) / 2 + perp.y * style.textHeight * 0.35,
    },
  };
}
