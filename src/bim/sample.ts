import { displaySensorName } from "./names";
import type { TwinSensor } from "./twin";

export function sampleTwinSensors(origin: { x: number; y: number; z: number }): TwinSensor[] {
  const hours = 48;
  const start = Date.parse("2026-12-07T00:00:00Z");
  const series = (fn: (h: number) => number) =>
    Array.from({ length: hours }, (_, h) => ({
      t: new Date(start + h * 3600_000).toISOString(),
      value: Math.round(fn(h) * 1000) / 1000,
    }));
  return [
    {
      id: "WL-01",
      name: displaySensorName("WL-01", "Nível do canal"),
      kind: "nivel",
      unit: "m",
      elementId: null,
      x: origin.x,
      y: origin.y - 28,
      z: origin.z + 0.4,
      warn: 1.05,
      alert: 1.28,
      rising: true,
      source: "sample",
      series: series((h) => 0.42 + 0.018 * h + 0.22 * Math.max(0, Math.sin((h - 18) / 7)) + (h > 34 ? 0.18 : 0)),
    },
    {
      id: "Q-01",
      name: displaySensorName("Q-01", "Vazão da casa de bombas"),
      kind: "vazao",
      unit: "m³/s",
      elementId: null,
      x: origin.x + 16,
      y: origin.y - 2,
      z: origin.z + 1.2,
      warn: 1.6,
      alert: 2.1,
      rising: true,
      source: "sample",
      series: series((h) => 0.55 + 0.02 * h + 0.15 * Math.sin(h / 5)),
    },
    {
      id: "RN-01",
      name: displaySensorName("RN-01", "Chuva acumulada"),
      kind: "chuva",
      unit: "mm",
      elementId: null,
      x: origin.x - 18,
      y: origin.y + 12,
      z: origin.z + 6.4,
      warn: 28,
      alert: 40,
      rising: true,
      source: "sample",
      series: series((h) => Math.max(0, (h - 10) * 1.15 + 4 * Math.sin(h / 3))),
    },
    {
      id: "ST-01",
      name: displaySensorName("ST-01", "Recalque da laje"),
      kind: "recalque",
      unit: "mm",
      elementId: null,
      x: origin.x,
      y: origin.y,
      z: origin.z + 0.2,
      warn: 8,
      alert: 12,
      rising: true,
      source: "sample",
      series: series((h) => 1.2 + 0.08 * h + (h > 30 ? 0.12 * (h - 30) : 0)),
    },
  ];
}
