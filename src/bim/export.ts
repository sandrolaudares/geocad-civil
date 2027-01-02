import { downloadBlob, downloadText } from "../format";
import { t } from "../i18n";
import { qmlFill, qmlLine, qmlPoint, writeGeoPackage } from "../topo/gpkg";
import type { Project, TinResult } from "../types";
import type { ChannelResult } from "../channel/engine";
import type { PipeResult } from "../site/engine";
import { exportIfc, type IfcCatalog, type IfcMesh } from "./engine";
import type { TwinSensor } from "./twin";

export interface CivilExportHost {
  project: Project;
  tin: TinResult | null;
  catalog: IfcCatalog | null;
  meshes: Map<number, IfcMesh>;
  sensors: TwinSensor[];
  channel: ChannelResult | null;
  pipes: PipeResult | null;
  corridor: { points: { x: number; y: number; z: number }[]; triangles: [number, number, number][] } | null;
}

function originOf(host: CivilExportHost): { e: number; n: number; h: number } {
  const g = host.catalog?.georef;
  if (g?.hasMapConversion && g.eastings != null && g.northings != null) {
    return { e: g.eastings, n: g.northings, h: g.orthogonalHeight ?? 0 };
  }
  const p = host.project.points[0];
  return { e: p?.x ?? 0, n: p?.y ?? 0, h: p?.z ?? 0 };
}

function localMesh(mesh: IfcMesh, origin: { e: number; n: number; h: number }, georef: boolean, catalog: IfcCatalog | null) {
  const positions: number[] = [];
  const g = catalog?.georef;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    let x = mesh.positions[i];
    let y = mesh.positions[i + 1];
    let z = mesh.positions[i + 2];
    if (georef && g?.hasMapConversion) {
      const a = g.xAxisAbscissa ?? 1;
      const o = g.xAxisOrdinate ?? 0;
      const s = g.scale ?? 1;
      const nrm = Math.hypot(a, o) || 1;
      const aa = a / nrm;
      const oo = o / nrm;
      const e = (g.eastings ?? 0) + s * (aa * x - oo * y);
      const n = (g.northings ?? 0) + s * (oo * x + aa * y);
      const h = (g.orthogonalHeight ?? 0) + s * z;
      x = e;
      y = n;
      z = h;
    }
    positions.push(x - origin.e, y - origin.n, z - origin.h);
  }
  return { positions, indices: mesh.indices };
}

export async function exportCivilIfc(host: CivilExportHost): Promise<string> {
  const origin = originOf(host);
  const items: Record<string, unknown>[] = [];
  if (host.tin) {
    const positions: number[] = [];
    for (const p of host.tin.points) positions.push(p.x - origin.e, p.y - origin.n, p.z - origin.h);
    const indices: number[] = [];
    for (const [a, b, c] of host.tin.triangles) indices.push(a, b, c);
    items.push({
      class: "IFCGEOGRAPHICELEMENT",
      name: t("bim.tinName"),
      props: { Source: "GeoCAD TIN", CRS: host.project.crs },
      positions,
      indices,
    });
  }
  if (host.corridor?.points.length) {
    const positions: number[] = [];
    for (const p of host.corridor.points) positions.push(p.x - origin.e, p.y - origin.n, p.z - origin.h);
    const indices: number[] = [];
    for (const [a, b, c] of host.corridor.triangles) indices.push(a, b, c);
    items.push({
      class: "IFCROAD",
      name: t("bim.corridorName"),
      props: { Source: "GeoCAD corridor" },
      positions,
      indices,
    });
    const axis = host.project.entities.find((e) => e.layer === "EIXO");
    if (axis) {
      items.push({
        class: "IFCALIGNMENT",
        name: axis.name || t("bim.alignmentName"),
        polyline: axis.pts.map((p) => [p.x - origin.e, p.y - origin.n, 0]),
      });
    }
  }
  if (host.channel) {
    items.push({
      class: "IFCCIVILELEMENT",
      name: t("bim.channelName"),
      props: {
        yn: String(host.channel.channel.yn),
        Q: String(host.channel.peak.qPeak),
        freeboard: String(host.channel.channel.freeboard),
      },
      polyline: host.channel.channel.axis.map((p, i) => {
        const z = host.channel!.channel.grade[i]?.z ?? host.channel!.sections[i]?.invert ?? 0;
        return [p.x - origin.e, p.y - origin.n, z - origin.h];
      }),
    });
  }
  if (host.pipes) {
    for (const pipe of host.pipes.pipes) {
      const a = host.project.site.structures.find((s) => s.id === pipe.from);
      const b = host.project.site.structures.find((s) => s.id === pipe.to);
      if (!a || !b) continue;
      items.push({
        class: "IFCPIPESEGMENT",
        name: `DN${pipe.dn} ${pipe.from}-${pipe.to}`,
        props: {
          DN: String(pipe.dn),
          ManningQ: String(pipe.qFull),
          Flow: String(pipe.flow),
        },
        polyline: [
          [a.x - origin.e, a.y - origin.n, a.invert - origin.h],
          [b.x - origin.e, b.y - origin.n, b.invert - origin.h],
        ],
      });
    }
  }
  for (const ent of host.project.entities.filter((e) => e.layer === "LOTES" && e.kind === "polygon")) {
    items.push({
      class: "IFCSPACE",
      name: ent.name || "Parcela",
      polyline: [...ent.pts, ent.pts[0]].map((p) => [p.x - origin.e, p.y - origin.n, 0]),
    });
  }
  if (host.catalog) {
    for (const el of host.catalog.elements) {
      if (el.spatial) continue;
      const mesh = host.meshes.get(el.id);
      if (!mesh?.indices.length) continue;
      const local = localMesh(mesh, origin, true, host.catalog);
      const props: Record<string, string> = { class: el.class, guid: el.guid, storey: el.storey };
      for (const pset of el.psets) for (const p of pset.properties) props[`${pset.name}.${p.name}`] = p.value;
      items.push({ class: "IFCBUILDINGELEMENTPROXY", name: el.name || el.class, guid: el.guid, props, ...local });
    }
  }
  if (!items.length) throw new Error(t("bim.exportEmpty"));
  return exportIfc({
    name: host.project.name,
    crs: host.project.crs,
    eastings: origin.e,
    northings: origin.n,
    height: origin.h,
    items,
  });
}

function packGlb(positions: number[], indices: number[]): Uint8Array {
  const pos = new Float32Array(positions);
  const idx = new Uint32Array(indices);
  const posBytes = new Uint8Array(pos.buffer);
  const idxBytes = new Uint8Array(idx.buffer);
  const json = {
    asset: { version: "2.0", generator: "GeoCAD Civil 2.3.3" },
    buffers: [{ byteLength: posBytes.length + idxBytes.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length, target: 34962 },
      { buffer: 0, byteOffset: posBytes.length, byteLength: idxBytes.length, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: positions.length / 3,
        type: "VEC3",
        max: max3(positions),
        min: min3(positions),
      },
      { bufferView: 1, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  const jsonText = JSON.stringify(json);
  const jsonPad = (4 - (jsonText.length % 4)) % 4;
  const jsonBuf = new TextEncoder().encode(jsonText + " ".repeat(jsonPad));
  const binPad = (4 - ((posBytes.length + idxBytes.length) % 4)) % 4;
  const total = 12 + 8 + jsonBuf.length + 8 + posBytes.length + idxBytes.length + binPad;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBuf.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBuf, 20);
  const binStart = 20 + jsonBuf.length;
  view.setUint32(binStart, posBytes.length + idxBytes.length + binPad, true);
  view.setUint32(binStart + 4, 0x004e4942, true);
  out.set(posBytes, binStart + 8);
  out.set(idxBytes, binStart + 8 + posBytes.length);
  return out;
}

function min3(p: number[]): number[] {
  const m = [Infinity, Infinity, Infinity];
  for (let i = 0; i < p.length; i += 3) {
    m[0] = Math.min(m[0], p[i]);
    m[1] = Math.min(m[1], p[i + 1]);
    m[2] = Math.min(m[2], p[i + 2]);
  }
  return m;
}
function max3(p: number[]): number[] {
  const m = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    m[0] = Math.max(m[0], p[i]);
    m[1] = Math.max(m[1], p[i + 1]);
    m[2] = Math.max(m[2], p[i + 2]);
  }
  return m;
}

export function exportGltfTiles(host: CivilExportHost): { glb: Uint8Array; tileset: string } {
  const origin = originOf(host);
  const positions: number[] = [];
  const indices: number[] = [];
  const push = (mesh: { positions: number[]; indices: number[] }) => {
    const base = positions.length / 3;
    positions.push(...mesh.positions);
    for (const i of mesh.indices) indices.push(base + i);
  };
  if (host.tin) {
    const pos: number[] = [];
    for (const p of host.tin.points) pos.push(p.x - origin.e, p.z - origin.h, -(p.y - origin.n));
    const idx: number[] = [];
    for (const [a, b, c] of host.tin.triangles) idx.push(a, b, c);
    push({ positions: pos, indices: idx });
  }
  if (host.catalog) {
    for (const mesh of host.meshes.values()) {
      const local = localMesh(mesh, origin, true, host.catalog);
      const pos: number[] = [];
      for (let i = 0; i < local.positions.length; i += 3) {
        pos.push(local.positions[i], local.positions[i + 2], -local.positions[i + 1]);
      }
      push({ positions: pos, indices: local.indices });
    }
  }
  if (positions.length < 9) throw new Error(t("bim.exportEmpty"));
  const glb = packGlb(positions, indices);
  const tileset = JSON.stringify(
    {
      asset: { version: "1.1", generator: "GeoCAD Civil" },
      geometricError: 200,
      root: {
        boundingVolume: { box: [0, 0, 0, 400, 0, 0, 0, 400, 0, 0, 0, 80] },
        geometricError: 0,
        refine: "ADD",
        content: { uri: "scene.glb" },
      },
    },
    null,
    2,
  );
  return { glb, tileset };
}

export function bimGeoJson(host: CivilExportHost): string {
  const features: unknown[] = [];
  if (host.catalog) {
    for (const el of host.catalog.elements) {
      if (!el.bbox) continue;
      const mesh = host.meshes.get(el.id);
      const origin = originOf(host);
      let x = (el.bbox[0] + el.bbox[3]) / 2;
      let y = (el.bbox[1] + el.bbox[4]) / 2;
      const g = host.catalog.georef;
      if (g.hasMapConversion) {
        const a = g.xAxisAbscissa ?? 1;
        const o = g.xAxisOrdinate ?? 0;
        const s = g.scale ?? 1;
        const nrm = Math.hypot(a, o) || 1;
        const e = (g.eastings ?? 0) + s * ((a / nrm) * x - (o / nrm) * y);
        const n = (g.northings ?? 0) + s * ((o / nrm) * x + (a / nrm) * y);
        x = e;
        y = n;
      } else {
        x += origin.e;
        y += origin.n;
      }
      const props: Record<string, string | number> = {
        id: el.id,
        guid: el.guid,
        class: el.class,
        name: el.name,
        storey: el.storey,
      };
      for (const pset of el.psets) for (const p of pset.properties) props[`${pset.name}.${p.name}`] = p.value;
      features.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [x, y] } });
      void mesh;
    }
  }
  for (const s of host.sensors) {
    features.push({
      type: "Feature",
      properties: { id: s.id, name: s.name, kind: s.kind, unit: s.unit, warn: s.warn, alert: s.alert },
      geometry: { type: "Point", coordinates: [s.x, s.y, s.z] },
    });
  }
  return JSON.stringify({ type: "FeatureCollection", crs: { type: "name", properties: { name: host.project.crs } }, features }, null, 2);
}

export function bimCsv(host: CivilExportHost): string {
  const rows = ["id,guid,class,name,storey,pset,property,value"];
  if (host.catalog) {
    for (const el of host.catalog.elements) {
      if (!el.psets.length) rows.push(`${el.id},${el.guid},${el.class},"${el.name}",${el.storey},,,`);
      for (const pset of el.psets) {
        for (const p of pset.properties) {
          rows.push(`${el.id},${el.guid},${el.class},"${el.name}",${el.storey},${pset.name},${p.name},"${p.value}"`);
        }
      }
    }
  }
  return rows.join("\n");
}

export async function bimGeoPackage(host: CivilExportHost): Promise<Uint8Array> {
  const srid = Number(host.project.crs.replace("EPSG:", "")) || 31983;
  const elements = [];
  const sensors = [];
  if (host.catalog) {
    const geo = JSON.parse(bimGeoJson(host)) as { features: { properties: Record<string, string | number>; geometry: { coordinates: number[] } }[] };
    for (const f of geo.features) {
      if (f.properties.kind) continue;
      elements.push({ geom: [[f.geometry.coordinates[0], f.geometry.coordinates[1]]], props: f.properties });
    }
  }
  for (const s of host.sensors) {
    sensors.push({ geom: [[s.x, s.y]], props: { id: s.id, name: s.name, kind: s.kind, unit: s.unit } });
  }
  return writeGeoPackage([
    { name: "bim_elementos", geometry: "POINT", srid, features: elements, styleQml: qmlPoint("20,90,70,255") },
    { name: "gemeo_sensores", geometry: "POINT", srid, features: sensors, styleQml: qmlPoint("180,80,30,255") },
    {
      name: "canal",
      geometry: "LINESTRING",
      srid,
      features: host.channel ? [{ geom: host.channel.channel.axis.map((p) => [p.x, p.y]), props: { nome: "canal" } }] : [],
      styleQml: qmlLine("15,110,86,255"),
    },
    {
      name: "parcelas",
      geometry: "POLYGON",
      srid,
      features: host.project.entities
        .filter((e) => e.kind === "polygon")
        .map((e) => ({ geom: [...e.pts, e.pts[0]].map((p) => [p.x, p.y]), props: { nome: e.name || e.layer } })),
      styleQml: qmlFill("40,120,70,80"),
    },
  ]);
}

export function downloadIfc(text: string): void {
  downloadText(text, "geocad-bim.ifc", "application/x-step");
}

export function downloadGlb(glb: Uint8Array): void {
  downloadBlob(new Blob([glb.buffer as ArrayBuffer], { type: "model/gltf-binary" }), "geocad-bim.glb");
}
