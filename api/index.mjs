// server/db/database.ts
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
var dbInstance = null;
function getBaseDataDir(baseDir) {
  if (baseDir) return path.resolve(baseDir, "data");
  const envDir = process.env.AQUORA_DATA_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  if (process.env.VERCEL === "1" || process.env.VERCEL === "true") {
    return "/tmp/aquora-data";
  }
  return path.resolve(process.cwd(), "data");
}
function getDataDirs(baseDir) {
  const dataDir = getBaseDataDir(baseDir);
  const uploadsDir = path.join(dataDir, "uploads");
  const cleanedDir = path.join(dataDir, "cleaned");
  const samplesDir = path.join(dataDir, "samples");
  for (const d of [dataDir, uploadsDir, cleanedDir, samplesDir]) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  }
  return { dataDir, uploadsDir, cleanedDir, samplesDir };
}
function loadNodeSqliteSync() {
  try {
    const req = createRequire(import.meta.url);
    return req("node:sqlite");
  } catch {
    return null;
  }
}
async function createSqlJsDatabase(resolvedPath) {
  const mod = await import("sql.js/dist/sql-wasm-inline.js");
  const initFn = mod.default ?? mod;
  const SQL = await initFn();
  let rawDb;
  if (resolvedPath !== ":memory:" && fs.existsSync(resolvedPath)) {
    rawDb = new SQL.Database(fs.readFileSync(resolvedPath));
  } else {
    rawDb = new SQL.Database();
  }
  const persist = () => {
    if (resolvedPath === ":memory:") return;
    const data = rawDb.export();
    fs.writeFileSync(resolvedPath, Buffer.from(data));
  };
  const normalizeBind = (params) => params.map((p) => p === void 0 ? null : p);
  return {
    exec(sql) {
      rawDb.exec(sql);
      if (/create|alter|drop|insert|update|delete/i.test(sql)) {
        persist();
      }
    },
    prepare(sql) {
      return {
        get(...params) {
          const stmt = rawDb.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(normalizeBind(params));
            if (!stmt.step()) return void 0;
            return stmt.getAsObject();
          } finally {
            stmt.free();
          }
        },
        all(...params) {
          const stmt = rawDb.prepare(sql);
          const rows = [];
          try {
            if (params.length > 0) stmt.bind(normalizeBind(params));
            while (stmt.step()) {
              rows.push(stmt.getAsObject());
            }
            return rows;
          } finally {
            stmt.free();
          }
        },
        run(...params) {
          const stmt = rawDb.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(normalizeBind(params));
            while (stmt.step()) {
            }
          } finally {
            stmt.free();
          }
          const changes = Number(rawDb.getRowsModified?.() ?? 0);
          const idRes = rawDb.exec("SELECT last_insert_rowid() AS id");
          const lastInsertRowid = Number(idRes?.[0]?.values?.[0]?.[0] ?? 0);
          persist();
          return { lastInsertRowid, changes };
        }
      };
    }
  };
}
function applySchemaAndMigrations(db) {
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      organization TEXT NOT NULL DEFAULT 'Municipal Water Authority',
      role TEXT NOT NULL DEFAULT 'operator',
      password_hash TEXT NOT NULL,
      moderate_threshold_pct REAL NOT NULL DEFAULT 5.0,
      high_threshold_pct REAL NOT NULL DEFAULT 15.0,
      critical_threshold_pct REAL NOT NULL DEFAULT 25.0,
      default_horizon INTEGER NOT NULL DEFAULT 15,
      min_essential_pct REAL NOT NULL DEFAULT 60.0,
      drift_alert_pct REAL NOT NULL DEFAULT 20.0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS datasets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      raw_csv_path TEXT NOT NULL,
      cleaned_csv_path TEXT,
      row_count INTEGER NOT NULL DEFAULT 0,
      cleaned_row_count INTEGER,
      column_count INTEGER NOT NULL DEFAULT 0,
      frequency TEXT NOT NULL DEFAULT 'unknown',
      is_cleaned INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 0,
      date_min TEXT,
      date_max TEXT,
      localities_count INTEGER NOT NULL DEFAULT 0,
      suitability_json TEXT NOT NULL DEFAULT '{}',
      quality_report_json TEXT NOT NULL DEFAULT '{}',
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS dataset_metadata (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL UNIQUE REFERENCES datasets(id) ON DELETE CASCADE,
      summary_stats_json TEXT NOT NULL DEFAULT '{}',
      detected_units TEXT,
      notes TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS column_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      column_name TEXT NOT NULL,
      inferred_role TEXT NOT NULL,
      selected_role TEXT NOT NULL,
      data_type TEXT NOT NULL,
      null_count INTEGER NOT NULL DEFAULT 0,
      unique_count INTEGER NOT NULL DEFAULT 0,
      sample_values_json TEXT NOT NULL DEFAULT '[]',
      UNIQUE(dataset_id, column_name)
    );

    CREATE TABLE IF NOT EXISTS cleaning_operations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      operation_type TEXT NOT NULL,
      parameters_json TEXT NOT NULL DEFAULT '{}',
      rows_before INTEGER NOT NULL,
      rows_after INTEGER NOT NULL,
      cells_modified INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS supply_configurations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      locality TEXT NOT NULL DEFAULT '__GLOBAL__',
      available_supply REAL NOT NULL,
      min_essential_supply REAL NOT NULL DEFAULT 0,
      priority_weight REAL NOT NULL DEFAULT 1.0,
      source TEXT NOT NULL DEFAULT 'user_input',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(dataset_id, user_id, locality)
    );

    CREATE TABLE IF NOT EXISTS forecast_experiments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_locality TEXT NOT NULL DEFAULT '__ALL__',
      horizon INTEGER NOT NULL,
      frequency TEXT NOT NULL,
      best_model_name TEXT NOT NULL,
      features_used_json TEXT NOT NULL DEFAULT '[]',
      exogenous_supported_json TEXT NOT NULL DEFAULT '[]',
      lstm_status_json TEXT NOT NULL DEFAULT '{}',
      validation_notes TEXT NOT NULL DEFAULT '',
      explainability_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS model_evaluation_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id INTEGER NOT NULL REFERENCES forecast_experiments(id) ON DELETE CASCADE,
      model_name TEXT NOT NULL,
      is_multivariate INTEGER NOT NULL DEFAULT 0,
      is_selected INTEGER NOT NULL DEFAULT 0,
      val_mae REAL,
      val_rmse REAL,
      val_wape REAL,
      val_mape REAL,
      val_r2 REAL,
      test_mae REAL,
      test_rmse REAL,
      test_wape REAL,
      test_mape REAL,
      test_r2 REAL,
      hyperparams_json TEXT NOT NULL DEFAULT '{}',
      actual_vs_predicted_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'completed',
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS forecast_outputs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id INTEGER NOT NULL REFERENCES forecast_experiments(id) ON DELETE CASCADE,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      locality TEXT NOT NULL DEFAULT '__ALL__',
      step_index INTEGER NOT NULL,
      period_label TEXT NOT NULL,
      predicted_demand REAL NOT NULL,
      lower_pi REAL NOT NULL,
      upper_pi REAL NOT NULL,
      uncertainty_width REAL NOT NULL,
      is_historical INTEGER NOT NULL DEFAULT 0,
      actual_value REAL
    );

    CREATE TABLE IF NOT EXISTS locality_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id INTEGER NOT NULL REFERENCES forecast_experiments(id) ON DELETE CASCADE,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      locality TEXT NOT NULL,
      observation_count INTEGER NOT NULL,
      forecast_status TEXT NOT NULL,
      limitation_reason TEXT,
      best_model TEXT,
      historical_mean REAL NOT NULL,
      historical_latest REAL NOT NULL,
      forecast_mean REAL,
      forecast_peak REAL,
      growth_pct REAL,
      z_score_anomaly REAL,
      is_unusually_high INTEGER NOT NULL DEFAULT 0,
      available_supply REAL,
      supply_is_observed INTEGER NOT NULL DEFAULT 0,
      estimated_shortage REAL,
      deficit_pct REAL,
      risk_level TEXT NOT NULL DEFAULT 'Unknown',
      priority_rank INTEGER NOT NULL DEFAULT 0,
      latitude REAL,
      longitude REAL,
      explainability_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS shortage_assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id INTEGER NOT NULL REFERENCES forecast_experiments(id) ON DELETE CASCADE,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      locality TEXT NOT NULL,
      forecasted_demand REAL NOT NULL,
      available_supply REAL,
      estimated_shortage REAL,
      deficit_pct REAL,
      risk_classification TEXT NOT NULL,
      assessment_mode TEXT NOT NULL,
      uncertainty_margin REAL NOT NULL DEFAULT 0,
      recommended_intervention TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS allocation_scenarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      experiment_id INTEGER REFERENCES forecast_experiments(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scenario_name TEXT NOT NULL,
      total_available_supply REAL NOT NULL,
      total_projected_demand REAL NOT NULL,
      shortage_before REAL NOT NULL,
      shortage_after REAL NOT NULL,
      improvement_pct REAL NOT NULL,
      solver_status TEXT NOT NULL,
      assumptions_note TEXT NOT NULL,
      explanation TEXT NOT NULL DEFAULT '',
      allocations_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS simulation_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      experiment_id INTEGER REFERENCES forecast_experiments(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scenario_name TEXT NOT NULL,
      simulation_mode TEXT NOT NULL,
      parameters_json TEXT NOT NULL DEFAULT '{}',
      baseline_demand REAL NOT NULL,
      modified_demand REAL NOT NULL,
      available_supply REAL,
      baseline_shortage REAL,
      modified_shortage REAL,
      baseline_risk TEXT NOT NULL,
      modified_risk TEXT NOT NULL,
      series_json TEXT NOT NULL DEFAULT '[]',
      explanation TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS recommendations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      experiment_id INTEGER REFERENCES forecast_experiments(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      locality TEXT NOT NULL DEFAULT 'System-Wide',
      category TEXT NOT NULL,
      finding TEXT NOT NULL,
      supporting_data TEXT NOT NULL,
      why_it_matters TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      urgency TEXT NOT NULL,
      reliability TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS monitoring_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id INTEGER NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      experiment_id INTEGER REFERENCES forecast_experiments(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period_label TEXT NOT NULL,
      locality TEXT NOT NULL DEFAULT '__ALL__',
      predicted_demand REAL,
      actual_consumption REAL NOT NULL,
      actual_supply REAL,
      abs_error REAL,
      pct_error REAL,
      drift_status TEXT NOT NULL DEFAULT 'normal',
      drift_type TEXT NOT NULL DEFAULT 'none',
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS assistant_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      dataset_id INTEGER REFERENCES datasets(id) ON DELETE SET NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'deterministic',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const allocCols = db.prepare(`PRAGMA table_info(allocation_scenarios)`).all();
  if (!allocCols.some((c) => c.name === "explanation")) {
    db.exec(`ALTER TABLE allocation_scenarios ADD COLUMN explanation TEXT NOT NULL DEFAULT '';`);
  }
}
function initDatabase(dbPath) {
  if (dbInstance && !dbPath) {
    return dbInstance;
  }
  const resolvedPath = dbPath ?? path.join(getBaseDataDir(), "aquora.db");
  if (resolvedPath !== ":memory:") {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const mod = loadNodeSqliteSync();
  if (!mod) {
    throw new Error("Synchronous node:sqlite is not available in this runtime; use initDatabaseAsync().");
  }
  const db = new mod.DatabaseSync(resolvedPath);
  applySchemaAndMigrations(db);
  if (!dbPath) {
    dbInstance = db;
  }
  return db;
}
async function initDatabaseAsync(dbPath) {
  if (dbInstance && !dbPath) {
    return dbInstance;
  }
  const resolvedPath = dbPath ?? path.join(getBaseDataDir(), "aquora.db");
  if (resolvedPath !== ":memory:") {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  let db;
  try {
    const mod = await import("node:sqlite");
    db = new mod.DatabaseSync(resolvedPath);
  } catch {
    db = await createSqlJsDatabase(resolvedPath);
  }
  applySchemaAndMigrations(db);
  if (!dbPath) {
    dbInstance = db;
  }
  return db;
}
function getDb() {
  return dbInstance ?? initDatabase();
}

// server/appFactory.ts
import express from "express";
import fs4 from "node:fs";
import path3 from "node:path";
import crypto2 from "node:crypto";
import multer from "multer";

// server/core/auth.ts
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
var EPHEMERAL_RUNTIME_SECRET = crypto.randomBytes(32).toString("hex");
function getJwtSecret() {
  const envSecret = process.env.JWT_SECRET_KEY?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  return EPHEMERAL_RUNTIME_SECRET;
}
function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}
function verifyPassword(password, hash) {
  return bcrypt.compareSync(password, hash);
}
function signToken(payload) {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: "24h" });
}
function verifyToken(token) {
  const decoded = jwt.verify(token, getJwtSecret());
  if (typeof decoded !== "object" || decoded === null || typeof decoded.userId !== "number") {
    throw new Error("Invalid token payload");
  }
  return { userId: decoded.userId, email: String(decoded.email ?? "") };
}
function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    organization: user.organization,
    role: user.role,
    moderate_threshold_pct: user.moderate_threshold_pct,
    high_threshold_pct: user.high_threshold_pct,
    critical_threshold_pct: user.critical_threshold_pct,
    default_horizon: user.default_horizon,
    min_essential_pct: user.min_essential_pct,
    drift_alert_pct: user.drift_alert_pct,
    created_at: user.created_at
  };
}
function requireAuth(dbOverride) {
  return (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const token = authHeader.slice(7).trim();
    try {
      const payload = verifyToken(token);
      const db = dbOverride ?? getDb();
      const user = db.prepare("SELECT * FROM users WHERE id = ?").get(payload.userId);
      if (!user) {
        res.status(401).json({ error: "User account not found" });
        return;
      }
      req.user = user;
      next();
    } catch {
      res.status(401).json({ error: "Invalid or expired session token" });
    }
  };
}

// server/data/seedSamples.ts
import fs2 from "node:fs";
import path2 from "node:path";
function buildMunicipalTimeseriesCsv() {
  const wards = [
    { name: "Ward 01 - Central Basin", lat: 19.076, lon: 72.8777, base: 42.5, growth: 0.28, pop: 185e3, conn: 41200, supply: 46 },
    { name: "Ward 02 - North Ridge", lat: 19.142, lon: 72.851, base: 31.2, growth: 0.42, pop: 142e3, conn: 31500, supply: 32.5 },
    { name: "Ward 03 - East Industrial", lat: 19.095, lon: 72.931, base: 54, growth: 0.35, pop: 118e3, conn: 22400, supply: 52 },
    { name: "Ward 04 - Harbor South", lat: 19.021, lon: 72.842, base: 28.6, growth: 0.14, pop: 129e3, conn: 29800, supply: 34 },
    { name: "Ward 05 - West Gardens", lat: 19.112, lon: 72.825, base: 36.8, growth: 0.22, pop: 164e3, conn: 38900, supply: 40 },
    { name: "Ward 06 - Tech Corridor", lat: 19.168, lon: 72.904, base: 46.5, growth: 0.58, pop: 196e3, conn: 44100, supply: 47 },
    { name: "Ward 07 - Old Quarter", lat: 19.048, lon: 72.868, base: 24.4, growth: 0.08, pop: 112e3, conn: 25600, supply: 28.5 },
    { name: "Ward 08 - Riverbank Heights", lat: 19.129, lon: 72.948, base: 33.9, growth: 0.31, pop: 151e3, conn: 34200, supply: 35 }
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
    const month = m % 12 + 1;
    const dateStr = `${year}-${String(month).padStart(2, "0")}-01`;
    const seasonalAngle = (month - 4) / 12 * Math.PI * 2;
    const monsoonRain = month >= 6 && month <= 9 ? 220 + Math.sin((month - 6) / 3 * Math.PI) * 180 : 12 + month % 3 * 8;
    const tempBase = 26 + Math.cos(seasonalAngle) * 6.5;
    const humidity = month >= 6 && month <= 9 ? 82 : 58 + Math.sin(seasonalAngle) * 8;
    const reservoir = Math.max(38, Math.min(96, 68 + (monsoonRain - 110) * 0.08 + Math.sin(m * 0.4) * 5));
    for (let wIdx = 0; wIdx < wards.length; wIdx++) {
      const w = wards[wIdx];
      const noise = Math.sin((m + 1) * 1.73 + (wIdx + 1) * 2.41) * 1.15;
      const tempWard = tempBase + (wIdx % 3 - 1) * 0.8;
      const rainWard = Math.max(0, monsoonRain + Math.cos(m * 1.3 + wIdx) * 14);
      const popNow = Math.round(w.pop * (1 + m / 36 * 0.04));
      const connNow = Math.round(w.conn * (1 + m / 36 * 0.05));
      let consumption = w.base + w.growth * m + Math.cos(seasonalAngle) * (w.base * 0.11) + (tempWard - 26) * 0.48 - (rainWard > 150 ? 1.4 : 0) + noise;
      if (wIdx === 2 && m === 27) {
        consumption = Number((consumption * 1.85).toFixed(2));
      }
      const supply = Number((w.supply + Math.sin(m * 0.5 + wIdx) * 1.4 - (reservoir < 55 ? 2.1 : 0)).toFixed(2));
      const consStr = wIdx === 4 && m === 14 || wIdx === 6 && m === 22 ? "" : consumption.toFixed(2);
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
function buildSnapshotNoDatesCsv() {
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
function ensureSampleDatasets() {
  const { samplesDir } = getDataDirs();
  const globalDest = path2.join(samplesDir, "cleaned_global_water_consumption.csv");
  const attachedGlobal = path2.resolve(
    process.cwd(),
    "public",
    "assets",
    "aistudio",
    "cleaned_global_water_consumption_1b792144.csv"
  );
  if (!fs2.existsSync(globalDest) && fs2.existsSync(attachedGlobal)) {
    fs2.copyFileSync(attachedGlobal, globalDest);
  }
  const municipalDest = path2.join(samplesDir, "municipal_ward_timeseries.csv");
  if (!fs2.existsSync(municipalDest)) {
    fs2.writeFileSync(municipalDest, buildMunicipalTimeseriesCsv(), "utf-8");
  }
  const snapshotDest = path2.join(samplesDir, "ward_snapshot_no_dates.csv");
  if (!fs2.existsSync(snapshotDest)) {
    fs2.writeFileSync(snapshotDest, buildSnapshotNoDatesCsv(), "utf-8");
  }
  return {
    globalCsvPath: globalDest,
    municipalCsvPath: municipalDest,
    snapshotCsvPath: snapshotDest
  };
}

// server/services/dataPipeline.ts
import Papa from "papaparse";
function parseCsvContent(csvText) {
  const parsed = Papa.parse(csvText.trim(), {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim()
  });
  const headers = (parsed.meta.fields ?? []).filter((h) => h.length > 0);
  const rows = parsed.data.map((row) => {
    const clean = {};
    for (const h of headers) {
      clean[h] = row[h] !== void 0 && row[h] !== null ? String(row[h]).trim() : "";
    }
    return clean;
  });
  return { headers, rows };
}
function serializeCsvContent(headers, rows) {
  return Papa.unparse({
    fields: headers,
    data: rows.map((r) => headers.map((h) => r[h] ?? ""))
  });
}
function parseDateValue(raw) {
  const val = raw.trim();
  if (!val) return null;
  if (/^(19|20)\d{2}$/.test(val)) {
    return new Date(Date.UTC(Number(val), 0, 1));
  }
  if (/^(19|20)\d{2}[-/](0?[1-9]|1[0-2])$/.test(val)) {
    const [y, m] = val.split(/[-/]/).map(Number);
    return new Date(Date.UTC(y, m - 1, 1));
  }
  if (!/[-/:T]/.test(val) && !/[a-zA-Z]{3}/.test(val)) {
    return null;
  }
  const ts = Date.parse(val);
  if (Number.isNaN(ts)) return null;
  return new Date(ts);
}
function toPeriodIso(raw) {
  const trimmed = raw.trim();
  if (/^(19|20)\d{2}$/.test(trimmed)) {
    return `${trimmed}-01-01`;
  }
  const d = parseDateValue(trimmed);
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}
function inferColumnMappings(headers, rows) {
  const usedPrimaryRoles = /* @__PURE__ */ new Set();
  return headers.map((col) => {
    const values = rows.map((r) => (r[col] ?? "").trim());
    const nonEmpty = values.filter((v) => v !== "" && v.toLowerCase() !== "null" && v.toLowerCase() !== "na" && v.toLowerCase() !== "nan");
    const nullCount = values.length - nonEmpty.length;
    const uniqueCount = new Set(nonEmpty).size;
    const sampleValues = nonEmpty.slice(0, 4);
    let numCount = 0;
    let dateCount = 0;
    for (const v of nonEmpty.slice(0, 100)) {
      const n = Number(v);
      if (v !== "" && !Number.isNaN(n) && Number.isFinite(n)) {
        numCount++;
      }
      if (parseDateValue(v) !== null) {
        dateCount++;
      }
    }
    const sampleLen = Math.min(nonEmpty.length, 100) || 1;
    const isDateLike = dateCount / sampleLen >= 0.8;
    const isNumeric = !isDateLike && numCount / sampleLen >= 0.8;
    const isPureYear = /^(year|yr)$/i.test(col) || nonEmpty.length > 0 && nonEmpty.every((v) => /^(19|20)\d{2}$/.test(v));
    const dataType = isDateLike || isPureYear ? "date" : isNumeric ? "number" : "string";
    const lower = col.toLowerCase();
    const norm = lower.replace(/[_-]+/g, " ");
    let inferred = dataType === "number" ? "numeric_other" : "categorical_other";
    if ((isPureYear || isDateLike || /\b(date|timestamp|time|period|month|year)\b/.test(norm)) && !usedPrimaryRoles.has("timestamp") && (dataType === "date" || isPureYear)) {
      inferred = "timestamp";
      usedPrimaryRoles.add("timestamp");
    } else if (/\b(lat|latitude)\b/.test(norm) && dataType === "number") {
      inferred = "latitude";
    } else if (/\b(lon|lng|longitude)\b/.test(norm) && dataType === "number") {
      inferred = "longitude";
    } else if (/\b(supply|available supply|water supply|allocation)\b/.test(norm) && dataType === "number" && !usedPrimaryRoles.has("supply")) {
      inferred = "supply";
      usedPrimaryRoles.add("supply");
    } else if (/(total.*consumption|water.*consumption|consumption|water use|usage|mld)/.test(norm) && !/per\s*capita|%|pct|percent|agricultural|industrial|household/.test(norm) && dataType === "number" && !usedPrimaryRoles.has("consumption")) {
      inferred = "consumption";
      usedPrimaryRoles.add("consumption");
    } else if (/\b(demand|water demand)\b/.test(norm) && dataType === "number" && !usedPrimaryRoles.has("demand")) {
      inferred = "demand";
      usedPrimaryRoles.add("demand");
    } else if (/\b(locality|ward|ward name|zone|district|country|region|city|area|sector|municipality)\b/.test(norm) && dataType === "string" && !usedPrimaryRoles.has("locality")) {
      inferred = "locality";
      usedPrimaryRoles.add("locality");
    } else if (/(rain|precip)/.test(norm) && dataType === "number") {
      inferred = "rainfall";
    } else if (/(temp|temperature)/.test(norm) && dataType === "number") {
      inferred = "temperature";
    } else if (/(humid)/.test(norm) && dataType === "number") {
      inferred = "humidity";
    } else if (/\b(pop|population|residents)\b/.test(norm) && dataType === "number") {
      inferred = "population";
    } else if (/(connection|meters|households connected)/.test(norm) && dataType === "number") {
      inferred = "connections";
    } else if (/(reservoir|storage|dam level)/.test(norm) && dataType === "number") {
      inferred = "reservoir_level";
    } else if (/(scarcity|stress|risk level)/.test(norm) && dataType === "string") {
      inferred = "scarcity_label";
    }
    if (inferred === "numeric_other" && !usedPrimaryRoles.has("consumption") && /water/.test(norm) && !/%|pct/.test(norm)) {
      inferred = "consumption";
      usedPrimaryRoles.add("consumption");
    }
    return {
      column_name: col,
      inferred_role: inferred,
      selected_role: inferred,
      data_type: dataType,
      null_count: nullCount,
      unique_count: uniqueCount,
      sample_values: sampleValues
    };
  });
}
function medianSorted(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
function quantileSorted(sorted, q) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== void 0) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}
function detectFrequency(datesIso) {
  const uniqueDates = Array.from(new Set(datesIso)).sort();
  if (uniqueDates.length < 2) {
    return { frequency: "snapshot", period_unit_label: "snapshot" };
  }
  const diffsDays = [];
  for (let i = 1; i < uniqueDates.length; i++) {
    const t1 = Date.parse(uniqueDates[i - 1]);
    const t2 = Date.parse(uniqueDates[i]);
    const d = (t2 - t1) / (1e3 * 60 * 60 * 24);
    if (d > 0) diffsDays.push(d);
  }
  if (diffsDays.length === 0) {
    return { frequency: "snapshot", period_unit_label: "snapshot" };
  }
  diffsDays.sort((a, b) => a - b);
  const med = medianSorted(diffsDays);
  if (med <= 2) return { frequency: "daily", period_unit_label: "day" };
  if (med <= 10) return { frequency: "weekly", period_unit_label: "week" };
  if (med <= 45) return { frequency: "monthly", period_unit_label: "month" };
  if (med >= 300 && med <= 400) return { frequency: "yearly", period_unit_label: "year" };
  return { frequency: "irregular", period_unit_label: "period" };
}
function analyzeDataset(headers, rows, mappings) {
  const roleMap = /* @__PURE__ */ new Map();
  for (const m of mappings) {
    roleMap.set(m.column_name, m.selected_role);
  }
  const findCol = (role) => mappings.find((m) => m.selected_role === role)?.column_name ?? null;
  const tsCol = findCol("timestamp");
  const consCol = findCol("consumption") ?? findCol("demand");
  const supplyCol = findCol("supply");
  const locCol = findCol("locality");
  const latCol = findCol("latitude");
  const lonCol = findCol("longitude");
  const rainCol = findCol("rainfall");
  const tempCol = findCol("temperature");
  const humCol = findCol("humidity");
  const popCol = findCol("population");
  const connCol = findCol("connections");
  const resCol = findCol("reservoir_level");
  const seenRows = /* @__PURE__ */ new Set();
  let duplicateRows = 0;
  for (const r of rows) {
    const key = headers.map((h) => r[h] ?? "").join("");
    if (seenRows.has(key)) duplicateRows++;
    else seenRows.add(key);
  }
  let entityTsCollisions = 0;
  if (tsCol) {
    const seenKeys = /* @__PURE__ */ new Set();
    for (const r of rows) {
      const ts = toPeriodIso(r[tsCol] ?? "") ?? (r[tsCol] ?? "");
      const loc = locCol ? r[locCol] ?? "" : "__ALL__";
      const k = `${loc}${ts}`;
      if (seenKeys.has(k)) entityTsCollisions++;
      else seenKeys.add(k);
    }
  }
  let totalMissing = 0;
  let totalOutliersIqr = 0;
  let totalNegativeInvalid = 0;
  const qualityCols = [];
  for (const m of mappings) {
    const col = m.column_name;
    let missing = 0;
    const nums = [];
    for (const r of rows) {
      const raw = (r[col] ?? "").trim();
      if (raw === "" || raw.toLowerCase() === "null" || raw.toLowerCase() === "na" || raw.toLowerCase() === "nan") {
        missing++;
      } else if (m.data_type === "number") {
        const n = Number(raw);
        if (Number.isNaN(n) || !Number.isFinite(n)) {
          missing++;
        } else {
          nums.push(n);
        }
      }
    }
    totalMissing += missing;
    const sorted = [...nums].sort((a, b) => a - b);
    const mean = nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    const median = sorted.length > 0 ? medianSorted(sorted) : null;
    const min = sorted.length > 0 ? sorted[0] : null;
    const max = sorted.length > 0 ? sorted[sorted.length - 1] : null;
    let iqrOutliers = 0;
    let zOutliers = 0;
    let negCount = 0;
    if (nums.length >= 4) {
      const q1 = quantileSorted(sorted, 0.25);
      const q3 = quantileSorted(sorted, 0.75);
      const iqr = q3 - q1;
      const lo = q1 - 1.5 * iqr;
      const hi = q3 + 1.5 * iqr;
      const std = Math.sqrt(nums.reduce((acc, v) => acc + (v - (mean ?? 0)) ** 2, 0) / nums.length);
      for (const v of nums) {
        if (iqr > 0 && (v < lo || v > hi)) iqrOutliers++;
        if (std > 1e-9 && Math.abs((v - (mean ?? 0)) / std) > 3) zOutliers++;
      }
    }
    const nonNegRoles = ["consumption", "demand", "supply", "rainfall", "population", "connections", "reservoir_level"];
    if (nonNegRoles.includes(m.selected_role)) {
      negCount = nums.filter((v) => v < 0).length;
    }
    totalOutliersIqr += iqrOutliers;
    totalNegativeInvalid += negCount;
    qualityCols.push({
      column: col,
      role: m.selected_role,
      missing_count: missing,
      missing_pct: rows.length > 0 ? Number((missing / rows.length * 100).toFixed(2)) : 0,
      negative_count: negCount,
      iqr_outlier_count: iqrOutliers,
      zscore_outlier_count: zOutliers,
      min: min !== null ? Number(min.toFixed(4)) : null,
      max: max !== null ? Number(max.toFixed(4)) : null,
      mean: mean !== null ? Number(mean.toFixed(4)) : null,
      median: median !== null ? Number(median.toFixed(4)) : null
    });
  }
  const totalCells = Math.max(1, rows.length * headers.length);
  const missingPctOverall = Number((totalMissing / totalCells * 100).toFixed(2));
  const completeness = Number(Math.max(0, 100 - missingPctOverall).toFixed(2));
  const qualityRecs = [];
  if (totalMissing > 0) qualityRecs.push(`${totalMissing} missing cell(s) detected; chronological forward-fill or median imputation recommended before modeling.`);
  if (duplicateRows > 0) qualityRecs.push(`${duplicateRows} exact duplicate row(s) detected; deduplication recommended.`);
  if (entityTsCollisions > 0) qualityRecs.push(`${entityTsCollisions} duplicate locality-period record(s) found; aggregate or keep latest entry.`);
  if (totalOutliersIqr > 0) qualityRecs.push(`${totalOutliersIqr} statistical IQR outlier(s) detected; inspect or apply IQR capping if caused by sensor spikes.`);
  if (totalNegativeInvalid > 0) qualityRecs.push(`${totalNegativeInvalid} negative value(s) in non-negative water metrics; clamp to zero or nullify.`);
  if (qualityRecs.length === 0) qualityRecs.push("Dataset passed missingness, duplicate, and range checks.");
  const quality = {
    total_rows: rows.length,
    total_columns: headers.length,
    duplicate_rows: duplicateRows,
    entity_timestamp_collisions: entityTsCollisions,
    total_missing_cells: totalMissing,
    missing_pct_overall: missingPctOverall,
    total_outliers_iqr: totalOutliersIqr,
    total_negative_invalid: totalNegativeInvalid,
    completeness_score_pct: completeness,
    columns: qualityCols,
    recommendations: qualityRecs
  };
  const parsedDates = tsCol ? rows.map((r) => toPeriodIso(r[tsCol] ?? "")).filter((d) => d !== null) : [];
  const sortedUniqueDates = Array.from(new Set(parsedDates)).sort();
  const freqInfo = tsCol && sortedUniqueDates.length >= 2 ? detectFrequency(sortedUniqueDates) : { frequency: "snapshot", period_unit_label: "snapshot" };
  const localities = locCol ? Array.from(new Set(rows.map((r) => (r[locCol] ?? "").trim()).filter((v) => v !== ""))) : [];
  let hasValidCoords = false;
  if (latCol && lonCol) {
    const validPairs = rows.filter((r) => {
      const la = Number(r[latCol]);
      const lo = Number(r[lonCol]);
      return !Number.isNaN(la) && !Number.isNaN(lo) && la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && (la !== 0 || lo !== 0);
    });
    hasValidCoords = validPairs.length >= Math.max(1, Math.floor(rows.length * 0.5));
  }
  const exogenousCols = [rainCol, tempCol, humCol, popCol, connCol, resCol].filter((c) => Boolean(c));
  const hasWeather = Boolean(rainCol || tempCol || humCol);
  const hasSupply = Boolean(supplyCol);
  const hasTs = Boolean(tsCol) && sortedUniqueDates.length >= 8 && Boolean(consCol);
  const hasLocalityForecasting = hasTs && Boolean(locCol) && localities.length >= 2;
  const capabilities = {
    time_series_forecasting: {
      enabled: hasTs,
      reason: hasTs ? `Enabled (${sortedUniqueDates.length} ${freqInfo.frequency} periods detected on "${tsCol}").` : !tsCol ? "Disabled: No date or timestamp column detected in this dataset." : !consCol ? "Disabled: No numeric water consumption or demand column mapped." : `Disabled: Only ${sortedUniqueDates.length} unique periods found (minimum 8 required for chronological validation).`
    },
    locality_forecasting: {
      enabled: hasLocalityForecasting,
      reason: hasLocalityForecasting ? `Enabled (${localities.length} distinct localities mapped on "${locCol}").` : !locCol ? "Disabled: No locality, ward, zone, or country identifier column mapped." : !hasTs ? "Disabled: Time-series forecasting requires a valid timestamp column; cross-sectional locality comparison remains active." : "Disabled: Fewer than 2 localities present."
    },
    actual_shortage_assessment: {
      enabled: hasSupply,
      reason: hasSupply ? `Enabled using observed supply column "${supplyCol}".` : "Actual shortage disabled: No water supply volume column in dataset. Only explicitly labeled simulated supply scenarios are permitted."
    },
    weather_multivariate: {
      enabled: hasWeather && hasTs,
      reason: hasWeather && hasTs ? `Enabled with ${[rainCol, tempCol, humCol].filter(Boolean).join(", ")}.` : !hasWeather ? "Disabled: No rainfall, temperature, or humidity columns detected." : "Disabled: Requires time-series forecasting to be active."
    },
    geospatial_map: {
      enabled: hasValidCoords,
      reason: hasValidCoords ? `Enabled using verified coordinates (${latCol}, ${lonCol}).` : "Disabled: Dataset contains no valid latitude/longitude coordinates. Map view is hidden to avoid fabricating locations."
    },
    per_connection_efficiency: {
      enabled: Boolean(connCol || popCol) && Boolean(consCol),
      reason: Boolean(connCol || popCol) ? `Enabled using ${[connCol, popCol].filter(Boolean).join(" & ")}.` : "Disabled: No water connections or population column detected."
    },
    distribution_optimization: {
      enabled: Boolean(locCol) && localities.length >= 2 && Boolean(consCol),
      reason: Boolean(locCol) && localities.length >= 2 && Boolean(consCol) ? `Enabled across ${localities.length} localities (uses simplified demand-priority LP unless supply constraints are provided).` : "Disabled: Requires at least 2 localities and a consumption/demand column."
    }
  };
  const suitNotes = [];
  if (!hasTs) suitNotes.push("Cross-sectional snapshot only: chronological forecasting and drift monitoring are disabled.");
  if (!hasSupply) suitNotes.push("No supply column found: confirmed shortage cannot be computed from raw data; use Simulation Lab or Supply Configuration for hypothetical stress testing.");
  if (!hasValidCoords) suitNotes.push("No geographic coordinates found: locality intelligence renders analytical charts & tables without fabricated maps.");
  if (exogenousCols.length > 0 && hasTs) suitNotes.push(`Multivariate covariates available for tree models: ${exogenousCols.join(", ")}.`);
  const suitability = {
    overall_status: hasTs && hasSupply ? "ready" : hasTs ? "limited" : "analytics_only",
    frequency: freqInfo.frequency,
    period_unit_label: freqInfo.period_unit_label,
    observation_periods: sortedUniqueDates.length,
    localities_count: localities.length,
    date_min: sortedUniqueDates[0] ?? null,
    date_max: sortedUniqueDates[sortedUniqueDates.length - 1] ?? null,
    target_column: consCol,
    supply_column: supplyCol,
    locality_column: locCol,
    timestamp_column: tsCol,
    exogenous_columns: exogenousCols,
    notes: suitNotes
  };
  return {
    quality,
    capabilities,
    suitability,
    summaryStats: {
      localities: localities.slice(0, 100),
      total_rows: rows.length
    }
  };
}
function cleanDataset(headers, originalRows, mappings, options) {
  let rows = originalRows.map((r) => ({ ...r }));
  const operations = [];
  const tsCol = mappings.find((m) => m.selected_role === "timestamp")?.column_name;
  const locCol = mappings.find((m) => m.selected_role === "locality")?.column_name;
  const numericCols = mappings.filter((m) => m.data_type === "number").map((m) => m.column_name);
  const nonNegCols = mappings.filter((m) => ["consumption", "demand", "supply", "rainfall", "population", "connections", "reservoir_level"].includes(m.selected_role)).map((m) => m.column_name);
  if (tsCol) {
    rows.sort((a, b) => {
      const da = toPeriodIso(a[tsCol] ?? "") ?? "";
      const db = toPeriodIso(b[tsCol] ?? "") ?? "";
      if (da !== db) return da.localeCompare(db);
      if (locCol) return (a[locCol] ?? "").localeCompare(b[locCol] ?? "");
      return 0;
    });
  }
  if (options.remove_duplicates) {
    const before = rows.length;
    const seen = /* @__PURE__ */ new Set();
    rows = rows.filter((r) => {
      const k = headers.map((h) => r[h] ?? "").join("");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    operations.push({
      operation_type: "deduplication",
      rows_before: before,
      rows_after: rows.length,
      cells_modified: 0,
      summary: `Removed ${before - rows.length} exact duplicate row(s).`
    });
  }
  if (options.resolve_collisions && tsCol) {
    const before = rows.length;
    const grouped = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const ts = toPeriodIso(r[tsCol] ?? "") ?? (r[tsCol] ?? "");
      const loc = locCol ? r[locCol] ?? "" : "__ALL__";
      const k = `${loc}${ts}`;
      const list = grouped.get(k) ?? [];
      list.push(r);
      grouped.set(k, list);
    }
    const merged = [];
    let cellsMod = 0;
    for (const group of grouped.values()) {
      if (group.length === 1) {
        merged.push(group[0]);
      } else {
        const base = { ...group[group.length - 1] };
        for (const col of numericCols) {
          const vals = group.map((g) => Number(g[col])).filter((v) => !Number.isNaN(v));
          if (vals.length > 0) {
            base[col] = (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4);
            cellsMod++;
          }
        }
        merged.push(base);
      }
    }
    rows = merged;
    operations.push({
      operation_type: "collision_resolution",
      rows_before: before,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary: `Consolidated ${before - rows.length} entity-period collision(s) via mean numeric aggregation.`
    });
  }
  if (options.clamp_negatives && nonNegCols.length > 0) {
    let cellsMod = 0;
    for (const r of rows) {
      for (const col of nonNegCols) {
        const raw = (r[col] ?? "").trim();
        if (raw !== "") {
          const v = Number(raw);
          if (!Number.isNaN(v) && v < 0) {
            r[col] = "0";
            cellsMod++;
          }
        }
      }
    }
    operations.push({
      operation_type: "clamp_negatives",
      rows_before: rows.length,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary: `Clamped ${cellsMod} negative physical measurement(s) to 0.`
    });
  }
  if (options.imputation_method !== "none") {
    const before = rows.length;
    let cellsMod = 0;
    if (options.imputation_method === "drop") {
      rows = rows.filter(
        (r) => numericCols.every((col) => {
          const raw = (r[col] ?? "").trim();
          return raw !== "" && !Number.isNaN(Number(raw));
        })
      );
    } else if (options.imputation_method === "chronological_ffill") {
      const lastSeen = /* @__PURE__ */ new Map();
      const colMedians = /* @__PURE__ */ new Map();
      for (const col of numericCols) {
        const vals = rows.map((r) => Number(r[col])).filter((v) => rHasValue(rValStr(v)) && !Number.isNaN(v));
        vals.sort((a, b) => a - b);
        colMedians.set(col, vals.length > 0 ? medianSorted(vals) : 0);
      }
      for (const r of rows) {
        const loc = locCol ? r[locCol] ?? "" : "__ALL__";
        for (const col of numericCols) {
          const raw = (r[col] ?? "").trim();
          const num = Number(raw);
          const key = `${loc}${col}`;
          if (raw === "" || Number.isNaN(num)) {
            const fill = lastSeen.get(key) ?? colMedians.get(col) ?? 0;
            r[col] = Number(fill.toFixed(4)).toString();
            cellsMod++;
          } else {
            lastSeen.set(key, num);
          }
        }
      }
    } else {
      for (const col of numericCols) {
        const vals = rows.map((r) => (r[col] ?? "").trim()).filter((v) => v !== "" && !Number.isNaN(Number(v))).map(Number).sort((a, b) => a - b);
        if (vals.length === 0) continue;
        const fill = options.imputation_method === "median" ? medianSorted(vals) : vals.reduce((a, b) => a + b, 0) / vals.length;
        for (const r of rows) {
          const raw = (r[col] ?? "").trim();
          if (raw === "" || Number.isNaN(Number(raw))) {
            r[col] = Number(fill.toFixed(4)).toString();
            cellsMod++;
          }
        }
      }
    }
    operations.push({
      operation_type: `imputation_${options.imputation_method}`,
      rows_before: before,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary: options.imputation_method === "drop" ? `Dropped ${before - rows.length} row(s) with missing numeric values.` : `Imputed ${cellsMod} missing numeric cell(s) using ${options.imputation_method}.`
    });
  }
  if (options.outlier_method !== "none") {
    const before = rows.length;
    let cellsMod = 0;
    const targetCols = mappings.filter(
      (m) => m.data_type === "number" && !["latitude", "longitude", "timestamp"].includes(m.selected_role)
    ).map((m) => m.column_name);
    const dropRowIdx = /* @__PURE__ */ new Set();
    for (const col of targetCols) {
      const nums = rows.map((r) => Number(r[col])).filter((v) => !Number.isNaN(v) && Number.isFinite(v));
      if (nums.length < 6) continue;
      const sorted = [...nums].sort((a, b) => a - b);
      const q1 = quantileSorted(sorted, 0.25);
      const q3 = quantileSorted(sorted, 0.75);
      const iqr = q3 - q1;
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const std = Math.sqrt(nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / nums.length);
      let lo = -Infinity;
      let hi = Infinity;
      if (options.outlier_method === "iqr_cap" || options.outlier_method === "remove") {
        if (iqr > 0) {
          lo = q1 - 1.5 * iqr;
          hi = q3 + 1.5 * iqr;
        }
      } else if (options.outlier_method === "zscore_cap" && std > 1e-9) {
        lo = mean - 3 * std;
        hi = mean + 3 * std;
      }
      rows.forEach((r, idx) => {
        const raw = (r[col] ?? "").trim();
        if (raw === "") return;
        const v = Number(raw);
        if (Number.isNaN(v)) return;
        if (v < lo || v > hi) {
          if (options.outlier_method === "remove") {
            dropRowIdx.add(idx);
          } else {
            const clamped = Math.max(lo, Math.min(hi, v));
            r[col] = Number(clamped.toFixed(4)).toString();
            cellsMod++;
          }
        }
      });
    }
    if (options.outlier_method === "remove" && dropRowIdx.size > 0) {
      rows = rows.filter((_, i) => !dropRowIdx.has(i));
    }
    operations.push({
      operation_type: `outliers_${options.outlier_method}`,
      rows_before: before,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary: options.outlier_method === "remove" ? `Removed ${before - rows.length} row(s) containing statistical outliers.` : `Capped ${cellsMod} outlier cell(s) using ${options.outlier_method}.`
    });
  }
  return {
    cleanedRows: rows,
    cleanedCsv: serializeCsvContent(headers, rows),
    operations
  };
}
function rValStr(v) {
  return Number.isFinite(v) ? String(v) : "";
}
function rHasValue(s) {
  return s !== "";
}

// server/services/analyticsService.ts
import fs3 from "node:fs";

// server/ml/metrics.ts
function computeMetrics(actual, predicted) {
  const n = Math.min(actual.length, predicted.length);
  if (n === 0) {
    return { mae: null, rmse: null, wape: null, mape: null, r2: null };
  }
  let sumAbs = 0;
  let sumSq = 0;
  let sumActual = 0;
  let sumAbsActual = 0;
  let zeroCount = 0;
  let sumPct = 0;
  for (let i = 0; i < n; i++) {
    const a = actual[i];
    const p = predicted[i];
    const err = a - p;
    sumAbs += Math.abs(err);
    sumSq += err * err;
    sumActual += a;
    sumAbsActual += Math.abs(a);
    if (Math.abs(a) < 1e-6) {
      zeroCount++;
    } else {
      sumPct += Math.abs(err / a) * 100;
    }
  }
  const mae = Number((sumAbs / n).toFixed(4));
  const rmse = Number(Math.sqrt(sumSq / n).toFixed(4));
  const wape = sumAbsActual > 1e-9 ? Number((sumAbs / sumAbsActual * 100).toFixed(2)) : null;
  const mape = zeroCount === 0 ? Number((sumPct / n).toFixed(2)) : null;
  const meanActual = sumActual / n;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    sst += (actual[i] - meanActual) ** 2;
  }
  const r2 = sst > 1e-9 ? Number((1 - sumSq / sst).toFixed(4)) : null;
  return {
    mae,
    rmse,
    wape,
    mape,
    r2,
    mape_note: zeroCount > 0 ? "MAPE omitted because actual values contain zeros." : void 0
  };
}
function computePredictionInterval(predicted, residuals, stepIndex) {
  const n = residuals.length;
  let sigma = Math.abs(predicted) * 0.08;
  if (n >= 2) {
    const meanR = residuals.reduce((a, b) => a + b, 0) / n;
    const sse = residuals.reduce((acc, r) => acc + (r - meanR) ** 2, 0);
    sigma = Math.sqrt(sse / Math.max(1, n - 1));
  } else if (n === 1) {
    sigma = Math.max(Math.abs(residuals[0]), Math.abs(predicted) * 0.05);
  }
  sigma = Math.max(sigma, Math.abs(predicted) * 0.015, 0.01);
  const df = Math.max(1, n - 1);
  const tCrit = df <= 2 ? 4.303 : df <= 4 ? 2.776 : df <= 7 ? 2.365 : df <= 12 ? 2.179 : df <= 20 ? 2.086 : 1.96;
  const horizonScale = Math.sqrt(1 + 0.08 * Math.max(0, stepIndex - 1));
  const halfWidth = tCrit * sigma * horizonScale;
  const lower = Math.max(0, Number((predicted - halfWidth).toFixed(4)));
  const upper = Number((predicted + halfWidth).toFixed(4));
  return {
    lower,
    upper,
    halfWidth: Number(halfWidth.toFixed(4))
  };
}

// server/ml/treeModels.ts
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = a + 1831565813 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function buildCartTree(X, y, indices, depth, maxDepth, minSamplesLeaf, maxFeatures, regLambda, rng) {
  const n = indices.length;
  let sumY = 0;
  for (const idx of indices) sumY += y[idx];
  const leafValue = sumY / (n + regLambda);
  if (depth >= maxDepth || n < minSamplesLeaf * 2) {
    return { isLeaf: true, value: leafValue, cover: n };
  }
  const numFeatures = X[0]?.length ?? 0;
  if (numFeatures === 0) {
    return { isLeaf: true, value: leafValue, cover: n };
  }
  const allFeat = Array.from({ length: numFeatures }, (_, i) => i);
  if (maxFeatures < numFeatures) {
    for (let i = allFeat.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [allFeat[i], allFeat[j]] = [allFeat[j], allFeat[i]];
    }
  }
  const candFeatures = allFeat.slice(0, Math.min(maxFeatures, numFeatures));
  const parentScore = sumY * sumY / (n + regLambda);
  let bestGain = 1e-9;
  let bestFeat = -1;
  let bestThresh = 0;
  let bestLeft = [];
  let bestRight = [];
  for (const f of candFeatures) {
    const pairs = indices.map((idx) => ({ x: X[idx][f], y: y[idx], idx }));
    pairs.sort((a, b) => a.x - b.x);
    let leftSum = 0;
    let leftCount = 0;
    for (let i = 0; i < pairs.length - 1; i++) {
      leftSum += pairs[i].y;
      leftCount++;
      const rightCount = n - leftCount;
      if (pairs[i].x === pairs[i + 1].x) continue;
      if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) continue;
      const rightSum = sumY - leftSum;
      const gain = leftSum * leftSum / (leftCount + regLambda) + rightSum * rightSum / (rightCount + regLambda) - parentScore;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = f;
        bestThresh = (pairs[i].x + pairs[i + 1].x) / 2;
        bestLeft = pairs.slice(0, leftCount).map((p) => p.idx);
        bestRight = pairs.slice(leftCount).map((p) => p.idx);
      }
    }
  }
  if (bestFeat === -1) {
    return { isLeaf: true, value: leafValue, cover: n };
  }
  return {
    isLeaf: false,
    value: leafValue,
    cover: n,
    featureIndex: bestFeat,
    threshold: bestThresh,
    left: buildCartTree(X, y, bestLeft, depth + 1, maxDepth, minSamplesLeaf, maxFeatures, regLambda, rng),
    right: buildCartTree(X, y, bestRight, depth + 1, maxDepth, minSamplesLeaf, maxFeatures, regLambda, rng)
  };
}
function predictSingleTree(node, x) {
  let cur = node;
  while (!cur.isLeaf && cur.featureIndex !== void 0 && cur.threshold !== void 0) {
    cur = x[cur.featureIndex] <= cur.threshold ? cur.left : cur.right;
  }
  return cur.value;
}
function extendPath(path4, uniqueDepth, zeroFraction, oneFraction, featureIndex) {
  const next = path4.map((p) => ({ ...p }));
  next[uniqueDepth] = {
    featureIndex,
    zeroFraction,
    oneFraction,
    pweight: uniqueDepth === 0 ? 1 : 0
  };
  for (let i = uniqueDepth - 1; i >= 0; i--) {
    next[i + 1].pweight += oneFraction * next[i].pweight * (i + 1) / (uniqueDepth + 1);
    next[i].pweight = zeroFraction * next[i].pweight * (uniqueDepth - i) / (uniqueDepth + 1);
  }
  return next;
}
function unwindPath(path4, uniqueDepth, pathIdx) {
  const next = path4.map((p) => ({ ...p }));
  const oneFraction = next[pathIdx].oneFraction;
  const zeroFraction = next[pathIdx].zeroFraction;
  let nextOnePortion = next[uniqueDepth].pweight;
  for (let i = uniqueDepth - 1; i >= 0; i--) {
    if (oneFraction !== 0) {
      const tmp = next[i].pweight;
      next[i].pweight = nextOnePortion * (uniqueDepth + 1) / ((i + 1) * oneFraction);
      nextOnePortion = tmp - next[i].pweight * zeroFraction * ((uniqueDepth - i) / (uniqueDepth + 1));
    } else {
      next[i].pweight = next[i].pweight * (uniqueDepth + 1) / (zeroFraction * (uniqueDepth - i));
    }
  }
  for (let i = pathIdx; i < uniqueDepth; i++) {
    next[i].featureIndex = next[i + 1].featureIndex;
    next[i].zeroFraction = next[i + 1].zeroFraction;
    next[i].oneFraction = next[i + 1].oneFraction;
  }
  return next;
}
function unwoundPathSum(path4, uniqueDepth, pathIdx) {
  const oneFraction = path4[pathIdx].oneFraction;
  const zeroFraction = path4[pathIdx].zeroFraction;
  let nextOnePortion = path4[uniqueDepth].pweight;
  let total = 0;
  for (let i = uniqueDepth - 1; i >= 0; i--) {
    if (oneFraction !== 0) {
      const tmp = nextOnePortion * (uniqueDepth + 1) / ((i + 1) * oneFraction);
      total += tmp;
      nextOnePortion = path4[i].pweight - tmp * zeroFraction * ((uniqueDepth - i) / (uniqueDepth + 1));
    } else {
      total += path4[i].pweight * (uniqueDepth + 1) / (zeroFraction * (uniqueDepth - i));
    }
  }
  return total;
}
function treeShapRecurse(node, x, phi, path4, uniqueDepth, parentZeroFraction, parentOneFraction, parentFeatureIndex) {
  const updatedPath = extendPath(path4, uniqueDepth, parentZeroFraction, parentOneFraction, parentFeatureIndex);
  if (node.isLeaf || node.featureIndex === void 0 || node.threshold === void 0) {
    for (let i = 1; i <= uniqueDepth; i++) {
      const w = unwoundPathSum(updatedPath, uniqueDepth, i);
      phi[updatedPath[i].featureIndex] += w * (updatedPath[i].oneFraction - updatedPath[i].zeroFraction) * node.value;
    }
    return;
  }
  const feat = node.featureIndex;
  const hotChild = x[feat] <= node.threshold ? node.left : node.right;
  const coldChild = x[feat] <= node.threshold ? node.right : node.left;
  let incomingZero = 1;
  let incomingOne = 1;
  let pathIdx = -1;
  let activePath = updatedPath;
  let activeDepth = uniqueDepth;
  for (let i = 1; i <= activeDepth; i++) {
    if (activePath[i].featureIndex === feat) {
      pathIdx = i;
      break;
    }
  }
  if (pathIdx !== -1) {
    incomingZero = activePath[pathIdx].zeroFraction;
    incomingOne = activePath[pathIdx].oneFraction;
    activePath = unwindPath(activePath, activeDepth, pathIdx);
    activeDepth -= 1;
  }
  const hotFraction = hotChild.cover / Math.max(1, node.cover);
  const coldFraction = coldChild.cover / Math.max(1, node.cover);
  treeShapRecurse(hotChild, x, phi, activePath, activeDepth + 1, hotFraction * incomingZero, incomingOne, feat);
  treeShapRecurse(coldChild, x, phi, activePath, activeDepth + 1, coldFraction * incomingZero, 0, feat);
}
function computeSingleTreeShap(tree, x, numFeatures) {
  const phi = new Array(numFeatures).fill(0);
  treeShapRecurse(tree, x, phi, [], 0, 1, 1, -1);
  return phi;
}
var RandomForestModel = class {
  constructor() {
    this.trees = [];
    this.numFeatures = 0;
    this.baseValue = 0;
  }
  fit(X, y, opts = {}) {
    const nTrees = opts.nTrees ?? 24;
    const maxDepth = opts.maxDepth ?? 5;
    const minSamplesLeaf = opts.minSamplesLeaf ?? 2;
    const rng = mulberry32(opts.seed ?? 42);
    this.numFeatures = X[0]?.length ?? 0;
    this.trees = [];
    this.baseValue = y.length > 0 ? y.reduce((a, b) => a + b, 0) / y.length : 0;
    if (X.length === 0 || this.numFeatures === 0) return;
    const maxFeatures = Math.max(1, Math.round(Math.sqrt(this.numFeatures) + this.numFeatures * 0.35));
    for (let t = 0; t < nTrees; t++) {
      const bootIdx = Array.from({ length: X.length }, () => Math.floor(rng() * X.length));
      const tree = buildCartTree(X, y, bootIdx, 0, maxDepth, minSamplesLeaf, maxFeatures, 0, rng);
      this.trees.push(tree);
    }
  }
  predictRow(x) {
    if (this.trees.length === 0) return this.baseValue;
    let total = 0;
    for (const tree of this.trees) {
      total += predictSingleTree(tree, x);
    }
    return total / this.trees.length;
  }
  predict(X) {
    return X.map((row) => this.predictRow(row));
  }
  explainRowShap(x) {
    const shap = new Array(this.numFeatures).fill(0);
    if (this.trees.length === 0) return { baseValue: this.baseValue, shapValues: shap };
    let expectedMean = 0;
    for (const tree of this.trees) {
      expectedMean += treeExpectedValue(tree);
      const phi = computeSingleTreeShap(tree, x, this.numFeatures);
      for (let i = 0; i < this.numFeatures; i++) {
        shap[i] += phi[i] / this.trees.length;
      }
    }
    return {
      baseValue: expectedMean / this.trees.length,
      shapValues: shap
    };
  }
};
var GradientBoostedModel = class {
  constructor() {
    this.trees = [];
    this.baseScore = 0;
    this.learningRate = 0.12;
    this.numFeatures = 0;
  }
  fit(X, y, opts = {}) {
    const nEstimators = opts.nEstimators ?? 32;
    this.learningRate = opts.learningRate ?? 0.12;
    const maxDepth = opts.maxDepth ?? 3;
    const regLambda = opts.regLambda ?? 1.5;
    const rng = mulberry32(opts.seed ?? 108);
    this.numFeatures = X[0]?.length ?? 0;
    this.trees = [];
    this.baseScore = y.length > 0 ? y.reduce((a, b) => a + b, 0) / y.length : 0;
    if (X.length === 0 || this.numFeatures === 0) return;
    const preds = new Array(X.length).fill(this.baseScore);
    const allIdx = Array.from({ length: X.length }, (_, i) => i);
    for (let m = 0; m < nEstimators; m++) {
      const residuals = y.map((yi, i) => yi - preds[i]);
      const tree = buildCartTree(
        X,
        residuals,
        allIdx,
        0,
        maxDepth,
        2,
        this.numFeatures,
        regLambda,
        rng
      );
      this.trees.push(tree);
      for (let i = 0; i < X.length; i++) {
        preds[i] += this.learningRate * predictSingleTree(tree, X[i]);
      }
    }
  }
  predictRow(x) {
    let pred = this.baseScore;
    for (const tree of this.trees) {
      pred += this.learningRate * predictSingleTree(tree, x);
    }
    return pred;
  }
  predict(X) {
    return X.map((row) => this.predictRow(row));
  }
  explainRowShap(x) {
    const shap = new Array(this.numFeatures).fill(0);
    let expectedSum = this.baseScore;
    for (const tree of this.trees) {
      expectedSum += this.learningRate * treeExpectedValue(tree);
      const phi = computeSingleTreeShap(tree, x, this.numFeatures);
      for (let i = 0; i < this.numFeatures; i++) {
        shap[i] += this.learningRate * phi[i];
      }
    }
    return { baseValue: expectedSum, shapValues: shap };
  }
};
function treeExpectedValue(node) {
  if (node.isLeaf) return node.value;
  const totalCover = Math.max(1, node.cover);
  const leftVal = node.left ? node.left.cover / totalCover * treeExpectedValue(node.left) : 0;
  const rightVal = node.right ? node.right.cover / totalCover * treeExpectedValue(node.right) : 0;
  return leftVal + rightVal;
}

// server/ml/forecastingEngine.ts
function solveLinearSystem(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivotRow][col])) pivotRow = r;
    }
    [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-10) continue;
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => Number.isFinite(row[n]) ? row[n] : 0);
}
function fitRidgeOLS(X, y, ridgeLambda = 1e-3) {
  if (X.length === 0 || X[0].length === 0) return [];
  const p = X[0].length;
  const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty = new Array(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < p; j++) {
      Xty[j] += X[i][j] * y[i];
      for (let k = 0; k < p; k++) {
        XtX[j][k] += X[i][j] * X[i][k];
      }
    }
  }
  for (let j = 0; j < p; j++) {
    XtX[j][j] += ridgeLambda;
  }
  return solveLinearSystem(XtX, Xty);
}
function inferSeasonalPeriod(frequency) {
  if (frequency === "monthly") return 12;
  if (frequency === "weekly") return 4;
  if (frequency === "daily") return 7;
  return 1;
}
function advancePeriodLabel(lastIso, frequency, step) {
  const base = /* @__PURE__ */ new Date(lastIso + "T00:00:00Z");
  if (Number.isNaN(base.getTime())) return `T+${step}`;
  if (frequency === "yearly") {
    const d2 = new Date(Date.UTC(base.getUTCFullYear() + step, base.getUTCMonth(), base.getUTCDate()));
    return String(d2.getUTCFullYear());
  }
  if (frequency === "monthly") {
    const d2 = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + step, 1));
    return d2.toISOString().slice(0, 7);
  }
  if (frequency === "weekly") {
    const d2 = new Date(base.getTime() + step * 7 * 864e5);
    return d2.toISOString().slice(0, 10);
  }
  const d = new Date(base.getTime() + step * 864e5);
  return d.toISOString().slice(0, 10);
}
function fitSeasonalNaive(train, m) {
  return {
    predictSequence(history, steps) {
      const out = [];
      const buf = [...history];
      for (let h = 0; h < steps; h++) {
        const idx = buf.length - m;
        const val = idx >= 0 ? buf[idx] : buf[buf.length - 1] ?? 0;
        out.push(Math.max(0, val));
        buf.push(val);
      }
      return out;
    },
    predictOneStepWalk(history, testLen, fullSeries) {
      const preds = [];
      const start = history.length;
      for (let i = 0; i < testLen; i++) {
        const curIdx = start + i;
        const lagIdx = curIdx - m;
        const val = lagIdx >= 0 ? fullSeries[lagIdx] : fullSeries[curIdx - 1];
        preds.push(Math.max(0, val));
      }
      return preds;
    }
  };
}
function fitMovingAverageDrift(train) {
  const candidates = [2, 3, 4, 5, 6].filter((w) => w < train.length - 1);
  let bestW = candidates[0] ?? 1;
  let bestDriftWeight = 0;
  let bestSse = Infinity;
  if (train.length >= 4) {
    for (const w of candidates) {
      for (const dw of [0, 0.35]) {
        let sse = 0;
        for (let t = w; t < train.length; t++) {
          const slice = train.slice(t - w, t);
          const ma = slice.reduce((a, b) => a + b, 0) / w;
          const slope = (train[t - 1] - train[t - w]) / Math.max(1, w - 1);
          const pred = ma + dw * slope;
          sse += (train[t] - pred) ** 2;
        }
        if (sse < bestSse) {
          bestSse = sse;
          bestW = w;
          bestDriftWeight = dw;
        }
      }
    }
  }
  return {
    window: bestW,
    driftWeight: bestDriftWeight,
    predictOneStepWalk(startIdx, count, fullSeries) {
      const preds = [];
      for (let i = 0; i < count; i++) {
        const t = startIdx + i;
        const slice = fullSeries.slice(Math.max(0, t - bestW), t);
        const ma = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        const slope = slice.length >= 2 ? (slice[slice.length - 1] - slice[0]) / (slice.length - 1) : 0;
        preds.push(Math.max(0, ma + bestDriftWeight * slope));
      }
      return preds;
    },
    forecast(history, steps) {
      const buf = [...history];
      const preds = [];
      for (let h = 0; h < steps; h++) {
        const slice = buf.slice(Math.max(0, buf.length - bestW));
        const ma = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        const slope = slice.length >= 2 ? (slice[slice.length - 1] - slice[0]) / (slice.length - 1) : 0;
        const val = Math.max(0, ma + bestDriftWeight * slope);
        preds.push(val);
        buf.push(val);
      }
      return preds;
    }
  };
}
function fitArima(train) {
  let best = {
    p: 1,
    d: 0,
    q: 0,
    intercept: train.reduce((a, b) => a + b, 0) / Math.max(1, train.length),
    arCoeffs: [0],
    maCoeff: 0,
    aic: Infinity
  };
  for (const d of [0, 1]) {
    const diffSeries = d === 0 ? [...train] : train.slice(1).map((v, i) => v - train[i]);
    if (diffSeries.length < 5) continue;
    for (const p of [1, 2, 3]) {
      if (diffSeries.length <= p + 2) continue;
      const X = [];
      const y = [];
      for (let t = p; t < diffSeries.length; t++) {
        const row = [1];
        for (let k = 1; k <= p; k++) row.push(diffSeries[t - k]);
        X.push(row);
        y.push(diffSeries[t]);
      }
      const beta = fitRidgeOLS(X, y, 0.05);
      const resids = y.map((yi, i) => yi - X[i].reduce((s, xij, j) => s + xij * beta[j], 0));
      for (const q of [0, 1]) {
        let maC = 0;
        let sse = 0;
        if (q === 0) {
          sse = resids.reduce((a, r) => a + r * r, 0);
        } else if (resids.length >= 4) {
          const Xma = X.slice(1).map((r, idx) => [...r, resids[idx]]);
          const yma = y.slice(1);
          const betaMa = fitRidgeOLS(Xma, yma, 0.1);
          maC = Math.max(-0.85, Math.min(0.85, betaMa[betaMa.length - 1] ?? 0));
          for (let i = 0; i < yma.length; i++) {
            const pVal = Xma[i].reduce((s, xij, j) => s + xij * betaMa[j], 0);
            sse += (yma[i] - pVal) ** 2;
          }
        } else {
          continue;
        }
        const nEff = Math.max(1, y.length - q);
        const aic = nEff * Math.log(Math.max(1e-8, sse / nEff)) + 2 * (p + q + 1);
        if (aic < best.aic) {
          best = {
            p,
            d,
            q,
            intercept: beta[0] ?? 0,
            arCoeffs: beta.slice(1),
            maCoeff: maC,
            aic
          };
        }
      }
    }
  }
  return best;
}
function arimaForecastOneStep(history, fit) {
  const diff = fit.d === 0 ? history : history.slice(1).map((v, i) => v - history[i]);
  let dPred = fit.intercept;
  let arContrib = 0;
  for (let k = 1; k <= fit.p; k++) {
    const val = diff[diff.length - k] ?? 0;
    arContrib += (fit.arCoeffs[k - 1] ?? 0) * val;
  }
  dPred += arContrib;
  let maContrib = 0;
  if (fit.q === 1 && diff.length > fit.p + 1) {
    const prevIdx = diff.length - 1;
    let prevHat = fit.intercept;
    for (let k = 1; k <= fit.p; k++) {
      prevHat += (fit.arCoeffs[k - 1] ?? 0) * (diff[prevIdx - k] ?? 0);
    }
    const lastErr = diff[prevIdx] - prevHat;
    maContrib = fit.maCoeff * lastErr;
    dPred += maContrib;
  }
  const baseLevel = fit.d === 1 ? history[history.length - 1] ?? 0 : 0;
  const rawPred = Math.max(0, baseLevel + dPred);
  return {
    pred: rawPred,
    components: {
      baseline_level: baseLevel + fit.intercept,
      ar_momentum: arContrib,
      ma_correction: maContrib
    }
  };
}
function fitSarima(train, m) {
  if (m < 2 || train.length < m + 4) return null;
  const sdiff = [];
  for (let t = m; t < train.length; t++) {
    sdiff.push(train[t] - train[t - m]);
  }
  const lagOffset = Math.max(1, Math.min(m, sdiff.length - 2));
  if (sdiff.length <= lagOffset + 1) return null;
  const X = [];
  const y = [];
  for (let t = lagOffset; t < sdiff.length; t++) {
    X.push([1, sdiff[t - 1], sdiff[t - lagOffset]]);
    y.push(sdiff[t]);
  }
  const beta = fitRidgeOLS(X, y, 0.1);
  return {
    m,
    intercept: beta[0] ?? 0,
    ar1: Math.max(-0.95, Math.min(0.95, beta[1] ?? 0)),
    sar1: Math.max(-0.95, Math.min(0.95, beta[2] ?? 0))
  };
}
function sarimaForecastOneStep(history, fit) {
  const n = history.length;
  const seasonalBase = n >= fit.m ? history[n - fit.m] : history[n - 1] ?? 0;
  const sdiffLast = n > fit.m ? history[n - 1] - history[n - 1 - fit.m] : 0;
  const sdiffSeason = n >= 2 * fit.m ? history[n - fit.m] - history[n - 2 * fit.m] : 0;
  const dPred = fit.intercept + fit.ar1 * sdiffLast + fit.sar1 * sdiffSeason;
  return {
    pred: Math.max(0, seasonalBase + dPred),
    components: {
      seasonal_anchor: seasonalBase,
      non_seasonal_ar: fit.ar1 * sdiffLast,
      seasonal_ar: fit.sar1 * sdiffSeason
    }
  };
}
function buildFeatureVector(historyValues, periodIso, tIndex, m, exogValues, exogCols, exogMeans) {
  const n = historyValues.length;
  const lag1 = historyValues[n - 1] ?? 0;
  const lag2 = historyValues[n - 2] ?? lag1;
  const lag3 = historyValues[n - 3] ?? lag2;
  const lagM = m > 1 ? historyValues[n - m] ?? lag1 : lag1;
  const win3 = [lag1, lag2, lag3];
  const rollMean3 = win3.reduce((a, b) => a + b, 0) / 3;
  const rollStd3 = Math.sqrt(win3.reduce((acc, v) => acc + (v - rollMean3) ** 2, 0) / 3);
  const d = /* @__PURE__ */ new Date(periodIso + "T00:00:00Z");
  const monthIdx = Number.isNaN(d.getTime()) ? tIndex % 12 : d.getUTCMonth();
  const angle = monthIdx / 12 * Math.PI * 2;
  const row = [
    lag1,
    lag2,
    lag3,
    ...m > 1 ? [lagM] : [],
    rollMean3,
    rollStd3,
    Math.sin(angle),
    Math.cos(angle),
    tIndex
  ];
  for (const col of exogCols) {
    const val = exogValues[col];
    row.push(Number.isFinite(val) ? val : exogMeans[col] ?? 0);
  }
  return row;
}
function buildTabularDataset(series, trainEndIdx, m, exogCols) {
  const exogMeans = {};
  for (const col of exogCols) {
    const vals = series.slice(0, trainEndIdx).map((s) => s.exogenous[col]).filter((v) => Number.isFinite(v));
    exogMeans[col] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  }
  const featureNames = [
    "lag_1",
    "lag_2",
    "lag_3",
    ...m > 1 ? [`lag_${m}`] : [],
    "roll_mean_3",
    "roll_std_3",
    "season_sin",
    "season_cos",
    "trend_index",
    ...exogCols
  ];
  const startOffset = Math.min(Math.max(3, m > 1 ? Math.min(m, 4) : 3), Math.max(1, series.length - 4));
  const X = [];
  const y = [];
  const values = series.map((s) => s.value);
  for (let t = startOffset; t < series.length; t++) {
    X.push(
      buildFeatureVector(
        values.slice(0, t),
        series[t].period,
        t,
        m,
        series[t].exogenous,
        exogCols,
        exogMeans
      )
    );
    y.push(series[t].value);
  }
  return { featureNames, X, y, exogMeans };
}
function runForecastingPipeline(rawSeries, options) {
  const series = [...rawSeries].sort((a, b) => a.period.localeCompare(b.period));
  const n = series.length;
  const m = inferSeasonalPeriod(options.frequency);
  if (n < 8) {
    throw new Error(`Insufficient chronological observations (${n}); at least 8 periods are required.`);
  }
  const testLen = Math.max(2, Math.floor(n * 0.2));
  const valLen = Math.max(2, Math.floor(n * 0.2));
  const trainLen = n - valLen - testLen;
  if (trainLen < 4) {
    throw new Error(`Series too short (${n}) for chronological train/val/test split.`);
  }
  const values = series.map((s) => s.value);
  const trainVals = values.slice(0, trainLen);
  const valActuals = values.slice(trainLen, trainLen + valLen);
  const testActuals = values.slice(trainLen + valLen);
  const activeExogCols = options.exogenousColumns.filter((col) => {
    const trainExog = series.slice(0, trainLen).map((s) => s.exogenous[col]).filter((v) => Number.isFinite(v));
    if (trainExog.length < 3) return false;
    const min = Math.min(...trainExog);
    const max = Math.max(...trainExog);
    return max - min > 1e-6;
  });
  const modelRows = [];
  const valWalkResiduals = /* @__PURE__ */ new Map();
  const refitPredictors = /* @__PURE__ */ new Map();
  const buildAvP = (valPreds, testPreds) => [
    ...valPreds.map((p, i) => ({
      period: series[trainLen + i].period,
      split: "validation",
      actual: Number(valActuals[i].toFixed(4)),
      predicted: Number(p.toFixed(4))
    })),
    ...testPreds.map((p, i) => ({
      period: series[trainLen + valLen + i].period,
      split: "test",
      actual: Number(testActuals[i].toFixed(4)),
      predicted: Number(p.toFixed(4))
    }))
  ];
  {
    const effM = m > 1 && trainLen >= m ? m : 1;
    const sn = fitSeasonalNaive(trainVals, effM);
    const valPreds = sn.predictOneStepWalk(trainVals, valLen, values);
    const testPreds = sn.predictOneStepWalk(values.slice(0, trainLen + valLen), testLen, values);
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    valWalkResiduals.set("Seasonal Naive", resids);
    modelRows.push({
      model_name: "Seasonal Naive",
      is_multivariate: false,
      is_selected: false,
      status: "completed",
      notes: `Baseline repeating value from t - ${effM} period(s).`,
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: { seasonal_lag: effM },
      actual_vs_predicted: buildAvP(valPreds, testPreds)
    });
    refitPredictors.set("Seasonal Naive", {
      hyperparams: { seasonal_lag: effM },
      forecast: (steps) => {
        const raw = sn.predictSequence(values, steps);
        return raw.map((pred, idx) => {
          const pi = computePredictionInterval(pred, resids, idx + 1);
          return {
            step_index: idx + 1,
            period_label: advancePeriodLabel(series[n - 1].period, options.frequency, idx + 1),
            predicted_demand: Number(pred.toFixed(4)),
            lower_pi: pi.lower,
            upper_pi: pi.upper,
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4))
          };
        });
      },
      explain: () => {
        const anchor = values[values.length - effM] ?? values[values.length - 1];
        return {
          method: "Statistical Component Decomposition",
          model_name: "Seasonal Naive",
          base_value: anchor,
          predicted_first_step: anchor,
          global_importance: [{ feature: `lag_${effM}`, importance_abs: anchor, local_contribution: anchor, feature_value: anchor }],
          local_contributions: [{ feature: `lag_${effM}`, importance_abs: anchor, local_contribution: anchor, feature_value: anchor }],
          summary_text: `Seasonal Naive carries forward the historical observation from ${effM} period(s) ago (${anchor.toFixed(2)}).`,
          causality_disclaimer: "Lag persistence reflects historical temporal continuity, not a causal driver."
        };
      }
    });
  }
  {
    const ma = fitMovingAverageDrift(trainVals);
    const valPreds = ma.predictOneStepWalk(trainLen, valLen, values);
    const testPreds = ma.predictOneStepWalk(trainLen + valLen, testLen, values);
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    valWalkResiduals.set("Moving Average Baseline", resids);
    modelRows.push({
      model_name: "Moving Average Baseline",
      is_multivariate: false,
      is_selected: false,
      status: "completed",
      notes: `Tuned ${ma.window}-period moving average (drift weight=${ma.driftWeight}).`,
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: { window: ma.window, drift_weight: ma.driftWeight },
      actual_vs_predicted: buildAvP(valPreds, testPreds)
    });
    refitPredictors.set("Moving Average Baseline", {
      hyperparams: { window: ma.window, drift_weight: ma.driftWeight },
      forecast: (steps) => {
        const raw = ma.forecast(values, steps);
        return raw.map((pred, idx) => {
          const pi = computePredictionInterval(pred, resids, idx + 1);
          return {
            step_index: idx + 1,
            period_label: advancePeriodLabel(series[n - 1].period, options.frequency, idx + 1),
            predicted_demand: Number(pred.toFixed(4)),
            lower_pi: pi.lower,
            upper_pi: pi.upper,
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4))
          };
        });
      },
      explain: () => {
        const slice = values.slice(-ma.window);
        const avg = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        const slope = slice.length >= 2 ? (slice[slice.length - 1] - slice[0]) / (slice.length - 1) * ma.driftWeight : 0;
        const contribs = [
          { feature: `rolling_mean_${ma.window}`, importance_abs: Math.abs(avg), local_contribution: Number(avg.toFixed(3)), feature_value: Number(avg.toFixed(3)) },
          { feature: "linear_drift", importance_abs: Math.abs(slope), local_contribution: Number(slope.toFixed(3)), feature_value: Number(slope.toFixed(3)) }
        ];
        return {
          method: "Statistical Component Decomposition",
          model_name: "Moving Average Baseline",
          base_value: Number(avg.toFixed(3)),
          predicted_first_step: Number(Math.max(0, avg + slope).toFixed(3)),
          global_importance: contribs,
          local_contributions: contribs,
          summary_text: `Combines the trailing ${ma.window}-period average (${avg.toFixed(2)}) with a local linear trend adjustment (${slope.toFixed(2)}).`,
          causality_disclaimer: "Moving-average smoothing reflects recent consumption trajectory rather than causal exogenous drivers."
        };
      }
    });
  }
  {
    const arimaFit = fitArima(trainVals);
    const valPreds = valActuals.map((_, i) => arimaForecastOneStep(values.slice(0, trainLen + i), arimaFit).pred);
    const testPreds = testActuals.map((_, i) => arimaForecastOneStep(values.slice(0, trainLen + valLen + i), arimaFit).pred);
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    valWalkResiduals.set("ARIMA", resids);
    const refitArima = fitArima(values);
    const orderLabel = `ARIMA(${arimaFit.p},${arimaFit.d},${arimaFit.q})`;
    modelRows.push({
      model_name: "ARIMA",
      is_multivariate: false,
      is_selected: false,
      status: "completed",
      notes: `AIC-selected ${orderLabel} autoregressive integrated moving-average model.`,
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: { p: arimaFit.p, d: arimaFit.d, q: arimaFit.q },
      actual_vs_predicted: buildAvP(valPreds, testPreds)
    });
    refitPredictors.set("ARIMA", {
      hyperparams: { p: refitArima.p, d: refitArima.d, q: refitArima.q },
      forecast: (steps) => {
        const buf = [...values];
        const out = [];
        for (let h = 1; h <= steps; h++) {
          const { pred } = arimaForecastOneStep(buf, refitArima);
          buf.push(pred);
          const pi = computePredictionInterval(pred, resids, h);
          out.push({
            step_index: h,
            period_label: advancePeriodLabel(series[n - 1].period, options.frequency, h),
            predicted_demand: Number(pred.toFixed(4)),
            lower_pi: pi.lower,
            upper_pi: pi.upper,
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4))
          });
        }
        return out;
      },
      explain: () => {
        const step1 = arimaForecastOneStep(values, refitArima);
        const contribs = Object.entries(step1.components).map(([k, v]) => ({
          feature: k,
          importance_abs: Number(Math.abs(v).toFixed(3)),
          local_contribution: Number(v.toFixed(3)),
          feature_value: Number(v.toFixed(3))
        }));
        return {
          method: "Statistical Component Decomposition",
          model_name: `ARIMA(${refitArima.p},${refitArima.d},${refitArima.q})`,
          base_value: Number((step1.components.baseline_level ?? 0).toFixed(3)),
          predicted_first_step: Number(step1.pred.toFixed(3)),
          global_importance: contribs,
          local_contributions: contribs,
          summary_text: `Decomposes the next-period forecast (${step1.pred.toFixed(2)}) into baseline level, autoregressive lag momentum, and MA residual correction.`,
          causality_disclaimer: "Autoregressive coefficients measure serial statistical dependence, not causal triggers."
        };
      }
    });
  }
  {
    const sarimaFit = fitSarima(trainVals, m);
    if (sarimaFit) {
      const valPreds = valActuals.map((_, i) => sarimaForecastOneStep(values.slice(0, trainLen + i), sarimaFit).pred);
      const testPreds = testActuals.map((_, i) => sarimaForecastOneStep(values.slice(0, trainLen + valLen + i), sarimaFit).pred);
      const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
      const refitSarima = fitSarima(values, m) ?? sarimaFit;
      modelRows.push({
        model_name: "SARIMA",
        is_multivariate: false,
        is_selected: false,
        status: "completed",
        notes: `Seasonal ARIMA with seasonal period m=${m}.`,
        val_metrics: computeMetrics(valActuals, valPreds),
        test_metrics: computeMetrics(testActuals, testPreds),
        hyperparams: { m, ar1: sarimaFit.ar1, sar1: sarimaFit.sar1 },
        actual_vs_predicted: buildAvP(valPreds, testPreds)
      });
      refitPredictors.set("SARIMA", {
        hyperparams: { m, ar1: refitSarima.ar1, sar1: refitSarima.sar1 },
        forecast: (steps) => {
          const buf = [...values];
          const out = [];
          for (let h = 1; h <= steps; h++) {
            const { pred } = sarimaForecastOneStep(buf, refitSarima);
            buf.push(pred);
            const pi = computePredictionInterval(pred, resids, h);
            out.push({
              step_index: h,
              period_label: advancePeriodLabel(series[n - 1].period, options.frequency, h),
              predicted_demand: Number(pred.toFixed(4)),
              lower_pi: pi.lower,
              upper_pi: pi.upper,
              uncertainty_width: Number((pi.upper - pi.lower).toFixed(4))
            });
          }
          return out;
        },
        explain: () => {
          const step1 = sarimaForecastOneStep(values, refitSarima);
          const contribs = Object.entries(step1.components).map(([k, v]) => ({
            feature: k,
            importance_abs: Number(Math.abs(v).toFixed(3)),
            local_contribution: Number(v.toFixed(3)),
            feature_value: Number(v.toFixed(3))
          }));
          return {
            method: "Statistical Component Decomposition",
            model_name: `SARIMA (m=${m})`,
            base_value: Number((step1.components.seasonal_anchor ?? 0).toFixed(3)),
            predicted_first_step: Number(step1.pred.toFixed(3)),
            global_importance: contribs,
            local_contributions: contribs,
            summary_text: `Anchors forecast on same-season period (${(step1.components.seasonal_anchor ?? 0).toFixed(2)}) plus seasonal and non-seasonal AR adjustments.`,
            causality_disclaimer: "Seasonal cycles reflect recurring calendar periodicity rather than direct causal mechanisms."
          };
        }
      });
    } else {
      modelRows.push({
        model_name: "SARIMA",
        is_multivariate: false,
        is_selected: false,
        status: "skipped",
        notes: m < 2 ? `Skipped: dataset frequency "${options.frequency}" has no sub-annual seasonal cycle (m=1).` : `Skipped: training split (${trainLen} obs) is shorter than required m+4 (${m + 4}) seasonal cycle.`,
        val_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        test_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        hyperparams: { m },
        actual_vs_predicted: []
      });
    }
  }
  const runTreeModel = (label, kind, exogColsForRun) => {
    const isMulti = exogColsForRun.length > 0;
    const spec = buildTabularDataset(series, trainLen, m, exogColsForRun);
    const startOffset = series.length - spec.X.length;
    const trainRowCount = Math.max(2, trainLen - startOffset);
    const valRowCount = valLen;
    const XTrain = spec.X.slice(0, trainRowCount);
    const yTrain = spec.y.slice(0, trainRowCount);
    const XVal = spec.X.slice(trainRowCount, trainRowCount + valRowCount);
    const XTest = spec.X.slice(trainRowCount + valRowCount);
    if (XTrain.length < 3 || XVal.length < 1 || XTest.length < 1) {
      modelRows.push({
        model_name: label,
        is_multivariate: isMulti,
        is_selected: false,
        status: "skipped",
        notes: "Skipped: insufficient lagged rows after feature windowing.",
        val_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        test_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        hyperparams: {},
        actual_vs_predicted: []
      });
      return;
    }
    const fitInstance = (X, y) => {
      if (kind === "rf") {
        const rf = new RandomForestModel();
        rf.fit(X, y, { nTrees: 24, maxDepth: 5, minSamplesLeaf: 2, seed: 42 });
        return rf;
      }
      const xgb = new GradientBoostedModel();
      xgb.fit(X, y, { nEstimators: 32, learningRate: 0.12, maxDepth: 3, regLambda: 1.5, seed: 108 });
      return xgb;
    };
    const evalModel = fitInstance(XTrain, yTrain);
    const valPreds = evalModel.predict(XVal).map((v) => Math.max(0, v));
    const testPreds = evalModel.predict(XTest).map((v) => Math.max(0, v));
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    const fullSpec = buildTabularDataset(series, series.length, m, exogColsForRun);
    const fullModel = fitInstance(fullSpec.X, fullSpec.y);
    const lastExog = {};
    for (const col of exogColsForRun) {
      const override = options.exogenousOverrides?.[col];
      const latestObs = series[n - 1].exogenous[col];
      lastExog[col] = Number.isFinite(override) ? override : Number.isFinite(latestObs) ? latestObs : fullSpec.exogMeans[col] ?? 0;
    }
    modelRows.push({
      model_name: label,
      is_multivariate: isMulti,
      is_selected: false,
      status: "completed",
      notes: isMulti ? `Uses lagged demand, seasonality & ${exogColsForRun.join(", ")}.` : "Univariate lag, rolling mean/std, and calendar seasonality features.",
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: kind === "rf" ? { n_trees: 24, max_depth: 5 } : { n_estimators: 32, lr: 0.12, reg_lambda: 1.5 },
      actual_vs_predicted: buildAvP(valPreds, testPreds)
    });
    refitPredictors.set(label, {
      hyperparams: kind === "rf" ? { n_trees: 24, max_depth: 5 } : { n_estimators: 32, lr: 0.12, reg_lambda: 1.5 },
      forecast: (steps) => {
        const buf = [...values];
        const out = [];
        for (let h = 1; h <= steps; h++) {
          const nextPeriod = advancePeriodLabel(series[n - 1].period, options.frequency, h);
          const featVec = buildFeatureVector(
            buf,
            nextPeriod.length === 4 ? `${nextPeriod}-01-01` : nextPeriod.length === 7 ? `${nextPeriod}-01` : nextPeriod,
            n + h - 1,
            m,
            lastExog,
            exogColsForRun,
            fullSpec.exogMeans
          );
          const pred = Math.max(0, fullModel.predictRow(featVec));
          buf.push(pred);
          const pi = computePredictionInterval(pred, resids, h);
          out.push({
            step_index: h,
            period_label: nextPeriod,
            predicted_demand: Number(pred.toFixed(4)),
            lower_pi: pi.lower,
            upper_pi: pi.upper,
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4))
          });
        }
        return out;
      },
      explain: () => {
        const nextPeriod = advancePeriodLabel(series[n - 1].period, options.frequency, 1);
        const firstVec = buildFeatureVector(
          values,
          nextPeriod.length === 4 ? `${nextPeriod}-01-01` : nextPeriod.length === 7 ? `${nextPeriod}-01` : nextPeriod,
          n,
          m,
          lastExog,
          exogColsForRun,
          fullSpec.exogMeans
        );
        const localShap = fullModel.explainRowShap(firstVec);
        const firstPred = Math.max(0, fullModel.predictRow(firstVec));
        const sampleRows = fullSpec.X.slice(-Math.min(20, fullSpec.X.length));
        const globalAbs = new Array(fullSpec.featureNames.length).fill(0);
        for (const r of sampleRows) {
          const exp = fullModel.explainRowShap(r);
          for (let j = 0; j < globalAbs.length; j++) {
            globalAbs[j] += Math.abs(exp.shapValues[j]) / sampleRows.length;
          }
        }
        const globalImportance = fullSpec.featureNames.map((f, j) => ({
          feature: f,
          importance_abs: Number(globalAbs[j].toFixed(4)),
          local_contribution: Number(localShap.shapValues[j].toFixed(4)),
          feature_value: Number(firstVec[j].toFixed(3))
        })).sort((a, b) => b.importance_abs - a.importance_abs);
        const localContribs = [...globalImportance].sort(
          (a, b) => Math.abs(b.local_contribution) - Math.abs(a.local_contribution)
        );
        const topDriver = localContribs[0];
        return {
          method: "TreeSHAP (Exact)",
          model_name: label,
          base_value: Number(localShap.baseValue.toFixed(4)),
          predicted_first_step: Number(firstPred.toFixed(4)),
          global_importance: globalImportance,
          local_contributions: localContribs,
          summary_text: topDriver ? `Exact TreeSHAP attributes the largest first-step shift (${topDriver.local_contribution >= 0 ? "+" : ""}${topDriver.local_contribution.toFixed(2)}) relative to baseline (${localShap.baseValue.toFixed(2)}) to "${topDriver.feature}".` : "TreeSHAP attribution computed.",
          causality_disclaimer: "SHAP attributions quantify how features shift the model prediction, which reflects statistical association rather than proven causal effect."
        };
      }
    });
  };
  runTreeModel("Random Forest (Univariate)", "rf", []);
  if (activeExogCols.length > 0) {
    runTreeModel("Random Forest (Multivariate)", "rf", activeExogCols);
  }
  runTreeModel("XGBoost (Univariate)", "xgb", []);
  if (activeExogCols.length > 0) {
    runTreeModel("XGBoost (Multivariate)", "xgb", activeExogCols);
  }
  const lstmStatus = n >= 120 ? { executed: false, reason: `Dataset has ${n} observations; in Node.js server runtime deep LSTM backpropagation is bypassed in favor of regularized tree & SARIMA/ARIMA models to maintain deterministic latency.` } : { executed: false, reason: `Skipped: ${n} periods available; deep LSTM requires >= 120 sequential observations to avoid severe parameter overfitting.` };
  const completed = modelRows.filter((r) => r.status === "completed" && r.val_metrics.rmse !== null);
  completed.sort((a, b) => {
    const rDiff = (a.val_metrics.rmse ?? Infinity) - (b.val_metrics.rmse ?? Infinity);
    if (Math.abs(rDiff) > 1e-6) return rDiff;
    return (a.val_metrics.mae ?? Infinity) - (b.val_metrics.mae ?? Infinity);
  });
  const bestModelName = completed[0]?.model_name ?? "Seasonal Naive";
  for (const row of modelRows) {
    row.is_selected = row.model_name === bestModelName;
  }
  const bestPredictor = refitPredictors.get(bestModelName);
  const futureForecasts = bestPredictor.forecast(options.horizon);
  const explainability = bestPredictor.explain();
  const bestResids = valWalkResiduals.get(bestModelName) ?? [];
  const residualStd = bestResids.length > 1 ? Math.sqrt(bestResids.reduce((a, r) => a + r * r, 0) / (bestResids.length - 1)) : 0;
  const featuresUsed = bestModelName.includes("Multivariate") ? ["historical_consumption", "lags", "rolling_stats", "calendar_seasonality", ...activeExogCols] : ["historical_consumption", "lags", "calendar_seasonality"];
  return {
    best_model_name: bestModelName,
    frequency: options.frequency,
    seasonal_period: m,
    features_used: featuresUsed,
    exogenous_supported: activeExogCols,
    lstm_status: lstmStatus,
    validation_notes: `Chronological split without shuffling: Train=${trainLen} periods, Validation=${valLen} periods, Holdout Test=${testLen} periods. Imputation statistics fit strictly on Train fold. Selected ${bestModelName} by lowest Validation RMSE.`,
    historical_series: series.map((s) => ({ period: s.period, actual: Number(s.value.toFixed(4)) })),
    future_forecasts: futureForecasts,
    models: modelRows,
    explainability,
    residual_std: Number(residualStd.toFixed(4))
  };
}

// server/services/analyticsService.ts
function loadDatasetCsv(dataset) {
  const filePath = dataset.is_cleaned && dataset.cleaned_csv_path && fs3.existsSync(dataset.cleaned_csv_path) ? dataset.cleaned_csv_path : dataset.raw_csv_path;
  const content = fs3.readFileSync(filePath, "utf-8");
  return parseCsvContent(content);
}
function classifyShortageRisk(deficitPct, user) {
  if (deficitPct === null || !Number.isFinite(deficitPct)) return "Unknown";
  if (deficitPct >= user.critical_threshold_pct) return "Critical";
  if (deficitPct >= user.high_threshold_pct) return "High";
  if (deficitPct >= user.moderate_threshold_pct) return "Moderate";
  return "Normal";
}
function extractTimeSeriesFromRows(rows, mappings, targetLocality) {
  const getCol = (role) => mappings.find((m) => m.selected_role === role)?.column_name ?? null;
  const tsCol = getCol("timestamp");
  const consCol = getCol("consumption") ?? getCol("demand");
  const supplyCol = getCol("supply");
  const locCol = getCol("locality");
  const latCol = getCol("latitude");
  const lonCol = getCol("longitude");
  const exogRoles = [
    "rainfall",
    "temperature",
    "humidity",
    "population",
    "connections",
    "reservoir_level"
  ];
  const exogMap = exogRoles.map((r) => ({ role: r, col: getCol(r) })).filter((x) => Boolean(x.col));
  const filtered = targetLocality && targetLocality !== "__ALL__" && locCol ? rows.filter((r) => (r[locCol] ?? "").trim() === targetLocality) : rows;
  let lat = null;
  let lon = null;
  if (latCol && lonCol) {
    const lats = filtered.map((r) => Number(r[latCol])).filter((v) => Number.isFinite(v) && v >= -90 && v <= 90);
    const lons = filtered.map((r) => Number(r[lonCol])).filter((v) => Number.isFinite(v) && v >= -180 && v <= 180);
    if (lats.length > 0 && lons.length > 0) {
      lat = Number((lats.reduce((a, b) => a + b, 0) / lats.length).toFixed(4));
      lon = Number((lons.reduce((a, b) => a + b, 0) / lons.length).toFixed(4));
    }
  }
  if (!tsCol || !consCol) {
    return { series: [], supplySeries: [], coordinates: { lat, lon }, exogenousCols: exogMap.map((x) => x.col) };
  }
  const grouped = /* @__PURE__ */ new Map();
  for (const r of filtered) {
    const period = toPeriodIso(r[tsCol] ?? "");
    if (!period) continue;
    const cons = Number(r[consCol]);
    if (!Number.isFinite(cons)) continue;
    let entry = grouped.get(period);
    if (!entry) {
      entry = { consVals: [], supplyVals: [], exogBuckets: {} };
      grouped.set(period, entry);
    }
    entry.consVals.push(cons);
    if (supplyCol) {
      const sup = Number(r[supplyCol]);
      if (Number.isFinite(sup)) entry.supplyVals.push(sup);
    }
    for (const ex of exogMap) {
      const v = Number(r[ex.col]);
      if (Number.isFinite(v)) {
        if (!entry.exogBuckets[ex.col]) entry.exogBuckets[ex.col] = [];
        entry.exogBuckets[ex.col].push(v);
      }
    }
  }
  const periods = Array.from(grouped.keys()).sort();
  const series = [];
  const supplySeries = [];
  for (const p of periods) {
    const g = grouped.get(p);
    const totalCons = g.consVals.reduce((a, b) => a + b, 0);
    const exogObj = {};
    for (const ex of exogMap) {
      const arr = g.exogBuckets[ex.col];
      if (arr && arr.length > 0) {
        const shouldSum = (targetLocality === "__ALL__" || !targetLocality) && ["population", "connections"].includes(ex.role);
        exogObj[ex.col] = shouldSum ? arr.reduce((a, b) => a + b, 0) : arr.reduce((a, b) => a + b, 0) / arr.length;
      }
    }
    series.push({ period: p, value: Number(totalCons.toFixed(4)), exogenous: exogObj });
    if (g.supplyVals.length > 0) {
      supplySeries.push({ period: p, supply: Number(g.supplyVals.reduce((a, b) => a + b, 0).toFixed(4)) });
    }
  }
  return {
    series,
    supplySeries,
    coordinates: { lat, lon },
    exogenousCols: exogMap.map((x) => x.col)
  };
}
function computeHistoricalAnalytics(dataset, mappings, filters = {}) {
  const { rows } = loadDatasetCsv(dataset);
  const suitability = JSON.parse(dataset.suitability_json || "{}");
  const capabilities = JSON.parse(dataset.capabilities_json || "{}");
  const getCol = (role) => mappings.find((m) => m.selected_role === role)?.column_name ?? null;
  const consCol = getCol("consumption") ?? getCol("demand");
  const supplyCol = getCol("supply");
  const locCol = getCol("locality");
  const tsCol = getCol("timestamp");
  const connCol = getCol("connections");
  const popCol = getCol("population");
  const allLocalities = locCol ? Array.from(new Set(rows.map((r) => (r[locCol] ?? "").trim()).filter(Boolean))).sort() : [];
  let filteredRows = rows;
  if (filters.locality && filters.locality !== "__ALL__" && locCol) {
    filteredRows = filteredRows.filter((r) => (r[locCol] ?? "").trim() === filters.locality);
  }
  if (tsCol && (filters.dateFrom || filters.dateTo)) {
    filteredRows = filteredRows.filter((r) => {
      const iso = toPeriodIso(r[tsCol] ?? "");
      if (!iso) return false;
      if (filters.dateFrom && iso < filters.dateFrom) return false;
      if (filters.dateTo && iso > filters.dateTo) return false;
      return true;
    });
  }
  const consNums = consCol ? filteredRows.map((r) => Number(r[consCol])).filter((v) => Number.isFinite(v)) : [];
  const sortedCons = [...consNums].sort((a, b) => a - b);
  const mean = consNums.length > 0 ? consNums.reduce((a, b) => a + b, 0) / consNums.length : 0;
  const median = sortedCons.length > 0 ? sortedCons.length % 2 === 0 ? (sortedCons[sortedCons.length / 2 - 1] + sortedCons[sortedCons.length / 2]) / 2 : sortedCons[Math.floor(sortedCons.length / 2)] : 0;
  const peak = sortedCons.length > 0 ? sortedCons[sortedCons.length - 1] : 0;
  const min = sortedCons.length > 0 ? sortedCons[0] : 0;
  const std = consNums.length > 1 ? Math.sqrt(consNums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / consNums.length) : 0;
  const cvPct = mean > 1e-6 ? std / mean * 100 : 0;
  let trendSeries = [];
  let trendGrowthPct = null;
  let monthlyProfile = [];
  if (tsCol && consCol && suitability.frequency !== "snapshot") {
    const extracted = extractTimeSeriesFromRows(filteredRows, mappings, filters.locality);
    const supplyMap = new Map(extracted.supplySeries.map((s) => [s.period, s.supply]));
    trendSeries = extracted.series.map((pt) => ({
      period: pt.period,
      consumption: Number(pt.value.toFixed(2)),
      supply: supplyMap.has(pt.period) ? Number(supplyMap.get(pt.period).toFixed(2)) : null
    }));
    if (trendSeries.length >= 4) {
      const half = Math.floor(trendSeries.length / 2);
      const firstAvg = trendSeries.slice(0, half).reduce((a, b) => a + b.consumption, 0) / half;
      const secondAvg = trendSeries.slice(half).reduce((a, b) => a + b.consumption, 0) / (trendSeries.length - half);
      if (firstAvg > 1e-6) {
        trendGrowthPct = Number(((secondAvg - firstAvg) / firstAvg * 100).toFixed(2));
      }
    }
    if (["daily", "weekly", "monthly"].includes(suitability.frequency)) {
      const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const buckets = Array.from({ length: 12 }, () => []);
      for (const pt of trendSeries) {
        const m = Number(pt.period.slice(5, 7));
        if (m >= 1 && m <= 12) buckets[m - 1].push(pt.consumption);
      }
      monthlyProfile = buckets.map((vals, i) => ({
        month: monthNames[i],
        avg_consumption: vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : 0
      })).filter((x) => x.avg_consumption > 0);
    }
  }
  const localityBreakdown = [];
  if (locCol && consCol) {
    const byLoc = /* @__PURE__ */ new Map();
    for (const r of filteredRows) {
      const loc = (r[locCol] ?? "").trim();
      if (!loc) continue;
      const arr = byLoc.get(loc) ?? [];
      arr.push(r);
      byLoc.set(loc, arr);
    }
    for (const [loc, lrows] of byLoc.entries()) {
      const vals = lrows.map((r) => Number(r[consCol])).filter(Number.isFinite);
      if (vals.length === 0) continue;
      const totalC = vals.reduce((a, b) => a + b, 0);
      const avgC = totalC / vals.length;
      const supVals = supplyCol ? lrows.map((r) => Number(r[supplyCol])).filter(Number.isFinite) : [];
      const avgS = supVals.length > 0 ? supVals.reduce((a, b) => a + b, 0) / supVals.length : null;
      const connVals = connCol ? lrows.map((r) => Number(r[connCol])).filter((v) => Number.isFinite(v) && v > 0) : [];
      const popVals = popCol ? lrows.map((r) => Number(r[popCol])).filter((v) => Number.isFinite(v) && v > 0) : [];
      const avgConn = connVals.length > 0 ? connVals.reduce((a, b) => a + b, 0) / connVals.length : null;
      const avgPop = popVals.length > 0 ? popVals.reduce((a, b) => a + b, 0) / popVals.length : null;
      localityBreakdown.push({
        locality: loc,
        observations: vals.length,
        avg_consumption: Number(avgC.toFixed(2)),
        total_consumption: Number(totalC.toFixed(2)),
        avg_supply: avgS !== null ? Number(avgS.toFixed(2)) : null,
        per_connection_use: avgConn ? Number((avgC * 1e3 / avgConn).toFixed(3)) : null,
        per_capita_use: avgPop ? Number((avgC * 1e6 / avgPop).toFixed(2)) : null
      });
    }
    localityBreakdown.sort((a, b) => b.avg_consumption - a.avg_consumption);
  }
  return {
    dataset_name: dataset.name,
    target_column: consCol,
    supply_column: supplyCol,
    frequency: suitability.frequency,
    localities: allLocalities,
    capabilities,
    kpis: {
      record_count: filteredRows.length,
      mean_consumption: Number(mean.toFixed(2)),
      median_consumption: Number(median.toFixed(2)),
      peak_consumption: Number(peak.toFixed(2)),
      min_consumption: Number(min.toFixed(2)),
      volatility_cv_pct: Number(cvPct.toFixed(1)),
      trend_growth_pct: trendGrowthPct
    },
    trend_series: trendSeries,
    monthly_profile: monthlyProfile,
    locality_breakdown: localityBreakdown
  };
}
function computeLocalityIntelligence(dataset, mappings, user, horizon, supplyOverrides) {
  const { rows } = loadDatasetCsv(dataset);
  const suitability = JSON.parse(dataset.suitability_json || "{}");
  const locCol = mappings.find((m) => m.selected_role === "locality")?.column_name;
  if (!locCol) return [];
  const localities = Array.from(new Set(rows.map((r) => (r[locCol] ?? "").trim()).filter(Boolean))).sort();
  const results = [];
  for (const loc of localities) {
    const extracted = extractTimeSeriesFromRows(rows, mappings, loc);
    const n = extracted.series.length;
    if (n === 0) continue;
    const vals = extracted.series.map((s) => s.value);
    const histMean = vals.reduce((a, b) => a + b, 0) / n;
    const histLatest = vals[n - 1];
    const histStd = n > 1 ? Math.sqrt(vals.reduce((acc, v) => acc + (v - histMean) ** 2, 0) / n) : 0;
    const zAnomaly = histStd > 1e-6 ? Number(((histLatest - histMean) / histStd).toFixed(2)) : 0;
    const isUnusual = zAnomaly >= 1.8;
    const latestObservedSupply = extracted.supplySeries.length > 0 ? extracted.supplySeries[extracted.supplySeries.length - 1].supply : null;
    const overrideSupply = supplyOverrides.get(loc);
    const effectiveSupply = overrideSupply !== void 0 ? overrideSupply : latestObservedSupply;
    const supplyIsObserved = overrideSupply === void 0 && latestObservedSupply !== null;
    if (n < 8) {
      results.push({
        locality: loc,
        observation_count: n,
        forecast_status: "insufficient_data",
        limitation_reason: `Only ${n} historical period(s) available (minimum 8 required for chronological train/validation/test forecasting).`,
        best_model: null,
        historical_mean: Number(histMean.toFixed(3)),
        historical_latest: Number(histLatest.toFixed(3)),
        forecast_mean: null,
        forecast_peak: null,
        growth_pct: null,
        z_score_anomaly: zAnomaly,
        is_unusually_high: isUnusual,
        available_supply: effectiveSupply !== null ? Number(effectiveSupply.toFixed(3)) : null,
        supply_is_observed: supplyIsObserved,
        estimated_shortage: null,
        deficit_pct: null,
        risk_level: "Unknown",
        priority_rank: 999,
        latitude: extracted.coordinates.lat,
        longitude: extracted.coordinates.lon,
        forecast_steps: [],
        historical_series: extracted.series.map((s) => ({ period: s.period, actual: s.value })),
        explainability: null
      });
      continue;
    }
    const run = runForecastingPipeline(extracted.series, {
      frequency: suitability.frequency,
      horizon,
      exogenousColumns: extracted.exogenousCols
    });
    const fVals = run.future_forecasts.map((f) => f.predicted_demand);
    const fMean = fVals.reduce((a, b) => a + b, 0) / Math.max(1, fVals.length);
    const fPeak = Math.max(...fVals);
    const growthPct = histMean > 1e-6 ? Number(((fMean - histMean) / histMean * 100).toFixed(2)) : 0;
    let estShortage = null;
    let deficitPct = null;
    let riskLevel = "Unknown";
    if (effectiveSupply !== null) {
      estShortage = Number(Math.max(0, fMean - effectiveSupply).toFixed(3));
      deficitPct = fMean > 1e-6 ? Number((estShortage / fMean * 100).toFixed(2)) : 0;
      riskLevel = classifyShortageRisk(deficitPct, user);
    }
    results.push({
      locality: loc,
      observation_count: n,
      forecast_status: "forecasted",
      limitation_reason: null,
      best_model: run.best_model_name,
      historical_mean: Number(histMean.toFixed(3)),
      historical_latest: Number(histLatest.toFixed(3)),
      forecast_mean: Number(fMean.toFixed(3)),
      forecast_peak: Number(fPeak.toFixed(3)),
      growth_pct: growthPct,
      z_score_anomaly: zAnomaly,
      is_unusually_high: isUnusual,
      available_supply: effectiveSupply !== null ? Number(effectiveSupply.toFixed(3)) : null,
      supply_is_observed: supplyIsObserved,
      estimated_shortage: estShortage,
      deficit_pct: deficitPct,
      risk_level: riskLevel,
      priority_rank: 0,
      latitude: extracted.coordinates.lat,
      longitude: extracted.coordinates.lon,
      forecast_steps: run.future_forecasts,
      historical_series: run.historical_series,
      explainability: run.explainability
    });
  }
  const riskScoreMap = {
    Critical: 400,
    High: 300,
    Moderate: 200,
    Normal: 100,
    Unknown: 50
  };
  results.sort((a, b) => {
    const scoreA = (riskScoreMap[a.risk_level] ?? 0) + (a.deficit_pct ?? 0) * 2.5 + (a.forecast_mean ?? a.historical_mean) * 0.5 + Math.max(0, a.growth_pct ?? 0);
    const scoreB = (riskScoreMap[b.risk_level] ?? 0) + (b.deficit_pct ?? 0) * 2.5 + (b.forecast_mean ?? b.historical_mean) * 0.5 + Math.max(0, b.growth_pct ?? 0);
    return scoreB - scoreA;
  });
  results.forEach((r, idx) => {
    r.priority_rank = idx + 1;
  });
  return results;
}
function buildGroundedRecommendations(dataset, experiment, localities, latestOptimization) {
  const recs = [];
  const reliability = experiment.test_wape !== null && experiment.test_wape <= 10 ? "High" : experiment.test_wape !== null && experiment.test_wape <= 20 ? "Moderate" : "Low";
  const wapeText = experiment.test_wape !== null ? `test WAPE ${experiment.test_wape.toFixed(1)}%` : "chronological validation";
  for (const loc of localities) {
    if (loc.forecast_status === "insufficient_data") {
      recs.push({
        locality: loc.locality,
        category: "Need More Past Records",
        finding: `${loc.locality} does not have enough past water readings to make a reliable forecast.`,
        supporting_data: `Only ${loc.observation_count} past period(s) recorded (at least 8 needed).`,
        why_it_matters: "Without enough history, the forecast can miss busy days or seasonal water spikes.",
        recommended_action: "Add older meter readings or daily water logs for this area, then run the forecast again.",
        urgency: "Medium",
        reliability: "High"
      });
      continue;
    }
    if (loc.estimated_shortage !== null && loc.estimated_shortage > 0 && ["Critical", "High", "Moderate"].includes(loc.risk_level)) {
      const supLabel = loc.supply_is_observed ? "recorded water supply" : "entered water supply";
      recs.push({
        locality: loc.locality,
        category: "Water Shortage Risk",
        finding: `${loc.locality} may run short of water by about ${loc.estimated_shortage.toFixed(2)} units each period (${loc.deficit_pct?.toFixed(1)}% short).`,
        supporting_data: `Expected water use is ${loc.forecast_mean?.toFixed(2)} vs ${supLabel} of ${loc.available_supply?.toFixed(2)} over the next ${experiment.horizon} periods.`,
        why_it_matters: "When supply is lower than demand, pipe pressure drops and homes or businesses can run out of water.",
        recommended_action: loc.risk_level === "Critical" ? "Send extra water here first using Distribution Optimizer, lower pressure in off-peak hours, and send a crew to check for pipe leaks." : "Move spare water from nearby areas that have extra supply, and ask large users to cut back during peak hours.",
        urgency: loc.risk_level === "Critical" ? "Critical" : loc.risk_level === "High" ? "High" : "Medium",
        reliability
      });
    }
    if (loc.growth_pct !== null && loc.growth_pct >= 8) {
      recs.push({
        locality: loc.locality,
        category: "Water Use Rising Fast",
        finding: `${loc.locality} is expected to use ${loc.growth_pct.toFixed(1)}% more water than its usual past average.`,
        supporting_data: `Past average was ${loc.historical_mean.toFixed(2)}, while expected use ahead is ${loc.forecast_mean?.toFixed(2)}.`,
        why_it_matters: "If water use keeps climbing this fast, backup tanks and reserves can run low even on normal days.",
        recommended_action: "Check new water connections, review large commercial water use, and plan extra pump capacity.",
        urgency: loc.growth_pct >= 15 ? "High" : "Medium",
        reliability
      });
    }
    if (loc.is_unusually_high) {
      recs.push({
        locality: loc.locality,
        category: "Sudden Jump in Water Use",
        finding: `${loc.locality} recently used much more water than normal.`,
        supporting_data: `Recent reading jumped well above its usual average of ${loc.historical_mean.toFixed(2)}.`,
        why_it_matters: "A sudden spike often means an underground pipe leak, burst main, or a faulty water meter.",
        recommended_action: "Send a field team to check the main pipes and flow meters in this area for leaks or broken meters.",
        urgency: "High",
        reliability: "High"
      });
    }
  }
  if (latestOptimization && latestOptimization.shortage_before !== null && latestOptimization.improvement_pct !== null && latestOptimization.improvement_pct > 1) {
    recs.push({
      locality: "All Areas",
      category: "Better Water Sharing Plan",
      finding: `Moving water between areas can cut total water shortages by ${latestOptimization.improvement_pct.toFixed(1)}%.`,
      supporting_data: `Total shortage drops from ${latestOptimization.shortage_before.toFixed(2)} down to ${latestOptimization.shortage_after.toFixed(2)} using your current water supply.`,
      why_it_matters: "Sending spare water to the areas running lowest keeps taps running without needing new water sources.",
      recommended_action: "Open Distribution Optimizer to see how much water to shift and which valves or pumps to adjust.",
      urgency: "High",
      reliability
    });
  }
  if (recs.length === 0) {
    recs.push({
      locality: "All Areas",
      category: "Water Supply Looks Steady",
      finding: `Expected water use in "${dataset.name}" stays close to normal past levels with no shortages flagged.`,
      supporting_data: `Checked over the next ${experiment.horizon} periods using ${experiment.best_model_name}.`,
      why_it_matters: "Steady water demand gives field teams a good window to service pumps, fix minor leaks, and check meters.",
      recommended_action: "Keep entering new meter readings in Monitoring so you spot any sudden jumps early.",
      urgency: "Low",
      reliability
    });
  }
  const urgencyOrder = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  return recs.sort((a, b) => (urgencyOrder[a.urgency] ?? 9) - (urgencyOrder[b.urgency] ?? 9)).slice(0, 18);
}
function evaluateMonitoringDrift(historicalValues, records, errorThresholdPct) {
  if (records.length === 0) {
    return {
      observation_count: 0,
      mean_mae: null,
      mean_wape: null,
      mean_bias: null,
      drift_detected: false,
      drift_type: "none",
      summary: "No post-forecast actual observations logged yet."
    };
  }
  const withPred = records.filter((r) => r.predicted_demand !== null && Number.isFinite(r.predicted_demand));
  let mae = null;
  let wape = null;
  let bias = null;
  if (withPred.length > 0) {
    const absErrs = withPred.map((r) => Math.abs(r.actual_consumption - r.predicted_demand));
    const signedErrs = withPred.map((r) => r.actual_consumption - r.predicted_demand);
    const sumAct = withPred.reduce((s, r) => s + Math.abs(r.actual_consumption), 0);
    mae = Number((absErrs.reduce((a, b) => a + b, 0) / withPred.length).toFixed(3));
    wape = sumAct > 1e-6 ? Number((absErrs.reduce((a, b) => a + b, 0) / sumAct * 100).toFixed(2)) : null;
    bias = Number((signedErrs.reduce((a, b) => a + b, 0) / withPred.length).toFixed(3));
  }
  const histMean = historicalValues.length > 0 ? historicalValues.reduce((a, b) => a + b, 0) / historicalValues.length : 0;
  const histStd = historicalValues.length > 1 ? Math.sqrt(historicalValues.reduce((acc, v) => acc + (v - histMean) ** 2, 0) / (historicalValues.length - 1)) : 1;
  const newMean = records.reduce((s, r) => s + r.actual_consumption, 0) / records.length;
  const seDiff = histStd / Math.sqrt(Math.max(1, records.length));
  const distZ = seDiff > 1e-6 ? Math.abs(newMean - histMean) / seDiff : 0;
  const perfDeteriorated = wape !== null && wape > errorThresholdPct;
  const conceptShift = records.length >= 2 && distZ >= 2.2;
  let driftType = "none";
  if (perfDeteriorated && conceptShift) driftType = "both";
  else if (conceptShift) driftType = "concept_drift";
  else if (perfDeteriorated) driftType = "performance_deterioration";
  let summary = "Forecast accuracy remains within configured tolerance.";
  if (driftType === "both") {
    summary = `Both statistical concept drift (consumption distribution shifted by ${distZ.toFixed(2)} SE) and error threshold breach (WAPE ${wape?.toFixed(1)}% > ${errorThresholdPct}%) detected. Retraining strongly recommended.`;
  } else if (driftType === "concept_drift") {
    summary = `Statistical concept drift detected: recent consumption mean (${newMean.toFixed(2)}) shifted significantly from historical mean (${histMean.toFixed(2)}, Z=${distZ.toFixed(2)}).`;
  } else if (driftType === "performance_deterioration") {
    summary = `Model performance deterioration detected: realized WAPE (${wape?.toFixed(1)}%) exceeds alert threshold (${errorThresholdPct}%) without a statistically significant mean regime shift.`;
  }
  return {
    observation_count: records.length,
    mean_mae: mae,
    mean_wape: wape,
    mean_bias: bias,
    distribution_z_score: Number(distZ.toFixed(2)),
    drift_detected: driftType !== "none",
    drift_type: driftType,
    summary
  };
}

// server/ml/optimizer.ts
function solveWaterAllocationLP(inputs, totalAvailableSupply, options = {}) {
  const safeSupply = Math.max(0, totalAvailableSupply);
  const totalDemand = inputs.reduce((s, r) => s + Math.max(0, r.projected_demand), 0);
  if (inputs.length === 0) {
    return {
      solver_method: "Bounded Linear Programming (KKT Exact Simplex)",
      solver_status: "optimal",
      total_projected_demand: 0,
      total_available_supply: safeSupply,
      total_shortage_before: 0,
      total_shortage_after: 0,
      improvement_pct: 0,
      assumptions_note: "No localities provided.",
      explanation: "No locality demand inputs were available to optimize.",
      allocations: []
    };
  }
  const floors = inputs.map((r) => Math.max(0, Math.min(r.min_essential_supply, Math.max(0, r.projected_demand))));
  const demands = inputs.map((r) => Math.max(0, r.projected_demand));
  const weights = inputs.map((r) => Math.max(0.01, r.priority_weight));
  const totalFloors = floors.reduce((a, b) => a + b, 0);
  const alloc = new Array(inputs.length).fill(0);
  let solverStatus = "optimal";
  let remaining = safeSupply;
  if (totalFloors > safeSupply + 1e-6) {
    solverStatus = "infeasible_floors_scaled";
    const weightedFloorSum = floors.reduce((acc, fl, i) => acc + fl * weights[i], 0);
    if (weightedFloorSum > 1e-9) {
      for (let i = 0; i < inputs.length; i++) {
        alloc[i] = safeSupply * (floors[i] * weights[i] / weightedFloorSum);
      }
    } else {
      for (let i = 0; i < inputs.length; i++) {
        alloc[i] = safeSupply / inputs.length;
      }
    }
    remaining = 0;
  } else {
    for (let i = 0; i < inputs.length; i++) {
      alloc[i] = floors[i];
      remaining -= floors[i];
    }
    const order = inputs.map((_, i) => i).sort((a, b) => weights[b] - weights[a]);
    let idx = 0;
    while (idx < order.length && remaining > 1e-7) {
      const currentWeight = weights[order[idx]];
      const tier = [];
      while (idx < order.length && Math.abs(weights[order[idx]] - currentWeight) < 1e-9) {
        tier.push(order[idx]);
        idx++;
      }
      const tierRemainingNeed = tier.reduce((acc, i) => acc + Math.max(0, demands[i] - alloc[i]), 0);
      if (tierRemainingNeed <= 1e-9) continue;
      if (remaining >= tierRemainingNeed) {
        for (const i of tier) {
          alloc[i] = demands[i];
        }
        remaining -= tierRemainingNeed;
      } else {
        for (const i of tier) {
          const need = Math.max(0, demands[i] - alloc[i]);
          alloc[i] += remaining * (need / tierRemainingNeed);
        }
        remaining = 0;
      }
    }
    if (remaining > 1e-5 && options.allowSurplusAboveDemand) {
      solverStatus = "surplus_available";
      const totalWeights = weights.reduce((a, b) => a + b, 0);
      for (let i = 0; i < inputs.length; i++) {
        alloc[i] += remaining * (weights[i] / totalWeights);
      }
    } else if (remaining > 1e-5) {
      solverStatus = "surplus_available";
    }
  }
  const hasCurrentSupply = inputs.some((r) => r.current_supply !== null && r.current_supply !== void 0);
  let totalShortageBefore = hasCurrentSupply ? 0 : null;
  let totalShortageAfter = 0;
  let weightedShortageBefore = 0;
  let weightedShortageAfter = 0;
  const allocations = inputs.map((r, i) => {
    const rec = Number(alloc[i].toFixed(3));
    const demand = Number(demands[i].toFixed(3));
    const shortageAfter = Number(Math.max(0, demand - rec).toFixed(3));
    totalShortageAfter += shortageAfter;
    weightedShortageAfter += shortageAfter * weights[i];
    const cur = r.current_supply !== null && r.current_supply !== void 0 ? Number(r.current_supply.toFixed(3)) : null;
    const shortageBefore = cur !== null ? Number(Math.max(0, demand - cur).toFixed(3)) : null;
    if (shortageBefore !== null && totalShortageBefore !== null) {
      totalShortageBefore += shortageBefore;
      weightedShortageBefore += shortageBefore * weights[i];
    }
    const delta = cur !== null ? Number((rec - cur).toFixed(3)) : null;
    const deficitPctAfter = demand > 1e-6 ? Number((shortageAfter / demand * 100).toFixed(2)) : 0;
    let status = "newly_allocated";
    if (delta !== null) {
      if (delta > 0.05) status = "increased";
      else if (delta < -0.05) status = "decreased";
      else status = "unchanged";
    }
    return {
      locality: r.locality,
      projected_demand: demand,
      current_supply: cur,
      min_essential_supply: Number(floors[i].toFixed(3)),
      priority_weight: Number(weights[i].toFixed(2)),
      recommended_allocation: rec,
      allocation_delta: delta,
      shortage_before: shortageBefore,
      shortage_after: shortageAfter,
      deficit_pct_after: deficitPctAfter,
      status,
      is_priority_intervention: deficitPctAfter >= 10 || delta !== null && delta > 0.5
    };
  });
  totalShortageAfter = Number(totalShortageAfter.toFixed(3));
  if (totalShortageBefore !== null) {
    totalShortageBefore = Number(totalShortageBefore.toFixed(3));
  }
  let improvementPct = null;
  if (totalShortageBefore !== null && totalShortageBefore > 1e-6) {
    improvementPct = Number(((weightedShortageBefore - weightedShortageAfter) / weightedShortageBefore * 100).toFixed(2));
  } else if (totalShortageBefore === 0 && totalShortageAfter === 0) {
    improvementPct = 0;
  }
  const assumptionsNote = options.hasPhysicalPipeConstraints ? "Uses user-specified minimum essential floors, priority weights, and infrastructure constraints." : "Uses simplified demand-priority Linear Programming assumptions; physical pipe capacities, pumping head, and reservoir routing constraints are not present in the dataset.";
  const increasedCount = allocations.filter((a) => a.status === "increased").length;
  const decreasedCount = allocations.filter((a) => a.status === "decreased").length;
  let explanation = "";
  if (solverStatus === "infeasible_floors_scaled") {
    explanation = `Combined minimum essential requirements (${totalFloors.toFixed(2)}) exceed available supply (${safeSupply.toFixed(2)}). Essential floors were proportionally scaled by locality priority weights.`;
  } else if (totalShortageAfter <= 1e-3) {
    explanation = `Available supply (${safeSupply.toFixed(2)}) fully covers total projected demand (${totalDemand.toFixed(2)}) across all ${inputs.length} localities with ${(safeSupply - totalDemand).toFixed(2)} reserve margin.`;
  } else {
    explanation = `LP solver minimized priority-weighted unmet demand under a ${safeSupply.toFixed(2)} supply cap (${increasedCount} locality/ies increased, ${decreasedCount} reduced from baseline). Residual system deficit is ${totalShortageAfter.toFixed(2)}.`;
  }
  return {
    solver_method: "Bounded Linear Programming (KKT Exact Simplex)",
    solver_status: solverStatus,
    total_projected_demand: Number(totalDemand.toFixed(3)),
    total_available_supply: Number(safeSupply.toFixed(3)),
    total_shortage_before: totalShortageBefore,
    total_shortage_after: totalShortageAfter,
    improvement_pct: improvementPct,
    assumptions_note: assumptionsNote,
    explanation,
    allocations
  };
}

// server/services/assistantService.ts
import { GoogleGenAI } from "@google/genai";
function gatherGroundedContext(db, user, dataset) {
  const suitability = JSON.parse(dataset.suitability_json || "{}");
  const capabilities = JSON.parse(dataset.capabilities_json || "{}");
  const quality = JSON.parse(dataset.quality_report_json || "{}");
  const exp = db.prepare(
    `SELECT * FROM forecast_experiments
       WHERE dataset_id = ? AND user_id = ? AND target_locality = '__ALL__'
       ORDER BY id DESC LIMIT 1`
  ).get(dataset.id, user.id);
  let expPayload = null;
  let localities = [];
  if (exp) {
    const models = db.prepare(
      `SELECT model_name, status, val_mae, val_rmse, val_wape, test_mae, test_rmse, test_wape, test_r2
         FROM model_evaluation_results WHERE experiment_id = ? ORDER BY val_rmse ASC`
    ).all(exp.id);
    const outputs = db.prepare(
      `SELECT predicted_demand FROM forecast_outputs
         WHERE experiment_id = ? AND locality = '__ALL__' AND is_historical = 0`
    ).all(exp.id);
    const fVals = outputs.map((o) => o.predicted_demand);
    const fMean = fVals.length > 0 ? Number((fVals.reduce((a, b) => a + b, 0) / fVals.length).toFixed(2)) : null;
    const fPeak = fVals.length > 0 ? Number(Math.max(...fVals).toFixed(2)) : null;
    const fTotal = fVals.length > 0 ? Number(fVals.reduce((a, b) => a + b, 0).toFixed(2)) : null;
    const expExplain = JSON.parse(exp.explainability_json || "{}");
    expPayload = {
      id: exp.id,
      best_model_name: exp.best_model_name,
      horizon: exp.horizon,
      features_used: JSON.parse(exp.features_used_json || "[]"),
      models,
      forecast_mean: fMean,
      forecast_peak: fPeak,
      forecast_total: fTotal,
      explainability_summary: expExplain.summary_text ?? null
    };
    const locRows = db.prepare(
      `SELECT locality, forecast_status, limitation_reason, historical_mean, forecast_mean, growth_pct,
                available_supply, supply_is_observed, estimated_shortage, deficit_pct, risk_level, priority_rank
         FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC`
    ).all(exp.id);
    localities = locRows.map((r) => ({
      ...r,
      supply_is_observed: Boolean(r.supply_is_observed)
    }));
  }
  const opt = db.prepare(
    `SELECT total_projected_demand, total_available_supply, shortage_before, shortage_after, improvement_pct, explanation
       FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`
  ).get(dataset.id, user.id);
  const recs = db.prepare(
    `SELECT locality, finding, recommended_action, urgency
       FROM recommendations WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC LIMIT 6`
  ).all(dataset.id, user.id);
  return {
    dataset: {
      id: dataset.id,
      name: dataset.name,
      row_count: dataset.row_count,
      cleaned_row_count: dataset.cleaned_row_count,
      is_cleaned: Boolean(dataset.is_cleaned),
      frequency: dataset.frequency,
      date_range: dataset.date_min && dataset.date_max ? `${dataset.date_min} to ${dataset.date_max}` : "No timestamps",
      localities_count: dataset.localities_count,
      target_column: suitability.target_column ?? null,
      supply_column: suitability.supply_column ?? null,
      exogenous_columns: suitability.exogenous_columns ?? []
    },
    capabilities,
    quality: {
      completeness_score_pct: quality.completeness_score_pct,
      total_missing_cells: quality.total_missing_cells,
      duplicate_rows: quality.duplicate_rows,
      total_outliers_iqr: quality.total_outliers_iqr
    },
    experiment: expPayload,
    localities,
    latest_optimization: opt ?? null,
    recommendations_top: recs
  };
}
function answerDeterministically(question, ctx) {
  const q = question.toLowerCase();
  const pctMatch = q.match(/(?:decreas|reduc|drop|cut|fall)[^\d]*(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch && (q.includes("supply") || q.includes("water"))) {
    const dropPct = Number(pctMatch[1]);
    const totalSupply = ctx.localities.reduce((s, l) => s + (l.available_supply ?? 0), 0);
    const totalDemand = ctx.localities.reduce((s, l) => s + (l.forecast_mean ?? l.historical_mean), 0);
    if (totalSupply <= 0) {
      return `Cannot compute a ${dropPct}% supply drop from observed data because "${ctx.dataset.name}" does not contain a supply column or configured locality supply values. Configure supply in Shortage Intelligence or run a rule-based test in Simulation Lab.`;
    }
    const newSupply = totalSupply * (1 - dropPct / 100);
    const curShortage = Math.max(0, totalDemand - totalSupply);
    const newShortage = Math.max(0, totalDemand - newSupply);
    return `Based on the latest locality projections in "${ctx.dataset.name}" (total forecasted demand ${totalDemand.toFixed(2)} vs current supply ${totalSupply.toFixed(2)}), a ${dropPct}% supply reduction lowers available supply to ${newSupply.toFixed(2)}, increasing estimated system shortage from ${curShortage.toFixed(2)} to ${newShortage.toFixed(2)} units/period (a rule-based calculation).`;
  }
  if (q.includes("highest") && (q.includes("demand") || q.includes("consumption"))) {
    if (ctx.localities.length === 0) {
      return ctx.capabilities.locality_forecasting?.enabled ? `Run the Demand Forecasting pipeline first to compute locality-level future demand rankings for "${ctx.dataset.name}".` : `Locality-level demand ranking is unavailable: ${ctx.capabilities.locality_forecasting?.reason ?? "no locality column mapped"}.`;
    }
    const forecasted = ctx.localities.filter((l) => l.forecast_mean !== null).sort((a, b) => (b.forecast_mean ?? 0) - (a.forecast_mean ?? 0));
    if (forecasted.length > 0) {
      const top = forecasted[0];
      return `The locality with the highest projected demand is **${top.locality}** with a forecasted mean of **${top.forecast_mean?.toFixed(2)}** units/period (${top.growth_pct !== null ? `${top.growth_pct >= 0 ? "+" : ""}${top.growth_pct}% vs historical mean ${top.historical_mean.toFixed(2)}` : ""}). Runner-up: ${forecasted[1]?.locality ?? "N/A"} (${forecasted[1]?.forecast_mean?.toFixed(2) ?? "N/A"}).`;
    }
    const byHist = [...ctx.localities].sort((a, b) => b.historical_mean - a.historical_mean)[0];
    return `Forecasting has not completed for individual localities; by historical mean, ${byHist.locality} is highest at ${byHist.historical_mean.toFixed(2)}.`;
  }
  if (q.includes("shortage") || q.includes("deficit") || q.includes("ward") && q.includes("risk") || q.includes("additional supply")) {
    const withShortage = ctx.localities.filter((l) => l.estimated_shortage !== null && l.estimated_shortage > 0);
    if (!ctx.capabilities.actual_shortage_assessment?.enabled && withShortage.length === 0) {
      return `Confirmed shortage cannot be calculated because "${ctx.dataset.name}" does not include a water supply column (${ctx.capabilities.actual_shortage_assessment?.reason ?? ""}). Configure hypothetical supply in Shortage Intelligence or Distribution Optimizer to run simulated assessments.`;
    }
    if (withShortage.length === 0) {
      return ctx.localities.length > 0 ? `No localities in "${ctx.dataset.name}" show a projected supply deficit under current supply levels.` : "Run Demand Forecasting first to evaluate locality-level supply deficits.";
    }
    const totalReq = withShortage.reduce((s, l) => s + (l.estimated_shortage ?? 0), 0);
    const sorted = [...withShortage].sort((a, b) => (b.estimated_shortage ?? 0) - (a.estimated_shortage ?? 0));
    const list = sorted.slice(0, 4).map((l) => `${l.locality} (${l.risk_level}: deficit ${l.estimated_shortage?.toFixed(2)}, ${l.deficit_pct?.toFixed(1)}%)`).join("; ");
    return `**${withShortage.length} locality/ies** face projected supply deficits totaling **${totalReq.toFixed(2)}** additional units/period required: ${list}.`;
  }
  if (q.includes("best") && q.includes("model") || q.includes("accuracy") || q.includes("rmse") || q.includes("mae")) {
    if (!ctx.experiment) {
      return `No forecasting experiment has been executed yet for "${ctx.dataset.name}". Open Demand Forecasting and click "Run Forecasting Pipeline".`;
    }
    const bestRow = ctx.experiment.models.find((m) => m.model_name === ctx.experiment?.best_model_name);
    return `The selected best model is **${ctx.experiment.best_model_name}** (selected by lowest chronological validation RMSE). Validation RMSE: ${bestRow?.val_rmse ?? "N/A"}, Test RMSE: ${bestRow?.test_rmse ?? "N/A"}, Test MAE: ${bestRow?.test_mae ?? "N/A"}, Test WAPE: ${bestRow?.test_wape !== null && bestRow?.test_wape !== void 0 ? `${bestRow.test_wape}%` : "N/A"}, Test R\xB2: ${bestRow?.test_r2 ?? "N/A"}.`;
  }
  if (q.includes("why") && q.includes("increas") || q.includes("driver") || q.includes("shap") || q.includes("explain")) {
    if (!ctx.experiment) {
      return "No forecast model has been trained yet. Run Demand Forecasting to generate SHAP and statistical component explanations.";
    }
    const growing = ctx.localities.filter((l) => (l.growth_pct ?? 0) > 0).sort((a, b) => (b.growth_pct ?? 0) - (a.growth_pct ?? 0));
    const growthNote = growing.length > 0 ? `Top growing localities: ${growing.slice(0, 3).map((g) => `${g.locality} (+${g.growth_pct}%)`).join(", ")}.` : "No localities show positive growth over historical mean.";
    return `${ctx.experiment.explainability_summary ?? ""} ${growthNote} Note: model feature importance reflects statistical predictive association, not guaranteed causation.`;
  }
  if (q.includes("priorit") || q.includes("allocat") || q.includes("optimi")) {
    if (ctx.localities.length === 0) {
      return "Run Demand Forecasting first to rank priority localities.";
    }
    const top = ctx.localities[0];
    const optNote = ctx.latest_optimization ? ` Latest LP optimization reduced shortage from ${ctx.latest_optimization.shortage_before} to ${ctx.latest_optimization.shortage_after} (${ctx.latest_optimization.improvement_pct}% weighted improvement).` : "";
    return `Top priority locality (ranked by composite shortage risk, deficit %, and projected demand) is **${top.locality}** (Risk: ${top.risk_level}, Forecast: ${top.forecast_mean?.toFixed(2) ?? top.historical_mean.toFixed(2)}, Deficit: ${top.deficit_pct !== null ? `${top.deficit_pct}%` : "Supply unconfigured"}).${optNote}`;
  }
  if (q.includes("limitation") || q.includes("quality") || q.includes("missing") || q.includes("assumption")) {
    const disabledCaps = Object.entries(ctx.capabilities).filter(([, v]) => !v.enabled).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v.reason}`);
    return `Dataset "${ctx.dataset.name}" (${ctx.dataset.row_count} rows, frequency: ${ctx.dataset.frequency}, completeness: ${ctx.quality.completeness_score_pct ?? "N/A"}%). ${disabledCaps.length > 0 ? `Limitations: ${disabledCaps.join(" | ")}` : "All core analytical capabilities are enabled."} Allocation optimization uses simplified demand-priority LP assumptions without physical pipe capacities unless supplied.`;
  }
  return `Active dataset "${ctx.dataset.name}" has ${ctx.dataset.row_count} rows (${ctx.dataset.date_range}, frequency: ${ctx.dataset.frequency}, target: ${ctx.dataset.target_column ?? "none"}). ${ctx.experiment ? `Latest forecast uses **${ctx.experiment.best_model_name}** over a ${ctx.experiment.horizon}-period horizon with projected mean demand ${ctx.experiment.forecast_mean} and peak ${ctx.experiment.forecast_peak}.` : "No forecast experiment has been run yet."} Ask about highest-demand localities, projected shortages, best model metrics, feature drivers, supply-drop impacts, or forecast limitations.`;
}
async function queryGroundedAssistant(db, user, dataset, question) {
  const ctx = gatherGroundedContext(db, user, dataset);
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey && apiKey !== "MY_GEMINI_API_KEY" && apiKey.length > 10) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build"
          }
        }
      });
      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: `User Question: ${question}

Grounded Analytical Database Context (JSON):
${JSON.stringify(ctx, null, 2)}`,
        config: {
          systemInstruction: "You are the AQUORA Water Management Decision Support Assistant. Answer strictly using the provided Grounded Analytical Database Context JSON. Never invent numbers, localities, supply values, or coordinates. If information is missing or a capability is disabled in the JSON, explicitly state what is missing and why. Distinguish statistical feature importance from causality, and distinguish simulated vs observed supply."
        }
      });
      if (response.text && response.text.trim().length > 0) {
        return { answer: response.text.trim(), mode: "gemini" };
      }
    } catch {
    }
  }
  return {
    answer: answerDeterministically(question, ctx),
    mode: "deterministic"
  };
}

// server/appFactory.ts
function safeSlug(raw) {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 64) || "dataset";
}
function getColumnMappings(db, datasetId) {
  const rows = db.prepare("SELECT * FROM column_mappings WHERE dataset_id = ? ORDER BY id ASC").all(datasetId);
  return rows.map((r) => ({
    column_name: r.column_name,
    inferred_role: r.inferred_role,
    selected_role: r.selected_role,
    data_type: r.data_type,
    null_count: r.null_count,
    unique_count: r.unique_count,
    sample_values: JSON.parse(r.sample_values_json || "[]")
  }));
}
function getActiveOrOwnedDataset(db, userId, datasetId) {
  if (datasetId && Number.isFinite(datasetId)) {
    const row = db.prepare("SELECT * FROM datasets WHERE id = ? AND user_id = ?").get(datasetId, userId);
    return row ?? null;
  }
  const active = db.prepare("SELECT * FROM datasets WHERE user_id = ? AND is_active = 1 ORDER BY id DESC LIMIT 1").get(userId);
  if (active) return active;
  const fallback = db.prepare("SELECT * FROM datasets WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(userId);
  return fallback ?? null;
}
function ingestCsvIntoDatabase(db, userId, name, originalFilename, csvContent) {
  const { headers, rows } = parseCsvContent(csvContent);
  if (headers.length === 0 || rows.length === 0) {
    throw new Error("CSV file must contain a header row and at least one data row.");
  }
  const { uploadsDir } = getDataDirs();
  const uniqueName = `${Date.now()}_${crypto2.randomBytes(4).toString("hex")}_${safeSlug(originalFilename)}`;
  const rawPath = path3.resolve(uploadsDir, uniqueName);
  if (!rawPath.startsWith(uploadsDir + path3.sep)) {
    throw new Error("Invalid upload path.");
  }
  fs4.writeFileSync(rawPath, csvContent, "utf-8");
  const mappings = inferColumnMappings(headers, rows);
  const analysis = analyzeDataset(headers, rows, mappings);
  db.prepare("UPDATE datasets SET is_active = 0 WHERE user_id = ?").run(userId);
  const info = db.prepare(
    `INSERT INTO datasets (
        user_id, name, original_filename, raw_csv_path, row_count, column_count,
        frequency, is_cleaned, is_active, date_min, date_max, localities_count,
        suitability_json, quality_report_json, capabilities_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    name,
    originalFilename,
    rawPath,
    rows.length,
    headers.length,
    analysis.suitability.frequency,
    analysis.suitability.date_min,
    analysis.suitability.date_max,
    analysis.suitability.localities_count,
    JSON.stringify(analysis.suitability),
    JSON.stringify(analysis.quality),
    JSON.stringify(analysis.capabilities)
  );
  const datasetId = Number(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO dataset_metadata (dataset_id, summary_stats_json) VALUES (?, ?)`
  ).run(datasetId, JSON.stringify(analysis.summaryStats));
  const insertMap = db.prepare(
    `INSERT INTO column_mappings (
      dataset_id, column_name, inferred_role, selected_role, data_type,
      null_count, unique_count, sample_values_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const m of mappings) {
    insertMap.run(
      datasetId,
      m.column_name,
      m.inferred_role,
      m.selected_role,
      m.data_type,
      m.null_count,
      m.unique_count,
      JSON.stringify(m.sample_values)
    );
  }
  return db.prepare("SELECT * FROM datasets WHERE id = ?").get(datasetId);
}
function createApiApp(dbOverride) {
  const db = dbOverride ?? initDatabase();
  const samples = ensureSampleDatasets();
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 }
  });
  app.get("/api/v1/health", (_req, res) => {
    res.json({ status: "ok", service: "aquora-api" });
  });
  app.post("/api/v1/auth/register", (req, res) => {
    const { email, password, full_name, organization } = req.body ?? {};
    if (typeof email !== "string" || !email.includes("@") || typeof password !== "string" || password.length < 6) {
      res.status(400).json({ error: "Valid email and password (minimum 6 characters) are required." });
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(cleanEmail);
    if (existing) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const hash = hashPassword(password);
    const info = db.prepare("INSERT INTO users (email, full_name, organization, password_hash) VALUES (?, ?, ?, ?)").run(cleanEmail, String(full_name || "Water Operator").trim(), String(organization || "Municipal Water Authority").trim(), hash);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(info.lastInsertRowid));
    const token = signToken({ userId: user.id, email: user.email });
    res.status(201).json({ token, user: sanitizeUser(user) });
  });
  app.post("/api/v1/auth/login", (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
      res.status(400).json({ error: "Email and password are required." });
      return;
    }
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: "Invalid email or password." });
      return;
    }
    const token = signToken({ userId: user.id, email: user.email });
    res.json({ token, user: sanitizeUser(user) });
  });
  app.post("/api/v1/auth/demo", (_req, res) => {
    const demoEmail = "operator@aquora.local";
    let user = db.prepare("SELECT * FROM users WHERE email = ?").get(demoEmail);
    if (!user) {
      const hash = hashPassword("AquoraDemoWorkspace2026!");
      const info = db.prepare("INSERT INTO users (email, full_name, organization, role, password_hash) VALUES (?, ?, ?, ?, ?)").run(demoEmail, "Dr. Maya Lin (Demo Operator)", "Metro Water Intelligence Authority", "admin", hash);
      user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(info.lastInsertRowid));
    }
    const dsCount = db.prepare("SELECT COUNT(*) as c FROM datasets WHERE user_id = ?").get(user.id).c;
    if (dsCount === 0) {
      if (fs4.existsSync(samples.globalCsvPath)) {
        ingestCsvIntoDatabase(
          db,
          user.id,
          "Global Water Consumption (2000-2024)",
          "cleaned_global_water_consumption.csv",
          fs4.readFileSync(samples.globalCsvPath, "utf-8")
        );
      }
      if (fs4.existsSync(samples.municipalCsvPath)) {
        ingestCsvIntoDatabase(
          db,
          user.id,
          "Metro Ward Supply & Demand (2023-2025)",
          "municipal_ward_timeseries.csv",
          fs4.readFileSync(samples.municipalCsvPath, "utf-8")
        );
      }
    }
    const token = signToken({ userId: user.id, email: user.email });
    res.json({ token, user: sanitizeUser(user) });
  });
  app.get("/api/v1/auth/me", requireAuth(db), (req, res) => {
    res.json({ user: sanitizeUser(req.user) });
  });
  app.put("/api/v1/auth/settings", requireAuth(db), (req, res) => {
    const user = req.user;
    const {
      full_name,
      organization,
      moderate_threshold_pct,
      high_threshold_pct,
      critical_threshold_pct,
      default_horizon,
      min_essential_pct,
      drift_alert_pct
    } = req.body ?? {};
    const mod = Number(moderate_threshold_pct ?? user.moderate_threshold_pct);
    const high = Number(high_threshold_pct ?? user.high_threshold_pct);
    const crit = Number(critical_threshold_pct ?? user.critical_threshold_pct);
    if (!(mod >= 0 && mod < high && high < crit && crit <= 100)) {
      res.status(400).json({ error: "Thresholds must satisfy 0 <= Moderate < High < Critical <= 100." });
      return;
    }
    const horizon = [7, 15, 30].includes(Number(default_horizon)) ? Number(default_horizon) : user.default_horizon;
    const minEss = Math.max(0, Math.min(100, Number(min_essential_pct ?? user.min_essential_pct)));
    const driftPct = Math.max(1, Math.min(100, Number(drift_alert_pct ?? user.drift_alert_pct)));
    db.prepare(
      `UPDATE users SET
        full_name = ?, organization = ?, moderate_threshold_pct = ?, high_threshold_pct = ?,
        critical_threshold_pct = ?, default_horizon = ?, min_essential_pct = ?, drift_alert_pct = ?
       WHERE id = ?`
    ).run(
      String(full_name ?? user.full_name).trim(),
      String(organization ?? user.organization).trim(),
      mod,
      high,
      crit,
      horizon,
      minEss,
      driftPct,
      user.id
    );
    const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id);
    res.json({ user: sanitizeUser(updated) });
  });
  app.get("/api/v1/datasets", requireAuth(db), (req, res) => {
    const list = db.prepare("SELECT * FROM datasets WHERE user_id = ? ORDER BY is_active DESC, id DESC").all(req.user.id);
    const availableSamples = [
      {
        key: "municipal_ward_timeseries",
        label: "Metro Ward Supply & Demand (2023-2025)",
        description: "36 monthly periods across 8 wards with supply, rainfall, temperature, connections & coordinates.",
        available: fs4.existsSync(samples.municipalCsvPath)
      },
      {
        key: "cleaned_global_water_consumption",
        label: "Global Water Consumption (2000-2024)",
        description: "500 annual country rows with rainfall & groundwater depletion (no supply volume).",
        available: fs4.existsSync(samples.globalCsvPath)
      },
      {
        key: "ward_snapshot_no_dates",
        label: "Cross-Sectional Ward Snapshot (No Timestamps)",
        description: "8 wards without dates; tests automatic disabling of time-series forecasting.",
        available: fs4.existsSync(samples.snapshotCsvPath)
      }
    ];
    res.json({
      datasets: list.map((d) => ({
        ...d,
        is_cleaned: Boolean(d.is_cleaned),
        is_active: Boolean(d.is_active),
        capabilities: JSON.parse(d.capabilities_json || "{}"),
        suitability: JSON.parse(d.suitability_json || "{}"),
        quality_report: JSON.parse(d.quality_report_json || "{}")
      })),
      samples: availableSamples
    });
  });
  app.post("/api/v1/datasets/upload", requireAuth(db), upload.single("file"), (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "No CSV file provided." });
        return;
      }
      const origName = req.file.originalname || "uploaded.csv";
      if (!origName.toLowerCase().endsWith(".csv")) {
        res.status(400).json({ error: "Only .csv files are supported." });
        return;
      }
      const csvText = req.file.buffer.toString("utf-8");
      const dsName = String(req.body?.name || origName.replace(/\.csv$/i, "")).trim();
      const dataset = ingestCsvIntoDatabase(db, req.user.id, dsName, origName, csvText);
      res.status(201).json({
        dataset: {
          ...dataset,
          is_cleaned: Boolean(dataset.is_cleaned),
          is_active: Boolean(dataset.is_active),
          capabilities: JSON.parse(dataset.capabilities_json),
          suitability: JSON.parse(dataset.suitability_json),
          quality_report: JSON.parse(dataset.quality_report_json)
        }
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to process CSV upload." });
    }
  });
  app.post("/api/v1/datasets/import-sample", requireAuth(db), (req, res) => {
    const key = String(req.body?.sample_key || "");
    const map = {
      municipal_ward_timeseries: {
        path: samples.municipalCsvPath,
        name: "Metro Ward Supply & Demand (2023-2025)",
        filename: "municipal_ward_timeseries.csv"
      },
      cleaned_global_water_consumption: {
        path: samples.globalCsvPath,
        name: "Global Water Consumption (2000-2024)",
        filename: "cleaned_global_water_consumption.csv"
      },
      ward_snapshot_no_dates: {
        path: samples.snapshotCsvPath,
        name: "Cross-Sectional Ward Snapshot (No Timestamps)",
        filename: "ward_snapshot_no_dates.csv"
      }
    };
    const chosen = map[key];
    if (!chosen || !fs4.existsSync(chosen.path)) {
      res.status(404).json({ error: "Requested sample dataset not found." });
      return;
    }
    const dataset = ingestCsvIntoDatabase(
      db,
      req.user.id,
      chosen.name,
      chosen.filename,
      fs4.readFileSync(chosen.path, "utf-8")
    );
    res.status(201).json({ dataset });
  });
  app.post("/api/v1/datasets/:id/activate", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    db.prepare("UPDATE datasets SET is_active = 0 WHERE user_id = ?").run(req.user.id);
    db.prepare("UPDATE datasets SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(ds.id);
    res.json({ active_dataset_id: ds.id });
  });
  app.delete("/api/v1/datasets/:id", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    db.prepare("DELETE FROM datasets WHERE id = ? AND user_id = ?").run(ds.id, req.user.id);
    if (ds.is_active) {
      const next = db.prepare("SELECT id FROM datasets WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(req.user.id);
      if (next) db.prepare("UPDATE datasets SET is_active = 1 WHERE id = ?").run(next.id);
    }
    res.json({ deleted: true });
  });
  app.get("/api/v1/datasets/:id", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const ops = db.prepare("SELECT * FROM cleaning_operations WHERE dataset_id = ? ORDER BY id DESC").all(ds.id);
    const { headers, rows } = loadDatasetCsv(ds);
    res.json({
      dataset: {
        ...ds,
        is_cleaned: Boolean(ds.is_cleaned),
        is_active: Boolean(ds.is_active),
        capabilities: JSON.parse(ds.capabilities_json || "{}"),
        suitability: JSON.parse(ds.suitability_json || "{}"),
        quality_report: JSON.parse(ds.quality_report_json || "{}")
      },
      mappings,
      cleaning_operations: ops,
      preview: {
        headers,
        rows: rows.slice(0, 20)
      }
    });
  });
  app.put("/api/v1/datasets/:id/mapping", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    const updates = req.body?.mappings;
    if (!Array.isArray(updates)) {
      res.status(400).json({ error: "Invalid mappings payload." });
      return;
    }
    const updStmt = db.prepare("UPDATE column_mappings SET selected_role = ? WHERE dataset_id = ? AND column_name = ?");
    for (const u of updates) {
      updStmt.run(u.selected_role, ds.id, u.column_name);
    }
    const mappings = getColumnMappings(db, ds.id);
    const { headers, rows } = loadDatasetCsv(ds);
    const analysis = analyzeDataset(headers, rows, mappings);
    db.prepare(
      `UPDATE datasets SET
        frequency = ?, date_min = ?, date_max = ?, localities_count = ?,
        suitability_json = ?, quality_report_json = ?, capabilities_json = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      analysis.suitability.frequency,
      analysis.suitability.date_min,
      analysis.suitability.date_max,
      analysis.suitability.localities_count,
      JSON.stringify(analysis.suitability),
      JSON.stringify(analysis.quality),
      JSON.stringify(analysis.capabilities),
      ds.id
    );
    res.json({
      mappings,
      capabilities: analysis.capabilities,
      suitability: analysis.suitability,
      quality_report: analysis.quality
    });
  });
  app.post("/api/v1/datasets/:id/clean", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    const opts = {
      remove_duplicates: Boolean(req.body?.remove_duplicates ?? true),
      resolve_collisions: Boolean(req.body?.resolve_collisions ?? true),
      imputation_method: req.body?.imputation_method ?? "chronological_ffill",
      outlier_method: req.body?.outlier_method ?? "iqr_cap",
      clamp_negatives: Boolean(req.body?.clamp_negatives ?? true)
    };
    const rawContent = fs4.readFileSync(ds.raw_csv_path, "utf-8");
    const { headers, rows } = parseCsvContent(rawContent);
    const mappings = getColumnMappings(db, ds.id);
    const { cleanedRows, cleanedCsv, operations } = cleanDataset(headers, rows, mappings, opts);
    const { cleanedDir } = getDataDirs();
    const cleanedPath = path3.resolve(cleanedDir, `cleaned_${ds.id}_${safeSlug(ds.original_filename)}`);
    if (!cleanedPath.startsWith(cleanedDir + path3.sep)) {
      res.status(400).json({ error: "Invalid cleaned path." });
      return;
    }
    fs4.writeFileSync(cleanedPath, cleanedCsv, "utf-8");
    const analysis = analyzeDataset(headers, cleanedRows, mappings);
    db.prepare(
      `UPDATE datasets SET
        cleaned_csv_path = ?, cleaned_row_count = ?, is_cleaned = 1,
        frequency = ?, date_min = ?, date_max = ?, localities_count = ?,
        suitability_json = ?, quality_report_json = ?, capabilities_json = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      cleanedPath,
      cleanedRows.length,
      analysis.suitability.frequency,
      analysis.suitability.date_min,
      analysis.suitability.date_max,
      analysis.suitability.localities_count,
      JSON.stringify(analysis.suitability),
      JSON.stringify(analysis.quality),
      JSON.stringify(analysis.capabilities),
      ds.id
    );
    const insOp = db.prepare(
      `INSERT INTO cleaning_operations (dataset_id, user_id, operation_type, parameters_json, rows_before, rows_after, cells_modified, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const op of operations) {
      insOp.run(ds.id, req.user.id, op.operation_type, JSON.stringify(opts), op.rows_before, op.rows_after, op.cells_modified, op.summary);
    }
    const allOps = db.prepare("SELECT * FROM cleaning_operations WHERE dataset_id = ? ORDER BY id DESC").all(ds.id);
    res.json({
      cleaned_row_count: cleanedRows.length,
      quality_report: analysis.quality,
      capabilities: analysis.capabilities,
      suitability: analysis.suitability,
      cleaning_operations: allOps
    });
  });
  app.get("/api/v1/datasets/:id/download/cleaned", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    const targetPath = ds.is_cleaned && ds.cleaned_csv_path && fs4.existsSync(ds.cleaned_csv_path) ? ds.cleaned_csv_path : ds.raw_csv_path;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="cleaned_${safeSlug(ds.original_filename)}"`);
    res.send(fs4.readFileSync(targetPath, "utf-8"));
  });
  app.get("/api/v1/datasets/:id/download/quality-report", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: "Dataset not found." });
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="quality_report_${ds.id}.json"`);
    res.json({
      dataset_name: ds.name,
      is_cleaned: Boolean(ds.is_cleaned),
      quality_report: JSON.parse(ds.quality_report_json || "{}"),
      suitability: JSON.parse(ds.suitability_json || "{}"),
      capabilities: JSON.parse(ds.capabilities_json || "{}")
    });
  });
  app.get("/api/v1/analytics", requireAuth(db), (req, res) => {
    const dsId = req.query.datasetId ? Number(req.query.datasetId) : void 0;
    const ds = getActiveOrOwnedDataset(db, req.user.id, dsId);
    if (!ds) {
      res.status(404).json({ error: "No dataset found. Upload or import a CSV in Data Center." });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const result = computeHistoricalAnalytics(ds, mappings, {
      locality: typeof req.query.locality === "string" ? req.query.locality : void 0,
      dateFrom: typeof req.query.dateFrom === "string" ? req.query.dateFrom : void 0,
      dateTo: typeof req.query.dateTo === "string" ? req.query.dateTo : void 0
    });
    res.json(result);
  });
  app.get("/api/v1/overview", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id);
    if (!ds) {
      res.json({ has_dataset: false });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const analytics = computeHistoricalAnalytics(ds, mappings);
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    const quality = JSON.parse(ds.quality_report_json || "{}");
    const suitability = JSON.parse(ds.suitability_json || "{}");
    const exp = db.prepare(`SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`).get(ds.id, req.user.id);
    let bestModelMetrics = null;
    let forecastSummary = null;
    let localityCountAtRisk = 0;
    let totalShortage = 0;
    if (exp) {
      bestModelMetrics = db.prepare(`SELECT * FROM model_evaluation_results WHERE experiment_id = ? AND is_selected = 1`).get(exp.id);
      const fRows = db.prepare(`SELECT * FROM forecast_outputs WHERE experiment_id = ? AND locality = '__ALL__' AND is_historical = 0 ORDER BY step_index ASC`).all(exp.id);
      if (fRows.length > 0) {
        const mean = fRows.reduce((s, r) => s + r.predicted_demand, 0) / fRows.length;
        const peak = Math.max(...fRows.map((r) => r.predicted_demand));
        forecastSummary = {
          mean: Number(mean.toFixed(2)),
          peak: Number(peak.toFixed(2)),
          steps: fRows.slice(0, 15)
        };
      }
      const locRows = db.prepare(`SELECT risk_level, estimated_shortage FROM locality_summaries WHERE experiment_id = ?`).all(exp.id);
      localityCountAtRisk = locRows.filter((r) => ["Moderate", "High", "Critical"].includes(r.risk_level)).length;
      totalShortage = Number(locRows.reduce((s, r) => s + (r.estimated_shortage ?? 0), 0).toFixed(2));
    }
    const latestOpt = db.prepare(`SELECT * FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`).get(ds.id, req.user.id) ?? null;
    const recs = db.prepare(`SELECT * FROM recommendations WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC LIMIT 5`).all(ds.id, req.user.id);
    res.json({
      has_dataset: true,
      dataset: {
        id: ds.id,
        name: ds.name,
        row_count: ds.cleaned_row_count ?? ds.row_count,
        is_cleaned: Boolean(ds.is_cleaned),
        frequency: ds.frequency,
        date_min: ds.date_min,
        date_max: ds.date_max,
        localities_count: ds.localities_count,
        completeness_score_pct: quality.completeness_score_pct
      },
      capabilities,
      suitability,
      analytics_kpis: analytics.kpis,
      trend_series: analytics.trend_series,
      experiment: exp ? {
        id: exp.id,
        best_model_name: exp.best_model_name,
        horizon: exp.horizon,
        created_at: exp.created_at,
        metrics: bestModelMetrics,
        forecast_summary: forecastSummary
      } : null,
      shortage_overview: {
        at_risk_localities: localityCountAtRisk,
        total_estimated_shortage: totalShortage,
        supply_observed: capabilities.actual_shortage_assessment?.enabled ?? false
      },
      latest_optimization: latestOpt,
      recommendations: recs
    });
  });
  app.post("/api/v1/forecasts/run", requireAuth(db), (req, res) => {
    const user = req.user;
    const dsId = req.body?.datasetId ? Number(req.body.datasetId) : void 0;
    const ds = getActiveOrOwnedDataset(db, user.id, dsId);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    const suitability = JSON.parse(ds.suitability_json || "{}");
    if (!capabilities.time_series_forecasting?.enabled) {
      res.status(422).json({
        error: capabilities.time_series_forecasting?.reason || "Time-series forecasting is disabled for this dataset."
      });
      return;
    }
    const horizon = [7, 15, 30].includes(Number(req.body?.horizon)) ? Number(req.body.horizon) : user.default_horizon;
    const targetLocality = typeof req.body?.targetLocality === "string" && req.body.targetLocality ? req.body.targetLocality : "__ALL__";
    const { rows } = loadDatasetCsv(ds);
    const mappings = getColumnMappings(db, ds.id);
    const extracted = extractTimeSeriesFromRows(rows, mappings, targetLocality);
    let runResult;
    try {
      runResult = runForecastingPipeline(extracted.series, {
        frequency: suitability.frequency,
        horizon,
        exogenousColumns: extracted.exogenousCols
      });
    } catch (err) {
      res.status(422).json({ error: err instanceof Error ? err.message : "Forecasting failed." });
      return;
    }
    const expInfo = db.prepare(
      `INSERT INTO forecast_experiments (
          dataset_id, user_id, target_locality, horizon, frequency, best_model_name,
          features_used_json, exogenous_supported_json, lstm_status_json, validation_notes, explainability_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ds.id,
      user.id,
      targetLocality,
      horizon,
      suitability.frequency,
      runResult.best_model_name,
      JSON.stringify(runResult.features_used),
      JSON.stringify(runResult.exogenous_supported),
      JSON.stringify(runResult.lstm_status),
      runResult.validation_notes,
      JSON.stringify(runResult.explainability)
    );
    const experimentId = Number(expInfo.lastInsertRowid);
    const insModel = db.prepare(
      `INSERT INTO model_evaluation_results (
        experiment_id, model_name, is_multivariate, is_selected,
        val_mae, val_rmse, val_wape, val_mape, val_r2,
        test_mae, test_rmse, test_wape, test_mape, test_r2,
        hyperparams_json, actual_vs_predicted_json, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const m of runResult.models) {
      insModel.run(
        experimentId,
        m.model_name,
        m.is_multivariate ? 1 : 0,
        m.is_selected ? 1 : 0,
        m.val_metrics.mae,
        m.val_metrics.rmse,
        m.val_metrics.wape,
        m.val_metrics.mape,
        m.val_metrics.r2,
        m.test_metrics.mae,
        m.test_metrics.rmse,
        m.test_metrics.wape,
        m.test_metrics.mape,
        m.test_metrics.r2,
        JSON.stringify(m.hyperparams),
        JSON.stringify(m.actual_vs_predicted),
        m.status,
        m.notes
      );
    }
    const insOut = db.prepare(
      `INSERT INTO forecast_outputs (
        experiment_id, dataset_id, locality, step_index, period_label,
        predicted_demand, lower_pi, upper_pi, uncertainty_width, is_historical, actual_value
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    runResult.historical_series.forEach((hPt, idx) => {
      insOut.run(experimentId, ds.id, targetLocality, -(runResult.historical_series.length - idx), hPt.period, hPt.actual, hPt.actual, hPt.actual, 0, 1, hPt.actual);
    });
    for (const fPt of runResult.future_forecasts) {
      insOut.run(
        experimentId,
        ds.id,
        targetLocality,
        fPt.step_index,
        fPt.period_label,
        fPt.predicted_demand,
        fPt.lower_pi,
        fPt.upper_pi,
        fPt.uncertainty_width,
        0,
        null
      );
    }
    const supplyRows = db.prepare("SELECT locality, available_supply FROM supply_configurations WHERE dataset_id = ? AND user_id = ?").all(ds.id, user.id);
    const supplyOverrides = new Map(supplyRows.map((s) => [s.locality, s.available_supply]));
    let localitySummaries = [];
    if (capabilities.locality_forecasting?.enabled) {
      localitySummaries = computeLocalityIntelligence(ds, mappings, user, horizon, supplyOverrides);
      const insLoc = db.prepare(
        `INSERT INTO locality_summaries (
          experiment_id, dataset_id, locality, observation_count, forecast_status, limitation_reason,
          best_model, historical_mean, historical_latest, forecast_mean, forecast_peak, growth_pct,
          z_score_anomaly, is_unusually_high, available_supply, supply_is_observed,
          estimated_shortage, deficit_pct, risk_level, priority_rank, latitude, longitude, explainability_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insShort = db.prepare(
        `INSERT INTO shortage_assessments (
          experiment_id, dataset_id, user_id, locality, forecasted_demand, available_supply,
          estimated_shortage, deficit_pct, risk_classification, assessment_mode, uncertainty_margin, recommended_intervention
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const loc of localitySummaries) {
        insLoc.run(
          experimentId,
          ds.id,
          loc.locality,
          loc.observation_count,
          loc.forecast_status,
          loc.limitation_reason,
          loc.best_model,
          loc.historical_mean,
          loc.historical_latest,
          loc.forecast_mean,
          loc.forecast_peak,
          loc.growth_pct,
          loc.z_score_anomaly,
          loc.is_unusually_high ? 1 : 0,
          loc.available_supply,
          loc.supply_is_observed ? 1 : 0,
          loc.estimated_shortage,
          loc.deficit_pct,
          loc.risk_level,
          loc.priority_rank,
          loc.latitude,
          loc.longitude,
          JSON.stringify(loc.explainability ?? {})
        );
        for (const fPt of loc.forecast_steps) {
          insOut.run(
            experimentId,
            ds.id,
            loc.locality,
            fPt.step_index,
            fPt.period_label,
            fPt.predicted_demand,
            fPt.lower_pi,
            fPt.upper_pi,
            fPt.uncertainty_width,
            0,
            null
          );
        }
        if (loc.forecast_mean !== null) {
          const avgHalfWidth = loc.forecast_steps.length > 0 ? Number((loc.forecast_steps.reduce((s, f) => s + f.uncertainty_width / 2, 0) / loc.forecast_steps.length).toFixed(3)) : 0;
          const intervention = loc.risk_level === "Critical" ? "Immediate priority allocation boost + pressure-zone rationing." : loc.risk_level === "High" ? "Rebalance supply via Distribution Optimizer + NRW leak audit." : loc.risk_level === "Moderate" ? "Monitor peak-period draw and prepare demand advisories." : loc.available_supply === null ? "Supply data unavailable; configure supply to evaluate deficit." : "Maintain baseline distribution schedule.";
          insShort.run(
            experimentId,
            ds.id,
            user.id,
            loc.locality,
            loc.forecast_mean,
            loc.available_supply,
            loc.estimated_shortage,
            loc.deficit_pct,
            loc.risk_level,
            loc.available_supply === null ? "unavailable" : loc.supply_is_observed ? "observed" : "simulated",
            avgHalfWidth,
            intervention
          );
        }
      }
    }
    const bestTestWape = runResult.models.find((m) => m.is_selected)?.test_metrics.wape ?? null;
    const recs = buildGroundedRecommendations(
      ds,
      { best_model_name: runResult.best_model_name, horizon, test_wape: bestTestWape },
      localitySummaries
    );
    db.prepare("DELETE FROM recommendations WHERE dataset_id = ? AND user_id = ?").run(ds.id, user.id);
    const insRec = db.prepare(
      `INSERT INTO recommendations (
        dataset_id, experiment_id, user_id, locality, category, finding, supporting_data,
        why_it_matters, recommended_action, urgency, reliability
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of recs) {
      insRec.run(ds.id, experimentId, user.id, r.locality, r.category, r.finding, r.supporting_data, r.why_it_matters, r.recommended_action, r.urgency, r.reliability);
    }
    res.status(201).json({ experiment_id: experimentId, ...runResult, locality_count: localitySummaries.length });
  });
  app.get("/api/v1/forecasts/latest", requireAuth(db), (req, res) => {
    const dsId = req.query.datasetId ? Number(req.query.datasetId) : void 0;
    const ds = getActiveOrOwnedDataset(db, req.user.id, dsId);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    const suitability = JSON.parse(ds.suitability_json || "{}");
    const exp = db.prepare(`SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`).get(ds.id, req.user.id);
    if (!exp) {
      res.json({
        has_experiment: false,
        capabilities,
        suitability
      });
      return;
    }
    const models = db.prepare("SELECT * FROM model_evaluation_results WHERE experiment_id = ? ORDER BY id ASC").all(exp.id);
    const outputs = db.prepare("SELECT * FROM forecast_outputs WHERE experiment_id = ? ORDER BY locality ASC, step_index ASC").all(exp.id);
    const localities = db.prepare("SELECT * FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC").all(exp.id);
    const recommendations = db.prepare("SELECT * FROM recommendations WHERE experiment_id = ? ORDER BY id ASC").all(exp.id);
    res.json({
      has_experiment: true,
      capabilities,
      suitability,
      experiment: {
        id: exp.id,
        target_locality: exp.target_locality,
        horizon: exp.horizon,
        frequency: exp.frequency,
        best_model_name: exp.best_model_name,
        features_used: JSON.parse(exp.features_used_json || "[]"),
        exogenous_supported: JSON.parse(exp.exogenous_supported_json || "[]"),
        lstm_status: JSON.parse(exp.lstm_status_json || "{}"),
        validation_notes: exp.validation_notes,
        explainability: JSON.parse(exp.explainability_json || "{}"),
        created_at: exp.created_at
      },
      models: models.map((m) => ({
        ...m,
        is_multivariate: Boolean(m.is_multivariate),
        is_selected: Boolean(m.is_selected),
        hyperparams: JSON.parse(String(m.hyperparams_json || "{}")),
        actual_vs_predicted: JSON.parse(String(m.actual_vs_predicted_json || "[]"))
      })),
      historical_series: outputs.filter((o) => o.locality === exp.target_locality && o.is_historical === 1),
      future_forecasts: outputs.filter((o) => o.locality === exp.target_locality && o.is_historical === 0),
      locality_forecasts: outputs.filter((o) => o.locality !== exp.target_locality && o.is_historical === 0),
      localities: localities.map((l) => ({
        ...l,
        is_unusually_high: Boolean(l.is_unusually_high),
        supply_is_observed: Boolean(l.supply_is_observed),
        explainability: JSON.parse(String(l.explainability_json || "{}"))
      })),
      recommendations
    });
  });
  app.get("/api/v1/shortages", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    const exp = db.prepare("SELECT id, best_model_name, horizon FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    const assessments = exp ? db.prepare("SELECT * FROM shortage_assessments WHERE experiment_id = ? ORDER BY COALESCE(deficit_pct, -1) DESC").all(exp.id) : [];
    const supplyConfigs = db.prepare("SELECT * FROM supply_configurations WHERE dataset_id = ? AND user_id = ?").all(ds.id, user.id);
    res.json({
      dataset_name: ds.name,
      has_observed_supply: capabilities.actual_shortage_assessment?.enabled ?? false,
      supply_capability_reason: capabilities.actual_shortage_assessment?.reason ?? "",
      thresholds: {
        moderate: user.moderate_threshold_pct,
        high: user.high_threshold_pct,
        critical: user.critical_threshold_pct
      },
      experiment: exp ?? null,
      assessments,
      supply_configs: supplyConfigs
    });
  });
  app.post("/api/v1/shortages/supply-config", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const entries = req.body?.entries;
    if (!Array.isArray(entries) || entries.length === 0) {
      res.status(400).json({ error: "Provide at least one locality supply configuration." });
      return;
    }
    const upsert = db.prepare(
      `INSERT INTO supply_configurations (dataset_id, user_id, locality, available_supply, min_essential_supply, priority_weight, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'simulated_user_config', datetime('now'))
       ON CONFLICT(dataset_id, user_id, locality) DO UPDATE SET
         available_supply = excluded.available_supply,
         min_essential_supply = excluded.min_essential_supply,
         priority_weight = excluded.priority_weight,
         source = 'simulated_user_config',
         updated_at = datetime('now')`
    );
    const supplyMap = /* @__PURE__ */ new Map();
    for (const e of entries) {
      const sup = Math.max(0, Number(e.available_supply));
      const minE = Math.max(0, Number(e.min_essential_supply ?? sup * (user.min_essential_pct / 100)));
      const pw = Math.max(0.1, Number(e.priority_weight ?? 1));
      upsert.run(ds.id, user.id, e.locality, sup, minE, pw);
      supplyMap.set(e.locality, sup);
    }
    const exp = db.prepare("SELECT id FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    if (exp) {
      const locs = db.prepare("SELECT id, locality, forecast_mean FROM locality_summaries WHERE experiment_id = ?").all(exp.id);
      const updLoc = db.prepare(
        `UPDATE locality_summaries SET available_supply = ?, supply_is_observed = 0, estimated_shortage = ?, deficit_pct = ?, risk_level = ? WHERE id = ?`
      );
      const updShort = db.prepare(
        `UPDATE shortage_assessments SET available_supply = ?, estimated_shortage = ?, deficit_pct = ?, risk_classification = ?, assessment_mode = 'simulated' WHERE experiment_id = ? AND locality = ?`
      );
      for (const l of locs) {
        const sup = supplyMap.get(l.locality);
        if (sup !== void 0 && l.forecast_mean !== null) {
          const shortage = Number(Math.max(0, l.forecast_mean - sup).toFixed(3));
          const defPct = l.forecast_mean > 1e-6 ? Number((shortage / l.forecast_mean * 100).toFixed(2)) : 0;
          const risk = classifyShortageRisk(defPct, user);
          updLoc.run(sup, shortage, defPct, risk, l.id);
          updShort.run(sup, shortage, defPct, risk, exp.id, l.locality);
        }
      }
    }
    res.json({ updated: entries.length, mode: "simulated" });
  });
  app.post("/api/v1/optimizer/run", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    if (!capabilities.distribution_optimization?.enabled) {
      res.status(422).json({
        error: capabilities.distribution_optimization?.reason || "Distribution optimization disabled for this dataset."
      });
      return;
    }
    const exp = db.prepare("SELECT id, best_model_name, horizon FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    let localityInputs = [];
    if (exp) {
      const locs = db.prepare("SELECT * FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC").all(exp.id);
      localityInputs = locs.map((l) => {
        const demand = l.forecast_mean ?? l.historical_mean;
        return {
          locality: l.locality,
          projected_demand: demand,
          current_supply: l.available_supply,
          min_essential_supply: Number((demand * (user.min_essential_pct / 100)).toFixed(3)),
          priority_weight: 1
        };
      });
    } else {
      const mappings = getColumnMappings(db, ds.id);
      const analytics = computeHistoricalAnalytics(ds, mappings);
      localityInputs = analytics.locality_breakdown.map((l) => ({
        locality: l.locality,
        projected_demand: l.avg_consumption,
        current_supply: l.avg_supply,
        min_essential_supply: Number((l.avg_consumption * (user.min_essential_pct / 100)).toFixed(3)),
        priority_weight: 1
      }));
    }
    const overrides = req.body?.localities;
    if (Array.isArray(overrides)) {
      const oMap = new Map(overrides.map((o) => [o.locality, o]));
      localityInputs = localityInputs.map((inp) => {
        const ov = oMap.get(inp.locality);
        if (!ov) return inp;
        return {
          ...inp,
          priority_weight: ov.priority_weight !== void 0 ? Number(ov.priority_weight) : inp.priority_weight,
          min_essential_supply: ov.min_essential_supply !== void 0 ? Number(ov.min_essential_supply) : inp.min_essential_supply
        };
      });
    }
    const defaultSupply = localityInputs.reduce((s, r) => s + (r.current_supply ?? r.projected_demand * 0.9), 0);
    const totalAvailableSupply = req.body?.totalAvailableSupply !== void 0 ? Number(req.body.totalAvailableSupply) : Number(defaultSupply.toFixed(2));
    const allowSurplus = Boolean(req.body?.allowSurplusAboveDemand ?? false);
    const scenarioName = String(req.body?.scenarioName || `Allocation Plan (${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)})`).trim();
    const result = solveWaterAllocationLP(localityInputs, totalAvailableSupply, {
      allowSurplusAboveDemand: allowSurplus,
      hasPhysicalPipeConstraints: false
    });
    const info = db.prepare(
      `INSERT INTO allocation_scenarios (
          dataset_id, experiment_id, user_id, scenario_name, total_available_supply,
          total_projected_demand, shortage_before, shortage_after, improvement_pct,
          solver_status, assumptions_note, explanation, allocations_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ds.id,
      exp?.id ?? null,
      user.id,
      scenarioName,
      result.total_available_supply,
      result.total_projected_demand,
      result.total_shortage_before ?? 0,
      result.total_shortage_after,
      result.improvement_pct ?? 0,
      result.solver_status,
      result.assumptions_note,
      result.explanation,
      JSON.stringify(result.allocations)
    );
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      scenario_name: scenarioName,
      shortage_before: result.total_shortage_before ?? 0,
      shortage_after: result.total_shortage_after,
      ...result
    });
  });
  app.get("/api/v1/optimizer/scenarios", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const rows = db.prepare("SELECT * FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15").all(ds.id, req.user.id);
    res.json({
      scenarios: rows.map((r) => ({
        ...r,
        allocations: JSON.parse(String(r.allocations_json || "[]"))
      }))
    });
  });
  app.post("/api/v1/simulations/run", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    const suitability = JSON.parse(ds.suitability_json || "{}");
    const exp = db.prepare("SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    if (!exp) {
      res.status(422).json({ error: "Run Demand Forecasting first before executing What-If simulations." });
      return;
    }
    const baseForecastRows = db.prepare("SELECT period_label, predicted_demand FROM forecast_outputs WHERE experiment_id = ? AND locality = ? AND is_historical = 0 ORDER BY step_index ASC").all(exp.id, exp.target_locality);
    const baseMean = baseForecastRows.reduce((s, r) => s + r.predicted_demand, 0) / Math.max(1, baseForecastRows.length);
    const demandMultiplierPct = Number(req.body?.demandMultiplierPct ?? 0);
    const supplyAdjustmentPct = Number(req.body?.supplyAdjustmentPct ?? 0);
    const rainfallDeltaPct = Number(req.body?.rainfallDeltaPct ?? 0);
    const temperatureDeltaC = Number(req.body?.temperatureDeltaC ?? 0);
    const scenarioName = String(req.body?.scenarioName || "What-If Stress Scenario").trim();
    const mappings = getColumnMappings(db, ds.id);
    const { rows } = loadDatasetCsv(ds);
    const extracted = extractTimeSeriesFromRows(rows, mappings, exp.target_locality);
    const rainCol = mappings.find((m) => m.selected_role === "rainfall")?.column_name ?? null;
    const tempCol = mappings.find((m) => m.selected_role === "temperature")?.column_name ?? null;
    const observedSupply = extracted.supplySeries.length > 0 ? extracted.supplySeries[extracted.supplySeries.length - 1].supply : null;
    const baseSupply = req.body?.hypotheticalSupply !== void 0 && req.body.hypotheticalSupply !== null ? Number(req.body.hypotheticalSupply) : observedSupply;
    const weatherModified = Math.abs(rainfallDeltaPct) > 0.01 && Boolean(rainCol) || Math.abs(temperatureDeltaC) > 0.01 && Boolean(tempCol);
    const canModelWeather = Boolean(capabilities.weather_multivariate?.enabled) && weatherModified && exp.best_model_name.includes("Multivariate");
    let simulationMode = "rule_based";
    let modifiedSeries = [];
    let explanation = "";
    if (canModelWeather) {
      simulationMode = "model_based";
      const exogOverrides = {};
      const lastPt = extracted.series[extracted.series.length - 1];
      if (rainCol && lastPt && Number.isFinite(lastPt.exogenous[rainCol])) {
        exogOverrides[rainCol] = Math.max(0, lastPt.exogenous[rainCol] * (1 + rainfallDeltaPct / 100));
      }
      if (tempCol && lastPt && Number.isFinite(lastPt.exogenous[tempCol])) {
        exogOverrides[tempCol] = lastPt.exogenous[tempCol] + temperatureDeltaC;
      }
      const rerun = runForecastingPipeline(extracted.series, {
        frequency: suitability.frequency,
        horizon: exp.horizon,
        exogenousColumns: extracted.exogenousCols,
        exogenousOverrides: exogOverrides
      });
      const factor = 1 + demandMultiplierPct / 100;
      modifiedSeries = baseForecastRows.map((b, i) => ({
        period: b.period_label,
        baseline: Number(b.predicted_demand.toFixed(2)),
        modified: Number(((rerun.future_forecasts[i]?.predicted_demand ?? b.predicted_demand) * factor).toFixed(2))
      }));
      explanation = `Model-based scenario: re-ran multivariate forecasting model with updated weather covariates${demandMultiplierPct !== 0 ? ` and ${demandMultiplierPct >= 0 ? "+" : ""}${demandMultiplierPct}% demand adjustment` : ""}.`;
    } else {
      simulationMode = "rule_based";
      const factor = 1 + demandMultiplierPct / 100;
      modifiedSeries = baseForecastRows.map((b) => ({
        period: b.period_label,
        baseline: Number(b.predicted_demand.toFixed(2)),
        modified: Number(Math.max(0, b.predicted_demand * factor).toFixed(2))
      }));
      explanation = weatherModified ? `Rule-based mathematical simulation: active model (${exp.best_model_name}) does not use weather covariates or weather changes were disabled; applied ${demandMultiplierPct >= 0 ? "+" : ""}${demandMultiplierPct}% demand scaling.` : `Rule-based mathematical simulation: applied ${demandMultiplierPct >= 0 ? "+" : ""}${demandMultiplierPct}% demand adjustment and ${supplyAdjustmentPct >= 0 ? "+" : ""}${supplyAdjustmentPct}% supply adjustment.`;
    }
    const modMean = modifiedSeries.reduce((s, r) => s + r.modified, 0) / Math.max(1, modifiedSeries.length);
    const modSupply = baseSupply !== null ? Number(Math.max(0, baseSupply * (1 + supplyAdjustmentPct / 100)).toFixed(3)) : null;
    const baseShortage = baseSupply !== null ? Number(Math.max(0, baseMean - baseSupply).toFixed(3)) : null;
    const modShortage = modSupply !== null ? Number(Math.max(0, modMean - modSupply).toFixed(3)) : null;
    const baseDefPct = baseShortage !== null && baseMean > 1e-6 ? baseShortage / baseMean * 100 : null;
    const modDefPct = modShortage !== null && modMean > 1e-6 ? modShortage / modMean * 100 : null;
    const baseRisk = classifyShortageRisk(baseDefPct, user);
    const modRisk = classifyShortageRisk(modDefPct, user);
    const info = db.prepare(
      `INSERT INTO simulation_results (
          dataset_id, experiment_id, user_id, scenario_name, simulation_mode, parameters_json,
          baseline_demand, modified_demand, available_supply, baseline_shortage, modified_shortage,
          baseline_risk, modified_risk, series_json, explanation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ds.id,
      exp.id,
      user.id,
      scenarioName,
      simulationMode,
      JSON.stringify({ demandMultiplierPct, supplyAdjustmentPct, rainfallDeltaPct, temperatureDeltaC, baseSupply }),
      Number(baseMean.toFixed(3)),
      Number(modMean.toFixed(3)),
      modSupply,
      baseShortage,
      modShortage,
      baseRisk,
      modRisk,
      JSON.stringify(modifiedSeries),
      explanation
    );
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      scenario_name: scenarioName,
      simulation_mode: simulationMode,
      baseline_demand: Number(baseMean.toFixed(3)),
      modified_demand: Number(modMean.toFixed(3)),
      demand_delta: Number((modMean - baseMean).toFixed(3)),
      available_supply: modSupply,
      supply_is_observed: observedSupply !== null && (req.body?.hypotheticalSupply === void 0 || req.body?.hypotheticalSupply === null),
      baseline_shortage: baseShortage,
      modified_shortage: modShortage,
      baseline_risk: baseRisk,
      modified_risk: modRisk,
      series: modifiedSeries,
      explanation
    });
  });
  app.get("/api/v1/simulations", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const rows = db.prepare("SELECT * FROM simulation_results WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15").all(ds.id, req.user.id);
    res.json({
      simulations: rows.map((r) => ({
        ...r,
        parameters: JSON.parse(String(r.parameters_json || "{}")),
        series: JSON.parse(String(r.series_json || "[]"))
      }))
    });
  });
  app.get("/api/v1/recommendations", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const recs = db.prepare("SELECT * FROM recommendations WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC").all(ds.id, req.user.id);
    res.json({ recommendations: recs });
  });
  app.get("/api/v1/monitoring", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const records = db.prepare("SELECT * FROM monitoring_records WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC").all(ds.id, user.id);
    const { rows } = loadDatasetCsv(ds);
    const mappings = getColumnMappings(db, ds.id);
    const extracted = extractTimeSeriesFromRows(rows, mappings, "__ALL__");
    const histVals = extracted.series.map((s) => s.value);
    const driftSummary = evaluateMonitoringDrift(histVals, records, user.drift_alert_pct);
    res.json({
      dataset_name: ds.name,
      alert_threshold_pct: user.drift_alert_pct,
      drift_summary: driftSummary,
      records: [...records].reverse()
    });
  });
  app.post("/api/v1/monitoring/observations", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const periodLabel = String(req.body?.period_label || "").trim();
    const locality = String(req.body?.locality || "__ALL__").trim() || "__ALL__";
    const actualConsumption = Number(req.body?.actual_consumption);
    const actualSupply = req.body?.actual_supply !== void 0 && req.body.actual_supply !== "" && req.body.actual_supply !== null ? Number(req.body.actual_supply) : null;
    if (!periodLabel || !Number.isFinite(actualConsumption) || actualConsumption < 0) {
      res.status(400).json({ error: "Valid period label and non-negative actual consumption are required." });
      return;
    }
    const exp = db.prepare("SELECT id FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    let predicted = null;
    if (exp) {
      const match = db.prepare("SELECT predicted_demand FROM forecast_outputs WHERE experiment_id = ? AND locality = ? AND period_label = ? AND is_historical = 0 LIMIT 1").get(exp.id, locality, periodLabel);
      if (match) {
        predicted = match.predicted_demand;
      } else {
        const firstStep = db.prepare("SELECT predicted_demand FROM forecast_outputs WHERE experiment_id = ? AND locality = ? AND is_historical = 0 ORDER BY step_index ASC LIMIT 1").get(exp.id, locality);
        predicted = firstStep?.predicted_demand ?? null;
      }
    }
    const absError = predicted !== null ? Number(Math.abs(actualConsumption - predicted).toFixed(4)) : null;
    const pctError = predicted !== null && actualConsumption > 1e-6 ? Number((Math.abs(actualConsumption - predicted) / actualConsumption * 100).toFixed(2)) : null;
    const isAlert = pctError !== null && pctError > user.drift_alert_pct;
    const info = db.prepare(
      `INSERT INTO monitoring_records (
          dataset_id, experiment_id, user_id, period_label, locality, predicted_demand,
          actual_consumption, actual_supply, abs_error, pct_error, drift_status, drift_type, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ds.id,
      exp?.id ?? null,
      user.id,
      periodLabel,
      locality,
      predicted,
      actualConsumption,
      actualSupply,
      absError,
      pctError,
      isAlert ? "alert" : "normal",
      isAlert ? "performance_deterioration" : "none",
      req.body?.notes ? String(req.body.notes) : null
    );
    res.status(201).json({ id: Number(info.lastInsertRowid), abs_error: absError, pct_error: pctError, alert: isAlert });
  });
  app.post("/api/v1/monitoring/retrain", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const tsCol = mappings.find((m) => m.selected_role === "timestamp")?.column_name;
    const consCol = mappings.find((m) => m.selected_role === "consumption" || m.selected_role === "demand")?.column_name;
    if (!tsCol || !consCol) {
      res.status(422).json({ error: "Cannot retrain: dataset lacks timestamp or consumption mapping." });
      return;
    }
    const records = db.prepare("SELECT * FROM monitoring_records WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC").all(ds.id, user.id);
    if (records.length === 0) {
      res.status(400).json({ error: "No new monitoring observations to incorporate into retraining." });
      return;
    }
    const { headers, rows } = loadDatasetCsv(ds);
    const locCol = mappings.find((m) => m.selected_role === "locality")?.column_name;
    const supCol = mappings.find((m) => m.selected_role === "supply")?.column_name;
    for (const rec of records) {
      const newRow = {};
      for (const h of headers) newRow[h] = "";
      newRow[tsCol] = rec.period_label.length === 7 ? `${rec.period_label}-01` : rec.period_label.length === 4 ? `${rec.period_label}-01-01` : rec.period_label;
      newRow[consCol] = String(rec.actual_consumption);
      if (locCol && rec.locality !== "__ALL__") newRow[locCol] = rec.locality;
      if (supCol && rec.actual_supply !== null) newRow[supCol] = String(rec.actual_supply);
      rows.push(newRow);
    }
    const { cleanedDir } = getDataDirs();
    const updatedCleanedPath = path3.resolve(cleanedDir, `retrained_${ds.id}_${safeSlug(ds.original_filename)}`);
    fs4.writeFileSync(updatedCleanedPath, serializeCsvContent(headers, rows), "utf-8");
    const analysis = analyzeDataset(headers, rows, mappings);
    db.prepare(
      `UPDATE datasets SET
        cleaned_csv_path = ?, cleaned_row_count = ?, is_cleaned = 1,
        date_max = ?, quality_report_json = ?, suitability_json = ?, capabilities_json = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      updatedCleanedPath,
      rows.length,
      analysis.suitability.date_max,
      JSON.stringify(analysis.quality),
      JSON.stringify(analysis.suitability),
      JSON.stringify(analysis.capabilities),
      ds.id
    );
    res.json({
      retrained_rows_added: records.length,
      new_row_count: rows.length,
      message: "Monitoring observations incorporated into working dataset. Run Demand Forecasting to refresh predictions."
    });
  });
  app.get("/api/v1/assistant/messages", requireAuth(db), (req, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user.id);
    const msgs = db.prepare("SELECT * FROM assistant_messages WHERE user_id = ? AND (dataset_id = ? OR dataset_id IS NULL) ORDER BY id ASC LIMIT 50").all(req.user.id, ds?.id ?? null);
    res.json({ messages: msgs });
  });
  app.post("/api/v1/assistant/query", requireAuth(db), async (req, res) => {
    const user = req.user;
    const question = String(req.body?.question || "").trim();
    if (!question) {
      res.status(400).json({ error: "Question cannot be empty." });
      return;
    }
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "Upload or select a dataset first so the assistant has grounded data." });
      return;
    }
    db.prepare("INSERT INTO assistant_messages (user_id, dataset_id, role, content, mode) VALUES (?, ?, ?, ?, ?)").run(user.id, ds.id, "user", question, "user");
    const { answer, mode } = await queryGroundedAssistant(db, user, ds, question);
    db.prepare("INSERT INTO assistant_messages (user_id, dataset_id, role, content, mode) VALUES (?, ?, ?, ?, ?)").run(user.id, ds.id, "assistant", answer, mode);
    res.json({ answer, mode });
  });
  app.get("/api/v1/reports/summary", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const analytics = computeHistoricalAnalytics(ds, mappings);
    const quality = JSON.parse(ds.quality_report_json || "{}");
    const suitability = JSON.parse(ds.suitability_json || "{}");
    const capabilities = JSON.parse(ds.capabilities_json || "{}");
    const exp = db.prepare("SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    const models = exp ? db.prepare("SELECT model_name, is_multivariate, is_selected, val_mae, val_rmse, val_wape, test_mae, test_rmse, test_wape, test_r2, status, notes FROM model_evaluation_results WHERE experiment_id = ?").all(exp.id) : [];
    const forecasts = exp ? db.prepare("SELECT period_label, predicted_demand, lower_pi, upper_pi FROM forecast_outputs WHERE experiment_id = ? AND locality = '__ALL__' AND is_historical = 0 ORDER BY step_index ASC").all(exp.id) : [];
    const localities = exp ? db.prepare("SELECT locality, forecast_status, historical_mean, forecast_mean, growth_pct, available_supply, estimated_shortage, deficit_pct, risk_level, priority_rank FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC").all(exp.id) : [];
    const optimization = db.prepare("SELECT * FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    const recommendations = db.prepare("SELECT locality, category, finding, supporting_data, recommended_action, urgency, reliability FROM recommendations WHERE dataset_id = ? AND user_id = ?").all(ds.id, user.id);
    res.json({
      generated_at: (/* @__PURE__ */ new Date()).toISOString(),
      organization: user.organization,
      operator: user.full_name,
      dataset: {
        name: ds.name,
        rows: ds.cleaned_row_count ?? ds.row_count,
        frequency: ds.frequency,
        date_range: ds.date_min && ds.date_max ? `${ds.date_min} to ${ds.date_max}` : "N/A",
        is_cleaned: Boolean(ds.is_cleaned)
      },
      quality,
      suitability,
      capabilities,
      historical_kpis: analytics.kpis,
      experiment: exp ?? null,
      models,
      forecasts,
      localities,
      optimization: optimization ? { ...optimization, allocations: JSON.parse(String(optimization.allocations_json || "[]")) } : null,
      recommendations
    });
  });
  app.get("/api/v1/reports/export/csv", requireAuth(db), (req, res) => {
    const user = req.user;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: "No active dataset found." });
      return;
    }
    const exp = db.prepare("SELECT id, best_model_name FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1").get(ds.id, user.id);
    const lines = [];
    lines.push(`AQUORA Analytical Report,${ds.name},${(/* @__PURE__ */ new Date()).toISOString()}`);
    if (exp) {
      lines.push("");
      lines.push("Period,Predicted Demand,Lower PI,Upper PI");
      const fRows = db.prepare("SELECT period_label, predicted_demand, lower_pi, upper_pi FROM forecast_outputs WHERE experiment_id = ? AND locality = '__ALL__' AND is_historical = 0 ORDER BY step_index ASC").all(exp.id);
      for (const r of fRows) {
        lines.push(`${r.period_label},${r.predicted_demand},${r.lower_pi},${r.upper_pi}`);
      }
      const lRows = db.prepare("SELECT locality, historical_mean, forecast_mean, available_supply, estimated_shortage, deficit_pct, risk_level, priority_rank FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC").all(exp.id);
      if (lRows.length > 0) {
        lines.push("");
        lines.push("Rank,Locality,Historical Mean,Forecast Mean,Available Supply,Estimated Shortage,Deficit %,Risk Level");
        for (const l of lRows) {
          lines.push(`${l.priority_rank},"${l.locality}",${l.historical_mean},${l.forecast_mean ?? ""},${l.available_supply ?? ""},${l.estimated_shortage ?? ""},${l.deficit_pct ?? ""},${l.risk_level}`);
        }
      }
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="aquora_report_${ds.id}.csv"`);
    res.send(lines.join("\n"));
  });
  return app;
}

// server/vercelEntry.ts
var appPromise = null;
function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = await initDatabaseAsync();
      return createApiApp(db);
    })();
  }
  return appPromise;
}
async function handler(req, res) {
  try {
    if (typeof req.url === "string" && req.url.startsWith("/api/index")) {
      const parsed = new URL(req.url, "http://localhost");
      const vpath = parsed.searchParams.get("__vpath");
      if (vpath !== null) {
        parsed.searchParams.delete("__vpath");
        const qs = parsed.searchParams.toString();
        req.url = `/api/${vpath}${qs ? `?${qs}` : ""}`;
      } else {
        const orig = req.headers["x-vercel-original-url"] ?? req.headers["x-matched-path"];
        if (typeof orig === "string" && orig.startsWith("/api/v1")) {
          req.url = orig;
        }
      }
    }
    const app = await getApp();
    return app(req, res);
  } catch (err) {
    appPromise = null;
    const msg = err instanceof Error ? err.message : String(err);
    console.error("AQUORA Vercel handler error:", err);
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: `Server initialization failed: ${msg}` }));
  }
}
export {
  handler as default
};
