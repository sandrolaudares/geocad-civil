import proj4 from "proj4";
import { crsDefinition } from "../crs";
import { getLang } from "../i18n";

export interface CampusSource {
  layer: string;
  source: string;
  via: string;
  license: string;
  attribution: string;
  date: string;
  fetched: string;
  surveyed: string;
  note?: string;
}

export interface CampusBuilding {
  id: string;
  kind: "building";
  geom: "polygon";
  rings: number[][][];
  holes?: number[][][];
  tags: Record<string, string>;
  source: string;
  label: string;
  labelKind: "name" | "ref" | "unnamed";
  heightM: number;
  heightSource: string;
  heightEstimated: boolean;
  osmType: "way" | "relation";
  osmId: number;
  surveyed: string;
  centroid: [number, number];
  areaM2: number;
  baseZ?: number;
  pbh?: {
    idEdif?: number;
    areaM2?: number;
    altEstModa?: number;
    altEstMax?: number;
    cotaMinMdt?: number;
    cotaMaxMde?: number;
  };
}

export interface CampusArea {
  id: string;
  kind: "pool" | "track" | "pitch" | "parking" | "green" | "water" | "worship";
  geom: "polygon";
  rings: number[][][];
  holes?: number[][][];
  tags: Record<string, string>;
  source: string;
  label: string;
  surveyed: string;
  centroid: [number, number];
  areaM2: number;
  baseZ?: number;
}

export interface CampusPath {
  id: string;
  kind: "path";
  geom: "line";
  rings: number[][][];
  tags: Record<string, string>;
  source: string;
  label: string;
  highway: string;
  centroid: [number, number];
}

export interface CampusTree {
  id: string;
  kind: "tree";
  x: number;
  y: number;
  tags: Record<string, string>;
  label: string;
  source: string;
  surveyed: string;
}

export interface CampusTerrain {
  cell: number;
  cols: number;
  rows: number;
  originE: number;
  originN: number;
  minZ: number;
  maxZ: number;
  z: number[];
}

export interface CampusBundle {
  id: string;
  crs: string;
  crsName: string;
  campus: {
    osmWay: number;
    name: string;
    shortName: string;
    address: { street?: string; housenumber?: string; suburb?: string; city?: string };
    ring: number[][];
    tags: Record<string, string>;
  };
  terrain: CampusTerrain;
  buildings: CampusBuilding[];
  areas: CampusArea[];
  paths: CampusPath[];
  trees: CampusTree[];
  counts: Record<string, number>;
  limitations: string[];
  sources: CampusSource[];
}

export interface CampusPhoto {
  id: string;
  lon: number;
  lat: number;
  captured_at: number | null;
  compass_angle: number | null;
  creator: string;
  sequence: string;
}

export interface CampusPhotoBundle {
  source: string;
  license: string;
  attribution: string;
  filter: {
    input: number;
    insideCampus: number;
    insideOrBuffer20m: number;
    kept: number;
    keptInside: number;
    spacingM: number;
    bufferM: number;
  };
  creators: Record<string, number>;
  dateMin: string | null;
  dateMax: string | null;
  images: CampusPhoto[];
}

export type CampusPick =
  | { type: "building"; feature: CampusBuilding }
  | { type: "area"; feature: CampusArea }
  | { type: "tree"; feature: CampusTree }
  | { type: "path"; feature: CampusPath }
  | { type: "photo"; feature: CampusPhoto };

let cached: CampusBundle | null = null;
let loading: Promise<CampusBundle> | null = null;

export function campusBundleUrl(): string {
  return new URL("samples/puc-minas/campus.json", window.location.href).toString();
}

export async function loadCampusBundle(): Promise<CampusBundle> {
  if (cached) return cached;
  if (!loading) {
    loading = fetch(campusBundleUrl())
      .then(async (res) => {
        if (!res.ok) throw new Error(`campus bundle ${res.status}`);
        return (await res.json()) as CampusBundle;
      })
      .then((bundle) => {
        cached = bundle;
        return bundle;
      })
      .catch((err) => {
        loading = null;
        throw err;
      });
  }
  return loading;
}

let photoCache: CampusPhotoBundle | null = null;

export async function loadCampusPhotos(): Promise<CampusPhotoBundle> {
  if (photoCache) return photoCache;
  const url = new URL("samples/puc-minas/mapillary.json", window.location.href).toString();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mapillary bundle ${res.status}`);
  photoCache = (await res.json()) as CampusPhotoBundle;
  return photoCache;
}

export function photoUtm(photo: CampusPhoto): [number, number] {
  crsDefinition("EPSG:4326");
  crsDefinition("EPSG:31983");
  const [e, n] = proj4("EPSG:4326", "EPSG:31983", [photo.lon, photo.lat]) as [number, number];
  return [e, n];
}

export function buildingDisplayName(building: CampusBuilding): string {
  if (building.labelKind === "name" || building.labelKind === "ref") return building.label;
  const kind = building.osmType === "relation" ? "relation" : "way";
  if (getLang() === "en") return `Unnamed building (OSM ${kind} ${building.osmId})`;
  return `Edifício sem nome (OSM ${kind} ${building.osmId})`;
}

export function areaDisplayName(area: CampusArea): string {
  if (area.label) return area.label;
  const sport = area.tags.sport;
  const leisure = area.tags.leisure;
  const surface = area.tags.surface;
  const bits = [leisure, sport, surface].filter(Boolean);
  return bits.join(" · ") || area.kind;
}

export function sampleTerrainZ(terrain: CampusTerrain, e: number, n: number): number {
  const fx = (e - terrain.originE) / terrain.cell;
  const fy = (n - terrain.originN) / terrain.cell;
  const c0 = Math.max(0, Math.min(terrain.cols - 2, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(terrain.rows - 2, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - c0));
  const ty = Math.max(0, Math.min(1, fy - r0));
  const z = (c: number, r: number) => terrain.z[r * terrain.cols + c] ?? terrain.minZ;
  const z00 = z(c0, r0);
  const z10 = z(c0 + 1, r0);
  const z01 = z(c0, r0 + 1);
  const z11 = z(c0 + 1, r0 + 1);
  return z00 * (1 - tx) * (1 - ty) + z10 * tx * (1 - ty) + z01 * (1 - tx) * ty + z11 * tx * ty;
}

export function terrainSurveyPoints(terrain: CampusTerrain): { id: string; x: number; y: number; z: number; desc: string }[] {
  const points = [];
  const step = Math.max(1, Math.round(20 / terrain.cell));
  let n = 1;
  for (let r = 0; r < terrain.rows; r += step) {
    for (let c = 0; c < terrain.cols; c += step) {
      points.push({
        id: `PUC-${String(n).padStart(3, "0")}`,
        x: terrain.originE + c * terrain.cell,
        y: terrain.originN + r * terrain.cell,
        z: terrain.z[r * terrain.cols + c] ?? terrain.minZ,
        desc: "MDT",
      });
      n++;
    }
  }
  return points;
}
