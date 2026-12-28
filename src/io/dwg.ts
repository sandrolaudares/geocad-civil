import {
  ACadVersion,
  CadDocument,
  Circle,
  DwgReader,
  DwgWriter,
  DxfWriter,
  Line,
  LwPolyline,
  LwPolylineVertex,
  Point,
  XY as CadXY,
  XYZ,
} from "@node-projects/acad-ts";
import type { Entity, Project, SurveyPoint } from "../types";
import { uid } from "../types";
import { explodeInsert } from "../cad/blocks";

function layerName(entity: { layer?: { name?: string } | string }): string {
  const layer = entity.layer;
  if (!layer) return "0";
  if (typeof layer === "string") return layer;
  return layer.name || "0";
}

export function parseDwg(buffer: ArrayBuffer): { points: SurveyPoint[]; entities: Entity[] } {
  const doc = DwgReader.readFromStream(buffer);
  const points: SurveyPoint[] = [];
  const entities: Entity[] = [];
  const space = doc.modelSpace;
  if (!space) throw new Error("DWG sem espaço do modelo");
  for (const raw of space.entities) {
    const entity = raw as {
      objectName?: string;
      subclassMarker?: string;
      layer?: { name?: string };
      startPoint?: XYZ;
      endPoint?: XYZ;
      center?: XYZ;
      radius?: number;
      location?: XYZ;
      vertices?: { location: { x: number; y: number } }[];
      isClosed?: boolean;
      insertPoint?: XYZ;
      block?: { name?: string };
      xScale?: number;
      rotation?: number;
    };
    const kind = String(entity.objectName || entity.subclassMarker || "").toUpperCase();
    const layer = layerName(entity);
    if ((kind === "LINE" || kind === "ACDBLINE") && entity.startPoint && entity.endPoint) {
      entities.push({
        id: uid("ent"),
        kind: "line",
        layer,
        pts: [
          { x: entity.startPoint.x, y: entity.startPoint.y },
          { x: entity.endPoint.x, y: entity.endPoint.y },
        ],
      });
    } else if ((kind === "CIRCLE" || kind === "ACDBCIRCLE") && entity.center && entity.radius) {
      entities.push({
        id: uid("ent"),
        kind: "circle",
        layer,
        pts: [{ x: entity.center.x, y: entity.center.y }],
        radius: entity.radius,
      });
    } else if ((kind === "POINT" || kind === "ACDBPOINT") && entity.location) {
      points.push({
        id: `DWG-${points.length + 1}`,
        x: entity.location.x,
        y: entity.location.y,
        z: entity.location.z ?? 0,
        desc: layer,
      });
    } else if ((kind === "LWPOLYLINE" || kind === "POLYLINE2D" || kind === "POLYLINE" || kind === "ACDBPOLYLINE") && entity.vertices?.length) {
      const pts = entity.vertices.map((v) => ({ x: v.location.x, y: v.location.y }));
      entities.push({
        id: uid("ent"),
        kind: entity.isClosed ? "polygon" : "polyline",
        layer,
        pts,
      });
    } else if ((kind === "ARC" || kind === "ACDBARC") && entity.center && entity.radius) {
      entities.push({
        id: uid("ent"),
        kind: "circle",
        layer,
        pts: [{ x: entity.center.x, y: entity.center.y }],
        radius: entity.radius,
        name: "arco",
      });
    }
  }
  if (!points.length && !entities.length) throw new Error("DWG sem entidades reconhecidas");
  return { points, entities };
}

function addEntity(doc: CadDocument, entity: Entity): void {
  const space = doc.modelSpace;
  if (!space) return;
  if (entity.kind === "line" && entity.pts.length >= 2) {
    space.entities.add(new Line(new XYZ(entity.pts[0].x, entity.pts[0].y, 0), new XYZ(entity.pts[1].x, entity.pts[1].y, 0)));
  } else if (entity.kind === "circle" && entity.pts[0] && entity.radius) {
    const circle = new Circle();
    circle.center = new XYZ(entity.pts[0].x, entity.pts[0].y, 0);
    circle.radius = entity.radius;
    space.entities.add(circle);
  } else if (entity.kind === "point" && entity.pts[0]) {
    const point = new Point();
    point.location = new XYZ(entity.pts[0].x, entity.pts[0].y, entity.z ?? 0);
    space.entities.add(point);
  } else if ((entity.kind === "polyline" || entity.kind === "polygon" || entity.kind === "arc") && entity.pts.length >= 2) {
    const verts = entity.pts.map((p) => new LwPolylineVertex(new CadXY(p.x, p.y)));
    const poly = new LwPolyline(verts);
    poly.isClosed = entity.kind === "polygon";
    space.entities.add(poly);
  } else if (entity.kind === "hatch" && entity.hatch) {
    for (const seg of entity.hatch.segments) {
      space.entities.add(new Line(new XYZ(seg.a.x, seg.a.y, 0), new XYZ(seg.b.x, seg.b.y, 0)));
    }
    if (entity.pts.length >= 2) {
      const verts = entity.pts.map((p) => new LwPolylineVertex(new CadXY(p.x, p.y)));
      const poly = new LwPolyline(verts);
      poly.isClosed = true;
      space.entities.add(poly);
    }
  } else if (entity.kind === "dimension" && entity.pts.length >= 2) {
    space.entities.add(new Line(new XYZ(entity.pts[0].x, entity.pts[0].y, 0), new XYZ(entity.pts[1].x, entity.pts[1].y, 0)));
  }
}

export function projectToCadDocument(project: Project): CadDocument {
  const doc = new CadDocument();
  doc.header.version = ACadVersion.AC1024;
  for (const p of project.points) {
    const point = new Point();
    point.location = new XYZ(p.x, p.y, p.z);
    doc.modelSpace?.entities.add(point);
  }
  for (const entity of project.entities) {
    if (entity.kind === "insert" && entity.blockName) {
      const block = project.blocks.find((b) => b.name === entity.blockName);
      if (block) {
        for (const part of explodeInsert(block, entity)) addEntity(doc, part);
      }
      continue;
    }
    addEntity(doc, entity);
  }
  return doc;
}

export function exportDwg(project: Project): Uint8Array {
  return DwgWriter.writeToBuffer(projectToCadDocument(project));
}

export function exportDxfModern(project: Project): string {
  const doc = projectToCadDocument(project);
  doc.header.version = ACadVersion.AC1024;
  const chunks: string[] = [];
  const writer = new DxfWriter(
    {
      write(value: string) {
        chunks.push(value);
      },
    },
    doc,
    false,
  );
  writer.write();
  const text = chunks.join("");
  if (!text.includes("EOF")) throw new Error("falha ao gravar DXF R2010");
  return text;
}
