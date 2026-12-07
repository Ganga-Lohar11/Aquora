import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export interface SqlStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { lastInsertRowid: number | bigint; changes: number };
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
}

export interface UserRow {
  id: number;
  email: string;
  full_name: string;
  organization: string;
  role: string;
  password_hash: string;
  moderate_threshold_pct: number;
  high_threshold_pct: number;
  critical_threshold_pct: number;
  default_horizon: number;
  min_essential_pct: number;
  drift_alert_pct: number;
  created_at: string;
}

export interface DatasetRow {
  id: number;
  user_id: number;
  name: string;
  original_filename: string;
  raw_csv_path: string;
  cleaned_csv_path: string | null;
  row_count: number;
  cleaned_row_count: number | null;
  column_count: number;
  frequency: string;
  is_cleaned: number;
  is_active: number;
  date_min: string | null;
  date_max: string | null;
  localities_count: number;
  suitability_json: string;
  quality_report_json: string;
  capabilities_json: string;
  created_at: string;
  updated_at: string;
}

let dbInstance: SqliteDb | null = null;

export function getBaseDataDir(baseDir?: string): string {
  if (baseDir) return path.resolve(baseDir, 'data');
  const envDir = process.env.AQUORA_DATA_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  if (process.env.VERCEL === '1' || process.env.VERCEL === 'true') {
    return '/tmp/aquora-data';
  }
  return path.resolve(process.cwd(), 'data');
}

export function getDataDirs(baseDir?: string) {
  const dataDir = getBaseDataDir(baseDir);
  const uploadsDir = path.join(dataDir, 'uploads');
  const cleanedDir = path.join(dataDir, 'cleaned');
  const samplesDir = path.join(dataDir, 'samples');
  for (const d of [dataDir, uploadsDir, cleanedDir, samplesDir]) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  }
  return { dataDir, uploadsDir, cleanedDir, samplesDir };
}

function loadNodeSqliteSync(): { DatabaseSync: new (path: string) => SqliteDb } | null {
  try {
    const getter = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    if (typeof getter === 'function') {
      const mod = getter('node:sqlite') as { DatabaseSync?: new (path: string) => SqliteDb } | undefined;
      if (mod?.DatabaseSync) {
        return mod as { DatabaseSync: new (path: string) => SqliteDb };
      }
    }
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
      const req = createRequire(import.meta.url);
      return req('node:sqlite') as { DatabaseSync: new (path: string) => SqliteDb };
    }
    return null;
  } catch {
    return null;
  }
}

export async function createSqlJsDatabase(resolvedPath: string): Promise<SqliteDb> {
  const mod = (await import('sql.js/dist/sql-wasm-inline.js')) as {
    default?: () => Promise<{ Database: new (data?: ArrayLike<number>) => any }>;
  };
  const initFn = (mod.default ?? mod) as () => Promise<{ Database: new (data?: ArrayLike<number>) => any }>;
  const SQL = await initFn();

  let rawDb: any;
  if (resolvedPath !== ':memory:' && fs.existsSync(resolvedPath)) {
    rawDb = new SQL.Database(fs.readFileSync(resolvedPath));
  } else {
    rawDb = new SQL.Database();
  }

  const persist = () => {
    if (resolvedPath === ':memory:') return;
    const data = rawDb.export();
    fs.writeFileSync(resolvedPath, Buffer.from(data));
  };

  const normalizeBind = (params: unknown[]) =>
    params.map((p) => (p === undefined ? null : (p as number | string | Uint8Array | null)));

  return {
    exec(sql: string) {
      rawDb.exec(sql);
      if (/create|alter|drop|insert|update|delete/i.test(sql)) {
        persist();
      }
    },
    prepare(sql: string): SqlStatement {
      return {
        get(...params: unknown[]) {
          const stmt = rawDb.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(normalizeBind(params));
            if (!stmt.step()) return undefined;
            return stmt.getAsObject();
          } finally {
            stmt.free();
          }
        },
        all(...params: unknown[]) {
          const stmt = rawDb.prepare(sql);
          const rows: unknown[] = [];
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
        run(...params: unknown[]) {
          const stmt = rawDb.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(normalizeBind(params));
            while (stmt.step()) {
              // drain statement
            }
          } finally {
            stmt.free();
          }
          const changes = Number(rawDb.getRowsModified?.() ?? 0);
          const idRes = rawDb.exec('SELECT last_insert_rowid() AS id');
          const lastInsertRowid = Number(idRes?.[0]?.values?.[0]?.[0] ?? 0);
          persist();
          return { lastInsertRowid, changes };
        },
      };
    },
  };
}

export function applySchemaAndMigrations(db: SqliteDb) {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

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

  const allocCols = db.prepare(`PRAGMA table_info(allocation_scenarios)`).all() as Array<{ name: string }>;
  if (!allocCols.some((c) => c.name === 'explanation')) {
    db.exec(`ALTER TABLE allocation_scenarios ADD COLUMN explanation TEXT NOT NULL DEFAULT '';`);
  }
}

export function initDatabase(dbPath?: string): SqliteDb {
  if (dbInstance && !dbPath) {
    return dbInstance;
  }
  const resolvedPath = dbPath ?? path.join(getBaseDataDir(), 'aquora.db');
  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const mod = loadNodeSqliteSync();
  if (!mod) {
    throw new Error('Synchronous node:sqlite is not available in this runtime; use initDatabaseAsync().');
  }
  const db = new mod.DatabaseSync(resolvedPath);
  applySchemaAndMigrations(db);

  if (!dbPath) {
    dbInstance = db;
  }
  return db;
}

export async function initDatabaseAsync(dbPath?: string): Promise<SqliteDb> {
  if (dbInstance && !dbPath) {
    return dbInstance;
  }
  const resolvedPath = dbPath ?? path.join(getBaseDataDir(), 'aquora.db');
  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  let db: SqliteDb;
  try {
    const syncMod = loadNodeSqliteSync();
    if (syncMod) {
      db = new syncMod.DatabaseSync(resolvedPath);
    } else {
      const mod = await import('node:sqlite');
      db = new mod.DatabaseSync(resolvedPath) as unknown as SqliteDb;
    }
  } catch {
    db = await createSqlJsDatabase(resolvedPath);
  }
  applySchemaAndMigrations(db);

  if (!dbPath) {
    dbInstance = db;
  }
  return db;
}

export function getDb(): SqliteDb {
  return dbInstance ?? initDatabase();
}
