/** Leitor NTv2 (grades IBGE ProGriD). Transformação 2D clássico → SIRGAS 2000. */

export interface Ntv2Grid {
  name: string;
  south: number;
  north: number;
  east: number;
  west: number;
  latInc: number;
  lonInc: number;
  cols: number;
  rows: number;
  latShift: Float32Array;
  lonShift: Float32Array;
  latAcc: Float32Array;
  lonAcc: Float32Array;
}

function readI32(view: DataView, offset: number, le: boolean): number {
  return view.getInt32(offset, le);
}

function readF64(view: DataView, offset: number, le: boolean): number {
  return view.getFloat64(offset, le);
}

function readF32(view: DataView, offset: number, le: boolean): number {
  return view.getFloat32(offset, le);
}

function label(bytes: Uint8Array, offset: number): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += String.fromCharCode(bytes[offset + i]);
  return s;
}

export function parseNtv2(buffer: ArrayBuffer, name = "grid"): Ntv2Grid {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const le = label(bytes, 0) === "NUM_OREC";
  if (!le && label(bytes, 0).split("").reverse().join("") !== "NUM_OREC" && label(bytes, 0) !== "CER0_MUN") {
    // big-endian stores the label reversed in some files; accept either NUM_OREC or byte-swapped
    const swapped = label(bytes, 0);
    if (swapped !== "NUM_OREC" && swapped !== "CER0_MUN") throw new Error(`grade NTv2 inválida: ${name}`);
  }
  const little = label(bytes, 0) === "NUM_OREC";
  const overview = readI32(view, 8, little);
  const sub = readI32(view, 24, little);
  let offset = overview * 16;
  const south = readF64(view, offset + 4 * 16 + 8, little);
  const north = readF64(view, offset + 5 * 16 + 8, little);
  const east = readF64(view, offset + 6 * 16 + 8, little);
  const west = readF64(view, offset + 7 * 16 + 8, little);
  const latInc = readF64(view, offset + 8 * 16 + 8, little);
  const lonInc = readF64(view, offset + 9 * 16 + 8, little);
  const count = readI32(view, offset + 10 * 16 + 8, little);
  const cols = Math.round((west - east) / lonInc) + 1;
  const rows = Math.round((north - south) / latInc) + 1;
  if (cols * rows !== count) throw new Error(`contagem NTv2 inconsistente em ${name}`);
  offset += sub * 16;
  const latShift = new Float32Array(count);
  const lonShift = new Float32Array(count);
  const latAcc = new Float32Array(count);
  const lonAcc = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const o = offset + i * 16;
    latShift[i] = readF32(view, o, little);
    lonShift[i] = readF32(view, o + 4, little);
    latAcc[i] = readF32(view, o + 8, little);
    lonAcc[i] = readF32(view, o + 12, little);
  }
  return { name, south, north, east, west, latInc, lonInc, cols, rows, latShift, lonShift, latAcc, lonAcc };
}

export interface GridShift {
  lat: number;
  lon: number;
  sigmaLat: number;
  sigmaLon: number;
}

/** Deslocamento em segundos de arco. Longitude da grade é positiva a oeste. */
export function interpolateNtv2(grid: Ntv2Grid, latDeg: number, lonDeg: number): GridShift | null {
  const lat = latDeg * 3600;
  const lonWest = -lonDeg * 3600;
  if (lat < grid.south || lat > grid.north || lonWest < grid.east || lonWest > grid.west) return null;
  let row = Math.floor((lat - grid.south) / grid.latInc);
  let col = Math.floor((lonWest - grid.east) / grid.lonInc);
  if (row >= grid.rows - 1) row = grid.rows - 2;
  if (col >= grid.cols - 1) col = grid.cols - 2;
  if (row < 0 || col < 0) return null;
  const x = (lat - grid.south) / grid.latInc - row;
  const y = (lonWest - grid.east) / grid.lonInc - col;
  const at = (r: number, c: number) => r * grid.cols + c;
  const bilin = (arr: Float32Array) => {
    const a = arr[at(row, col)];
    const b = arr[at(row, col + 1)];
    const c = arr[at(row + 1, col)];
    const d = arr[at(row + 1, col + 1)];
    return a + (c - a) * x + (b - a) * y + (a - b - c + d) * x * y;
  };
  return {
    lat: bilin(grid.latShift),
    lon: bilin(grid.lonShift),
    sigmaLat: Math.abs(bilin(grid.latAcc)),
    sigmaLon: Math.abs(bilin(grid.lonAcc)),
  };
}

/** Aplica a grade no sentido clássico → SIRGAS 2000. */
export function applyNtv2Forward(grid: Ntv2Grid, lat: number, lon: number): { lat: number; lon: number; sigmaLatM: number; sigmaLonM: number } | null {
  const shift = interpolateNtv2(grid, lat, lon);
  if (!shift) return null;
  return {
    lat: lat + shift.lat / 3600,
    lon: lon - shift.lon / 3600,
    sigmaLatM: shift.sigmaLat,
    sigmaLonM: shift.sigmaLon,
  };
}

/** Inversa iterativa SIRGAS 2000 → clássico. */
export function applyNtv2Inverse(grid: Ntv2Grid, lat: number, lon: number): { lat: number; lon: number } | null {
  let guessLat = lat;
  let guessLon = lon;
  for (let i = 0; i < 8; i++) {
    const fwd = applyNtv2Forward(grid, guessLat, guessLon);
    if (!fwd) return null;
    guessLat -= fwd.lat - lat;
    guessLon -= fwd.lon - lon;
    if (Math.abs(fwd.lat - lat) < 1e-12 && Math.abs(fwd.lon - lon) < 1e-12) break;
  }
  return { lat: guessLat, lon: guessLon };
}

const cache = new Map<string, Promise<Ntv2Grid>>();

export function loadNtv2(url: string, name: string): Promise<Ntv2Grid> {
  const hit = cache.get(url);
  if (hit) return hit;
  const pending = fetch(url).then(async (res) => {
    if (!res.ok) throw new Error(`não foi possível ler a grade ${name}`);
    return parseNtv2(await res.arrayBuffer(), name);
  });
  cache.set(url, pending);
  return pending;
}
