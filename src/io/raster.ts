export interface RasterUnderlay {
  canvas: HTMLCanvasElement;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  name: string;
}

export interface DemGrid {
  width: number;
  height: number;
  origin_x: number;
  origin_y: number;
  cell: number;
  values: number[];
}

let underlay: RasterUnderlay | null = null;

export function getRasterUnderlay(): RasterUnderlay | null {
  return underlay;
}

export function setRasterUnderlay(next: RasterUnderlay | null): void {
  underlay = next;
}

export function clearRasterUnderlay(): void {
  underlay = null;
}
