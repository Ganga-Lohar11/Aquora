import fs from "node:fs";
import path from "node:path";
import { getDataDirs } from "../db/database.ts";

function buildMunicipalTimeseriesCsv(): string {
  const wards = [
    { name: "Ward 01 - Central Basin", lat: 19.076, lon: 72.8777, base: 42.5, growth: 0.28, pop: 185000, conn: 41200, supply: 46 },
    { name: "Ward 02 - North Ridge", lat: 19.142, lon: 72.851, base: 31.2, growth: 0.42, pop: 142000, conn: 31500, supply: 32.5 },
    { name: "Ward 03 - East Industrial", lat: 19.095, lon: 72.931, base: 54, growth: 0.35, pop: 118000, conn: 22400, supply: 52 },
    { name: "Ward 04 - Harbor South", lat: 19.021, lon: 72.842, base: 28.6, growth: 0.14, pop: 129000, conn: 29800, supply: 34 },
    { name: "Ward 05 - West Gardens", lat: 19.112, lon: 72.825, base: 36.8, growth: 0.22, pop: 164000, conn: 38900, supply: 40 },
    { name: "Ward 06 - Tech Corridor", lat: 19.168, lon: 72.904, base: 46.5, growth: 0.58, pop: 196000, conn: 44100, supply: 47 },
    { name: "Ward 07 - Old Quarter", lat: 19.048, lon: 72.868, base: 24.4, growth: 0.08, pop: 112000, conn: 25600, supply: 28.5 },
    { name: "Ward 08 - Riverbank Heights", lat: 19.129, lon: 72.948, base: 33.9, growth: 0.31, pop: 151000, conn: 34200, supply: 35 }
  ];
  const header = [
    "date",
    "ward_name",
    "latitude",
    "longitude",
    "water_consumption_mld",
    "water_supply_mld",
    "rainfall_mm",
    "temperature_c",
    "humidity_pct",
    "population",
    "water_connections",
    "reservoir_level_pct"
  ].join(",");
  const lines = [header];
  for (let m = 0; m < 36; m++) {
    const year = 2023 + Math.floor(m / 12);
    const month = (m % 12) + 1;
    const dateStr = `${year}-${String(month).padStart(2, "0")}-01`;
    const seasonalAngle = ((month - 4) / 12) * Math.PI * 2;
    const monsoonRain = month >= 6 && month <= 9 ? 220 + Math.sin(((month - 6) / 3) * Math.PI) * 180 : 12 + (month % 3) * 8;
    const tempBase = 26 + Math.cos(seasonalAngle) * 6.5;
    const humidity = month >= 6 && month <= 9 ? 82 : 58 + Math.sin(seasonalAngle) * 8;
    const reservoir = Math.max(38, Math.min(96, 68 + (monsoonRain - 110) * 0.08 + Math.sin(m * 0.4) * 5));
    for (let wIdx = 0; wIdx < wards.length; wIdx++) {
      const w = wards[wIdx];
      const noise = Math.sin((m + 1) * 1.73 + (wIdx + 1) * 2.41) * 1.15;
      const tempWard = tempBase + ((wIdx % 3) - 1) * 0.8;
      const rainWard = Math.max(0, monsoonRain + Math.cos(m * 1.3 + wIdx) * 14);
      const popNow = Math.round(w.pop * (1 + (m / 36) * 0.04));
      const connNow = Math.round(w.conn * (1 + (m / 36) * 0.05));
      let consumption = w.base + w.growth * m + Math.cos(seasonalAngle) * (w.base * 0.11) + (tempWard - 26) * 0.48 - (rainWard > 150 ? 1.4 : 0) + noise;
      if (wIdx === 2 && m === 27) {
        consumption = Number((consumption * 1.85).toFixed(2));
      }
      const supply = Number((w.supply + Math.sin(m * 0.5 + wIdx) * 1.4 - (reservoir < 55 ? 2.1 : 0)).toFixed(2));
      const consStr = (wIdx === 4 && m === 14) || (wIdx === 6 && m === 22) ? "" : consumption.toFixed(2);
      const rainStr = wIdx === 1 && m === 9 ? "" : rainWard.toFixed(1);
      lines.push(
        [
          dateStr,
          w.name,
          w.lat.toFixed(4),
          w.lon.toFixed(4),
          consStr,
          supply.toFixed(2),
          rainStr,
          tempWard.toFixed(1),
          humidity.toFixed(1),
          popNow,
          connNow,
          reservoir.toFixed(1)
        ].join(",")
      );
    }
  }
  return lines.join("\n");
}

function buildSnapshotNoDatesCsv(): string {
  const header = "locality,water_consumption_mld,water_supply_mld,population,water_connections";
  const rows = [
    "Zone Alpha,38.4,40.0,145000,32400",
    "Zone Beta,51.2,44.5,192000,41800",
    "Zone Gamma,27.9,31.0,98000,21500",
    "Zone Delta,46.7,42.0,174000,36900",
    "Zone Epsilon,33.1,35.5,121000,27600",
    "Zone Zeta,62.5,51.0,218000,47200",
    "Zone Eta,22.8,26.0,84000,18900",
    "Zone Theta,44.0,45.0,159000,35100"
  ];
  return [header, ...rows].join("\n");
}

export function ensureSampleDatasets() {
  const { samplesDir } = getDataDirs();
  const globalDest = path.join(samplesDir, "cleaned_global_water_consumption.csv");
  const attachedGlobal = path.resolve(
    process.cwd(),
    "public",
    "assets",
    "aistudio",
    "cleaned_global_water_consumption_1b792144.csv"
  );
  if (!fs.existsSync(globalDest) && fs.existsSync(attachedGlobal)) {
    fs.copyFileSync(attachedGlobal, globalDest);
  }
  const municipalDest = path.join(samplesDir, "municipal_ward_timeseries.csv");
  if (!fs.existsSync(municipalDest)) {
    fs.writeFileSync(municipalDest, buildMunicipalTimeseriesCsv(), "utf-8");
  }
  const snapshotDest = path.join(samplesDir, "ward_snapshot_no_dates.csv");
  if (!fs.existsSync(snapshotDest)) {
    fs.writeFileSync(snapshotDest, buildSnapshotNoDatesCsv(), "utf-8");
  }
  return {
    globalCsvPath: globalDest,
    municipalCsvPath: municipalDest,
    snapshotCsvPath: snapshotDest
  };
}
