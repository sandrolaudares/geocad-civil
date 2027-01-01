/* tslint:disable */
/* eslint-disable */

export function bim_georef(body: string): string;

export function cad_edit(body: string): string;

export function contours(points_json: string, interval: number): string;

export function design_grade(grade_json: string, station: number): string;

export function earthwork(body: string): string;

export function engine_health(): string;

export function grade_pad(body: string): string;

export function hydrology(body: string): string;

export function ifc_export(body: string): string;

export function ifc_mesh(id: number, lod: number): string;

export function ifc_mesh_batch(ids_json: string, lod: number): string;

export function ifc_open(bytes: Uint8Array | number[]): string;

export function ifc_sample(): string;

export function measure(ax: number, ay: number, bx: number, by: number): string;

export function memorial_polygon(points_json: string): string;

export function open_channel(body: string): string;

export function pipe_network(body: string): string;

export function profile(points_json: string, axis_json: string, step: number): string;

export function query_cached(x: number, y: number): string;

export function query_elevation(points_json: string, x: number, y: number): string;

export function read_point_cloud(bytes: Uint8Array | number[]): string;

export function road_design(body: string): string;

export function sad69_to_sirgas(lat: number, lon: number, h: number): string;

export function sgl_area(points_json: string): string;

export function triangulate(points_json: string): string;

export function twin_threshold(body: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly bim_georef: (a: number, b: number) => [number, number];
    readonly cad_edit: (a: number, b: number) => [number, number];
    readonly contours: (a: number, b: number, c: number) => [number, number];
    readonly design_grade: (a: number, b: number, c: number) => [number, number];
    readonly earthwork: (a: number, b: number) => [number, number];
    readonly engine_health: () => [number, number];
    readonly grade_pad: (a: number, b: number) => [number, number];
    readonly hydrology: (a: number, b: number) => [number, number];
    readonly ifc_export: (a: number, b: number) => [number, number];
    readonly ifc_mesh: (a: number, b: number) => [number, number];
    readonly ifc_mesh_batch: (a: number, b: number, c: number) => [number, number];
    readonly ifc_open: (a: number, b: number) => [number, number];
    readonly ifc_sample: () => [number, number];
    readonly measure: (a: number, b: number, c: number, d: number) => [number, number];
    readonly memorial_polygon: (a: number, b: number) => [number, number];
    readonly open_channel: (a: number, b: number) => [number, number];
    readonly pipe_network: (a: number, b: number) => [number, number];
    readonly profile: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly query_cached: (a: number, b: number) => [number, number];
    readonly query_elevation: (a: number, b: number, c: number, d: number) => [number, number];
    readonly read_point_cloud: (a: number, b: number) => [number, number];
    readonly road_design: (a: number, b: number) => [number, number];
    readonly sad69_to_sirgas: (a: number, b: number, c: number) => [number, number];
    readonly sgl_area: (a: number, b: number) => [number, number];
    readonly triangulate: (a: number, b: number) => [number, number];
    readonly twin_threshold: (a: number, b: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
