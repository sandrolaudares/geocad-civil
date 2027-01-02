import { fmt } from "../format";
import { t } from "../i18n";
import {
  areaDisplayName,
  buildingDisplayName,
  loadCampusBundle,
  loadCampusPhotos,
  sampleTerrainZ,
  type CampusArea,
  type CampusBuilding,
  type CampusBundle,
  type CampusPhoto,
  type CampusPhotoBundle,
  type CampusPick,
  type CampusTree,
} from "./campus-data";
import { CampusView } from "./campus-view";

let bundle: CampusBundle | null = null;
let photos: CampusPhotoBundle | null = null;
let view: CampusView | null = null;
let selected: CampusPick | null = null;
let selectedPhoto: CampusPhoto | null = null;
let query = "";
let bound = false;
const TOKEN_KEY = "geocad-mapillary-token";

function hostEl(): HTMLElement | null {
  return document.getElementById("bim3d");
}

export function campusActive(): boolean {
  return bundle != null;
}

export function campusBundle(): CampusBundle | null {
  return bundle;
}

export function bindCampus(): void {
  const host = hostEl();
  if (host && !view) view = new CampusView(host);
  if (view) {
    view.onPick = (pick) => {
      selected = pick;
      renderCampusInspector();
      if (pick?.type === "building") {
        view?.setSelected(pick.feature.id);
        view?.flyToBuilding(pick.feature.id);
      }
      if (pick) document.getElementById("campus-drawer")?.classList.add("open");
    };
    view.onPhoto = (photo) => openPhoto(photo);
  }
  if (bound) return;
  bound = true;
  document.getElementById("btn-campus-drawer-close")?.addEventListener("click", () => {
    document.getElementById("campus-drawer")?.classList.remove("open");
  });
  document.getElementById("btn-campus-photo-close")?.addEventListener("click", () => closePhoto());
  document.getElementById("btn-campus-photo-go")?.addEventListener("click", () => {
    if (selectedPhoto) view?.goToPhoto(selectedPhoto.id);
  });
  const tokenInput = document.getElementById("campus-mapillary-token") as HTMLInputElement | null;
  if (tokenInput) {
    tokenInput.value = localStorage.getItem(TOKEN_KEY) || "";
    tokenInput.addEventListener("change", () => {
      const value = tokenInput.value.trim();
      if (value) localStorage.setItem(TOKEN_KEY, value);
      else localStorage.removeItem(TOKEN_KEY);
      if (selectedPhoto) void openPhoto(selectedPhoto);
    });
  }
  for (const id of ["campus-search", "campus-search-main", "campus-search-drawer"]) {
    document.getElementById(id)?.addEventListener("input", (ev) => {
      query = (ev.target as HTMLInputElement).value.trim().toLowerCase();
      for (const otherId of ["campus-search", "campus-search-main", "campus-search-drawer"]) {
        const other = document.getElementById(otherId) as HTMLInputElement | null;
        if (other && other !== ev.target) other.value = (ev.target as HTMLInputElement).value;
      }
      renderCampusList();
    });
  }
}

export async function loadCampusSample(): Promise<CampusBundle> {
  bindCampus();
  bundle = await loadCampusBundle();
  photos = await loadCampusPhotos().catch(() => null);
  selected = null;
  selectedPhoto = null;
  query = "";
  const search = document.querySelector<HTMLInputElement>("#campus-search");
  if (search) search.value = "";
  view?.show(bundle);
  if (photos) view?.setPhotos(photos.images);
  view?.setHudText({
    orbit: t("campus.orbit"),
    top: t("campus.top"),
    walk: t("campus.walk"),
    cycle: t("campus.cycle"),
    vr: t("campus.vr"),
    attrib: t("campus.attrib"),
    immersive: t("campus.immersive"),
    drawer: t("campus.buildings"),
    photos: t("campus.photos"),
    photoNear: t("campus.photoNear"),
  });
  setImmersive(true);
  renderCampusChrome(true);
  renderCampusList();
  renderCampusInspector();
  renderCampusSources();
  return bundle;
}

export function showCampus(on: boolean): void {
  const panel = document.getElementById("campus-tools");
  if (panel) panel.hidden = !on || !bundle;
  view?.setVisible(on && !!bundle);
  if (on && bundle) {
    view?.resize();
    view?.setHudText({
      orbit: t("campus.orbit"),
      top: t("campus.top"),
      walk: t("campus.walk"),
      cycle: t("campus.cycle"),
      vr: t("campus.vr"),
      attrib: t("campus.attrib"),
      immersive: t("campus.immersive"),
      drawer: t("campus.buildings"),
      photos: t("campus.photos"),
      photoNear: t("campus.photoNear"),
    });
    renderCampusList();
    renderCampusInspector();
    renderCampusSources();
  }
}

export function resizeCampus(): void {
  view?.resize();
}

export function clearCampus(): void {
  bundle = null;
  selected = null;
  view?.setVisible(false);
  closePhoto();
  setImmersive(false);
  renderCampusChrome(false);
}

function setImmersive(on: boolean): void {
  document.getElementById("app")?.classList.toggle("campus-immersive", on);
  const drawer = document.getElementById("campus-drawer");
  if (drawer) drawer.hidden = !on;
  if (on) drawer?.classList.add("open");
  view?.resize();
}

export function relocalizeCampus(): void {
  if (!bundle) return;
  view?.refreshLabels();
  view?.setHudText({
    orbit: t("campus.orbit"),
    top: t("campus.top"),
    walk: t("campus.walk"),
    cycle: t("campus.cycle"),
    vr: t("campus.vr"),
    attrib: t("campus.attrib"),
    immersive: t("campus.immersive"),
    drawer: t("campus.buildings"),
    photos: t("campus.photos"),
    photoNear: t("campus.photoNear"),
  });
  renderCampusList();
  renderCampusInspector();
  renderCampusSources();
}

export function exposeCampus(): void {
  (window as unknown as { geocadCampus?: unknown }).geocadCampus = {
    ready: () => !!bundle,
    counts: () => bundle?.counts ?? null,
    buildings: () => bundle?.buildings.map((b) => ({ id: b.id, label: buildingDisplayName(b), labelKind: b.labelKind })) ?? [],
    selected: () => selected,
    mode: () => view?.getMode() ?? null,
    debug: () => view?.debugState() ?? null,
    setMode: (mode: "orbit" | "top" | "walk" | "cycle") => view?.setMode(mode),
    frameArea: (kind: string) => view?.frameArea(kind),
    photos: () => photos,
    openPhoto: (id: string) => {
      const photo = photos?.images.find((p) => p.id === id);
      if (photo) openPhoto(photo);
    },
    goToPhoto: (id: string) => view?.goToPhoto(id),
    setPhotoLayer: (on: boolean) => view?.setPhotoLayer(on),
    flyTo: (id: string) => {
      const building = bundle?.buildings.find((b) => b.id === id);
      if (!building) return;
      selected = { type: "building", feature: building };
      view?.flyToBuilding(id);
      document.getElementById("campus-drawer")?.classList.add("open");
      renderCampusInspector();
      renderCampusList();
    },
    pickBuilding: (id: string) => {
      const building = bundle?.buildings.find((b) => b.id === id);
      if (!building) return;
      selected = { type: "building", feature: building };
      view?.flyToBuilding(id);
      document.getElementById("campus-drawer")?.classList.add("open");
      renderCampusInspector();
      renderCampusList();
    },
  };
}

function renderCampusChrome(on: boolean): void {
  document.getElementById("campus-tools")?.toggleAttribute("hidden", !on);
  document.getElementById("campus-panel")?.toggleAttribute("hidden", !on);
  document.getElementById("bim-ifc-tools")?.toggleAttribute("hidden", on);
  document.getElementById("bim-twin-head")?.toggleAttribute("hidden", on);
  const hint = document.getElementById("step-hint");
  if (hint) hint.hidden = on;
  document.getElementById("bim-dash")?.toggleAttribute("hidden", on);
  const treeCol = document.querySelector("#bim-split > div:first-child");
  if (treeCol) (treeCol as HTMLElement).hidden = on;
}

function renderCampusList(): void {
  const lists = [document.getElementById("campus-list"), document.getElementById("campus-list-main"), document.getElementById("campus-list-drawer")].filter(Boolean) as HTMLElement[];
  if (!lists.length || !bundle) return;
  const rows = bundle.buildings
    .map((b) => ({ b, name: buildingDisplayName(b) }))
    .filter((row) => !query || row.name.toLowerCase().includes(query) || String(row.b.osmId).includes(query))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const html = rows
    .map((row) => {
      const active = selected?.type === "building" && selected.feature.id === row.b.id ? " active" : "";
      const flag = row.b.labelKind === "unnamed" ? ` <small>${t("campus.unnamedFlag")}</small>` : "";
      return `<button type="button" class="campus-row${active}" data-building="${row.b.id}">${escapeHtml(row.name)}${flag}</button>`;
    })
    .join("");
  for (const list of lists) {
    list.innerHTML = html;
    list.querySelectorAll<HTMLButtonElement>("[data-building]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.building!;
        const building = bundle!.buildings.find((b) => b.id === id);
        if (!building) return;
        selected = { type: "building", feature: building };
        view?.flyToBuilding(id);
        document.getElementById("campus-drawer")?.classList.add("open");
        renderCampusInspector();
        renderCampusList();
      });
    });
  }
}

function renderCampusInspector(): void {
  const hosts = [document.getElementById("bim-inspector"), document.getElementById("bim-inspector-main"), document.getElementById("campus-inspector-drawer")].filter(Boolean) as HTMLElement[];
  if (!hosts.length) return;
  if (!selected) {
    for (const el of hosts) el.innerHTML = `<p class="hint">${t("campus.pick")}</p>`;
    return;
  }
  const html = inspectorHtml(selected);
  for (const el of hosts) el.innerHTML = html;
}

function inspectorHtml(pick: CampusPick): string {
  if (pick.type === "building") return buildingHtml(pick.feature);
  if (pick.type === "area") return areaHtml(pick.feature);
  if (pick.type === "tree") return treeHtml(pick.feature);
  if (pick.type === "photo") return `<p>${escapeHtml(pick.feature.creator)}</p>`;
  const path = pick.feature;
  return `<div class="stats"><strong>${escapeHtml(path.label || path.highway)}</strong><br />${t("campus.path")}<br />${rows(path.tags)}</div>${sourceBlock("osm")}`;
}

function buildingHtml(b: CampusBuilding): string {
  const z = bundle ? sampleTerrainZ(bundle.terrain, b.centroid[0], b.centroid[1]) : null;
  const name = buildingDisplayName(b);
  const predio = predioNumber(b);
  const levels = b.tags["building:levels"] || "—";
  const flag = b.labelKind === "unnamed" ? `<p class="hint">${t("campus.unnamedFlag")}</p>` : "";
  const heightNote = b.heightEstimated ? t("campus.estimated") : t("campus.fromData");
  const source = bundle?.sources.find((s) => s.source.includes("OpenStreetMap"));
  return `<article class="campus-card-body"><h3>${escapeHtml(name)}</h3>${flag}
    <table>
      <tr><td>${t("campus.predio")}</td><td>${escapeHtml(predio)}</td></tr>
      <tr><td>${t("campus.height")}</td><td>${fmt(b.heightM, 2)} m · ${heightNote}</td></tr>
      <tr><td>${t("campus.area")}</td><td>${fmt(b.areaM2, 1)} m²</td></tr>
      <tr><td>${t("campus.levels")}</td><td>${escapeHtml(levels)}</td></tr>
      <tr><td>${t("campus.coords")}</td><td>E ${fmt(b.centroid[0], 2)} · N ${fmt(b.centroid[1], 2)}${z == null ? "" : ` · Z ${fmt(z, 2)}`}</td></tr>
      <tr><td>${t("campus.crs")}</td><td>EPSG:31983</td></tr>
      <tr><td>${t("campus.source")}</td><td>${escapeHtml(source?.source ?? "OpenStreetMap")}</td></tr>
      <tr><td>${t("campus.license")}</td><td>${escapeHtml(source?.license ?? "ODbL 1.0")}</td></tr>
      <tr><td>${t("campus.date")}</td><td>${escapeHtml(source?.date ?? "")}</td></tr>
    </table>${sourceBlock("building")}</article>`;
}

function predioNumber(b: CampusBuilding): string {
  if (b.tags.ref) return b.tags.ref;
  const match = /(?:pr[eé]dio|p\.)\s*([0-9]+)/i.exec(b.label);
  return match ? match[1] : "—";
}

function areaHtml(a: CampusArea): string {
  const z = bundle ? sampleTerrainZ(bundle.terrain, a.centroid[0], a.centroid[1]) : null;
  return `<div class="stats"><strong>${escapeHtml(areaDisplayName(a))}</strong>
    <table>
      <tr><td>${t("campus.kind")}</td><td>${escapeHtml(a.kind)}</td></tr>
      <tr><td>${t("campus.area")}</td><td>${fmt(a.areaM2, 1)} m²</td></tr>
      <tr><td>${t("campus.coords")}</td><td>E ${fmt(a.centroid[0], 2)} · N ${fmt(a.centroid[1], 2)}${z == null ? "" : ` · Z ${fmt(z, 2)}`}</td></tr>
      <tr><td>${t("campus.survey")}</td><td>${t("campus.reconstructed")}</td></tr>
    </table></div>${rows(a.tags)}${sourceBlock("osm")}`;
}

function treeHtml(tree: CampusTree): string {
  return `<div class="stats"><strong>${escapeHtml(tree.label || t("campus.tree"))}</strong>
    <table>
      <tr><td>${t("campus.coords")}</td><td>E ${fmt(tree.x, 2)} · N ${fmt(tree.y, 2)}</td></tr>
      <tr><td>${t("campus.survey")}</td><td>${t("campus.reconstructed")}</td></tr>
    </table></div>${rows(tree.tags)}${sourceBlock("osm")}`;
}

function rows(tags: Record<string, string>): string {
  const entries = Object.entries(tags);
  if (!entries.length) return "";
  return `<table>${entries.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join("")}</table>`;
}

function sourceBlock(kind: string): string {
  if (!bundle) return "";
  const sources = kind === "building" ? bundle.sources : bundle.sources.filter((s) => s.source.includes("OpenStreetMap") || kind === "osm");
  return `<div class="campus-sources">${sources
    .map(
      (s) =>
        `<p><strong>${escapeHtml(s.source)}</strong><br />${escapeHtml(s.license)} · ${escapeHtml(s.date)}<br />${escapeHtml(s.attribution)}<br />${t("campus.survey")}: ${escapeHtml(s.surveyed)}</p>`,
    )
    .join("")}</div>`;
}

function renderCampusSources(): void {
  const el = document.getElementById("campus-sources");
  if (!el || !bundle) return;
  const counts = bundle.counts;
  el.innerHTML = `<p>${t("campus.counts", {
    buildings: counts.buildings ?? 0,
    named: counts.buildingsNamed ?? 0,
    unnamed: counts.buildingsUnnamed ?? 0,
    pitches: counts.pitches ?? 0,
    pools: counts.pools ?? 0,
    trees: counts.trees ?? 0,
  })}</p>${bundle.sources
    .map((s) => `<p><strong>${escapeHtml(s.layer)}</strong><br />${escapeHtml(s.source)} · ${escapeHtml(s.license)} · ${escapeHtml(s.date)}</p>`)
    .join("")}<p class="hint">${escapeHtml(bundle.limitations[0] ?? "")}</p>`;
}

function closePhoto(): void {
  selectedPhoto = null;
  const panel = document.getElementById("campus-photo");
  if (panel) panel.hidden = true;
  document.getElementById("app")?.classList.remove("campus-photo-open");
  const frame = document.getElementById("campus-photo-frame") as HTMLIFrameElement | null;
  if (frame) frame.removeAttribute("src");
  view?.resize();
}

function openPhoto(photo: CampusPhoto): void {
  selectedPhoto = photo;
  document.getElementById("campus-drawer")?.classList.remove("open");
  const panel = document.getElementById("campus-photo");
  if (panel) panel.hidden = false;
  document.getElementById("app")?.classList.add("campus-photo-open");
  const date = photo.captured_at ? new Date(photo.captured_at).toISOString().slice(0, 10) : "—";
  const meta = document.getElementById("campus-photo-meta");
  if (meta) meta.textContent = t("campus.photoMeta", { date, creator: photo.creator || "—" });
  const link = document.getElementById("campus-photo-link") as HTMLAnchorElement | null;
  if (link) link.href = `https://www.mapillary.com/app/?pKey=${encodeURIComponent(photo.id)}`;
  const frame = document.getElementById("campus-photo-frame") as HTMLIFrameElement | null;
  const jsHost = document.getElementById("campus-photo-js");
  const token = localStorage.getItem(TOKEN_KEY) || "";
  if (token && jsHost) {
    if (frame) frame.hidden = true;
    jsHost.hidden = false;
    void mountMapillaryJs(jsHost, photo.id, token).catch(() => {
      jsHost.hidden = true;
      if (frame) {
        frame.hidden = false;
        frame.src = `https://www.mapillary.com/embed?image_key=${encodeURIComponent(photo.id)}&style=photo`;
      }
    });
  } else if (frame) {
    if (jsHost) jsHost.hidden = true;
    frame.hidden = false;
    frame.src = `https://www.mapillary.com/embed?image_key=${encodeURIComponent(photo.id)}&style=photo`;
  }
  view?.resize();
}

async function mountMapillaryJs(host: HTMLElement, imageId: string, token: string): Promise<void> {
  host.replaceChildren();
  const moduleUrl = "https://cdn.jsdelivr.net/npm/mapillary-js@4.1.2/dist/mapillary.module.js";
  const mod = (await import(/* @vite-ignore */ moduleUrl)) as { Viewer: new (opts: Record<string, unknown>) => { remove: () => void } };
  const Viewer = mod.Viewer as new (opts: Record<string, unknown>) => { remove: () => void };
  new Viewer({
    accessToken: token,
    container: host,
    imageId,
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}
