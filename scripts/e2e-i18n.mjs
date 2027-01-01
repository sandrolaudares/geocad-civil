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

async function shot(lang, file) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.setViewport({ width: 1500, height: 960 });
  const url = lang === "en" ? `${base}${base.includes("?") ? "&" : "?"}lang=en` : `${base}${base.includes("?") ? "&" : "?"}lang=pt`;
  await page.goto(url, { waitUntil: "networkidle0", timeout: 60000 });
  await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"), { timeout: 30000 });
  const welcome = await page.$eval(".welcome-card", (el) => el.textContent || "");
  await page.click('.welcome-card [data-sample="bacias"]');
  await page.waitForFunction(() => window.geocadHydro && window.geocadHydro.result(), { timeout: 30000 });
  await page.evaluate(() => {
    document.querySelector("#welcome")?.setAttribute("hidden", "");
  });
  const ui = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    title: document.title,
    brand: document.querySelector(".brand div span")?.textContent || "",
    step: document.querySelector('[data-step="10"]')?.textContent || "",
    hydro: document.querySelector("#panel-hydro h2")?.textContent || "",
    detect: document.querySelector("#btn-hydro-detect")?.textContent || "",
    table: document.querySelector("#hydro-dep-table")?.textContent || "",
    creditsBtn: document.querySelector("#btn-credits")?.textContent || "",
    switcher: document.querySelector(".lang-switch")?.textContent || "",
    stored: localStorage.getItem("geocad-lang"),
  }));
  await page.screenshot({ path: `${outDir}/${file}`, fullPage: false });
  await page.close();
  return { lang, welcome, ui, errors };
}

const pt = await shot("pt", process.argv[4] || "geocad_pt_nested_basins.png");
const en = await shot("en", process.argv[5] || "geocad_en_nested_basins.png");

// Switcher persistence: start PT, click EN, reload without query.
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.goto(`${base}${base.includes("?") ? "&" : "?"}lang=pt`, { waitUntil: "networkidle0", timeout: 60000 });
await page.evaluate(() => localStorage.removeItem("geocad-lang"));
await page.goto(`${base}${base.includes("?") ? "&" : "?"}lang=pt`, { waitUntil: "networkidle0", timeout: 60000 });
await page.click('[data-lang="en"]');
await page.waitForFunction(() => document.documentElement.lang === "en");
const afterClick = await page.$eval("#btn-credits", (el) => el.textContent || "");
await page.goto(base, { waitUntil: "networkidle0", timeout: 60000 });
const afterReload = await page.evaluate(() => ({
  lang: document.documentElement.lang,
  credits: document.querySelector("#btn-credits")?.textContent || "",
  stored: localStorage.getItem("geocad-lang"),
}));
await page.close();
await browser.close();

const problems = [];
if (!pt.ui.hydro.includes("Hidrologia")) problems.push("PT hydro heading");
if (!pt.ui.table.includes("Nível")) problems.push("PT table");
if (!en.ui.hydro.includes("Hydrology")) problems.push("EN hydro heading");
if (!en.ui.table.includes("Level")) problems.push("EN table");
if (!en.ui.step.includes("Hydrology")) problems.push("EN step");
if (!en.welcome.includes("Nested Basins")) problems.push("EN sample name");
if (!pt.welcome.includes("Bacias Aninhadas")) problems.push("PT sample name");
if (afterClick !== "About") problems.push(`switcher click ${afterClick}`);
if (afterReload.credits !== "About" || afterReload.stored !== "en") problems.push(`persist ${JSON.stringify(afterReload)}`);
if (pt.errors.length || en.errors.length) problems.push(`console ${[...pt.errors, ...en.errors].join(" | ")}`);

console.log(JSON.stringify({ pt: pt.ui, en: en.ui, afterReload, problems }, null, 2));
if (problems.length) process.exit(1);
