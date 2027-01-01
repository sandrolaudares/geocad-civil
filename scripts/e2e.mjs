import puppeteer from "puppeteer-core";

const bases = process.argv.slice(2);
if (!bases.length) {
  console.error("usage: node scripts/e2e.mjs <url>...");
  process.exit(2);
}

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});

let failed = false;

for (const base of bases) {
  const page = await browser.newPage();
  const errors = [];
  const failedReq = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });
  page.on("requestfailed", (req) => {
    failedReq.push(`${req.failure()?.errorText || "fail"} ${req.url()}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400) failedReq.push(`${res.status()} ${res.url()}`);
  });

  await page.setViewport({ width: 1440, height: 900 });
  const url = base.includes("?") ? `${base}&lang=pt` : `${base}?lang=pt`;
  await page.goto(url, { waitUntil: "networkidle0", timeout: 60000 });
  await page.waitForFunction(() => {
    const badge = document.querySelector("#engine-badge");
    return badge && !badge.textContent.includes("Motor…");
  });

  const badge = await page.$eval("#engine-badge", (el) => el.textContent || "");
  if (!badge.includes("Rust/WASM")) {
    errors.push(`engine badge: ${badge}`);
  }

  await page.click('.welcome-grid [data-sample="serra"]');
  await page.waitForFunction(() => document.querySelector("#civil-stats")?.textContent?.includes("triângulos"));
  const serra = await page.$eval("#civil-stats", (el) => el.textContent || "");
  if (!serra.includes("triângulos") || !serra.includes("isolinhas")) {
    errors.push(`serra stats: ${serra}`);
  }

  await page.click("#btn-earth");
  await page.waitForFunction(() => document.querySelector("#civil-stats")?.textContent?.includes("Corte"));
  const earth = await page.$eval("#civil-stats", (el) => el.textContent || "");
  if (!earth.includes("Aterro") || !earth.includes("Saldo")) errors.push(`earthwork: ${earth}`);

  await page.click('[data-step="4"]');
  await page.waitForFunction(() => document.querySelector("#profile-table")?.textContent?.includes("Estaca"));
  const profile = await page.$eval("#profile-table", (el) => el.textContent || "");
  if (!profile.includes("0+000")) errors.push(`profile: ${profile.slice(0, 180)}`);

  await page.click('[data-step="6"]');
  await page.waitForFunction(() => {
    const host = document.querySelector("#view3d");
    return host && !host.hidden && host.querySelector("canvas");
  });

  await page.click("#btn-rattle");
  await page.waitForFunction(() => (document.querySelector("#rattle-code")?.textContent || "").includes("shoelace_area"));
  const badges = await page.$eval("#rattle-badges", (el) => el.textContent || "");
  if (!badges.includes("0 NaN") || !badges.includes("triângulos válidos") || !badges.includes("Conservação")) {
    errors.push(`rattle badges: ${badges}`);
  }
  await page.click("#btn-rattle-close");

  await page.click('.top-actions [data-sample="mg"]');
  await page.waitForFunction(() => document.querySelector("#civil-stats")?.textContent?.includes("triângulos"));
  await page.click('[data-step="4"]');
  await page.waitForFunction(() => document.querySelector("#profile-table")?.textContent?.includes("Estaca"));
  await page.click("#btn-earth-grade");
  await page.waitForFunction(() => document.querySelector("#civil-stats")?.textContent?.includes("Corte"));

  const downloads = [];
  const client = await page.createCDPSession();
  await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: "/tmp/geocad-dl" });
  await page.click('[data-step="7"]');
  await page.click("#btn-geojson");
  await page.click("#btn-dxf");
  await page.click("#btn-qgis");
  await new Promise((r) => setTimeout(r, 1500));

  const memorial = await page.$eval("#memorial", (el) => el.textContent || "");
  await page.click('.top-actions [data-sample="serra"]');
  await page.waitForFunction(() => document.querySelector("#civil-stats")?.textContent?.includes("triângulos"));
  await page.click('[data-step="1"]');
  await page.click('[data-tool="select"]');
  const box = await page.$eval("#cad", (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  await page.mouse.click(box.x + box.w * 0.35, box.y + box.h * 0.35);
  await new Promise((r) => setTimeout(r, 250));
  const memorialAfter = await page.$eval("#memorial", (el) => el.textContent || "");
  if (!memorialAfter.includes("Área") && !memorialAfter.includes("m²")) {
    errors.push(`memorial: ${memorialAfter.slice(0, 160)}`);
  }

  await page.click('[data-tool="line"]');
  await page.mouse.click(box.x + 70, box.y + 70);
  await page.mouse.click(box.x + 150, box.y + 110);

  await page.click('[data-step="6"]');
  await new Promise((r) => setTimeout(r, 600));
  const tag = base.includes("geocad") ? "subpath" : "root";
  await page.screenshot({ path: `/tmp/geocad-${tag}-3d.png`, fullPage: false });
  await page.click('[data-step="1"]');
  await page.screenshot({ path: `/tmp/geocad-${tag}.png`, fullPage: false });

  const summary = {
    base,
    badge,
    serra,
    earth,
    profileHasStation: profile.includes("Estaca"),
    badges,
    memorialAfter: memorialAfter.slice(0, 120),
    errors,
    failedReq: failedReq.filter((u) => !u.includes("fonts.g")),
    downloads,
    memorialBefore: memorial.slice(0, 40),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (errors.length || summary.failedReq.length) failed = true;
  await page.close();
}

await browser.close();
process.exit(failed ? 1 : 0);
