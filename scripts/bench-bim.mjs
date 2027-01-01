import puppeteer from "puppeteer-core";

const base = process.argv[2] || "http://127.0.0.1:4173/";
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-precise-memory-info"],
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.goto(base, { waitUntil: "networkidle0", timeout: 60000 });
await page.waitForFunction(() => (document.querySelector("#engine-badge")?.textContent || "").includes("WASM"));
await page.click('.welcome-card [data-sample="gemeo"]');
await page.waitForFunction(() => window.geocadBim && window.geocadBim.catalog(), { timeout: 60000 });

const rows = await page.evaluate(async () => {
  const scripts = [...document.querySelectorAll("script[src], link[href]")].map((el) => el.src || el.href);
  void scripts;
  const wasmUrl = [...performance.getEntriesByType("resource")]
    .map((e) => e.name)
    .find((n) => n.includes("geocad_engine") && n.endsWith(".js"));
  if (!wasmUrl) throw new Error("wasm js not found");
  const wasm = await import(wasmUrl);
  const sample = JSON.parse(wasm.ifc_sample()).ifc;
  const out = [];
  for (const copies of [1, 8, 32]) {
    let text = sample;
    if (copies > 1) {
      const data = sample.split("DATA;\n")[1].split("ENDSEC;")[0];
      let body = "";
      for (let i = 0; i < copies; i++) {
        const shifted = data
          .replace(/#(\d+)=/g, (_, n) => `#${Number(n) + i * 10000}=`)
          .replace(/#(\d+)/g, (_, n) => `#${Number(n) + i * 10000}`);
        body += shifted;
      }
      text = `${sample.split("DATA;\n")[0]}DATA;\n${body}ENDSEC;\nEND-ISO-10303-21;\n`;
    }
    const bytes = new TextEncoder().encode(text);
    const mem0 = performance.memory?.usedJSHeapSize ?? 0;
    const t0 = performance.now();
    const cat = JSON.parse(wasm.ifc_open(bytes));
    if (!cat.ok) throw new Error(cat.error || "open failed");
    const ids = cat.elements.filter((e) => !e.spatial).map((e) => e.id);
    JSON.parse(wasm.ifc_mesh_batch(JSON.stringify(ids), 1));
    const ms = performance.now() - t0;
    const mem1 = performance.memory?.usedJSHeapSize ?? 0;
    out.push({
      copies,
      bytes: bytes.length,
      entities: cat.entityCount,
      elements: cat.elementCount,
      ms: Math.round(ms * 10) / 10,
      heapMb: mem0 && mem1 ? Math.round(((mem1 - mem0) / 1048576) * 10) / 10 : null,
    });
  }
  return out;
});

await browser.close();
console.log(JSON.stringify({ ok: true, rows }, null, 2));
