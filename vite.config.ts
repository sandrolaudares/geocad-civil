import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  esbuild: {
    keepNames: true,
  },
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
  },
  worker: {
    format: "es",
  },
  server: {
    host: true,
    port: 5173,
  },
});
