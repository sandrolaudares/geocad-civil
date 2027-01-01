import { t } from "../i18n";
import { downloadBlob, downloadText } from "../format";
import { LIMITS, METHODS } from "./codes";
import { cartaText, memorialText, monografiaText, relatorioText, textDocx, textOdt, textPdf } from "./documents";
import { splitByArea, splitByParallel, splitThroughPoint, unify } from "./divide";
import { geodeticToLtm, geodeticToRtm, geodeticToUtm, sad69ToSirgas, sglArea, sirgasToSad69 } from "./geodesy";
import { exportCar, exportQgisPackage, importCarOrShp, parcelKml } from "./gis";
import { applyNtv2Forward, loadNtv2 } from "./ntv2";
import { exportSigefOds, importSigefOds } from "./ods";
import { COLLECTOR_NOTES, parseCollectorFile } from "./collectors";
import { detectAndParse, FORMAT_NOTES } from "./parsers";
import { incraPlanDwg, incraPlanDxf, incraPlanPdf } from "./plan";
import { processStaticBaseline } from "./gnss";
import { parsePppFile } from "./ppp";
import { parseRinexNav, parseRinexObs, rinexQuality } from "./rinex";
import { processBaseline } from "./baseline";
import { fictitiousTopo, SAMPLE_FIELD_BOOK, SAMPLE_RINEX } from "./sample";
import { computeTraverse, horizontalDistance, radiate, trigonometricDeltaH } from "./traverse";
import type { TopoState, TopoVertex } from "./types";
import { emptyTopo } from "./types";
import { validateSigef } from "./validate";

export interface TopoHost {
  toast: (message: string) => void;
  showParcel: (state: TopoState) => void;
  openAbout: () => void;
}

let host: TopoHost | null = null;
let state: TopoState = emptyTopo();
let tab = "projeto";
let lastReport = "";
let baseObsText = "";
let roverObsText = "";
let navText = "";
let bound = false;

export function topoState(): TopoState {
  return state;
}

export function setTopoState(next: TopoState): void {
  state = next;
  renderTopo();
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento ausente: ${id}`);
  return el;
}

function panel(): HTMLElement {
  return $("topo-panel");
}

const TABS = ["projeto", "levantamento", "vertices", "confrontantes", "validacao", "pecas", "exportar"] as const;

export function renderTopo(): void {
  const root = document.getElementById("topo-panel");
  if (!root) return;
  const issues = validateSigef(state);
  const sgl = state.vertices.length >= 3 ? sglArea(state.vertices.map((v) => ({ lat: v.lat, lon: v.lon, h: v.h }))) : null;
  root.innerHTML = `
    <div class="profile-head">
      <strong>${t("topo.title")}</strong>
      <button type="button" id="topo-about">${t("about.open")}</button>
      <button type="button" id="topo-sample">${t("topo.loadSample")}</button>
    </div>
    <p class="hint">${state.fictitious ? t("topo.fictitious") : t("topo.lead")}</p>
    <div class="tabs" id="topo-tabs">
      ${TABS.map((id) => `<button type="button" data-topo-tab="${id}" class="${tab === id ? "active" : ""}">${t(`topo.tab.${id}`)}</button>`).join("")}
    </div>
    <div class="topo-body">${body(issues, sgl)}</div>
  `;
}

function body(issues: ReturnType<typeof validateSigef>, sgl: ReturnType<typeof sglArea> | null): string {
  if (tab === "projeto") return projectForm();
  if (tab === "levantamento") return surveyForm();
  if (tab === "vertices") return vertexTable();
  if (tab === "confrontantes") return neighbourTable();
  if (tab === "validacao") {
    return `<ul class="topo-issues">${issues.map((i) => `<li class="${i.level}"><b>${i.code}</b> ${i.message}</li>`).join("") || `<li>${t("topo.validOk")}</li>`}</ul>
      ${sgl ? `<p>${t("topo.areaSgl")}: ${sgl.areaHa.toFixed(4)} ha · ${t("topo.perimeter")}: ${sgl.perimeterM.toFixed(2)} m</p>` : ""}
      <div id="topo-areas">${areaCompare()}</div>`;
  }
  if (tab === "pecas") {
    return `<div class="stack">
      <button type="button" data-topo-act="memorial">${t("topo.memorial")}</button>
      <button type="button" data-topo-act="cartas">${t("topo.cartas")}</button>
      <button type="button" data-topo-act="mono">${t("topo.mono")}</button>
      <button type="button" data-topo-act="relatorio">${t("topo.relatorio")}</button>
      <button type="button" data-topo-act="planta">${t("topo.planta")}</button>
      <pre id="topo-preview" class="topo-preview">${escapeHtml(lastReport)}</pre>
    </div>`;
  }
  return `<div class="stack">
    <button type="button" data-topo-act="ods">${t("topo.exportOds")}</button>
    <label class="file-btn dark">${t("topo.importOds")}<input id="topo-ods" type="file" accept=".ods" hidden /></label>
    <button type="button" data-topo-act="qgis">${t("topo.exportQgis")}</button>
    <button type="button" data-topo-act="kml">${t("topo.exportKml")}</button>
    <button type="button" data-topo-act="car">${t("topo.exportCar")}</button>
    <label class="file-btn dark">${t("topo.importGis")}<input id="topo-gis" type="file" accept=".zip,.shp,.kml" hidden /></label>
    <button type="button" data-topo-act="dxf">${t("topo.exportDxf")}</button>
    <button type="button" data-topo-act="dwg">${t("topo.exportDwg")}</button>
  </div>`;
}

function projectForm(): string {
  const p = state.property;
  const field = (key: keyof typeof p, label: string) =>
    `<label>${label}<input data-prop="${key}" value="${escapeHtml(String(p[key] ?? ""))}" /></label>`;
  return `<div class="stack topo-form">
    ${field("denominacao", t("topo.denominacao"))}
    ${field("municipio", t("topo.municipio"))}
    ${field("uf", "UF")}
    ${field("naturezaArea", t("topo.natureza"))}
    ${field("matricula", t("topo.matricula"))}
    ${field("cns", "CNS")}
    ${field("sncr", "SNCR")}
    ${field("ownerName", t("topo.owner"))}
    ${field("ownerDocument", "CPF/CNPJ")}
    ${field("credenciado", t("topo.credenciado"))}
    ${field("technicalName", t("topo.rt"))}
    ${field("art", "ART")}
    ${field("crea", "CREA")}
  </div>`;
}

function surveyForm(): string {
  return `<div class="stack">
    <p class="hint">${FORMAT_NOTES.join(" ")} ${COLLECTOR_NOTES.join(" ")}</p>
    <label class="file-btn dark">${t("topo.importPoints")}<input id="topo-points" type="file" accept=".csv,.txt,.xyz,.gsi,.dat,.raw,.dc,.xml,.sdr,.idx,.job,.dbx,.jxl" hidden /></label>
    <label class="file-btn dark">${t("topo.importRinex")}<input id="topo-rinex" type="file" accept=".obs,.rnx,.o,.??o,.nav,.??n,.??o" hidden /></label>
    <label class="file-btn dark">${t("topo.importBase")}<input id="topo-base" type="file" accept=".obs,.rnx,.??o" hidden /></label>
    <label class="file-btn dark">${t("topo.importNav")}<input id="topo-nav" type="file" accept=".nav,.??n,.rnx" hidden /></label>
    <button type="button" data-topo-act="baseline">${t("topo.baseline")}</button>
    <label class="file-btn dark">${t("topo.importPpp")}<input id="topo-ppp" type="file" accept=".txt,.sum,.pos,.pdf" hidden /></label>
    <button type="button" data-topo-act="traverse">${t("topo.computeTraverse")}</button>
    <button type="button" data-topo-act="sampleBook">${t("topo.sampleBook")}</button>
    <label>${t("topo.splitArea")}<input id="topo-split" type="number" step="1" value="10000" /></label>
    <button type="button" data-topo-act="split">${t("topo.split")}</button>
    <button type="button" data-topo-act="unify">${t("topo.unify")}</button>
    <h3>${t("topo.converter")}</h3>
    <label>Lat<input id="cv-lat" value="-19.9" /></label>
    <label>Lon<input id="cv-lon" value="-43.9" /></label>
    <label>h<input id="cv-h" value="800" /></label>
    <button type="button" data-topo-act="convert">${t("topo.convert")}</button>
    <pre id="topo-convert" class="topo-preview"></pre>
    <pre id="topo-survey" class="topo-preview">${escapeHtml(lastReport)}</pre>
  </div>`;
}

function vertexTable(): string {
  const rows = state.vertices
    .map(
      (v, i) => `<tr>
      <td><input data-v="${i}" data-f="code" value="${escapeHtml(v.code)}" /></td>
      <td><select data-v="${i}" data-f="kind">${["M", "P", "V"].map((k) => `<option ${k === v.kind ? "selected" : ""}>${k}</option>`).join("")}</select></td>
      <td><input data-v="${i}" data-f="lat" value="${v.lat}" /></td>
      <td><input data-v="${i}" data-f="lon" value="${v.lon}" /></td>
      <td><input data-v="${i}" data-f="h" value="${v.h}" /></td>
      <td><input data-v="${i}" data-f="sigmaLat" value="${v.sigmaLat}" /></td>
      <td><input data-v="${i}" data-f="sigmaLon" value="${v.sigmaLon}" /></td>
      <td><select data-v="${i}" data-f="method">${METHODS.map((m) => `<option ${m.code === v.method ? "selected" : ""}>${m.code}</option>`).join("")}</select></td>
      <td><select data-v="${i}" data-f="limit">${LIMITS.map((l) => `<option ${l.code === v.limit ? "selected" : ""}>${l.code}</option>`).join("")}</select></td>
      <td><select data-v="${i}" data-f="neighbourId"><option value=""></option>${state.neighbours.map((n) => `<option value="${n.id}" ${n.id === v.neighbourId ? "selected" : ""}>${escapeHtml(n.name)}</option>`).join("")}</select></td>
    </tr>`,
    )
    .join("");
  return `<div class="table-wrap"><table><thead><tr><th>${t("topo.code")}</th><th>${t("topo.kind")}</th><th>Lat</th><th>Lon</th><th>h</th><th>σ lat</th><th>σ lon</th><th>${t("topo.method")}</th><th>${t("topo.limit")}</th><th>${t("topo.neighbour")}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <button type="button" data-topo-act="addVertex">${t("topo.addVertex")}</button>`;
}

function neighbourTable(): string {
  const rows = state.neighbours
    .map(
      (n, i) => `<tr>
      <td><input data-n="${i}" data-f="name" value="${escapeHtml(n.name)}" /></td>
      <td><input data-n="${i}" data-f="document" value="${escapeHtml(n.document)}" /></td>
      <td><input data-n="${i}" data-f="matricula" value="${escapeHtml(n.matricula)}" /></td>
      <td><input data-n="${i}" data-f="cns" value="${escapeHtml(n.cns)}" /></td>
      <td><input data-n="${i}" data-f="ccir" value="${escapeHtml(n.ccir)}" /></td>
      <td><input data-n="${i}" data-f="sigef" value="${escapeHtml(n.sigef)}" /></td>
    </tr>`,
    )
    .join("");
  return `<div class="table-wrap"><table><thead><tr><th>${t("topo.neighbour")}</th><th>CPF/CNPJ</th><th>${t("topo.matricula")}</th><th>CNS</th><th>CCIR</th><th>SIGEF</th></tr></thead><tbody>${rows}</tbody></table></div>
    <button type="button" data-topo-act="addNeighbour">${t("topo.addNeighbour")}</button>`;
}

function areaCompare(): string {
  if (state.vertices.length < 3) return "";
  const sgl = sglArea(state.vertices.map((v) => ({ lat: v.lat, lon: v.lon, h: v.h })));
  const utm = state.vertices.map((v) => geodeticToUtm(v.lat, v.lon));
  const ltm = state.vertices.map((v) => geodeticToLtm(v.lat, v.lon));
  const area = (pts: { x: number; y: number }[]) => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      s += a.x * b.y - b.x * a.y;
    }
    return Math.abs(s) / 2 / 10000;
  };
  return `<p>UTM: ${area(utm).toFixed(4)} ha · LTM: ${area(ltm).toFixed(4)} ha · SGL: ${sgl.areaHa.toFixed(4)} ha</p>`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

async function runConvert(): Promise<void> {
  const lat = Number((document.getElementById("cv-lat") as HTMLInputElement).value);
  const lon = Number((document.getElementById("cv-lon") as HTMLInputElement).value);
  const h = Number((document.getElementById("cv-h") as HTMLInputElement).value);
  const utm = geodeticToUtm(lat, lon);
  const ltm = geodeticToLtm(lat, lon);
  const rtm = geodeticToRtm(lat, lon);
  const sad = sirgasToSad69({ lat, lon, h });
  const back = sad69ToSirgas(sad);
  let grid = "";
  try {
    const gridFile = await loadNtv2(new URL("./grids/SAD69_003.GSB", document.baseURI).href, "SAD69");
    const shifted = applyNtv2Forward(gridFile, sad.lat, sad.lon);
    if (shifted) grid = `SAD69→SIRGAS grade: ${shifted.lat.toFixed(8)}, ${shifted.lon.toFixed(8)}`;
  } catch (err) {
    grid = err instanceof Error ? err.message : "grade indisponível";
  }
  const out = [
    `SIRGAS geodésica: ${lat}, ${lon}, ${h}`,
    `UTM ${utm.zone}S: E ${utm.x.toFixed(3)}  N ${utm.y.toFixed(3)}`,
    `LTM fuso ${ltm.zone} MC ${ltm.lon0}: X ${ltm.x.toFixed(3)}  Y ${ltm.y.toFixed(3)}`,
    `RTM fuso ${rtm.zone} MC ${rtm.lon0}: X ${rtm.x.toFixed(3)}  Y ${rtm.y.toFixed(3)}`,
    `SAD69 (3 parâmetros): ${sad.lat.toFixed(8)}, ${sad.lon.toFixed(8)}, ${sad.h.toFixed(3)}`,
    `Retorno SIRGAS: ${back.lat.toFixed(8)}, ${back.lon.toFixed(8)}`,
    grid,
  ].join("\n");
  const pre = document.getElementById("topo-convert");
  if (pre) pre.textContent = out;
  lastReport = out;
}

export function bindTopo(next: TopoHost): void {
  host = next;
  if (bound) return;
  bound = true;
  document.getElementById("topo-panel")?.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const tabBtn = target.closest<HTMLButtonElement>("[data-topo-tab]");
    if (tabBtn?.dataset.topoTab) {
      tab = tabBtn.dataset.topoTab;
      renderTopo();
      return;
    }
    if (target.id === "topo-about") host?.openAbout();
    if (target.id === "topo-sample") {
      state = fictitiousTopo();
      host?.showParcel(state);
      renderTopo();
    }
    const act = target.closest<HTMLButtonElement>("[data-topo-act]")?.dataset.topoAct;
    if (act) void runAction(act);
  });
  document.getElementById("topo-panel")?.addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    if (input.dataset.prop) {
      (state.property as unknown as Record<string, string>)[input.dataset.prop] = input.value;
    }
    if (input.dataset.v && input.dataset.f) {
      const v = state.vertices[Number(input.dataset.v)];
      const f = input.dataset.f as keyof TopoVertex;
      const numeric = ["lat", "lon", "h", "sigmaLat", "sigmaLon", "sigmaH"].includes(f);
      (v as unknown as Record<string, string | number>)[f] = numeric ? Number(input.value) : input.value;
    }
    if (input.dataset.n && input.dataset.f) {
      const n = state.neighbours[Number(input.dataset.n)];
      (n as unknown as Record<string, string>)[input.dataset.f] = input.value;
    }
    if (input.id === "topo-points" && input.files?.[0]) void importPoints(input.files[0]);
    if (input.id === "topo-rinex" && input.files?.[0]) void importRinex(input.files[0]);
    if (input.id === "topo-base" && input.files?.[0]) void input.files[0].text().then((text) => { baseObsText = text; host?.toast(t("topo.baseLoaded")); });
    if (input.id === "topo-nav" && input.files?.[0]) void input.files[0].text().then((text) => { navText = text; host?.toast(t("topo.navLoaded")); });
    if (input.id === "topo-ppp" && input.files?.[0]) void importPpp(input.files[0]);
    if (input.id === "topo-ods" && input.files?.[0]) void importOds(input.files[0]);
    if (input.id === "topo-gis" && input.files?.[0]) void importGis(input.files[0]);
  });
}

async function importPoints(file: File): Promise<void> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const lower = file.name.toLowerCase();
    const parsed = /\.(idx|job|dbx|dc)$/.test(lower) || (bytes[0] === 0x53 && bytes[1] === 0x51)
      ? await parseCollectorFile(file.name, bytes)
      : detectAndParse(file.name, new TextDecoder().decode(bytes));
    lastReport = `${parsed.format}\n${parsed.notes.join("\n")}\n${parsed.points.map((p) => `${p.id} ${p.x} ${p.y} ${p.z}`).join("\n")}`;
    if (parsed.shots.length) state.shots = parsed.shots;
    host?.toast(`${parsed.format}: ${parsed.points.length} pontos, ${parsed.shots.length} visadas`);
    renderTopo();
  } catch (err) {
    host?.toast(err instanceof Error ? err.message : "falha na leitura");
  }
}

async function importRinex(file: File): Promise<void> {
  try {
    const text = await file.text();
    if (/NAV|N: GNSS/i.test(text.slice(0, 80)) || file.name.toLowerCase().includes("nav")) {
      const nav = parseRinexNav(text);
      lastReport = `Navegação ${nav.header.version}: ${nav.records} efemérides, satélites ${nav.satellites.join(", ")}`;
    } else {
      roverObsText = text;
      const obs = parseRinexObs(text);
      const q = rinexQuality(obs);
      lastReport = q.notes.join("\n");
      if (!navText) {
        const base = parseRinexObs(SAMPLE_RINEX);
        const bl = processBaseline(base, obs, { lat: -19.9, lon: -43.9, h: 850 });
        lastReport += `\n${bl.notes.join("\n")}\nRover ${bl.rover.lat.toFixed(8)}, ${bl.rover.lon.toFixed(8)} ± ${bl.sigmaM.toFixed(2)} m`;
      }
    }
    renderTopo();
  } catch (err) {
    host?.toast(err instanceof Error ? err.message : "RINEX inválido");
  }
}

async function importPpp(file: File): Promise<void> {
  try {
    const ppp = await parsePppFile(file);
    lastReport = `PPP ${ppp.lat} ${ppp.lon} ${ppp.h}\nσ ${ppp.sigmaLat} ${ppp.sigmaLon} ${ppp.sigmaH}`;
    host?.toast(t("topo.pppOk"));
    renderTopo();
  } catch (err) {
    host?.toast(err instanceof Error ? err.message : "PPP inválido");
  }
}

async function importOds(file: File): Promise<void> {
  const imported = await importSigefOds(await file.arrayBuffer());
  if (imported.property) state.property = { ...state.property, ...imported.property };
  state.vertices = imported.vertices;
  host?.showParcel(state);
  renderTopo();
}

async function importGis(file: File): Promise<void> {
  const ring = await importCarOrShp(file);
  host?.toast(`${ring.length} vértices lidos`);
}

async function runAction(act: string): Promise<void> {
  try {
    if (act === "addVertex") {
      const n = state.vertices.length + 1;
      state.vertices.push({ code: `${state.property.credenciado || "GVSL"}-M-${n}`, kind: "M", lat: -19.9, lon: -43.9, h: 800, sigmaLat: 0.1, sigmaLon: 0.1, sigmaH: 0.2, method: "PG1", limit: "LA1", neighbourId: state.neighbours[0]?.id ?? "" });
      renderTopo();
    } else if (act === "addNeighbour") {
      state.neighbours.push({ id: `n${state.neighbours.length + 1}`, name: "", document: "", matricula: "", cns: "", ccir: "", sigef: "", description: "" });
      renderTopo();
    } else if (act === "traverse") {
      const legs = state.shots.map((s) => ({
        hzDeg: s.hzDeg,
        distance: horizontalDistance(s.slopeDist, s.vDeg),
        deltaH: trigonometricDeltaH(s.slopeDist, s.vDeg, s.instrumentHeight, s.targetHeight),
        to: s.foresight,
      }));
      const result = computeTraverse({
        kind: "fechada",
        method: "bowditch",
        start: { id: "E1", x: 0, y: 0, z: 0, },
        startAzimuth: 0,
        legs: legs.length ? legs : [
          { hzDeg: 180, distance: 100, to: "B" },
          { hzDeg: 270, distance: 100, to: "C" },
          { hzDeg: 270, distance: 100, to: "D" },
          { hzDeg: 270, distance: 100, to: "A" },
        ],
      });
      const transit = computeTraverse({ kind: "fechada", method: "transit", start: { id: "E1", x: 0, y: 0, z: 0 }, startAzimuth: 0, legs: legs.length ? legs : [{ hzDeg: 180, distance: 100, to: "B" }, { hzDeg: 270, distance: 100, to: "C" }, { hzDeg: 270, distance: 100, to: "D" }, { hzDeg: 270, distance: 100, to: "A" }] });
      const ls = computeTraverse({ kind: "fechada", method: "least-squares", start: { id: "E1", x: 0, y: 0, z: 0 }, startAzimuth: 0, legs: legs.length ? legs : [{ hzDeg: 180, distance: 100, to: "B" }, { hzDeg: 270, distance: 100, to: "C" }, { hzDeg: 270, distance: 100, to: "D" }, { hzDeg: 270, distance: 100, to: "A" }] });
      const irr = radiate({ id: "E1", x: 0, y: 0, z: 0 }, 0, 45, 50, 1.2, "IR1");
      lastReport = [...result.report, "--- projeções ---", ...transit.report, "--- mínimos quadrados ---", ...ls.report, `Irradiação IR1: ${irr.x.toFixed(3)} ${irr.y.toFixed(3)}`].join("\n");
      renderTopo();
    } else if (act === "sampleBook") {
      const parsed = detectAndParse("campo.txt", SAMPLE_FIELD_BOOK);
      state.shots = parsed.shots;
      lastReport = SAMPLE_FIELD_BOOK;
      renderTopo();
    } else if (act === "convert") await runConvert();
    else if (act === "memorial") {
      lastReport = memorialText(state);
      downloadBlob(new Blob([textPdf("Memorial descritivo", lastReport).buffer as ArrayBuffer], { type: "application/pdf" }), "memorial.pdf");
      downloadBlob(await textDocx(lastReport), "memorial.docx");
      downloadBlob(await textOdt(lastReport), "memorial.odt");
      renderTopo();
    } else if (act === "cartas") {
      lastReport = state.neighbours.map((n) => cartaText(state, n.id)).join("\n\n");
      downloadBlob(new Blob([textPdf("Cartas de anuência", lastReport).buffer as ArrayBuffer], { type: "application/pdf" }), "cartas.pdf");
      renderTopo();
    } else if (act === "mono") {
      lastReport = state.vertices.filter((v) => v.kind === "M").map((v) => monografiaText(state, v.code)).join("\n\n");
      downloadBlob(new Blob([textPdf("Monografia de marco", lastReport).buffer as ArrayBuffer], { type: "application/pdf" }), "monografia.pdf");
      renderTopo();
    } else if (act === "relatorio") {
      lastReport = relatorioText(state, validateSigef(state).map((i) => i.message));
      downloadBlob(new Blob([textPdf("Relatório técnico", lastReport).buffer as ArrayBuffer], { type: "application/pdf" }), "relatorio.pdf");
      downloadBlob(await textDocx(lastReport), "relatorio.docx");
      renderTopo();
    } else if (act === "planta") {
      downloadBlob(new Blob([incraPlanPdf(state).buffer as ArrayBuffer], { type: "application/pdf" }), "planta-incra.pdf");
      downloadText(incraPlanDxf(state), "planta-incra.dxf", "application/dxf");
    } else if (act === "ods") {
      const issues = validateSigef(state).filter((i) => i.level === "erro");
      if (issues.length) {
        tab = "validacao";
        renderTopo();
        host?.toast(t("topo.fixBeforeExport"));
        return;
      }
      downloadBlob(await exportSigefOds(state), "sigef.ods");
    } else if (act === "qgis") downloadBlob(await exportQgisPackage(state), "geocad-topo-qgis.zip");
    else if (act === "kml") downloadText(parcelKml(state), "parcela.kml", "application/vnd.google-earth.kml+xml");
    else if (act === "car") downloadBlob(await exportCar(state), "car-area-imovel.zip");
    else if (act === "dxf") downloadText(incraPlanDxf(state), "planta-incra.dxf", "application/dxf");
    else if (act === "dwg") downloadBlob(new Blob([incraPlanDwg(state).buffer as ArrayBuffer], { type: "application/acad" }), "planta-incra.dwg");
    else if (act === "baseline") {
      if (!baseObsText || !roverObsText || !navText) throw new Error(t("topo.baselineNeed"));
      const fix = processStaticBaseline(parseRinexObs(baseObsText), parseRinexObs(roverObsText), navText);
      lastReport = `${fix.status}  razão ${fix.ratio.toFixed(2)}  σ ${fix.sigmaM.toFixed(3)} m\n${fix.rover.lat.toFixed(8)}, ${fix.rover.lon.toFixed(8)}\n${fix.notes.join("\n")}`;
      renderTopo();
    }
    else if (act === "split") {
      const ring = state.vertices.map((v) => {
        const u = geodeticToUtm(v.lat, v.lon);
        return { x: u.x, y: u.y };
      });
      const target = Number((document.getElementById("topo-split") as HTMLInputElement).value);
      const byArea = splitByArea(ring, target);
      const mid = (Math.min(...ring.map((p) => p.x)) + Math.max(...ring.map((p) => p.x))) / 2;
      const parallel = splitByParallel(ring, mid);
      const through = splitThroughPoint(ring, ring[0], 90);
      lastReport = `Divisão por área: ${byArea.left.length} e ${byArea.right.length} vértices, corte E ${byArea.cutX.toFixed(2)}\nParalela: ${parallel.left.length}/${parallel.right.length}\nPor ponto: ${through.a.length}/${through.b.length}`;
      renderTopo();
    } else if (act === "unify") {
      const ring = state.vertices.map((v) => geodeticToUtm(v.lat, v.lon));
      const merged = unify(ring, ring.map((p) => ({ x: p.x + 5, y: p.y })));
      lastReport = `Remembramento: ${merged.length} vértices no contorno unificado.`;
      renderTopo();
    }
  } catch (err) {
    host?.toast(err instanceof Error ? err.message : "falha");
  }
}

export function showTopoPanel(on: boolean): void {
  const el = document.getElementById("topo-panel");
  if (el) el.hidden = !on;
  if (on) renderTopo();
}
