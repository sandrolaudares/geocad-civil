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
const url = `${base}${base.includes("?") ? "&" : "?"}sample=puc-minas&lang=pt`;
await page.goto(url, { waitUntil: "networkidle0", timeout: 90000 });
await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"), { timeout: 30000 });
await page.waitForFunction(() => window.geocadCampus && window.geocadCampus.ready(), { timeout: 60000 });

const summary = await page.evaluate(() => {
  const counts = window.geocadCampus.counts();
  const buildings = window.geocadCampus.buildings();
  return {
    counts,
    buildings: buildings.length,
    named: buildings.filter((b) => b.labelKind === "name").length,
    unnamed: buildings.filter((b) => b.labelKind === "unnamed").length,
    museum: buildings.some((b) => /Museu de Ciências Naturais/.test(b.label)),
    list: document.querySelector("#campus-list-drawer")?.textContent || document.querySelector("#campus-list")?.textContent || "",
    immersive: document.querySelector("#app")?.classList.contains("campus-immersive") || false,
    version: document.querySelector(".brand div span")?.textContent || "",
  };
});

if (!summary.version.includes("2.4.0")) errors.push(`version ${summary.version}`);
if (summary.buildings < 70) errors.push(`buildings ${summary.buildings}`);
if (summary.named < 70) errors.push(`named ${summary.named}`);
if (summary.unnamed < 1) errors.push("expected unnamed buildings flagged from OSM");
if (!summary.museum) errors.push("museum missing");
if (!summary.immersive) errors.push("campus sample did not open immersive");
if (!summary.list.includes("Prédio 43") && !summary.list.includes("Predio")) errors.push(`list ${summary.list.slice(0, 180)}`);
if ((summary.counts?.pitches ?? 0) < 5) errors.push(`pitches ${summary.counts?.pitches}`);
if ((summary.counts?.pools ?? 0) < 1) errors.push("pool missing");
if ((summary.counts?.tracks ?? 0) < 1) errors.push("track missing");

await page.evaluate(() => {
  document.querySelector("#welcome")?.setAttribute("hidden", "");
  const toast = document.querySelector("#toast");
  if (toast) toast.hidden = true;
});
await page.evaluate(() => document.querySelector("#campus-drawer")?.classList.remove("open"));
await new Promise((r) => setTimeout(r, 800));
await page.screenshot({ path: `${outDir}/puc-minas-aerial.png` });

const museumId = await page.evaluate(() => window.geocadCampus.buildings().find((b) => /Museu de Ciências Naturais/.test(b.label))?.id);
await page.evaluate((id) => window.geocadCampus.flyTo(id), museumId);
await page.evaluate(() => document.querySelector("#campus-drawer")?.classList.add("open"));
await new Promise((r) => setTimeout(r, 400));
const inspector = await page.evaluate(() => document.querySelector("#campus-inspector-drawer")?.textContent || "");
if (!inspector.includes("Museu de Ciências Naturais")) errors.push(`inspector ${inspector.slice(0, 200)}`);
if (!inspector.includes("OpenStreetMap") || !inspector.includes("ODbL")) errors.push("inspector missing OSM attribution");
if (!inspector.includes("Prédio") && !inspector.includes("40")) errors.push("inspector missing building number");
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: `${outDir}/puc-minas-inspector.png` });

await page.evaluate(() => {
  document.querySelector("#campus-drawer")?.classList.remove("open");
  window.geocadCampus.frameArea("pitch");
});
await new Promise((r) => setTimeout(r, 700));
await page.screenshot({ path: `${outDir}/puc-minas-sports.png` });

const photoId = await page.evaluate(() => {
  const images = window.geocadCampus.photos()?.images || [];
  return images.find((img) => img.id === "174756601260733")?.id || images[0]?.id;
});
if (!photoId) errors.push("mapillary photos missing");
else {
  await page.setViewport({ width: 1600, height: 1000 });
  await page.evaluate((id) => {
    window.geocadCampus.openPhoto(id);
    window.geocadCampus.goToPhoto(id);
  }, photoId);
  await new Promise((r) => setTimeout(r, 12000));
  const photoPanel = await page.evaluate(() => ({
    hidden: document.querySelector("#campus-photo")?.hidden ?? true,
    src: document.querySelector("#campus-photo-frame")?.getAttribute("src") || "",
    meta: document.querySelector("#campus-photo-meta")?.textContent || "",
    attrib: document.querySelector("#campus-photo")?.textContent || "",
  }));
  if (photoPanel.hidden) errors.push("photo panel hidden");
  if (!photoPanel.src.includes("mapillary.com/embed")) errors.push(`photo embed ${photoPanel.src}`);
  if (!photoPanel.attrib.includes("CC BY-SA")) errors.push("photo attribution missing");
  await page.screenshot({ path: `${outDir}/puc-minas-mapillary.png` });
}

await page.evaluate(() => {
  document.querySelector("#btn-campus-photo-close")?.click();
  document.querySelector("#campus-drawer")?.classList.remove("open");
  window.geocadCampus.setMode("walk");
});
await new Promise((r) => setTimeout(r, 700));
await page.screenshot({ path: `${outDir}/puc-minas-walk.png` });

await page.setViewport({ width: 390, height: 844 });
await page.evaluate(() => {
  document.querySelector("#btn-campus-photo-close")?.click();
  document.querySelector("#campus-drawer")?.classList.remove("open");
  window.geocadCampus.setMode("orbit");
  window.dispatchEvent(new Event("resize"));
});
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: `${outDir}/puc-minas-mobile.png` });

await page.goto(`${base}?sample=puc-minas&lang=en`, { waitUntil: "networkidle0", timeout: 90000 });
await page.waitForFunction(() => window.geocadCampus && window.geocadCampus.ready(), { timeout: 60000 });
const enName = await page.evaluate(() => document.querySelector('[data-sample="pucminas"] strong')?.textContent || document.body.innerText);
if (!String(enName).includes("Coração Eucarístico campus") && !(await page.$eval("body", (el) => el.innerText)).includes("Coração Eucarístico campus")) {
  errors.push("English sample name missing");
}

await browser.close();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, summary, outDir }));
