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
    throw new Error("world file inválido");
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

export function worldFileToAffine(world: WorldFile): [number, number, number, number, number, number] {
  // World files store the center of the upper-left pixel.
  const originX = world.originX - world.pixelX / 2 - world.rotX / 2;
  const originY = world.originY - world.pixelY / 2 - world.rotY / 2;
  return [world.pixelX, world.rotX, originX, world.rotY, world.pixelY, originY];
}
