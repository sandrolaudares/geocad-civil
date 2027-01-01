import en from "./en.json";
import pt from "./pt.json";

export type Lang = "pt" | "en";

const catalogs: Record<Lang, Record<string, string>> = { pt, en };
const STORAGE_KEY = "geocad-lang";

let current: Lang = "pt";

function normalize(value: string | null | undefined): Lang | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === "en" || v.startsWith("en-")) return "en";
  if (v === "pt" || v.startsWith("pt-") || v === "pt-br") return "pt";
  return null;
}

function browserLang(): Lang {
  const list = [...(navigator.languages ?? []), navigator.language].filter(Boolean);
  for (const item of list) {
    const lang = normalize(item);
    if (lang === "pt") return "pt";
  }
  return list.length ? "en" : "pt";
}

export function detectLang(): Lang {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = normalize(params.get("lang"));
  if (fromUrl) return fromUrl;
  try {
    const stored = normalize(localStorage.getItem(STORAGE_KEY));
    if (stored) return stored;
  } catch {
    /* private mode */
  }
  return browserLang();
}

export function getLang(): Lang {
  return current;
}

export function locale(): string {
  return current === "en" ? "en-US" : "pt-BR";
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const table = catalogs[current];
  const fallback = catalogs.pt;
  let text = table[key] ?? fallback[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

export function applyDom(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => {
    const key = el.dataset.i18nHtml;
    if (key) el.innerHTML = t(key);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.dataset.i18nTitle;
    if (key) el.setAttribute("title", t(key));
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-placeholder]").forEach((el) => {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.setAttribute("placeholder", t(key));
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => {
    const key = el.dataset.i18nAria;
    if (key) el.setAttribute("aria-label", t(key));
  });
  document.documentElement.lang = current === "en" ? "en" : "pt-BR";
  document.title = t("meta.title");
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute("content", t("meta.description"));
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((btn) => {
    const active = btn.dataset.lang === current;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

export function setLang(lang: Lang, persist = true): void {
  current = lang;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* ignore */
    }
  }
  const url = new URL(window.location.href);
  if (lang === "en") url.searchParams.set("lang", "en");
  else url.searchParams.delete("lang");
  window.history.replaceState(null, "", url);
  applyDom();
}

export function initLang(): Lang {
  current = detectLang();
  if (current === "en" || new URLSearchParams(window.location.search).get("lang")) {
    try {
      localStorage.setItem(STORAGE_KEY, current);
    } catch {
      /* ignore */
    }
  }
  applyDom();
  return current;
}

export function catalogKeys(lang: Lang): string[] {
  return Object.keys(catalogs[lang]).sort();
}
