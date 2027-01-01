/** GeoPackage 1.3 com estilos QGIS na tabela layer_styles. */

import initSqlJs from "sql.js/dist/sql-wasm-browser.js";
import type { SqlJsStatic } from "sql.js";

export interface GpkgLayer {
  name: string;
  geometry: "POINT" | "LINESTRING" | "POLYGON";
  srid: number;
  features: { geom: number[][]; props: Record<string, string | number> }[];
  styleQml: string;
}

let sqlPromise: Promise<SqlJsStatic> | null = null;

function loadSql(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      if (typeof document === "undefined") {
        const { readFileSync } = await import("node:fs");
        return initSqlJs({ wasmBinary: readFileSync("node_modules/sql.js/dist/sql-wasm.wasm") });
      }
      return initSqlJs({ locateFile: () => new URL("./sql-wasm-browser.wasm", document.baseURI).href });
    })();
  }
  return sqlPromise;
}

function wkb(geometry: GpkgLayer["geometry"], coords: number[][]): Uint8Array {
  const parts: number[] = [];
  const u32 = (n: number) => {
    parts.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255);
  };
  const f64 = (n: number) => {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, n, true);
    parts.push(...new Uint8Array(buf));
  };
  parts.push(1);
  if (geometry === "POINT") {
    u32(1);
    f64(coords[0][0]);
    f64(coords[0][1]);
  } else if (geometry === "LINESTRING") {
    u32(2);
    u32(coords.length);
    for (const c of coords) {
      f64(c[0]);
      f64(c[1]);
    }
  } else {
    u32(3);
    u32(1);
    u32(coords.length);
    for (const c of coords) {
      f64(c[0]);
      f64(c[1]);
    }
  }
  const body = Uint8Array.from(parts);
  const header = new Uint8Array(8 + body.length);
  header[0] = 0x47;
  header[1] = 0x50;
  header[2] = 0;
  header[3] = 1;
  new DataView(header.buffer).setInt32(4, 4674, true);
  header.set(body, 8);
  return header;
}

export async function writeGeoPackage(layers: GpkgLayer[]): Promise<Uint8Array> {
  const SQL = await loadSql();
  const db = new SQL.Database();
  db.run("PRAGMA application_id = 1196444487");
  db.run("PRAGMA user_version = 10300");
  db.run(`CREATE TABLE gpkg_spatial_ref_sys (
    srs_name TEXT NOT NULL, srs_id INTEGER PRIMARY KEY, organization TEXT NOT NULL,
    organization_coordsys_id INTEGER NOT NULL, definition TEXT NOT NULL, description TEXT)`);
  db.run(`INSERT INTO gpkg_spatial_ref_sys VALUES
    ('Undefined cartesian', -1, 'NONE', -1, 'undefined', 'undefined'),
    ('Undefined geographic', 0, 'NONE', 0, 'undefined', 'undefined'),
    ('SIRGAS 2000', 4674, 'EPSG', 4674, 'GEOGCS[\"SIRGAS 2000\",DATUM[\"Sistema de Referencia Geocentrico para las AmericaS 2000\",SPHEROID[\"GRS 1980\",6378137,298.257222101]],PRIMEM[\"Greenwich\",0],UNIT[\"degree\",0.0174532925199433]]', 'SIRGAS 2000')`);
  db.run(`CREATE TABLE gpkg_contents (
    table_name TEXT PRIMARY KEY, data_type TEXT NOT NULL, identifier TEXT,
    description TEXT DEFAULT '', last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE, srs_id INTEGER)`);
  db.run(`CREATE TABLE gpkg_geometry_columns (
    table_name TEXT NOT NULL, column_name TEXT NOT NULL, geometry_type_name TEXT NOT NULL,
    srs_id INTEGER NOT NULL, z TINYINT NOT NULL, m TINYINT NOT NULL,
    PRIMARY KEY (table_name, column_name))`);
  db.run(`CREATE TABLE layer_styles (
    id INTEGER PRIMARY KEY AUTOINCREMENT, f_table_catalog TEXT, f_table_schema TEXT, f_table_name TEXT,
    f_geometry_column TEXT, styleName TEXT, styleQML TEXT, styleSLD TEXT, useAsDefault BOOLEAN, description TEXT,
    owner TEXT, ui TEXT, update_time DATETIME DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);

  for (const layer of layers) {
    const cols = new Set<string>();
    for (const f of layer.features) for (const key of Object.keys(f.props)) cols.add(key);
    const colSql = [...cols].map((c) => `"${c.replace(/"/g, "")}" TEXT`).join(", ");
    db.run(`CREATE TABLE "${layer.name}" (fid INTEGER PRIMARY KEY AUTOINCREMENT, geom BLOB${colSql ? `, ${colSql}` : ""})`);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const feature of layer.features) {
      for (const c of feature.geom) {
        minX = Math.min(minX, c[0]);
        minY = Math.min(minY, c[1]);
        maxX = Math.max(maxX, c[0]);
        maxY = Math.max(maxY, c[1]);
      }
      const names = ["geom", ...cols];
      const values: unknown[] = [wkb(layer.geometry, feature.geom)];
      for (const c of cols) values.push(feature.props[c] ?? null);
      db.run(`INSERT INTO "${layer.name}" (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`, values as never);
    }
    db.run(`INSERT INTO gpkg_contents (table_name, data_type, identifier, min_x, min_y, max_x, max_y, srs_id) VALUES (?, 'features', ?, ?, ?, ?, ?, ?)`, [
      layer.name, layer.name, minX, minY, maxX, maxY, layer.srid,
    ]);
    db.run(`INSERT INTO gpkg_geometry_columns VALUES (?, 'geom', ?, ?, 0, 0)`, [layer.name, layer.geometry, layer.srid]);
    db.run(`INSERT INTO layer_styles (f_table_name, f_geometry_column, styleName, styleQML, useAsDefault, description) VALUES (?, 'geom', ?, ?, 1, ?)`, [
      layer.name, layer.name, layer.styleQml, "estilo GeoCAD Topo",
    ]);
  }
  const bytes = db.export();
  db.close();
  return bytes;
}

export function qmlPoint(color: string): string {
  return `<qgis styleCategories="Symbology"><renderer-v2 type="singleSymbol"><symbols><symbol type="marker" name="0"><layer class="SimpleMarker"><prop k="color" v="${color}"/><prop k="size" v="3"/></layer></symbol></symbols></renderer-v2></qgis>`;
}

export function qmlLine(color: string): string {
  return `<qgis styleCategories="Symbology"><renderer-v2 type="singleSymbol"><symbols><symbol type="line" name="0"><layer class="SimpleLine"><prop k="line_color" v="${color}"/><prop k="line_width" v="0.6"/></layer></symbol></symbols></renderer-v2></qgis>`;
}

export function qmlFill(color: string): string {
  return `<qgis styleCategories="Symbology"><renderer-v2 type="singleSymbol"><symbols><symbol type="fill" name="0"><layer class="SimpleFill"><prop k="color" v="${color}"/><prop k="outline_color" v="20,70,40,255"/></layer></symbol></symbols></renderer-v2></qgis>`;
}
