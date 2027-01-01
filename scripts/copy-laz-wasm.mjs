import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "node_modules/laz-perf/lib/web/laz-perf.wasm");
const dest = path.join(root, "public/laz-perf.wasm");
fs.copyFileSync(src, dest);
console.log(`copied ${src} -> ${dest}`);
const sqlSrc = path.join(root, "node_modules/sql.js/dist/sql-wasm-browser.wasm");
const sqlDest = path.join(root, "public/sql-wasm-browser.wasm");
fs.copyFileSync(sqlSrc, sqlDest);
console.log(`copied ${sqlSrc} -> ${sqlDest}`);
