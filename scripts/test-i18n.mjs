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
for (const kind of ["serra", "mg", "parque", "industrial", "bacias", "topo", "canal", "gemeo", "pucminas"]) {
  used.add(`sample.${kind}.name`);
  used.add(`sample.${kind}.short`);
}

for (const key of used) {
  if (!(key in pt)) errors.push(`UI key missing in pt: ${key}`);
  if (!(key in en)) errors.push(`UI key missing in en: ${key}`);
}

const sameOk = new Set([
  "step.7", "tool.offset", "th.id", "th.volume", "th.material", "civil.title", "points.desc",
  "dim.linear", "dim.angular", "export.dxf", "action.remote", "mobile.menu", "mobile.sel",
  "mobile.pl", "mobile.pan", "mobile.fit", "about.author", "about.affiliation", "topo.exportCar",
  "channel.tc.california", "channel.method.scs", "channel.sec.trap", "channel.sec.tri",
  "channel.checkOk", "channel.checkNok", "status.osnap", "status.ortho", "status.offset",
  "layer.tin", "layer.xref", "layer.offset", "layer.zero",
  "campus.attrib",
  "sheet.institution", "credits.lead", "legal",
]);
const ptMarker = /[áàâãéêíóôõúçÁÀÂÃÉÊÍÓÔÕÚÇ]|\b(não|para|pelo|pela|arquivo|camada|desenho|terreno|curva|alinhamento|platô|talude|vazão|bacia|gêmeo|edificação|pavimento|laje|parede)\b/i;
for (const key of enKeys) {
  if (en[key] === pt[key] && !sameOk.has(key)) errors.push(`en equals pt: ${key}`);
  if (ptMarker.test(en[key]) && key !== "about.affiliation" && key !== "sheet.institution" && key !== "credits.lead" && key !== "legal" && key !== "sample.pucminas.name" && key !== "sample.pucminas.notes" && key !== "campus.title") {
    errors.push(`Portuguese leftover in en: ${key}: ${en[key]}`);
  }
}

for (const match of html.matchAll(/<([a-z0-9]+)([^>]*)>([^<]*[áàâãéêíóôõúçÁÉÍÓÚÇ][^<]*)</gi)) {
  const attrs = match[2] || "";
  const text = match[3].trim();
  if (!text) continue;
  if (!/data-i18n(?:-title|-placeholder|-aria|-html)?=/.test(attrs)) {
    errors.push(`hardcoded Portuguese in index.html: ${text.slice(0, 80)}`);
  }
}

const typesSrc = readFileSync(join(root, "src/types.ts"), "utf8");
const mainSrc = readFileSync(join(root, "src/main.ts"), "utf8");
const layerBlock = typesSrc.slice(typesSrc.indexOf("export function defaultLayers"), typesSrc.indexOf("export function defaultDimStyle"));
const layerNames = [...layerBlock.matchAll(/name: "([^"]+)"/g)].map((m) => m[1]);
const labelMap = Object.fromEntries([...mainSrc.matchAll(/(?:"0"|[A-Z0-9]+):\s*"(layer\.[^"]+)"/g)].map((m) => {
  const raw = m[0].split(":")[0].replaceAll('"', "");
  return [raw, m[1]];
}));
for (const name of layerNames) {
  const key = labelMap[name];
  if (!key) errors.push(`layer ${name} has no UI label mapping`);
  else if (!(key in pt) || !(key in en)) errors.push(`missing layer label key ${key}`);
  else if (/^(BACIA|CANAL|SECAO|CURVAS|PLATO|ESTACAS|COTAS|HACHURA|BLOCOS|CORREDOR|REDE|LOTES|EIXO|PONTOS)$/.test(en[key])) {
    errors.push(`English layer label still Portuguese: ${key}=${en[key]}`);
  }
}
const htmlNoI18n = html.replace(/<([a-z0-9]+)([^>]*data-i18n(?:-title|-placeholder|-aria|-html)?="[^"]*"[^>]*)>[^<]*</gi, "<$1$2><");
if (/\banos\b/.test(htmlNoI18n)) errors.push("hardcoded unit 'anos' in index.html");
if (/\banos\b/i.test(en["channel.tr"] || "")) errors.push("English return period still uses anos");
if (!/\(years\)/i.test(en["channel.tr"] || "")) errors.push("English return period missing (years)");
for (const key of ["channel.lu.pasture", "channel.lu.crop", "channel.lu.residential", "layer.catchment", "layer.channel", "layer.section"]) {
  if (!(key in pt) || !(key in en)) errors.push(`missing i18n key ${key}`);
}
if (/\b(pastagem|cultivo|residencial)\b/i.test(`${en["channel.lu.pasture"]} ${en["channel.lu.crop"]} ${en["channel.lu.residential"]}`)) {
  errors.push("English land-use names still Portuguese");
}
const unitWords = [...htmlNoI18n.matchAll(/\b(anos|dias|horas|metros|milimetros|milímetros)\b/gi)];
if (unitWords.length) errors.push(`hardcoded Portuguese unit in index.html: ${unitWords.map((m) => m[0]).join(", ")}`);

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`i18n ok: ${ptKeys.length} keys in pt and en, ${used.size} UI keys referenced`);
