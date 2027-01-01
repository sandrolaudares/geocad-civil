export type XY = { x: number; y: number };
export type XYZ = { x: number; y: number; z: number };

export interface SurveyPoint {
  id: string;
  x: number;
  y: number;
  z: number;
  desc: string;
}

export type EntityKind =
  | "line"
  | "polyline"
  | "polygon"
  | "circle"
  | "point"
  | "arc"
  | "hatch"
  | "insert"
  | "dimension"
  | "text";

export type HatchPattern = "ANSI31" | "ANSI37" | "CONCRETE" | "SOIL" | "SOLID";
export type DimKind = "linear" | "aligned" | "angular" | "radius" | "diameter" | "leader";

export interface HatchStyle {
  pattern: HatchPattern;
  scale: number;
  angle: number;
  transparency: number;
  segments: { a: XY; b: XY }[];
  dots: XY[];
  solid: boolean;
}

export interface DimStyle {
  precision: number;
  arrow: "seta" | "tick";
  textHeight: number;
  unit: "m";
}

export interface DimensionData {
  kind: DimKind;
  text: string;
  measure: number;
}

export interface Entity {
  id: string;
  kind: EntityKind;
  layer: string;
  pts: XY[];
  radius?: number;
  name?: string;
  z?: number;
  rotation?: number;
  scale?: number;
  blockName?: string;
  attributes?: Record<string, string>;
  hatch?: HatchStyle;
  dim?: DimensionData;
  text?: string;
  startAngle?: number;
  endAngle?: number;
}

export interface BlockDef {
  name: string;
  base: XY;
  entities: Entity[];
  attributes: string[];
}

export interface XrefRef {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  dx: number;
  dy: number;
  entities: Entity[];
  points: SurveyPoint[];
  sourceKind?: "dxf" | "geojson" | "dwg";
  sourceData?: string;
}

export interface SheetSetup {
  size: "A4" | "A3" | "A2" | "A1" | "A0";
  landscape: boolean;
  scale: number;
  institution: string;
  projectName: string;
  sheetName: string;
  date: string;
  responsible: string;
  notes: string;
  panX: number;
  panY: number;
}

export interface Layer {
  name: string;
  visible: boolean;
  locked: boolean;
  color: string;
  width: number;
}

export interface GradePoint {
  station: number;
  z: number;
}

export interface RoadPi {
  x: number;
  y: number;
  radius: number;
  lsIn: number;
  lsOut: number;
}

export interface RoadPiv {
  station: number;
  z: number;
  lv: number;
}

export interface RoadAssembly {
  laneLeft: number;
  laneRight: number;
  crown: number;
  shoulder: number;
  shoulderSlope: number;
  cutSlope: number;
  fillSlope: number;
  pavement: number;
  emax: number;
  designSpeed: number;
  swell: number;
  ditchWidth: number;
  ditchDepth: number;
}

export interface RoadDesign {
  pis: RoadPi[];
  pivs: RoadPiv[];
  assembly: RoadAssembly;
}

export function defaultAssembly(): RoadAssembly {
  return {
    laneLeft: 3.5,
    laneRight: 3.5,
    crown: -0.02,
    shoulder: 1.5,
    shoulderSlope: -0.04,
    cutSlope: 1,
    fillSlope: 1.5,
    pavement: 0.4,
    emax: 0.08,
    designSpeed: 60,
    swell: 1.25,
    ditchWidth: 0.4,
    ditchDepth: 0.15,
  };
}

export function defaultRoad(): RoadDesign {
  return { pis: [], pivs: [], assembly: defaultAssembly() };
}

export interface GradePad {
  polygon: XY[];
  elevation: number | null;
  balance: boolean;
  cutSlope: number;
  fillSlope: number;
  bench: boolean;
  benchHeight: number;
  benchWidth: number;
  benchDrain: number;
}

export interface PipeStructure {
  id: string;
  kind: "PV" | "BL" | "CL";
  x: number;
  y: number;
  invert: number;
  diameter: number;
}

export interface PipeLink {
  id: string;
  from: string;
  to: string;
  dn: number;
  material: "PVC" | "Concreto" | "PEAD";
  flow: number;
  system: "drenagem" | "esgoto";
}

export interface SiteDesign {
  pad: GradePad | null;
  structures: PipeStructure[];
  pipes: PipeLink[];
}

export function defaultSite(): SiteDesign {
  return { pad: null, structures: [], pipes: [] };
}

export interface Project {
  name: string;
  crs: string;
  layers: Layer[];
  entities: Entity[];
  points: SurveyPoint[];
  stationStep: number;
  contourInterval: number;
  plateauZ: number | null;
  plateauId: string | null;
  alignmentId: string | null;
  grade: GradePoint[];
  corridorId: string | null;
  road: RoadDesign;
  site: SiteDesign;
  blocks: BlockDef[];
  xrefs: XrefRef[];
  dimStyle: DimStyle;
  sheet: SheetSetup;
}

export interface TinResult {
  points: XYZ[];
  triangles: [number, number, number][];
  minZ: number;
  maxZ: number;
  validTriangles: number;
}

export interface ContourLine {
  elevation: number;
  master: boolean;
  points: XY[];
}

export interface StationSample {
  station: number;
  x: number;
  y: number;
  terrainZ: number | null;
}

export interface ProfileResult {
  length: number;
  step: number;
  samples: StationSample[];
}

export interface MemorialSide {
  length: number;
  azimuth: number;
}

export interface Memorial {
  area: number;
  hectares: number;
  perimeter: number;
  clockwise: boolean;
  sides: MemorialSide[];
  vertices: XY[];
}

export interface HeatCell {
  x: number;
  y: number;
  delta: number;
}

export interface EarthworkResult {
  cut: number;
  fill: number;
  net: number;
  conserved: boolean;
  cellArea: number;
  cells: HeatCell[];
  samples: number;
}

export interface MeasureResult {
  distance: number;
  azimuth: number;
}

export type EngineKind = "rust-wasm" | "typescript";

export interface CivilEngine {
  kind: EngineKind;
  triangulate(points: XYZ[]): TinResult;
  query(x: number, y: number): number | null;
  contours(points: XYZ[], interval: number): ContourLine[];
  profile(points: XYZ[], axis: XY[], step: number): ProfileResult;
  earthwork(input: {
    points: XYZ[];
    polygon: XY[];
    z?: number | null;
    axis?: XY[];
    grade?: GradePoint[];
    cell?: number;
  }): EarthworkResult;
  memorial(ring: XY[]): Memorial;
  measure(a: XY, b: XY): MeasureResult;
}

export type ToolId =
  | "select"
  | "line"
  | "polyline"
  | "polygon"
  | "rect"
  | "circle"
  | "point"
  | "offset"
  | "measure"
  | "pan"
  | "trim"
  | "extend"
  | "fillet"
  | "chamfer"
  | "mirror"
  | "rotate"
  | "scale"
  | "move"
  | "copy"
  | "hatch"
  | "dim"
  | "insert";

export const CRS_OPTIONS: { id: string; label: string }[] = [
  { id: "EPSG:31983", label: "SIRGAS 2000 / UTM 23S" },
  { id: "EPSG:31982", label: "SIRGAS 2000 / UTM 22S" },
  { id: "EPSG:31984", label: "SIRGAS 2000 / UTM 24S" },
  { id: "EPSG:31981", label: "SIRGAS 2000 / UTM 21S" },
  { id: "EPSG:31985", label: "SIRGAS 2000 / UTM 25S" },
  { id: "EPSG:31980", label: "SIRGAS 2000 / UTM 20S" },
  { id: "EPSG:31979", label: "SIRGAS 2000 / UTM 19S" },
  { id: "EPSG:31978", label: "SIRGAS 2000 / UTM 18S" },
  { id: "EPSG:4326", label: "WGS 84 (graus)" },
  { id: "EPSG:3857", label: "WGS 84 / Pseudo-Mercator" },
  { id: "EPSG:4269", label: "NAD83" },
  { id: "EPSG:3089", label: "NAD83 / Kentucky Single Zone (ftUS)" },
];

export function defaultLayers(): Layer[] {
  return [
    { name: "0", visible: true, locked: false, color: "#1d3b34", width: 1.4 },
    { name: "LOTES", visible: true, locked: false, color: "#0f6e56", width: 1.8 },
    { name: "EIXO", visible: true, locked: false, color: "#b86e2a", width: 2.4 },
    { name: "PONTOS", visible: true, locked: false, color: "#1d4e89", width: 1.2 },
    { name: "TIN", visible: true, locked: true, color: "#6d7f78", width: 0.7 },
    { name: "CURVAS", visible: true, locked: true, color: "#8a5a2b", width: 1 },
    { name: "PLATO", visible: true, locked: false, color: "#9c3b2e", width: 2 },
    { name: "ESTACAS", visible: true, locked: true, color: "#3d4f48", width: 1 },
    { name: "COTAS", visible: true, locked: false, color: "#1d4e89", width: 1 },
    { name: "HACHURA", visible: true, locked: false, color: "#5c6b64", width: 0.8 },
    { name: "BLOCOS", visible: true, locked: false, color: "#14352c", width: 1.2 },
    { name: "XREF", visible: true, locked: true, color: "#6d7f78", width: 1 },
    { name: "CORREDOR", visible: true, locked: true, color: "#1d4e89", width: 1.4 },
    { name: "OFFSET", visible: true, locked: true, color: "#9c3b2e", width: 1.6 },
    { name: "REDE", visible: true, locked: false, color: "#1d4e89", width: 1.8 },
    { name: "BACIA", visible: true, locked: false, color: "#1d4e89", width: 2 },
    { name: "CANAL", visible: true, locked: false, color: "#0f6e56", width: 2.4 },
    { name: "SECAO", visible: true, locked: true, color: "#b86e2a", width: 1.2 },
  ];
}

export function defaultDimStyle(): DimStyle {
  return { precision: 2, arrow: "tick", textHeight: 2.5, unit: "m" };
}

export function defaultSheet(): SheetSetup {
  return {
    size: "A3",
    landscape: true,
    scale: 500,
    institution: "Grupo CNPq de Geocolaboração/Geovisualização — PUC Minas",
    projectName: "GeoCAD Civil",
    sheetName: "01",
    date: new Date().toISOString().slice(0, 10),
    responsible: "",
    notes: "",
    panX: 0,
    panY: 0,
  };
}

export function emptyProject(name = "Novo desenho"): Project {
  return {
    name,
    crs: "EPSG:31983",
    layers: defaultLayers(),
    entities: [],
    points: [],
    stationStep: 20,
    contourInterval: 1,
    plateauZ: null,
    plateauId: null,
    alignmentId: null,
    grade: [],
    corridorId: null,
    road: defaultRoad(),
    site: defaultSite(),
    blocks: [],
    xrefs: [],
    dimStyle: defaultDimStyle(),
    sheet: defaultSheet(),
  };
}

export function normalizeProject(project: Project): Project {
  const base = emptyProject(project.name);
  return {
    ...base,
    ...project,
    layers: project.layers?.length ? project.layers : base.layers,
    blocks: project.blocks ?? [],
    xrefs: project.xrefs ?? [],
    dimStyle: project.dimStyle ?? defaultDimStyle(),
    sheet: { ...defaultSheet(), ...(project.sheet ?? {}) },
    road: {
      pis: project.road?.pis ?? [],
      pivs: project.road?.pivs ?? [],
      assembly: { ...defaultAssembly(), ...(project.road?.assembly ?? {}) },
    },
    site: {
      pad: project.site?.pad ?? null,
      structures: project.site?.structures ?? [],
      pipes: project.site?.pipes ?? [],
    },
  };
}

export function uid(prefix = "id"): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function layerOf(project: Project, name: string): Layer | undefined {
  return project.layers.find((l) => l.name === name);
}

export function entityById(project: Project, id: string | null): Entity | undefined {
  if (!id) return undefined;
  return project.entities.find((e) => e.id === id);
}

export function closedRing(entity: Entity): XY[] | null {
  if (entity.kind === "polygon" && entity.pts.length >= 3) return entity.pts;
  if (entity.kind === "circle" && entity.pts[0] && entity.radius) {
    const c = entity.pts[0];
    const r = entity.radius;
    const ring: XY[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      ring.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
    }
    return ring;
  }
  return null;
}
