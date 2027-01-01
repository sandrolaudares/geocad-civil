import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const pt = JSON.parse(readFileSync(join(root, "src/i18n/pt.json"), "utf8"));
const en = JSON.parse(readFileSync(join(root, "src/i18n/en.json"), "utf8"));

const errors = [];
const ptKeys = Object.keys(pt).sort();
const enKeys = Object.keys(en).sort();

for (const key of ptKeys) {
  if (!(key in en)) errors.push(`missing in en: ${key}`);
  if (!String(pt[key] ?? "").trim()) errors.push(`empty pt: ${key}`);
}
for (const key of enKeys) {
  if (!(key in pt)) errors.push(`missing in pt: ${key}`);
  if (!String(en[key] ?? "").trim()) errors.push(`empty en: ${key}`);
}

const used = new Set();
const html = readFileSync(join(root, "index.html"), "utf8");
for (const match of html.matchAll(/data-i18n(?:-title|-placeholder|-aria|-html)?="([^"]+)"/g)) {
  used.add(match[1]);
}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "wasm" || name === "i18n") continue;
      walk(path);
      continue;
    }
    if (!name.endsWith(".ts")) continue;
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(/\bt\(\s*"([^"]+)"/g)) used.add(match[1]);
    for (const match of text.matchAll(/\bt\(\s*`([^`$]+)`/g)) used.add(match[1]);
  }
}
walk(join(root, "src"));

// Dynamic hint keys are built as hint.${step}.
for (let step = 1; step <= 13; step++) used.add(`hint.${step}`);
for (const kind of ["serra", "mg", "parque", "industrial", "bacias", "topo", "canal", "gemeo"]) {
  used.add(`sample.${kind}.name`);
  used.add(`sample.${kind}.short`);
}

for (const key of used) {
  if (!(key in pt)) errors.push(`UI key missing in pt: ${key}`);
  if (!(key in en)) errors.push(`UI key missing in en: ${key}`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`i18n ok: ${ptKeys.length} keys in pt and en, ${used.size} UI keys referenced`);
