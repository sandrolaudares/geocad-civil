import { locale } from "./i18n";

export function fmt(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString(locale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString(locale());
}

export function azimuthDms(deg: number): string {
  if (!Number.isFinite(deg)) return "—";
  let d = deg % 360;
  if (d < 0) d += 360;
  const dd = Math.floor(d);
  const mFloat = (d - dd) * 60;
  const mm = Math.floor(mFloat);
  const ss = Math.round((mFloat - mm) * 60);
  const sec = ss === 60 ? 0 : ss;
  const min = ss === 60 ? mm + 1 : mm;
  const deg2 = min === 60 ? dd + 1 : dd;
  const min2 = min === 60 ? 0 : min;
  return `${deg2 % 360}°${String(min2).padStart(2, "0")}'${String(sec).padStart(2, "0")}"`;
}

/** Estaca DNIT a cada 20 m: E0+0,00, E1+0,00, E1+12,40. */
export function formatDnitStation(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  const sign = meters < 0 ? "-" : "";
  const abs = Math.abs(meters);
  const n = Math.floor(abs / 20 + 1e-9);
  let rest = abs - n * 20;
  if (rest >= 19.995) {
    return `${sign}E${n + 1}+0${decimal()}00`;
  }
  const whole = Math.floor(rest);
  let cm = Math.round((rest - whole) * 100);
  let whole2 = whole;
  if (cm === 100) {
    whole2 += 1;
    cm = 0;
  }
  return `${sign}E${n}+${whole2}${decimal()}${String(cm).padStart(2, "0")}`;
}

function decimal(): string {
  return locale() === "en-US" ? "." : ",";
}

/** Estaqueamento rodoviário brasileiro: 0+020,00 para 20 m. */
export function formatStation(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  const sign = meters < 0 ? "-" : "";
  const abs = Math.abs(meters);
  const km = Math.floor(abs / 1000);
  const rest = abs - km * 1000;
  const whole = Math.floor(rest);
  const cm = Math.round((rest - whole) * 100);
  const whole2 = cm === 100 ? whole + 1 : whole;
  const cm2 = cm === 100 ? 0 : cm;
  return `${sign}${km}+${String(whole2).padStart(3, "0")}${decimal()}${String(cm2).padStart(2, "0")}`;
}

export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = 10 ** exp;
  const n = raw / base;
  const nice = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10;
  return nice * base;
}

export function hypsometric(t: number): string {
  const x = Math.min(1, Math.max(0, t));
  const stops: [number, number, number, number][] = [
    [0, 46, 110, 92],
    [0.35, 122, 158, 92],
    [0.62, 214, 186, 112],
    [0.82, 176, 122, 72],
    [1, 122, 74, 52],
  ];
  let i = 0;
  while (i < stops.length - 2 && x > stops[i + 1][0]) i++;
  const a = stops[i];
  const b = stops[i + 1];
  const u = (x - a[0]) / (b[0] - a[0] || 1);
  const r = Math.round(a[1] + (b[1] - a[1]) * u);
  const g = Math.round(a[2] + (b[2] - a[2]) * u);
  const bl = Math.round(a[3] + (b[3] - a[3]) * u);
  return `rgb(${r},${g},${bl})`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadText(text: string, filename: string, mime = "text/plain"): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}
