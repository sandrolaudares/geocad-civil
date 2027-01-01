import puppeteer from "puppeteer-core";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});

const page = await browser.newPage();
const errors = [];
const failedReq = [];
page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("requestfailed", (req) => failedReq.push(`${req.failure()?.errorText || "fail"} ${req.url()}`));
page.on("response", (res) => {
  if (res.status() >= 400) failedReq.push(`${res.status()} ${res.url()}`);
});

await page.setViewport({ width: 1440, height: 900 });
await page.goto(base.includes("?") ? `${base}&lang=pt` : `${base}?lang=pt`, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => {
  const badge = document.querySelector("#engine-badge");
  return badge && !badge.textContent.includes("Motor…");
});
const badge = await page.$eval("#engine-badge", (el) => el.textContent || "");
if (!badge.includes("Rust/WASM")) errors.push(`engine badge: ${badge}`);

await page.click("#btn-blank");
await page.waitForFunction(() => window.geocadPhase1);

const trim = await page.evaluate(() => window.geocadPhase1.trimDemo());
const extend = await page.evaluate(() => window.geocadPhase1.extendDemo());
const offset = await page.evaluate(() => window.geocadPhase1.offsetDemo());
const fillet = await page.evaluate(() => window.geocadPhase1.filletDemo());
const chamfer = await page.evaluate(() => window.geocadPhase1.chamferDemo());
const hatch = await page.evaluate(() => window.geocadPhase1.hatchDemo());
const block = await page.evaluate(() => window.geocadPhase1.blockDemo());
const dim = await page.evaluate(() => window.geocadPhase1.dimDemo());
await page.evaluate(() => window.geocadPhase1.fitView());
await new Promise((r) => setTimeout(r, 200));
const tag = base.includes("geocad") ? "subpath" : "root";
await page.screenshot({ path: `/tmp/geocad-phase1-edit-${tag}.png` });

const counts = await page.evaluate(() => window.geocadPhase1.counts());
const pdfBlank = await page.evaluate(() => window.geocadPhase1.sheetPdf());
const dwg = await page.evaluate(() => window.geocadPhase1.dwgRoundtrip());
const client = await page.createCDPSession();
await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: "/tmp/geocad-phase1-dl" });
await page.$eval("#btn-dxf-r2010", (el) => el.scrollIntoView({ block: "center" }));
await page.click("#btn-dxf-r2010");
await new Promise((r) => setTimeout(r, 1200));
const { readdirSync, readFileSync, mkdirSync } = await import("fs");
mkdirSync("/tmp/geocad-phase1-dl", { recursive: true });
const dxfName = readdirSync("/tmp/geocad-phase1-dl").find((name) => name.endsWith(".dxf"));
const dxfText = dxfName ? readFileSync(`/tmp/geocad-phase1-dl/${dxfName}`, "utf8") : "";
if (!dxfText.includes("EOF") || !dxfText.includes("SECTION")) errors.push("DXF R2010 export failed");

if (!String(extend).includes("42")) errors.push(`extend: ${extend}`);
if (!counts.hatch) errors.push("hatch missing");
if (!counts.insert) errors.push("block missing");
if (!counts.dimension) errors.push("dimension missing");
if (!counts.arc) errors.push("fillet arc missing");
if (!String(pdfBlank).startsWith("pdf") || !String(pdfBlank).includes("vetor")) errors.push(`pdf: ${pdfBlank}`);
if (!String(dwg).startsWith("AC10")) errors.push(`dwg: ${dwg}`);

await page.click('.top-actions [data-sample="serra"]');
await page.waitForFunction(() => document.querySelector("#civil-stats")?.textContent?.includes("triângulos"));
const showcase = await page.evaluate(() => window.geocadPhase1.showcase());
await new Promise((r) => setTimeout(r, 250));
await page.screenshot({ path: `/tmp/geocad-phase1-cad-${tag}.png` });

const sheetScale = await page.evaluate(() => window.geocadPhase1.openFittedSheet());
await page.waitForSelector("#sheet-modal:not([hidden])");
await new Promise((r) => setTimeout(r, 250));
await page.screenshot({ path: `/tmp/geocad-phase1-sheet-${tag}.png` });
const pdf = await page.evaluate(() => window.geocadPhase1.sheetPdf());
if (!String(pdf).startsWith("pdf") || !String(pdf).includes("vetor")) errors.push(`sheet pdf: ${pdf}`);

await page.click("#btn-sheet-close");
await page.click("#btn-rattle");
await page.click('#rattle-tabs [data-file="edit"]');
const rattle = await page.$eval("#rattle-code", (el) => el.textContent || "");
if (!rattle.includes("offset_radius_valid") || !rattle.includes("abnt_viewport_scale")) {
  errors.push("edit.rattle missing");
}

const legal = await page.$eval(".legal", (el) => el.textContent || "");
if (!legal.includes("PUC Minas") || !legal.includes("Licença MIT")) errors.push(`legal: ${legal}`);

const summary = {
  base,
  badge,
  trim,
  extend,
  offset,
  fillet,
  chamfer,
  hatch,
  block,
  dim,
  showcase,
  sheetScale,
  pdf,
  dwg,
  counts,
  errors,
  failedReq: failedReq.filter((u) => !u.includes("fonts.g")),
};
console.log(JSON.stringify(summary, null, 2));
await browser.close();
process.exit(errors.length || summary.failedReq.length ? 1 : 0);
