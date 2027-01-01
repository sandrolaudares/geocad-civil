import puppeteer from "puppeteer-core";
import fs from "node:fs";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const outDir = process.argv[3] || "/tmp/geocad-phase2";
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

await page.click('.welcome-card [data-sample="parque"]');
await page.waitForFunction(() => window.geocadPhase2 && window.geocadPhase2.result(), { timeout: 30000 });

const summary = await page.evaluate(() => {
  const result = window.geocadPhase2.result();
  const csv = window.geocadPhase2.notesCsv();
  return {
    length: result.alignment.length,
    curves: result.alignment.curves.map((c) => c.kind),
    stations: result.alignment.stations.length,
    sections: result.sections.length,
    notes: result.notes.length,
    triangles: result.corridor.triangles.length,
    volumes: result.volumes.length,
    mass: result.volumes[result.volumes.length - 1].mass,
    csvHead: csv.split("\n")[0],
    csvRows: csv.split("\n").length,
    labels: result.alignment.stations.filter((s) => s.label).map((s) => s.label),
    k: result.vertical.map((v) => v.k),
  };
});

if (!(summary.length > 540 && summary.length < 680)) errors.push(`length ${summary.length}`);
if (!summary.curves.includes("circular") || !summary.curves.includes("clotoide")) errors.push(`curves ${summary.curves}`);
if (summary.sections < 20) errors.push(`sections ${summary.sections}`);
if (summary.triangles < 20) errors.push(`triangles ${summary.triangles}`);
if (!summary.csvHead.includes("estaca") || summary.csvRows < 10) errors.push("notas csv");
if (!summary.labels.includes("TS") || !summary.labels.includes("ST") || !summary.labels.includes("PC")) errors.push(`labels ${summary.labels}`);
if (!summary.k.every((k) => k > 0)) errors.push(`k ${summary.k}`);

await page.evaluate(() => {
  const panel = document.querySelector("#road-panel");
  if (panel) panel.hidden = true;
  document.querySelector("#btn-fit")?.click();
});
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: `${outDir}/plan.png` });

await page.evaluate(() => {
  const panel = document.querySelector("#road-panel");
  if (panel) panel.hidden = false;
  document.querySelector('[data-road-tab="perfil"]')?.click();
  document.querySelectorAll("#road-panel [data-road-view]").forEach((el) => {
    el.hidden = !(el.dataset.roadView === "perfil" || el.dataset.roadView === "secao");
  });
  window.dispatchEvent(new Event("resize"));
});
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: `${outDir}/profile-bruckner.png` });

await page.evaluate(() => {
  document.querySelectorAll("#road-panel [data-road-view]").forEach((el) => {
    el.hidden = el.dataset.roadView !== "bruckner";
  });
});
await page.click('#steps [data-step="6"]');
await page.waitForFunction(() => {
  const host = document.querySelector("#view3d");
  return host && !host.hidden && host.querySelector("canvas");
});
await new Promise((r) => setTimeout(r, 800));
const webgl = await page.evaluate(() => {
  const canvas = document.querySelector("#view3d canvas");
  return Boolean(canvas && canvas.width > 10);
});
if (!webgl) errors.push("3D canvas missing");
await page.screenshot({ path: `${outDir}/corridor-3d.png` });

const client = await page.createCDPSession();
await page.evaluate(() => {
  document.querySelector("#btn-notes-csv")?.click();
});

await browser.close();

if (errors.length) {
  console.error(JSON.stringify({ ok: false, errors, summary }, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, summary, shots: outDir }, null, 2));
