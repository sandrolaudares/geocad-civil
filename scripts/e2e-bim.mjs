import puppeteer from "puppeteer-core";
import fs from "node:fs";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const outDir = process.argv[3] || "/opt/cursor/artifacts";
fs.mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});

const page = await browser.newPage();
const errors = [];
page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});

await page.setViewport({ width: 1600, height: 1000 });
await page.goto(`${base}${base.includes("?") ? "&" : "?"}lang=en`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"), { timeout: 30000 });
const version = await page.$eval(".brand div span", (el) => el.textContent || "");
if (!version.includes("2.3.3")) errors.push(`version ${version}`);

await page.click('.welcome-card [data-sample="gemeo"]');
await page.waitForFunction(() => window.geocadBim && window.geocadBim.catalog() && window.geocadBim.catalog().elementCount > 10 && window.geocadBim.stats().ms > 0, { timeout: 60000 });

const summary = await page.evaluate(() => {
  const cat = window.geocadBim.catalog();
  const sensors = window.geocadBim.sensors();
  return {
    schema: cat.schema,
    elements: cat.elementCount,
    georef: cat.georef.hasMapConversion,
    eastings: cat.georef.eastings,
    sensors: sensors.length,
    time: window.geocadBim.timeIndex(),
    stats: window.geocadBim.stats(),
    alert: document.querySelector("#bim-alert")?.textContent || "",
    inspector: document.querySelector("#bim-inspector")?.textContent || "",
    tree: document.querySelector("#bim-tree")?.textContent || "",
    dash: document.querySelector("#bim-dash")?.textContent || "",
  };
});

if (summary.schema !== "IFC4") errors.push(`schema ${summary.schema}`);
if (!(summary.elements >= 18)) errors.push(`elements ${summary.elements}`);
if (!summary.georef) errors.push("missing MapConversion");
if (!(summary.eastings > 600000)) errors.push(`eastings ${summary.eastings}`);
if (summary.sensors < 4) errors.push(`sensors ${summary.sensors}`);
if (!summary.tree.includes("Ground floor") || !summary.tree.includes("South wall")) {
  errors.push(`tree ${summary.tree.slice(0, 220)}`);
}
if (/Laje|Parede|Terreo|Nível|Vazão|Chuva|Recalque/.test(`${summary.tree} ${summary.dash} ${summary.inspector} ${summary.alert}`)) {
  errors.push("Portuguese leftover in English BIM sample");
}
if (!summary.dash.includes("Channel water level")) errors.push(`dash ${summary.dash.slice(0, 180)}`);
if (!summary.alert.includes("Alert")) errors.push("alert banner missing at end of timeline");
await page.evaluate(() => {
  const row = [...document.querySelectorAll("#bim-tree-main [data-ifc], #bim-tree [data-ifc]")].find((el) => (el.textContent || "").includes("Ground-floor slab"));
  row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 300));
const enInspector = await page.evaluate(() => document.querySelector("#bim-inspector-main")?.textContent || document.querySelector("#bim-inspector")?.textContent || "");
if (!enInspector.includes("LoadBearing") || !enInspector.includes("TRUE") || !enInspector.includes("Concreto C30")) {
  errors.push(`EN inspector values missing: ${enInspector.slice(0, 240)}`);
}
const layers = await page.$eval("#layers", (el) => el.textContent || "");
if (!layers.includes("Catchment") || !layers.includes("Channel") || !layers.includes("Section")) {
  errors.push(`English layer labels missing: ${layers.slice(0, 240)}`);
}
if (/\b(BACIA|CANAL|SECAO)\b/.test(layers)) errors.push(`Portuguese layer names in English UI: ${layers.slice(0, 240)}`);

await page.evaluate(() => {
  document.querySelector("#welcome")?.setAttribute("hidden", "");
  const toast = document.querySelector("#toast");
  if (toast) toast.hidden = true;
  document.querySelector("#bim-tree-main [data-ifc]")?.scrollIntoView({ block: "nearest" });
});
await page.evaluate(() => {
  const row = [...document.querySelectorAll("#bim-tree-main [data-ifc]")].find((el) => (el.textContent || "").includes("Ground-floor slab"));
  row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 900));
await page.screenshot({ path: `${outDir}/bim-en-desktop.png` });

await page.setViewport({ width: 390, height: 844 });
await page.evaluate(() => window.dispatchEvent(new Event("resize")));
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: `${outDir}/bim-en-mobile.png` });

await page.setViewport({ width: 1600, height: 1000 });
await page.goto(`${base}?lang=en`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"));
const enStep = await page.$eval('[data-step="13"]', (el) => el.textContent || "");
if (!enStep.includes("Digital twin")) errors.push(`en step ${enStep}`);

await page.goto(`${base}?lang=pt`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"));
await page.click('.welcome-card [data-sample="gemeo"]');
await page.waitForFunction(() => window.geocadBim && window.geocadBim.catalog() && window.geocadBim.catalog().elementCount > 10 && window.geocadBim.stats().ms > 0, { timeout: 60000 });
await page.evaluate(() => {
  document.querySelector("#welcome")?.setAttribute("hidden", "");
  const row = [...document.querySelectorAll("#bim-tree-main [data-ifc], #bim-tree [data-ifc]")].find((el) => (el.textContent || "").includes("Laje terreo"));
  row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 400));
const ptInspector = await page.evaluate(() => document.querySelector("#bim-inspector-main")?.textContent || document.querySelector("#bim-inspector")?.textContent || "");
if (!ptInspector.includes("LoadBearing") || !ptInspector.includes("TRUE") || !ptInspector.includes("Concreto C30")) {
  errors.push(`PT inspector values missing: ${ptInspector.slice(0, 240)}`);
}
await page.screenshot({ path: `${outDir}/bim-pt-desktop.png` });

await browser.close();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, summary, outDir }));
