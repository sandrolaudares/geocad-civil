declare module "laz-perf" {
  export function createLazPerf(options?: { locateFile?: (path: string) => string }): Promise<unknown>;
  const create: typeof createLazPerf;
  export default create;
}
