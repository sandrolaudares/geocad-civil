import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const outDir = process.argv[3] || "/tmp/geocad-hydro";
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

const version = await page.$eval(".brand div span", (el) => el.textContent || "");
if (!version.includes("2.4.0")) errors.push(`version ${version}`);

await page.click('.welcome-card [data-sample="bacias"]');
await page.waitForFunction(() => window.geocadHydro && window.geocadHydro.result(), { timeout: 30000 });

const summary = await page.evaluate(() => {
  const result = window.geocadHydro.result();
  return {
    depressions: result.depressions.length,
    maxLevel: result.maxLevel,
    spills: result.spillPaths.length,
    fsm: (result.fsmPaths || []).length,
    ponds: result.ponds.length,
    rings: result.depressions.map((d) => d.ring.length),
  };
});

if (summary.depressions < 3) errors.push(`depressions ${summary.depressions}`);
if (summary.maxLevel < 2) errors.push(`maxLevel ${summary.maxLevel}`);
if (summary.spills < 1) errors.push("spill paths missing");
if (summary.ponds < 1) errors.push("ponds missing");
if (!summary.rings.some((n) => n > 8)) errors.push(`rings ${summary.rings.join(",")}`);

const table = await page.$eval("#hydro-dep-table", (el) => el.textContent || "");
if (!table.includes("Nível")) errors.push("depression table missing");

await page.evaluate(() => document.querySelector("#panel-hydro")?.scrollIntoView({ block: "start" }));
await new Promise((r) => setTimeout(r, 200));
await page.screenshot({ path: `${outDir}/hydro-2d.png` });

await page.click('#steps [data-step="6"]');
await page.waitForFunction(() => {
  const host = document.querySelector("#view3d");
  return host && !host.hidden && host.querySelector("canvas");
}, { timeout: 15000 });
await new Promise((r) => setTimeout(r, 800));
await page.screenshot({ path: `${outDir}/hydro-3d.png` });

await page.click('#steps [data-step="10"]');
const lasPath = path.resolve("public/amostra-bacias.las");
const input = await page.$("#file-import");
await input.uploadFile(lasPath);
await page.waitForFunction(() => (document.querySelector("#toast")?.textContent || "").includes("amostra-bacias.las"), { timeout: 20000 });
await page.screenshot({ path: `${outDir}/las-import.png` });
await page.waitForFunction(() => window.geocadHydro && window.geocadHydro.result() && window.geocadHydro.result().depressions.length >= 1, { timeout: 30000 });

await page.click("#btn-credits");
const credits = await page.$eval("#credits-modal", (el) => el.textContent || "");
if (!credits.includes("lidar-rs") || !credits.includes("10.31223/X5PN9K")) errors.push("credits missing");

await browser.close();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, summary, outDir }));
