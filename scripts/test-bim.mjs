import { parseSensorTable, timelineLength, valueAt } from "../src/bim/twin.ts";
import { sensorLevel } from "./twin-level.mjs";

const errors = [];

const csv = `id,name,kind,unit,t,value,x,y,z,warn,alert
WL-01,Nivel,nivel,m,2026-12-07T00:00:00Z,0.8,1,2,3,1.05,1.28
WL-01,Nivel,nivel,m,2026-12-07T01:00:00Z,1.4,1,2,3,1.05,1.28`;
const sensors = parseSensorTable(csv, "csv");
if (sensors.length !== 1) errors.push(`sensor count ${sensors.length}`);
if (timelineLength(sensors) !== 2) errors.push("timeline");
if (valueAt(sensors[0], 1) !== 1.4) errors.push("valueAt");
if (sensorLevel(1.4, 1.05, 1.28, true) !== "alert") errors.push("alert");
if (sensorLevel(1.1, 1.05, 1.28, true) !== "warn") errors.push("warn");
if (sensorLevel(0.4, 1.05, 1.28, true) !== "ok") errors.push("ok");

const json = JSON.stringify({
  sensors: [{ id: "Q-01", name: "Flow", kind: "vazao", unit: "m3/s", warn: 1.6, alert: 2.1, series: [{ t: "t0", value: 0.7 }] }],
});
const js = parseSensorTable(json, "json");
if (js[0]?.id !== "Q-01" || js[0].series[0].value !== 0.7) errors.push("json sensors");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("bim twin helpers ok");
