export interface WorldFile {
  pixelX: number;
  rotY: number;
  rotX: number;
  pixelY: number;
  originX: number;
  originY: number;
}

export function parseWorldFile(text: string): WorldFile {
  const nums = text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(Number);
  if (nums.length < 6 || nums.some((n) => !Number.isFinite(n))) {
    throw new Error("arquivo de mundo inválido");
  }
  return {
    pixelX: nums[0],
    rotY: nums[1],
    rotX: nums[2],
    pixelY: nums[3],
    originX: nums[4],
    originY: nums[5],
  };
}

export function worldFilePixelToMap(world: WorldFile, col: number, row: number): { x: number; y: number } {
  return {
    x: world.originX + col * world.pixelX + row * world.rotX,
    y: world.originY + col * world.rotY + row * world.pixelY,
  };
}

export function siblingWorldUrls(url: string): string[] {
  const clean = url.split("?")[0];
  const base = clean.replace(/\.(tif|tiff|cog)$/i, "");
  return [`${base}.tfw`, `${base}.tifw`, `${base}.wld`, `${clean}.tfw`, `${clean}.wld`];
}
