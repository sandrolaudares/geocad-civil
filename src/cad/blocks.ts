import type { BlockDef, Entity, XY } from "../types";
import { uid } from "../types";
import { t } from "../i18n";

function line(pts: XY[]): Entity {
  return { id: uid("blk"), kind: pts.length === 2 ? "line" : "polyline", layer: "0", pts };
}

function circle(c: XY, r: number): Entity {
  return { id: uid("blk"), kind: "circle", layer: "0", pts: [c], radius: r };
}

function poly(pts: XY[]): Entity {
  return { id: uid("blk"), kind: "polygon", layer: "0", pts };
}

export const BUILTIN_BLOCKS: BlockDef[] = [
  {
    name: "NORTE",
    base: { x: 0, y: 0 },
    attributes: [],
    entities: [
      line([{ x: 0, y: -1.2 }, { x: 0, y: 1.6 }]),
      poly([{ x: 0, y: 1.8 }, { x: -0.45, y: 0.7 }, { x: 0.45, y: 0.7 }]),
      { id: uid("blk"), kind: "text", layer: "0", pts: [{ x: 0.55, y: 1.4 }], text: "N" },
    ],
  },
  {
    name: "MARCO",
    base: { x: 0, y: 0 },
    attributes: ["NOME"],
    entities: [
      circle({ x: 0, y: 0 }, 0.6),
      line([{ x: -0.9, y: 0 }, { x: 0.9, y: 0 }]),
      line([{ x: 0, y: -0.9 }, { x: 0, y: 0.9 }]),
    ],
  },
  {
    name: "POSTE",
    base: { x: 0, y: 0 },
    attributes: [],
    entities: [circle({ x: 0, y: 0 }, 0.35), line([{ x: 0, y: 0 }, { x: 0.8, y: 0.8 }])],
  },
  {
    name: "ARVORE",
    base: { x: 0, y: 0 },
    attributes: [],
    entities: [
      circle({ x: 0, y: 0.4 }, 0.9),
      line([{ x: 0, y: -0.8 }, { x: 0, y: 0.2 }]),
    ],
  },
  {
    name: "PV",
    base: { x: 0, y: 0 },
    attributes: ["COTA"],
    entities: [circle({ x: 0, y: 0 }, 0.7), circle({ x: 0, y: 0 }, 0.25)],
  },
  {
    name: "BOCA_LOBO",
    base: { x: 0, y: 0 },
    attributes: [],
    entities: [poly([{ x: -0.8, y: -0.4 }, { x: 0.8, y: -0.4 }, { x: 0.8, y: 0.4 }, { x: -0.8, y: 0.4 }])],
  },
];

const BLOCK_LABEL_KEYS: Record<string, string> = {
  NORTE: "block.norte",
  MARCO: "block.marco",
  POSTE: "block.poste",
  ARVORE: "block.arvore",
  PV: "block.pv",
  BOCA_LOBO: "block.bl",
};

export function blockLabel(name: string): string {
  const key = BLOCK_LABEL_KEYS[name];
  return key ? t(key) : name;
}

export function transformPoint(p: XY, insert: XY, base: XY, scale: number, rotationDeg: number): XY {
  const x = (p.x - base.x) * scale;
  const y = (p.y - base.y) * scale;
  const a = (rotationDeg * Math.PI) / 180;
  return {
    x: insert.x + x * Math.cos(a) - y * Math.sin(a),
    y: insert.y + x * Math.sin(a) + y * Math.cos(a),
  };
}

export function explodeInsert(block: BlockDef, insert: Entity): Entity[] {
  const origin = insert.pts[0] ?? { x: 0, y: 0 };
  const scale = insert.scale ?? 1;
  const rotation = insert.rotation ?? 0;
  return block.entities.map((src) => ({
    ...src,
    id: uid("ent"),
    layer: insert.layer,
    pts: src.pts.map((p) => transformPoint(p, origin, block.base, scale, rotation)),
    radius: src.radius != null ? src.radius * scale : undefined,
    name: insert.attributes?.NOME ?? src.name,
  }));
}
