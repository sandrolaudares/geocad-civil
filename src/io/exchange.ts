import JSZip from "jszip";
import type { ContourLine, Entity, Project, SurveyPoint, TinResult, XY } from "../types";
import { closedRing, defaultLayers, uid } from "../types";

function dxfPair(code: number, value: string | number): string {
  return `${code}\n${value}\n`;
}

export function exportDxf(project: Project, tin: TinResult | null, contours: ContourLine[]): string {
  let out = "";
  out += dxfPair(0, "SECTION");
  out += dxfPair(2, "HEADER");
  out += dxfPair(9, "$ACADVER");
  out += dxfPair(1, "AC1009");
  out += dxfPair(9, "$INSUNITS");
  out += dxfPair(70, project.crs === "EPSG:4326" ? 0 : 6);
  out += dxfPair(0, "ENDSEC");
  out += dxfPair(0, "SECTION");
  out += dxfPair(2, "TABLES");
  out += dxfPair(0, "TABLE");
  out += dxfPair(2, "LAYER");
  out += dxfPair(70, project.layers.length + 2);
  const layerNames = new Set(project.layers.map((l) => l.name));
  layerNames.add("TIN");
  layerNames.add("CURVAS");
  for (const name of layerNames) {
    out += dxfPair(0, "LAYER");
    out += dxfPair(2, name);
    out += dxfPair(70, 0);
    out += dxfPair(62, 7);
    out += dxfPair(6, "CONTINUOUS");
  }
  out += dxfPair(0, "ENDTAB");
  out += dxfPair(0, "ENDSEC");
  out += dxfPair(0, "SECTION");
  out += dxfPair(2, "ENTITIES");

  const line = (layer: string, a: XY, b: XY, za = 0, zb = 0) => {
    out += dxfPair(0, "LINE");
    out += dxfPair(8, layer);
    out += dxfPair(10, a.x);
    out += dxfPair(20, a.y);
    out += dxfPair(30, za);
    out += dxfPair(11, b.x);
    out += dxfPair(21, b.y);
    out += dxfPair(31, zb);
  };

  for (const p of project.points) {
    out += dxfPair(0, "POINT");
    out += dxfPair(8, "PONTOS");
    out += dxfPair(10, p.x);
    out += dxfPair(20, p.y);
    out += dxfPair(30, p.z);
  }

  for (const e of project.entities) {
    if (e.kind === "point" && e.pts[0]) {
      out += dxfPair(0, "POINT");
      out += dxfPair(8, e.layer);
      out += dxfPair(10, e.pts[0].x);
      out += dxfPair(20, e.pts[0].y);
      out += dxfPair(30, e.z ?? 0);
    } else if (e.kind === "circle" && e.pts[0] && e.radius) {
      out += dxfPair(0, "CIRCLE");
      out += dxfPair(8, e.layer);
      out += dxfPair(10, e.pts[0].x);
      out += dxfPair(20, e.pts[0].y);
      out += dxfPair(30, 0);
      out += dxfPair(40, e.radius);
    } else if (e.kind === "line" && e.pts.length >= 2) {
      line(e.layer, e.pts[0], e.pts[1]);
    } else if ((e.kind === "polyline" || e.kind === "polygon") && e.pts.length >= 2) {
      out += dxfPair(0, "POLYLINE");
      out += dxfPair(8, e.layer);
      out += dxfPair(66, 1);
      out += dxfPair(70, e.kind === "polygon" ? 1 : 0);
      for (const p of e.pts) {
        out += dxfPair(0, "VERTEX");
        out += dxfPair(8, e.layer);
        out += dxfPair(10, p.x);
        out += dxfPair(20, p.y);
        out += dxfPair(30, 0);
      }
      out += dxfPair(0, "SEQEND");
    }
  }

  if (tin) {
    for (const [ia, ib, ic] of tin.triangles) {
      const a = tin.points[ia];
      const b = tin.points[ib];
      const c = tin.points[ic];
      if (!a || !b || !c) continue;
      out += dxfPair(0, "3DFACE");
      out += dxfPair(8, "TIN");
      out += dxfPair(10, a.x);
      out += dxfPair(20, a.y);
      out += dxfPair(30, a.z);
      out += dxfPair(11, b.x);
      out += dxfPair(21, b.y);
      out += dxfPair(31, b.z);
      out += dxfPair(12, c.x);
      out += dxfPair(22, c.y);
      out += dxfPair(32, c.z);
      out += dxfPair(13, c.x);
      out += dxfPair(23, c.y);
      out += dxfPair(33, c.z);
    }
  }

  for (const c of contours) {
    if (c.points.length < 2) continue;
    out += dxfPair(0, "POLYLINE");
    out += dxfPair(8, "CURVAS");
    out += dxfPair(66, 1);
    out += dxfPair(70, 8);
    out += dxfPair(30, c.elevation);
    for (const p of c.points) {
      out += dxfPair(0, "VERTEX");
      out += dxfPair(8, "CURVAS");
      out += dxfPair(10, p.x);
      out += dxfPair(20, p.y);
      out += dxfPair(30, c.elevation);
    }
    out += dxfPair(0, "SEQEND");
  }

  out += dxfPair(0, "ENDSEC");
  out += dxfPair(0, "EOF");
  return out;
}

function featureCollection(features: object[], crs: string): string {
  return JSON.stringify(
    {
      type: "FeatureCollection",
      name: "GeoCAD Civil",
      crs: { type: "name", properties: { name: crs } },
      features,
    },
    null,
    2,
  );
}

function pointFeature(p: SurveyPoint, layer: string) {
  return {
    type: "Feature",
    properties: { id: p.id, layer, z: p.z, descricao: p.desc },
    geometry: { type: "Point", coordinates: [p.x, p.y, p.z] },
  };
}

function entityFeature(e: Entity) {
  if (e.kind === "point" && e.pts[0]) {
    return {
      type: "Feature",
      properties: { id: e.id, layer: e.layer, nome: e.name ?? "", z: e.z ?? null },
      geometry: { type: "Point", coordinates: [e.pts[0].x, e.pts[0].y, e.z ?? 0] },
    };
  }
  if (e.kind === "circle" && e.pts[0] && e.radius) {
    const ring = closedRing(e) ?? [];
    const coords = ring.map((p) => [p.x, p.y]);
    if (coords.length) coords.push(coords[0]);
    return {
      type: "Feature",
      properties: { id: e.id, layer: e.layer, nome: e.name ?? "", raio: e.radius },
      geometry: { type: "Polygon", coordinates: [coords] },
    };
  }
  if (e.kind === "polygon") {
    const coords = e.pts.map((p) => [p.x, p.y]);
    if (coords.length) coords.push(coords[0]);
    return {
      type: "Feature",
      properties: { id: e.id, layer: e.layer, nome: e.name ?? "" },
      geometry: { type: "Polygon", coordinates: [coords] },
    };
  }
  return {
    type: "Feature",
    properties: { id: e.id, layer: e.layer, nome: e.name ?? "" },
    geometry: { type: "LineString", coordinates: e.pts.map((p) => [p.x, p.y]) },
  };
}

export function exportGeoJson(project: Project, tin: TinResult | null, contours: ContourLine[]): string {
  const features: object[] = [];
  for (const p of project.points) features.push(pointFeature(p, "PONTOS"));
  for (const e of project.entities) features.push(entityFeature(e));
  if (tin) {
    for (const tri of tin.triangles) {
      const ring = tri.map((i) => {
        const p = tin.points[i];
        return [p.x, p.y, p.z];
      });
      ring.push(ring[0]);
      features.push({
        type: "Feature",
        properties: { layer: "TIN" },
        geometry: { type: "Polygon", coordinates: [ring] },
      });
    }
  }
  for (const c of contours) {
    features.push({
      type: "Feature",
      properties: { layer: "CURVAS", elevation: c.elevation, master: c.master },
      geometry: { type: "LineString", coordinates: c.points.map((p) => [p.x, p.y, c.elevation]) },
    });
  }
  return featureCollection(features, project.crs);
}

function layerGeoJson(name: string, features: object[], crs: string): string {
  return featureCollection(
    features.map((f) => {
      const feat = f as { properties?: Record<string, unknown> };
      return { ...feat, properties: { ...(feat.properties ?? {}), layer: name } };
    }),
    crs,
  );
}

function qgsLayer(id: string, name: string, file: string, geometry: string, crs: string, color: string): string {
  return `
    <maplayer type="vector" geometry="${geometry}" hasScaleBasedVisibilityFlag="0" readOnly="0" labelsEnabled="0">
      <id>${id}</id>
      <datasource>./${file}</datasource>
      <layername>${name}</layername>
      <srs>
        <spatialrefsys>
          <authid>${crs}</authid>
        </spatialrefsys>
      </srs>
      <provider encoding="UTF-8">ogr</provider>
      <renderer-v2 type="singleSymbol">
        <symbols>
          <symbol type="marker" name="0" alpha="1">
            <layer class="SimpleMarker">
              <prop k="color" v="${color}"/>
              <prop k="size" v="2"/>
            </layer>
          </symbol>
        </symbols>
      </renderer-v2>
    </maplayer>`;
}

export async function exportQgisZip(
  project: Project,
  tin: TinResult | null,
  contours: ContourLine[],
): Promise<Blob> {
  const zip = new JSZip();
  const crs = project.crs;
  const files: { id: string; name: string; file: string; geometry: string; color: string }[] = [];

  const pontos = project.points.map((p) => pointFeature(p, "PONTOS"));
  zip.file("01_pontos.geojson", layerGeoJson("PONTOS", pontos, crs));
  files.push({ id: "pontos", name: "Pontos topográficos", file: "01_pontos.geojson", geometry: "Point", color: "29,78,137,255" });

  const byLayer = new Map<string, Entity[]>();
  for (const e of project.entities) {
    const list = byLayer.get(e.layer) ?? [];
    list.push(e);
    byLayer.set(e.layer, list);
  }
  let idx = 2;
  for (const [layer, ents] of byLayer) {
    const file = `${String(idx).padStart(2, "0")}_${layer.toLowerCase()}.geojson`;
    zip.file(file, layerGeoJson(layer, ents.map(entityFeature), crs));
    const geom = ents.every((e) => e.kind === "polygon" || e.kind === "circle")
      ? "Polygon"
      : ents.every((e) => e.kind === "point")
        ? "Point"
        : "Line";
    files.push({
      id: `lyr${idx}`,
      name: layer,
      file,
      geometry: geom,
      color: "15,110,86,255",
    });
    idx++;
  }

  if (tin) {
    const feats = tin.triangles.map((tri) => {
      const ring = tri.map((i) => {
        const p = tin.points[i];
        return [p.x, p.y, p.z];
      });
      ring.push(ring[0]);
      return {
        type: "Feature",
        properties: { layer: "TIN" },
        geometry: { type: "Polygon", coordinates: [ring] },
      };
    });
    zip.file("80_tin.geojson", layerGeoJson("TIN", feats, crs));
    files.push({ id: "tin", name: "Malha TIN", file: "80_tin.geojson", geometry: "Polygon", color: "109,127,120,180" });
  }

  if (contours.length) {
    const feats = contours.map((c) => ({
      type: "Feature",
      properties: { layer: "CURVAS", elevation: c.elevation, master: c.master },
      geometry: { type: "LineString", coordinates: c.points.map((p) => [p.x, p.y, c.elevation]) },
    }));
    zip.file("90_curvas.geojson", layerGeoJson("CURVAS", feats, crs));
    files.push({ id: "curvas", name: "Curvas de nível", file: "90_curvas.geojson", geometry: "Line", color: "138,90,43,255" });
  }

  const tree = files
    .map(
      (f) =>
        `<layer-tree-layer id="${f.id}" name="${f.name}" source="./${f.file}" providerKey="ogr" checked="Qt::Checked" expanded="1"/>`,
    )
    .join("\n");
  const layers = files.map((f) => qgsLayer(f.id, f.name, f.file, f.geometry, crs, f.color)).join("\n");
  const qgs = `<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>
<qgis version="3.34.0" projectname="GeoCAD Civil — ${project.name}">
  <title>GeoCAD Civil — ${project.name}</title>
  <projectCrs>
    <spatialrefsys>
      <authid>${crs}</authid>
    </spatialrefsys>
  </projectCrs>
  <layer-tree-group>
    ${tree}
  </layer-tree-group>
  <projectlayers>
    ${layers}
  </projectlayers>
</qgis>
`;
  zip.file("geocad-civil.qgs", qgs);
  zip.file(
    "LEIA-ME.txt",
    [
      "GeoCAD Civil — pacote para QGIS",
      "",
      `Projeto: ${project.name}`,
      `SRC: ${crs}`,
      "",
      "1. Descompacte esta pasta.",
      "2. No QGIS, abra o arquivo geocad-civil.qgs.",
      "3. As camadas GeoJSON estão ao lado do projeto, com o SRC já definido.",
      "",
      "Também é possível arrastar cada .geojson direto para o QGIS.",
    ].join("\n"),
  );
  return zip.generateAsync({ type: "blob" });
}

function splitCsvLine(line: string): string[] {
  if (line.includes(";")) return line.split(";").map((s) => s.trim());
  if (line.includes("\t")) return line.split("\t").map((s) => s.trim());
  return line.split(",").map((s) => s.trim());
}

export function parsePointsCsv(text: string): SurveyPoint[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error("arquivo de pontos vazio");
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const hasHeader = header.some((h) => ["x", "y", "z", "e", "n", "cota", "id"].includes(h));
  const idx = (names: string[], fallback: number) => {
    const i = header.findIndex((h) => names.includes(h));
    return i >= 0 ? i : fallback;
  };
  const ix = hasHeader ? idx(["x", "e", "este", "longitude", "lon"], 1) : 0;
  const iy = hasHeader ? idx(["y", "n", "norte", "latitude", "lat"], 2) : 1;
  const iz = hasHeader ? idx(["z", "cota", "elev", "altitude", "h"], 3) : 2;
  const iid = hasHeader ? idx(["id", "ponto", "nome", "name"], 0) : -1;
  const idesc = hasHeader ? idx(["descricao", "descrição", "desc", "codigo", "código"], -1) : -1;
  const start = hasHeader ? 1 : 0;
  const points: SurveyPoint[] = [];
  for (let i = start; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const x = Number(String(cols[ix]).replace(",", "."));
    const y = Number(String(cols[iy]).replace(",", "."));
    const z = Number(String(cols[iz] ?? "0").replace(",", "."));
    if (![x, y, z].every(Number.isFinite)) continue;
    points.push({
      id: iid >= 0 && cols[iid] ? cols[iid] : `P${points.length + 1}`,
      x,
      y,
      z,
      desc: idesc >= 0 ? cols[idesc] ?? "" : "",
    });
  }
  if (!points.length) throw new Error("nenhum ponto XYZ válido no arquivo");
  return points;
}

export function parseGeoJson(text: string): { points: SurveyPoint[]; entities: Entity[]; crs?: string } {
  const data = JSON.parse(text) as {
    crs?: { properties?: { name?: string } };
    features?: Array<{
      properties?: Record<string, unknown>;
      geometry?: { type: string; coordinates: unknown };
    }>;
    type?: string;
    geometry?: { type: string; coordinates: unknown };
    properties?: Record<string, unknown>;
  };
  const features = data.type === "FeatureCollection" ? data.features ?? [] : [data as never];
  const points: SurveyPoint[] = [];
  const entities: Entity[] = [];
  const layerOf = (props: Record<string, unknown> | undefined) =>
    String(props?.layer ?? props?.Layer ?? props?.camada ?? "0");

  const addPoint = (coords: number[], props: Record<string, unknown> | undefined) => {
    const z = Number(coords[2] ?? props?.z ?? props?.Z ?? 0);
    points.push({
      id: String(props?.id ?? props?.nome ?? `P${points.length + 1}`),
      x: Number(coords[0]),
      y: Number(coords[1]),
      z: Number.isFinite(z) ? z : 0,
      desc: String(props?.descricao ?? props?.desc ?? ""),
    });
  };

  for (const f of features) {
    const g = f.geometry;
    if (!g) continue;
    const props = f.properties ?? {};
    if (g.type === "Point") addPoint(g.coordinates as number[], props);
    else if (g.type === "MultiPoint") {
      for (const c of g.coordinates as number[][]) addPoint(c, props);
    } else if (g.type === "LineString") {
      const pts = (g.coordinates as number[][]).map((c) => ({ x: c[0], y: c[1] }));
      entities.push({ id: uid("ent"), kind: "polyline", layer: layerOf(props), pts, name: String(props.nome ?? props.name ?? "") });
    } else if (g.type === "Polygon") {
      const ring = ((g.coordinates as number[][][])[0] ?? []).map((c) => ({ x: c[0], y: c[1] }));
      if (ring.length > 1) {
        const a = ring[0];
        const b = ring[ring.length - 1];
        if (a.x === b.x && a.y === b.y) ring.pop();
      }
      entities.push({ id: uid("ent"), kind: "polygon", layer: layerOf(props), pts: ring, name: String(props.nome ?? props.name ?? "") });
    }
  }
  const crsName = data.crs?.properties?.name;
  return { points, entities, crs: crsName };
}

function dxfGroups(text: string): { code: number; value: string }[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const groups: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isFinite(code)) continue;
    groups.push({ code, value: lines[i + 1].trim() });
  }
  return groups;
}

export function parseDxf(text: string): { points: SurveyPoint[]; entities: Entity[] } {
  const groups = dxfGroups(text);
  const points: SurveyPoint[] = [];
  const entities: Entity[] = [];
  let i = 0;
  const readEntity = (): { type: string; pairs: { code: number; value: string }[] } | null => {
    if (i >= groups.length) return null;
    if (groups[i].code !== 0) {
      i++;
      return readEntity();
    }
    const type = groups[i].value;
    i++;
    const pairs: { code: number; value: string }[] = [];
    while (i < groups.length && groups[i].code !== 0) {
      pairs.push(groups[i]);
      i++;
    }
    return { type, pairs };
  };
  const num = (pairs: { code: number; value: string }[], code: number, fallback = 0) => {
    const hit = pairs.find((p) => p.code === code);
    return hit ? Number(hit.value) : fallback;
  };
  const str = (pairs: { code: number; value: string }[], code: number, fallback = "0") => {
    const hit = pairs.find((p) => p.code === code);
    return hit ? hit.value : fallback;
  };

  while (i < groups.length) {
    const ent = readEntity();
    if (!ent) break;
    if (ent.type === "LINE") {
      entities.push({
        id: uid("ent"),
        kind: "line",
        layer: str(ent.pairs, 8),
        pts: [
          { x: num(ent.pairs, 10), y: num(ent.pairs, 20) },
          { x: num(ent.pairs, 11), y: num(ent.pairs, 21) },
        ],
      });
    } else if (ent.type === "CIRCLE") {
      entities.push({
        id: uid("ent"),
        kind: "circle",
        layer: str(ent.pairs, 8),
        pts: [{ x: num(ent.pairs, 10), y: num(ent.pairs, 20) }],
        radius: num(ent.pairs, 40),
      });
    } else if (ent.type === "POINT") {
      const z = num(ent.pairs, 30);
      points.push({
        id: `DXF-${points.length + 1}`,
        x: num(ent.pairs, 10),
        y: num(ent.pairs, 20),
        z,
        desc: str(ent.pairs, 8),
      });
    } else if (ent.type === "LWPOLYLINE") {
      const pts: XY[] = [];
      let x: number | null = null;
      for (const p of ent.pairs) {
        if (p.code === 10) x = Number(p.value);
        if (p.code === 20 && x != null) {
          pts.push({ x, y: Number(p.value) });
          x = null;
        }
      }
      const closed = (num(ent.pairs, 70) & 1) === 1;
      if (pts.length >= 2) {
        entities.push({
          id: uid("ent"),
          kind: closed ? "polygon" : "polyline",
          layer: str(ent.pairs, 8),
          pts,
        });
      }
    } else if (ent.type === "POLYLINE") {
      const layer = str(ent.pairs, 8);
      const closed = (num(ent.pairs, 70) & 1) === 1;
      const pts: XY[] = [];
      while (i < groups.length) {
        const v = readEntity();
        if (!v) break;
        if (v.type === "SEQEND") break;
        if (v.type === "VERTEX") pts.push({ x: num(v.pairs, 10), y: num(v.pairs, 20) });
      }
      if (pts.length >= 2) {
        entities.push({ id: uid("ent"), kind: closed ? "polygon" : "polyline", layer, pts });
      }
    }
  }
  if (!points.length && !entities.length) throw new Error("DXF sem entidades reconhecidas");
  return { points, entities };
}

export function ensureLayers(project: Project): void {
  const have = new Set(project.layers.map((l) => l.name));
  for (const layer of defaultLayers()) {
    if (!have.has(layer.name)) project.layers.push(layer);
  }
  for (const e of project.entities) {
    if (!have.has(e.layer)) {
      project.layers.push({ name: e.layer, visible: true, locked: false, color: "#1d3b34", width: 1.4 });
      have.add(e.layer);
    }
  }
}

export function memorialCsv(vertices: XY[], sides: { length: number; azimuth: number }[]): string {
  const rows = ["vertice,X,Y,lado_m,azimute_graus"];
  for (let i = 0; i < vertices.length; i++) {
    const side = sides[i];
    rows.push(`${i + 1},${vertices[i].x},${vertices[i].y},${side?.length ?? ""},${side?.azimuth ?? ""}`);
  }
  return rows.join("\n");
}
