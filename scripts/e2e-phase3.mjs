import puppeteer from "puppeteer-core";
import fs from "node:fs";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const outDir = process.argv[3] || "/tmp/geocad-phase3";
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

await page.setViewport({ width: 1500, height: 960 });
await page.goto(base.includes("?") ? `${base}&lang=pt` : `${base}?lang=pt`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => {
  const badge = document.querySelector("#engine-badge");
  return badge && !badge.textContent.includes("Motor…");
});
const badge = await page.$eval("#engine-badge", (el) => el.textContent || "");
if (!badge.includes("Rust/WASM")) errors.push(`engine badge: ${badge}`);

await page.click('.welcome-card [data-sample="industrial"]');
await page.waitForFunction(() => window.geocadPhase3 && window.geocadPhase3.grade() && window.geocadPhase3.network(), { timeout: 30000 });

const summary = await page.evaluate(() => {
  const grade = window.geocadPhase3.grade();
  const network = window.geocadPhase3.network();
  return {
    elevation: grade.elevation,
    cut: grade.cut,
    fill: grade.fill,
    footprint: grade.footprint,
    padArea: grade.padArea,
    maxHeight: grade.maxHeight,
    daylight: grade.daylight.length,
    mesh: grade.mesh.triangles.length,
    pipes: network.pipes.length,
    checks: network.pipes.map((p) => ({ id: p.id, ok: p.ok, v: p.velocity, y: p.yRatio, tau: p.tau, cover: p.coverMin, slope: p.slopePercent })),
    checksOk: network.checksOk,
    profile: network.profile.length,
    excavation: network.quantities.excavation,
    csv: window.geocadPhase3.quantitiesCsv(),
    geo: window.geocadPhase3.geojson(),
  };
});

if (!(summary.cut > 0 && summary.fill > 0)) errors.push(`cut/fill ${summary.cut} ${summary.fill}`);
if (!(summary.footprint > summary.padArea)) errors.push("footprint");
if (!(summary.maxHeight > 6)) errors.push(`maxHeight ${summary.maxHeight}`);
if (summary.daylight < 8 || summary.mesh < 8) errors.push("daylight or mesh");
if (summary.pipes < 4 || summary.profile < 4) errors.push("network");
if (!(summary.excavation > 0)) errors.push("excavation");
if (!summary.csv.includes("escavacao_m3") || !summary.geo.includes("LineString")) errors.push("export");
const hydroText = await page.$eval("#hydro-table", (el) => el.textContent || "");
const qtyText = await page.$eval("#site-qty", (el) => el.textContent || "");
if (!hydroText.includes("E-01") || !hydroText.includes("E-02")) errors.push("sewer checks missing from table");
if (!qtyText.includes("Escavação")) errors.push("quantities missing from panel");
if (!summary.checksOk) errors.push(`hydraulic checks ${JSON.stringify(summary.checks)}`);

await page.evaluate(() => {
  const panel = document.querySelector("#site-panel");
  if (panel) panel.hidden = true;
  window.dispatchEvent(new Event("resize"));
});
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: `${outDir}/plan.png` });

await page.evaluate(() => {
  const panel = document.querySelector("#site-panel");
  if (panel) panel.hidden = false;
  window.dispatchEvent(new Event("resize"));
});
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: `${outDir}/profile.png` });

await page.click('#steps [data-step="6"]');
await page.waitForFunction(() => {
  const host = document.querySelector("#view3d");
  return host && !host.hidden && host.querySelector("canvas");
});
await new Promise((r) => setTimeout(r, 800));
await page.screenshot({ path: `${outDir}/pad-3d.png` });

await browser.close();
if (errors.length) {
  console.error(JSON.stringify({ ok: false, errors, summary }, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, summary }, null, 2));
