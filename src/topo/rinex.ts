/** Leitor de RINEX 2.11 e 3.x (observação e navegação) e resumo de qualidade. */

export interface RinexHeader {
  version: string;
  type: string;
  marker: string;
  receiver: string;
  antenna: string;
  approx: { x: number; y: number; z: number } | null;
  antennaDelta: { h: number; e: number; n: number } | null;
  interval: number | null;
  obsTypes: string[];
  firstObs: string;
  lastObs: string;
}

export interface RinexEpoch {
  time: string;
  satellites: string[];
  values: Record<string, Record<string, number>>;
}

export interface RinexObs {
  header: RinexHeader;
  epochs: RinexEpoch[];
}

export interface RinexNav {
  header: RinexHeader;
  satellites: string[];
  records: number;
}

function headerValue(line: string): string {
  return line.slice(0, 60).trim();
}

function labelOf(line: string): string {
  return line.slice(60).trim();
}

export function parseRinexObs(text: string): RinexObs {
  const lines = text.split(/\r?\n/);
  const header: RinexHeader = {
    version: "",
    type: "",
    marker: "",
    receiver: "",
    antenna: "",
    approx: null,
    antennaDelta: null,
    interval: null,
    obsTypes: [],
    firstObs: "",
    lastObs: "",
  };
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const label = labelOf(line);
    if (label === "RINEX VERSION / TYPE") {
      header.version = line.slice(0, 9).trim();
      header.type = line.slice(20, 21);
    } else if (label === "MARKER NAME") header.marker = headerValue(line);
    else if (label === "REC # / TYPE / VERS") header.receiver = line.slice(20, 40).trim();
    else if (label === "ANT # / TYPE") header.antenna = line.slice(20, 40).trim();
    else if (label === "APPROX POSITION XYZ") {
      header.approx = { x: Number(line.slice(0, 14)), y: Number(line.slice(14, 28)), z: Number(line.slice(28, 42)) };
    } else if (label === "ANTENNA: DELTA H/E/N") {
      header.antennaDelta = { h: Number(line.slice(0, 14)), e: Number(line.slice(14, 28)), n: Number(line.slice(28, 42)) };
    } else if (label === "INTERVAL") header.interval = Number(line.slice(0, 10));
    else if (label === "# / TYPES OF OBSERV" || label === "SYS / # / OBS TYPES") {
      const chunk = line.slice(0, 60);
      const types = chunk.trim().split(/\s+/).filter((t) => /^[CLDPS]\d/.test(t) || /^[A-Z]\d[A-Z0-9]$/.test(t));
      header.obsTypes.push(...types);
      const declared = Number(chunk.trim().split(/\s+/)[0]);
      while (Number.isFinite(declared) && declared > 0 && header.obsTypes.length < declared && i + 1 < lines.length && labelOf(lines[i + 1]) === "# / TYPES OF OBSERV") {
        i++;
        const more = lines[i].slice(0, 60).trim().split(/\s+/).filter((t) => /^[CLDPS]\d/.test(t) || /^[A-Z]\d[A-Z0-9]$/.test(t));
        header.obsTypes.push(...more);
      }
    } else if (label === "TIME OF FIRST OBS") header.firstObs = headerValue(line);
    else if (label === "TIME OF LAST OBS") header.lastObs = headerValue(line);
    else if (label === "END OF HEADER") {
      i++;
      break;
    }
  }
  const epochs: RinexEpoch[] = [];
  const v3 = header.version.startsWith("3");
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (v3 && line.startsWith(">")) {
      const nsat = Number(line.slice(32, 35));
      const time = line.slice(2, 29).trim();
      const epoch: RinexEpoch = { time, satellites: [], values: {} };
      i++;
      for (let s = 0; s < nsat && i < lines.length; s++, i++) {
        const row = lines[i];
        const sat = row.slice(0, 3).trim();
        epoch.satellites.push(sat);
        const values: Record<string, number> = {};
        header.obsTypes.forEach((typ, k) => {
          const raw = row.slice(3 + k * 16, 3 + k * 14 + 16).trim();
          const n = Number(raw);
          if (raw && Number.isFinite(n)) values[typ] = n;
        });
        epoch.values[sat] = values;
      }
      epochs.push(epoch);
      continue;
    }
    if (!v3 && /^ \d{2} /.test(line)) {
      const nsat = Number(line.slice(29, 32));
      const time = line.slice(1, 26).trim();
      const sats: string[] = [];
      const readSats = (chunk: string) => {
        const found = chunk.match(/[GREJCIS]\d{2}/g) ?? chunk.match(/\d{2}/g) ?? [];
        for (const token of found) {
          if (sats.length >= nsat) break;
          sats.push(/^\d+$/.test(token) ? `G${token}` : token);
        }
      };
      const listStart = line.search(/[GREJCIS]\d{2}/);
      readSats(listStart >= 0 ? line.slice(listStart) : line.slice(32));
      i++;
      while (sats.length < nsat && i < lines.length && !/^ \d{2} /.test(lines[i])) {
        readSats(lines[i]);
        i++;
      }
      const epoch: RinexEpoch = { time, satellites: sats, values: {} };
      const perLine = 5;
      for (const sat of sats) {
        const values: Record<string, number> = {};
        let collected = 0;
        let buf = "";
        while (collected < header.obsTypes.length && i < lines.length) {
          buf = lines[i];
          i++;
          for (let k = 0; k < perLine && collected < header.obsTypes.length; k++, collected++) {
            const raw = buf.slice(k * 16, k * 16 + 14).trim();
            const n = Number(raw);
            if (raw && Number.isFinite(n)) values[header.obsTypes[collected]] = n;
          }
        }
        epoch.values[sat] = values;
      }
      epochs.push(epoch);
      continue;
    }
    i++;
  }
  return { header, epochs };
}

export function parseRinexNav(text: string): RinexNav {
  const lines = text.split(/\r?\n/);
  const header: RinexHeader = {
    version: "",
    type: "N",
    marker: "",
    receiver: "",
    antenna: "",
    approx: null,
    antennaDelta: null,
    interval: null,
    obsTypes: [],
    firstObs: "",
    lastObs: "",
  };
  let i = 0;
  for (; i < lines.length; i++) {
    const label = labelOf(lines[i]);
    if (label === "RINEX VERSION / TYPE") header.version = lines[i].slice(0, 9).trim();
    if (label === "END OF HEADER") {
      i++;
      break;
    }
  }
  const satellites = new Set<string>();
  let records = 0;
  const v3 = header.version.startsWith("3");
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (v3) {
      const sat = line.slice(0, 3).trim();
      if (/^[GREJCIS]\d{2}$/.test(sat) || /^[GREJCIS]\d{2}/.test(line)) {
        satellites.add(sat);
        records++;
        i += 8;
        continue;
      }
    } else if (/^\s*\d/.test(line) || /^\d/.test(line.trim())) {
      satellites.add(line.slice(0, 2).trim());
      records++;
      i += 8;
      continue;
    }
    i++;
  }
  return { header, satellites: [...satellites], records };
}

export interface QualitySummary {
  epochs: number;
  satellites: number;
  meanSats: number;
  missingEpochs: number;
  obsTypes: string[];
  dualFrequency: boolean;
  notes: string[];
}

export function rinexQuality(obs: RinexObs): QualitySummary {
  const sats = new Set<string>();
  let total = 0;
  for (const ep of obs.epochs) {
    total += ep.satellites.length;
    ep.satellites.forEach((s) => sats.add(s));
  }
  const types = obs.header.obsTypes;
  const dual = types.some((t) => t.includes("2") || t.includes("L2") || t.startsWith("L2")) && types.some((t) => t.includes("1") || t.startsWith("L1") || t.includes("C1"));
  const notes = [
    `Versão RINEX ${obs.header.version || "não informada"}`,
    `Marco ${obs.header.marker || "não informado"}`,
    `Antena ${obs.header.antenna || "não informada"}`,
    obs.header.approx ? `Posição aproximada XYZ ${obs.header.approx.x.toFixed(3)} ${obs.header.approx.y.toFixed(3)} ${obs.header.approx.z.toFixed(3)}` : "Sem posição aproximada no cabeçalho",
    `${obs.epochs.length} épocas, ${sats.size} satélites distintos`,
  ];
  return {
    epochs: obs.epochs.length,
    satellites: sats.size,
    meanSats: obs.epochs.length ? total / obs.epochs.length : 0,
    missingEpochs: 0,
    obsTypes: types,
    dualFrequency: dual,
    notes,
  };
}
