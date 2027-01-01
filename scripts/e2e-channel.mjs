import puppeteer from "puppeteer-core";
import fs from "node:fs";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const outDir = process.argv[3] || "/tmp/geocad-channel";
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
await page.goto(base.includes("?") ? `${base}&lang=pt` : `${base}?lang=pt`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => {
  const badge = document.querySelector("#engine-badge");
  return badge && !badge.textContent.includes("Motor…");
});
const badge = await page.$eval("#engine-badge", (el) => el.textContent || "");
if (!badge.includes("Rust/WASM")) errors.push(`engine badge: ${badge}`);

await page.click('.welcome-card [data-sample="canal"]');
await page.waitForFunction(() => window.geocadChannel && window.geocadChannel.result(), { timeout: 30000 });

const summary = await page.evaluate(() => {
  const result = window.geocadChannel.result();
  return {
    area: result.catchment.areaKm2,
    length: result.catchment.lengthM,
    drop: result.catchment.dropM,
    slope: result.catchment.slope,
    tc: result.tc.minutes,
    q: result.peak.qPeak,
    method: result.peak.method,
    yn: result.channel.yn,
    sections: result.sections.length,
    ring: result.catchment.ring.length,
    cells: (result.catchment.cells || []).length,
  };
});

if (!(summary.area > 0.08 && summary.area < 0.22)) errors.push(`area ${summary.area}`);
if (!(summary.length > 80)) errors.push(`length ${summary.length}`);
if (!(summary.drop > 2)) errors.push(`drop ${summary.drop}`);
if (!(summary.slope > 0.005)) errors.push(`slope ${summary.slope}`);
if (!(summary.tc > 1)) errors.push(`tc ${summary.tc}`);
if (!(summary.q > 0)) errors.push(`q ${summary.q}`);
if (!(summary.yn > 0.05)) errors.push(`yn ${summary.yn}`);
if (summary.sections < 4) errors.push(`sections ${summary.sections}`);
if (summary.ring < 4) errors.push(`ring ${summary.ring}`);

const stats = await page.$eval("#ch-stats", (el) => el.textContent || "");
if (!stats.includes("IDF") && !stats.includes("mm/h")) errors.push(`stats ${stats.slice(0, 180)}`);
if (!stats.toLowerCase().includes("exemplo") && !stats.toLowerCase().includes("example")) {
  errors.push("IDF example warning missing");
}
if (!stats.includes("Racional") && !stats.includes("Rational")) errors.push(`method line missing: ${stats.slice(0, 220)}`);
if (!stats.includes("OK") && !stats.includes("NOK")) errors.push("channel check missing");

await page.evaluate(() => {
  document.querySelector("#welcome")?.setAttribute("hidden", "");
  document.querySelector("#ch-stats")?.scrollIntoView({ block: "center" });
});
await page.click('#channel-tabs [data-ch-tab="secao"]');
await new Promise((r) => setTimeout(r, 250));
await page.screenshot({ path: `${outDir}/channel-desktop.png` });

await page.setViewport({ width: 390, height: 844 });
await page.evaluate(() => window.dispatchEvent(new Event("resize")));
await new Promise((r) => setTimeout(r, 300));
await page.screenshot({ path: `${outDir}/channel-mobile.png` });

await page.setViewport({ width: 1600, height: 1000 });
await page.goto(`${base}?lang=en`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"));
await page.click('.welcome-card [data-sample="canal"]');
await page.waitForFunction(() => window.geocadChannel && window.geocadChannel.result(), { timeout: 30000 });
const enStep = await page.$eval('[data-step="12"]', (el) => el.textContent || "");
if (!enStep.includes("Open channels")) errors.push(`en step ${enStep}`);
const enPanel = await page.$eval("#panel-channel", (el) => el.textContent || "");
if (!enPanel.includes("Return period T (years)")) errors.push(`return period label: ${enPanel.slice(0, 180)}`);
if (/\banos\b/.test(enPanel)) errors.push("Portuguese unit anos in English channel panel");
const enLanduse = await page.$$eval("#ch-landuse input[data-k='name']", (els) => els.map((el) => el.value));
if (enLanduse.some((name) => /\b(pastagem|cultivo|residencial)\b/.test(name))) {
  errors.push(`Portuguese land-use names in English channel panel: ${enLanduse.join(", ")}`);
}
if (!enLanduse.includes("pasture") || !enLanduse.includes("residential")) {
  errors.push(`English land-use names missing: ${enLanduse.join(", ")}`);
}
const enLayers = await page.$eval("#layers", (el) => el.textContent || "");
if (!enLayers.includes("Catchment") || !enLayers.includes("Channel") || !enLayers.includes("Section")) {
  errors.push(`English channel layers: ${enLayers.slice(0, 220)}`);
}

await browser.close();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, summary, outDir }));
