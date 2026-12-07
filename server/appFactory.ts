import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import type { DatabaseSync } from 'node:sqlite';
import { getDataDirs, initDatabase, type DatasetRow, type UserRow } from './db/database.ts';
import { hashPassword, requireAuth, sanitizeUser, signToken, verifyPassword, type AuthenticatedRequest } from './core/auth.ts';
import { ensureSampleDatasets } from './data/seedSamples.ts';
import {
  analyzeDataset,
  cleanDataset,
  inferColumnMappings,
  parseCsvContent,
  serializeCsvContent,
  type CleaningOptions,
  type ColumnMappingInfo,
  type DatasetCapabilities,
  type DatasetSuitabilityReport,
} from './services/dataPipeline.ts';
import {
  buildGroundedRecommendations,
  classifyShortageRisk,
  computeHistoricalAnalytics,
  computeLocalityIntelligence,
  evaluateMonitoringDrift,
  extractTimeSeriesFromRows,
  loadDatasetCsv,
} from './services/analyticsService.ts';
import { runForecastingPipeline } from './ml/forecastingEngine.ts';
import { solveWaterAllocationLP, type LocalityAllocationInput } from './ml/optimizer.ts';
import { queryGroundedAssistant } from './services/assistantService.ts';

function safeSlug(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64) || 'dataset';
}

function getColumnMappings(db: DatabaseSync, datasetId: number): ColumnMappingInfo[] {
  const rows = db
    .prepare('SELECT * FROM column_mappings WHERE dataset_id = ? ORDER BY id ASC')
    .all(datasetId) as Array<{
    column_name: string;
    inferred_role: ColumnMappingInfo['inferred_role'];
    selected_role: ColumnMappingInfo['selected_role'];
    data_type: ColumnMappingInfo['data_type'];
    null_count: number;
    unique_count: number;
    sample_values_json: string;
  }>;

  return rows.map((r) => ({
    column_name: r.column_name,
    inferred_role: r.inferred_role,
    selected_role: r.selected_role,
    data_type: r.data_type,
    null_count: r.null_count,
    unique_count: r.unique_count,
    sample_values: JSON.parse(r.sample_values_json || '[]'),
  }));
}

function getActiveOrOwnedDataset(db: DatabaseSync, userId: number, datasetId?: number): DatasetRow | null {
  if (datasetId && Number.isFinite(datasetId)) {
    const row = db
      .prepare('SELECT * FROM datasets WHERE id = ? AND user_id = ?')
      .get(datasetId, userId) as DatasetRow | undefined;
    return row ?? null;
  }
  const active = db
    .prepare('SELECT * FROM datasets WHERE user_id = ? AND is_active = 1 ORDER BY id DESC LIMIT 1')
    .get(userId) as DatasetRow | undefined;
  if (active) return active;
  const fallback = db
    .prepare('SELECT * FROM datasets WHERE user_id = ? ORDER BY id DESC LIMIT 1')
    .get(userId) as DatasetRow | undefined;
  return fallback ?? null;
}

export function ingestCsvIntoDatabase(
  db: DatabaseSync,
  userId: number,
  name: string,
  originalFilename: string,
  csvContent: string,
): DatasetRow {
  const { headers, rows } = parseCsvContent(csvContent);
  if (headers.length === 0 || rows.length === 0) {
    throw new Error('CSV file must contain a header row and at least one data row.');
  }

  const { uploadsDir } = getDataDirs();
  const uniqueName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeSlug(originalFilename)}`;
  const rawPath = path.resolve(uploadsDir, uniqueName);
  if (!rawPath.startsWith(uploadsDir + path.sep)) {
    throw new Error('Invalid upload path.');
  }
  fs.writeFileSync(rawPath, csvContent, 'utf-8');

  const mappings = inferColumnMappings(headers, rows);
  const analysis = analyzeDataset(headers, rows, mappings);

  db.prepare('UPDATE datasets SET is_active = 0 WHERE user_id = ?').run(userId);

  const info = db
    .prepare(
      `INSERT INTO datasets (
        user_id, name, original_filename, raw_csv_path, row_count, column_count,
        frequency, is_cleaned, is_active, date_min, date_max, localities_count,
        suitability_json, quality_report_json, capabilities_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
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
      JSON.stringify(analysis.capabilities),
    );

  const datasetId = Number(info.lastInsertRowid);

  db.prepare(
    `INSERT INTO dataset_metadata (dataset_id, summary_stats_json) VALUES (?, ?)`,
  ).run(datasetId, JSON.stringify(analysis.summaryStats));

  const insertMap = db.prepare(
    `INSERT INTO column_mappings (
      dataset_id, column_name, inferred_role, selected_role, data_type,
      null_count, unique_count, sample_values_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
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
      JSON.stringify(m.sample_values),
    );
  }

  return db.prepare('SELECT * FROM datasets WHERE id = ?').get(datasetId) as unknown as DatasetRow;
}

export function createApiApp(dbOverride?: DatabaseSync) {
  const db = dbOverride ?? initDatabase();
  const samples = ensureSampleDatasets();
  const app = express();

  app.use(express.json({ limit: '10mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 },
  });

  app.get('/api/v1/health', (_req, res) => {
    res.json({ status: 'ok', service: 'aquora-api' });
  });

  // --- AUTH ---
  app.post('/api/v1/auth/register', (req, res) => {
    const { email, password, full_name, organization } = req.body ?? {};
    if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ error: 'Valid email and password (minimum 6 characters) are required.' });
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const hash = hashPassword(password);
    const info = db
      .prepare('INSERT INTO users (email, full_name, organization, password_hash) VALUES (?, ?, ?, ?)')
      .run(cleanEmail, String(full_name || 'Water Operator').trim(), String(organization || 'Municipal Water Authority').trim(), hash);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid)) as unknown as UserRow;
    const token = signToken({ userId: user.id, email: user.email });
    res.status(201).json({ token, user: sanitizeUser(user) });
  });

  app.post('/api/v1/auth/login', (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) as UserRow | undefined;
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const token = signToken({ userId: user.id, email: user.email });
    res.json({ token, user: sanitizeUser(user) });
  });

  app.post('/api/v1/auth/demo', (_req, res) => {
    const demoEmail = 'operator@aquora.local';
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(demoEmail) as UserRow | undefined;
    if (!user) {
      const hash = hashPassword('AquoraDemoWorkspace2026!');
      const info = db
        .prepare('INSERT INTO users (email, full_name, organization, role, password_hash) VALUES (?, ?, ?, ?, ?)')
        .run(demoEmail, 'Dr. Maya Lin (Demo Operator)', 'Metro Water Intelligence Authority', 'admin', hash);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid)) as unknown as UserRow;
    }

    // Seed sample datasets into demo account if empty
    const dsCount = (db.prepare('SELECT COUNT(*) as c FROM datasets WHERE user_id = ?').get(user.id) as { c: number }).c;
    if (dsCount === 0) {
      if (fs.existsSync(samples.globalCsvPath)) {
        ingestCsvIntoDatabase(
          db,
          user.id,
          'Global Water Consumption (2000-2024)',
          'cleaned_global_water_consumption.csv',
          fs.readFileSync(samples.globalCsvPath, 'utf-8'),
        );
      }
      if (fs.existsSync(samples.municipalCsvPath)) {
        ingestCsvIntoDatabase(
          db,
          user.id,
          'Metro Ward Supply & Demand (2023-2025)',
          'municipal_ward_timeseries.csv',
          fs.readFileSync(samples.municipalCsvPath, 'utf-8'),
        );
      }
    }

    const token = signToken({ userId: user.id, email: user.email });
    res.json({ token, user: sanitizeUser(user) });
  });

  app.get('/api/v1/auth/me', requireAuth(db), (req: AuthenticatedRequest, res) => {
    res.json({ user: sanitizeUser(req.user!) });
  });

  app.put('/api/v1/auth/settings', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const {
      full_name,
      organization,
      moderate_threshold_pct,
      high_threshold_pct,
      critical_threshold_pct,
      default_horizon,
      min_essential_pct,
      drift_alert_pct,
    } = req.body ?? {};

    const mod = Number(moderate_threshold_pct ?? user.moderate_threshold_pct);
    const high = Number(high_threshold_pct ?? user.high_threshold_pct);
    const crit = Number(critical_threshold_pct ?? user.critical_threshold_pct);
    if (!(mod >= 0 && mod < high && high < crit && crit <= 100)) {
      res.status(400).json({ error: 'Thresholds must satisfy 0 <= Moderate < High < Critical <= 100.' });
      return;
    }
    const horizon = [7, 15, 30].includes(Number(default_horizon)) ? Number(default_horizon) : user.default_horizon;
    const minEss = Math.max(0, Math.min(100, Number(min_essential_pct ?? user.min_essential_pct)));
    const driftPct = Math.max(1, Math.min(100, Number(drift_alert_pct ?? user.drift_alert_pct)));

    db.prepare(
      `UPDATE users SET
        full_name = ?, organization = ?, moderate_threshold_pct = ?, high_threshold_pct = ?,
        critical_threshold_pct = ?, default_horizon = ?, min_essential_pct = ?, drift_alert_pct = ?
       WHERE id = ?`,
    ).run(
      String(full_name ?? user.full_name).trim(),
      String(organization ?? user.organization).trim(),
      mod,
      high,
      crit,
      horizon,
      minEss,
      driftPct,
      user.id,
    );

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as UserRow;
    res.json({ user: sanitizeUser(updated) });
  });

  // --- DATASETS & QUALITY ---
  app.get('/api/v1/datasets', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const list = db
      .prepare('SELECT * FROM datasets WHERE user_id = ? ORDER BY is_active DESC, id DESC')
      .all(req.user!.id) as unknown as DatasetRow[];

    const availableSamples = [
      {
        key: 'municipal_ward_timeseries',
        label: 'Metro Ward Supply & Demand (2023-2025)',
        description: '36 monthly periods across 8 wards with supply, rainfall, temperature, connections & coordinates.',
        available: fs.existsSync(samples.municipalCsvPath),
      },
      {
        key: 'cleaned_global_water_consumption',
        label: 'Global Water Consumption (2000-2024)',
        description: '500 annual country rows with rainfall & groundwater depletion (no supply volume).',
        available: fs.existsSync(samples.globalCsvPath),
      },
      {
        key: 'ward_snapshot_no_dates',
        label: 'Cross-Sectional Ward Snapshot (No Timestamps)',
        description: '8 wards without dates; tests automatic disabling of time-series forecasting.',
        available: fs.existsSync(samples.snapshotCsvPath),
      },
    ];

    res.json({
      datasets: list.map((d) => ({
        ...d,
        is_cleaned: Boolean(d.is_cleaned),
        is_active: Boolean(d.is_active),
        capabilities: JSON.parse(d.capabilities_json || '{}'),
        suitability: JSON.parse(d.suitability_json || '{}'),
        quality_report: JSON.parse(d.quality_report_json || '{}'),
      })),
      samples: availableSamples,
    });
  });

  app.post('/api/v1/datasets/upload', requireAuth(db), upload.single('file'), (req: AuthenticatedRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'No CSV file provided.' });
        return;
      }
      const origName = req.file.originalname || 'uploaded.csv';
      if (!origName.toLowerCase().endsWith('.csv')) {
        res.status(400).json({ error: 'Only .csv files are supported.' });
        return;
      }
      const csvText = req.file.buffer.toString('utf-8');
      const dsName = String(req.body?.name || origName.replace(/\.csv$/i, '')).trim();
      const dataset = ingestCsvIntoDatabase(db, req.user!.id, dsName, origName, csvText);
      res.status(201).json({
        dataset: {
          ...dataset,
          is_cleaned: Boolean(dataset.is_cleaned),
          is_active: Boolean(dataset.is_active),
          capabilities: JSON.parse(dataset.capabilities_json),
          suitability: JSON.parse(dataset.suitability_json),
          quality_report: JSON.parse(dataset.quality_report_json),
        },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to process CSV upload.' });
    }
  });

  app.post('/api/v1/datasets/import-sample', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const key = String(req.body?.sample_key || '');
    const map: Record<string, { path: string; name: string; filename: string }> = {
      municipal_ward_timeseries: {
        path: samples.municipalCsvPath,
        name: 'Metro Ward Supply & Demand (2023-2025)',
        filename: 'municipal_ward_timeseries.csv',
      },
      cleaned_global_water_consumption: {
        path: samples.globalCsvPath,
        name: 'Global Water Consumption (2000-2024)',
        filename: 'cleaned_global_water_consumption.csv',
      },
      ward_snapshot_no_dates: {
        path: samples.snapshotCsvPath,
        name: 'Cross-Sectional Ward Snapshot (No Timestamps)',
        filename: 'ward_snapshot_no_dates.csv',
      },
    };
    const chosen = map[key];
    if (!chosen || !fs.existsSync(chosen.path)) {
      res.status(404).json({ error: 'Requested sample dataset not found.' });
      return;
    }
    const dataset = ingestCsvIntoDatabase(
      db,
      req.user!.id,
      chosen.name,
      chosen.filename,
      fs.readFileSync(chosen.path, 'utf-8'),
    );
    res.status(201).json({ dataset });
  });

  app.post('/api/v1/datasets/:id/activate', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    db.prepare('UPDATE datasets SET is_active = 0 WHERE user_id = ?').run(req.user!.id);
    db.prepare('UPDATE datasets SET is_active = 1, updated_at = datetime(\'now\') WHERE id = ?').run(ds.id);
    res.json({ active_dataset_id: ds.id });
  });

  app.delete('/api/v1/datasets/:id', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    db.prepare('DELETE FROM datasets WHERE id = ? AND user_id = ?').run(ds.id, req.user!.id);
    if (ds.is_active) {
      const next = db.prepare('SELECT id FROM datasets WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(req.user!.id) as { id: number } | undefined;
      if (next) db.prepare('UPDATE datasets SET is_active = 1 WHERE id = ?').run(next.id);
    }
    res.json({ deleted: true });
  });

  app.get('/api/v1/datasets/:id', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const ops = db
      .prepare('SELECT * FROM cleaning_operations WHERE dataset_id = ? ORDER BY id DESC')
      .all(ds.id);
    const { headers, rows } = loadDatasetCsv(ds);

    res.json({
      dataset: {
        ...ds,
        is_cleaned: Boolean(ds.is_cleaned),
        is_active: Boolean(ds.is_active),
        capabilities: JSON.parse(ds.capabilities_json || '{}'),
        suitability: JSON.parse(ds.suitability_json || '{}'),
        quality_report: JSON.parse(ds.quality_report_json || '{}'),
      },
      mappings,
      cleaning_operations: ops,
      preview: {
        headers,
        rows: rows.slice(0, 20),
      },
    });
  });

  app.put('/api/v1/datasets/:id/mapping', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    const updates = req.body?.mappings as Array<{ column_name: string; selected_role: ColumnMappingInfo['selected_role'] }>;
    if (!Array.isArray(updates)) {
      res.status(400).json({ error: 'Invalid mappings payload.' });
      return;
    }

    const updStmt = db.prepare('UPDATE column_mappings SET selected_role = ? WHERE dataset_id = ? AND column_name = ?');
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
       WHERE id = ?`,
    ).run(
      analysis.suitability.frequency,
      analysis.suitability.date_min,
      analysis.suitability.date_max,
      analysis.suitability.localities_count,
      JSON.stringify(analysis.suitability),
      JSON.stringify(analysis.quality),
      JSON.stringify(analysis.capabilities),
      ds.id,
    );

    res.json({
      mappings,
      capabilities: analysis.capabilities,
      suitability: analysis.suitability,
      quality_report: analysis.quality,
    });
  });

  app.post('/api/v1/datasets/:id/clean', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    const opts: CleaningOptions = {
      remove_duplicates: Boolean(req.body?.remove_duplicates ?? true),
      resolve_collisions: Boolean(req.body?.resolve_collisions ?? true),
      imputation_method: req.body?.imputation_method ?? 'chronological_ffill',
      outlier_method: req.body?.outlier_method ?? 'iqr_cap',
      clamp_negatives: Boolean(req.body?.clamp_negatives ?? true),
    };

    // Always clean from preserved original raw CSV so original data stays intact
    const rawContent = fs.readFileSync(ds.raw_csv_path, 'utf-8');
    const { headers, rows } = parseCsvContent(rawContent);
    const mappings = getColumnMappings(db, ds.id);

    const { cleanedRows, cleanedCsv, operations } = cleanDataset(headers, rows, mappings, opts);
    const { cleanedDir } = getDataDirs();
    const cleanedPath = path.resolve(cleanedDir, `cleaned_${ds.id}_${safeSlug(ds.original_filename)}`);
    if (!cleanedPath.startsWith(cleanedDir + path.sep)) {
      res.status(400).json({ error: 'Invalid cleaned path.' });
      return;
    }
    fs.writeFileSync(cleanedPath, cleanedCsv, 'utf-8');

    const analysis = analyzeDataset(headers, cleanedRows, mappings);

    db.prepare(
      `UPDATE datasets SET
        cleaned_csv_path = ?, cleaned_row_count = ?, is_cleaned = 1,
        frequency = ?, date_min = ?, date_max = ?, localities_count = ?,
        suitability_json = ?, quality_report_json = ?, capabilities_json = ?,
        updated_at = datetime('now')
       WHERE id = ?`,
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
      ds.id,
    );

    const insOp = db.prepare(
      `INSERT INTO cleaning_operations (dataset_id, user_id, operation_type, parameters_json, rows_before, rows_after, cells_modified, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const op of operations) {
      insOp.run(ds.id, req.user!.id, op.operation_type, JSON.stringify(opts), op.rows_before, op.rows_after, op.cells_modified, op.summary);
    }

    const allOps = db.prepare('SELECT * FROM cleaning_operations WHERE dataset_id = ? ORDER BY id DESC').all(ds.id);
    res.json({
      cleaned_row_count: cleanedRows.length,
      quality_report: analysis.quality,
      capabilities: analysis.capabilities,
      suitability: analysis.suitability,
      cleaning_operations: allOps,
    });
  });

  app.get('/api/v1/datasets/:id/download/cleaned', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    const targetPath = ds.is_cleaned && ds.cleaned_csv_path && fs.existsSync(ds.cleaned_csv_path)
      ? ds.cleaned_csv_path
      : ds.raw_csv_path;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="cleaned_${safeSlug(ds.original_filename)}"`);
    res.send(fs.readFileSync(targetPath, 'utf-8'));
  });

  app.get('/api/v1/datasets/:id/download/quality-report', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id, Number(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="quality_report_${ds.id}.json"`);
    res.json({
      dataset_name: ds.name,
      is_cleaned: Boolean(ds.is_cleaned),
      quality_report: JSON.parse(ds.quality_report_json || '{}'),
      suitability: JSON.parse(ds.suitability_json || '{}'),
      capabilities: JSON.parse(ds.capabilities_json || '{}'),
    });
  });

  // --- ANALYTICS & OVERVIEW ---
  app.get('/api/v1/analytics', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const dsId = req.query.datasetId ? Number(req.query.datasetId) : undefined;
    const ds = getActiveOrOwnedDataset(db, req.user!.id, dsId);
    if (!ds) {
      res.status(404).json({ error: 'No dataset found. Upload or import a CSV in Data Center.' });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const result = computeHistoricalAnalytics(ds, mappings, {
      locality: typeof req.query.locality === 'string' ? req.query.locality : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
    });
    res.json(result);
  });

  app.get('/api/v1/overview', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id);
    if (!ds) {
      res.json({ has_dataset: false });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const analytics = computeHistoricalAnalytics(ds, mappings);
    const capabilities = JSON.parse(ds.capabilities_json || '{}') as DatasetCapabilities;
    const quality = JSON.parse(ds.quality_report_json || '{}');
    const suitability = JSON.parse(ds.suitability_json || '{}') as DatasetSuitabilityReport;

    const exp = db
      .prepare(`SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`)
      .get(ds.id, req.user!.id) as { id: number; best_model_name: string; horizon: number; created_at: string } | undefined;

    let bestModelMetrics = null;
    let forecastSummary = null;
    let localityCountAtRisk = 0;
    let totalShortage = 0;

    if (exp) {
      bestModelMetrics = db
        .prepare(`SELECT * FROM model_evaluation_results WHERE experiment_id = ? AND is_selected = 1`)
        .get(exp.id);
      const fRows = db
        .prepare(`SELECT * FROM forecast_outputs WHERE experiment_id = ? AND locality = '__ALL__' AND is_historical = 0 ORDER BY step_index ASC`)
        .all(exp.id) as Array<{ period_label: string; predicted_demand: number; lower_pi: number; upper_pi: number }>;
      if (fRows.length > 0) {
        const mean = fRows.reduce((s, r) => s + r.predicted_demand, 0) / fRows.length;
        const peak = Math.max(...fRows.map((r) => r.predicted_demand));
        forecastSummary = {
          mean: Number(mean.toFixed(2)),
          peak: Number(peak.toFixed(2)),
          steps: fRows.slice(0, 15),
        };
      }
      const locRows = db
        .prepare(`SELECT risk_level, estimated_shortage FROM locality_summaries WHERE experiment_id = ?`)
        .all(exp.id) as Array<{ risk_level: string; estimated_shortage: number | null }>;
      localityCountAtRisk = locRows.filter((r) => ['Moderate', 'High', 'Critical'].includes(r.risk_level)).length;
      totalShortage = Number(locRows.reduce((s, r) => s + (r.estimated_shortage ?? 0), 0).toFixed(2));
    }

    const latestOpt = db
      .prepare(`SELECT * FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`)
      .get(ds.id, req.user!.id) ?? null;

    const recs = db
      .prepare(`SELECT * FROM recommendations WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC LIMIT 5`)
      .all(ds.id, req.user!.id);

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
        completeness_score_pct: quality.completeness_score_pct,
      },
      capabilities,
      suitability,
      analytics_kpis: analytics.kpis,
      trend_series: analytics.trend_series,
      experiment: exp
        ? {
            id: exp.id,
            best_model_name: exp.best_model_name,
            horizon: exp.horizon,
            created_at: exp.created_at,
            metrics: bestModelMetrics,
            forecast_summary: forecastSummary,
          }
        : null,
      shortage_overview: {
        at_risk_localities: localityCountAtRisk,
        total_estimated_shortage: totalShortage,
        supply_observed: capabilities.actual_shortage_assessment?.enabled ?? false,
      },
      latest_optimization: latestOpt,
      recommendations: recs,
    });
  });

  // --- FORECASTING PIPELINE ---
  app.post('/api/v1/forecasts/run', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const dsId = req.body?.datasetId ? Number(req.body.datasetId) : undefined;
    const ds = getActiveOrOwnedDataset(db, user.id, dsId);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || '{}') as DatasetCapabilities;
    const suitability = JSON.parse(ds.suitability_json || '{}') as DatasetSuitabilityReport;

    if (!capabilities.time_series_forecasting?.enabled) {
      res.status(422).json({
        error: capabilities.time_series_forecasting?.reason || 'Time-series forecasting is disabled for this dataset.',
      });
      return;
    }

    const horizon = [7, 15, 30].includes(Number(req.body?.horizon)) ? Number(req.body.horizon) : user.default_horizon;
    const targetLocality = typeof req.body?.targetLocality === 'string' && req.body.targetLocality ? req.body.targetLocality : '__ALL__';

    const { rows } = loadDatasetCsv(ds);
    const mappings = getColumnMappings(db, ds.id);
    const extracted = extractTimeSeriesFromRows(rows, mappings, targetLocality);

    let runResult;
    try {
      runResult = runForecastingPipeline(extracted.series, {
        frequency: suitability.frequency,
        horizon,
        exogenousColumns: extracted.exogenousCols,
      });
    } catch (err) {
      res.status(422).json({ error: err instanceof Error ? err.message : 'Forecasting failed.' });
      return;
    }

    const expInfo = db
      .prepare(
        `INSERT INTO forecast_experiments (
          dataset_id, user_id, target_locality, horizon, frequency, best_model_name,
          features_used_json, exogenous_supported_json, lstm_status_json, validation_notes, explainability_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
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
        JSON.stringify(runResult.explainability),
      );
    const experimentId = Number(expInfo.lastInsertRowid);

    const insModel = db.prepare(
      `INSERT INTO model_evaluation_results (
        experiment_id, model_name, is_multivariate, is_selected,
        val_mae, val_rmse, val_wape, val_mape, val_r2,
        test_mae, test_rmse, test_wape, test_mape, test_r2,
        hyperparams_json, actual_vs_predicted_json, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        m.notes,
      );
    }

    const insOut = db.prepare(
      `INSERT INTO forecast_outputs (
        experiment_id, dataset_id, locality, step_index, period_label,
        predicted_demand, lower_pi, upper_pi, uncertainty_width, is_historical, actual_value
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        null,
      );
    }

    // Locality-level forecasting + shortage classification if locality column exists
    const supplyRows = db
      .prepare('SELECT locality, available_supply FROM supply_configurations WHERE dataset_id = ? AND user_id = ?')
      .all(ds.id, user.id) as Array<{ locality: string; available_supply: number }>;
    const supplyOverrides = new Map(supplyRows.map((s) => [s.locality, s.available_supply]));

    let localitySummaries: ReturnType<typeof computeLocalityIntelligence> = [];
    if (capabilities.locality_forecasting?.enabled) {
      localitySummaries = computeLocalityIntelligence(ds, mappings, user, horizon, supplyOverrides);

      const insLoc = db.prepare(
        `INSERT INTO locality_summaries (
          experiment_id, dataset_id, locality, observation_count, forecast_status, limitation_reason,
          best_model, historical_mean, historical_latest, forecast_mean, forecast_peak, growth_pct,
          z_score_anomaly, is_unusually_high, available_supply, supply_is_observed,
          estimated_shortage, deficit_pct, risk_level, priority_rank, latitude, longitude, explainability_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insShort = db.prepare(
        `INSERT INTO shortage_assessments (
          experiment_id, dataset_id, user_id, locality, forecasted_demand, available_supply,
          estimated_shortage, deficit_pct, risk_classification, assessment_mode, uncertainty_margin, recommended_intervention
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          JSON.stringify(loc.explainability ?? {}),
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
            null,
          );
        }

        if (loc.forecast_mean !== null) {
          const avgHalfWidth = loc.forecast_steps.length > 0
            ? Number((loc.forecast_steps.reduce((s, f) => s + f.uncertainty_width / 2, 0) / loc.forecast_steps.length).toFixed(3))
            : 0;
          const intervention =
            loc.risk_level === 'Critical'
              ? 'Immediate priority allocation boost + pressure-zone rationing.'
              : loc.risk_level === 'High'
                ? 'Rebalance supply via Distribution Optimizer + NRW leak audit.'
                : loc.risk_level === 'Moderate'
                  ? 'Monitor peak-period draw and prepare demand advisories.'
                  : loc.available_supply === null
                    ? 'Supply data unavailable; configure supply to evaluate deficit.'
                    : 'Maintain baseline distribution schedule.';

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
            loc.available_supply === null ? 'unavailable' : loc.supply_is_observed ? 'observed' : 'simulated',
            avgHalfWidth,
            intervention,
          );
        }
      }
    }

    // Regenerate grounded recommendations
    const bestTestWape = runResult.models.find((m) => m.is_selected)?.test_metrics.wape ?? null;
    const recs = buildGroundedRecommendations(
      ds,
      { best_model_name: runResult.best_model_name, horizon, test_wape: bestTestWape },
      localitySummaries,
    );
    db.prepare('DELETE FROM recommendations WHERE dataset_id = ? AND user_id = ?').run(ds.id, user.id);
    const insRec = db.prepare(
      `INSERT INTO recommendations (
        dataset_id, experiment_id, user_id, locality, category, finding, supporting_data,
        why_it_matters, recommended_action, urgency, reliability
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of recs) {
      insRec.run(ds.id, experimentId, user.id, r.locality, r.category, r.finding, r.supporting_data, r.why_it_matters, r.recommended_action, r.urgency, r.reliability);
    }

    res.status(201).json({ experiment_id: experimentId, ...runResult, locality_count: localitySummaries.length });
  });

  app.get('/api/v1/forecasts/latest', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const dsId = req.query.datasetId ? Number(req.query.datasetId) : undefined;
    const ds = getActiveOrOwnedDataset(db, req.user!.id, dsId);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || '{}') as DatasetCapabilities;
    const suitability = JSON.parse(ds.suitability_json || '{}') as DatasetSuitabilityReport;

    const exp = db
      .prepare(`SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`)
      .get(ds.id, req.user!.id) as
      | {
          id: number;
          target_locality: string;
          horizon: number;
          frequency: string;
          best_model_name: string;
          features_used_json: string;
          exogenous_supported_json: string;
          lstm_status_json: string;
          validation_notes: string;
          explainability_json: string;
          created_at: string;
        }
      | undefined;

    if (!exp) {
      res.json({
        has_experiment: false,
        capabilities,
        suitability,
      });
      return;
    }

    const models = db
      .prepare('SELECT * FROM model_evaluation_results WHERE experiment_id = ? ORDER BY id ASC')
      .all(exp.id) as Array<Record<string, unknown>>;

    const outputs = db
      .prepare('SELECT * FROM forecast_outputs WHERE experiment_id = ? ORDER BY locality ASC, step_index ASC')
      .all(exp.id) as Array<{
      locality: string;
      step_index: number;
      period_label: string;
      predicted_demand: number;
      lower_pi: number;
      upper_pi: number;
      uncertainty_width: number;
      is_historical: number;
      actual_value: number | null;
    }>;

    const localities = db
      .prepare('SELECT * FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC')
      .all(exp.id) as Array<Record<string, unknown>>;

    const recommendations = db
      .prepare('SELECT * FROM recommendations WHERE experiment_id = ? ORDER BY id ASC')
      .all(exp.id);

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
        features_used: JSON.parse(exp.features_used_json || '[]'),
        exogenous_supported: JSON.parse(exp.exogenous_supported_json || '[]'),
        lstm_status: JSON.parse(exp.lstm_status_json || '{}'),
        validation_notes: exp.validation_notes,
        explainability: JSON.parse(exp.explainability_json || '{}'),
        created_at: exp.created_at,
      },
      models: models.map((m) => ({
        ...m,
        is_multivariate: Boolean(m.is_multivariate),
        is_selected: Boolean(m.is_selected),
        hyperparams: JSON.parse(String(m.hyperparams_json || '{}')),
        actual_vs_predicted: JSON.parse(String(m.actual_vs_predicted_json || '[]')),
      })),
      historical_series: outputs.filter((o) => o.locality === exp.target_locality && o.is_historical === 1),
      future_forecasts: outputs.filter((o) => o.locality === exp.target_locality && o.is_historical === 0),
      locality_forecasts: outputs.filter((o) => o.locality !== exp.target_locality && o.is_historical === 0),
      localities: localities.map((l) => ({
        ...l,
        is_unusually_high: Boolean(l.is_unusually_high),
        supply_is_observed: Boolean(l.supply_is_observed),
        explainability: JSON.parse(String(l.explainability_json || '{}')),
      })),
      recommendations,
    });
  });

  // --- SHORTAGES & SUPPLY CONFIGURATION ---
  app.get('/api/v1/shortages', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || '{}') as DatasetCapabilities;
    const exp = db
      .prepare('SELECT id, best_model_name, horizon FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as { id: number; best_model_name: string; horizon: number } | undefined;

    const assessments = exp
      ? db
          .prepare('SELECT * FROM shortage_assessments WHERE experiment_id = ? ORDER BY COALESCE(deficit_pct, -1) DESC')
          .all(exp.id)
      : [];

    const supplyConfigs = db
      .prepare('SELECT * FROM supply_configurations WHERE dataset_id = ? AND user_id = ?')
      .all(ds.id, user.id);

    res.json({
      dataset_name: ds.name,
      has_observed_supply: capabilities.actual_shortage_assessment?.enabled ?? false,
      supply_capability_reason: capabilities.actual_shortage_assessment?.reason ?? '',
      thresholds: {
        moderate: user.moderate_threshold_pct,
        high: user.high_threshold_pct,
        critical: user.critical_threshold_pct,
      },
      experiment: exp ?? null,
      assessments,
      supply_configs: supplyConfigs,
    });
  });

  app.post('/api/v1/shortages/supply-config', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const entries = req.body?.entries as Array<{ locality: string; available_supply: number; priority_weight?: number; min_essential_supply?: number }>;
    if (!Array.isArray(entries) || entries.length === 0) {
      res.status(400).json({ error: 'Provide at least one locality supply configuration.' });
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
         updated_at = datetime('now')`,
    );

    const supplyMap = new Map<string, number>();
    for (const e of entries) {
      const sup = Math.max(0, Number(e.available_supply));
      const minE = Math.max(0, Number(e.min_essential_supply ?? sup * (user.min_essential_pct / 100)));
      const pw = Math.max(0.1, Number(e.priority_weight ?? 1.0));
      upsert.run(ds.id, user.id, e.locality, sup, minE, pw);
      supplyMap.set(e.locality, sup);
    }

    // Recompute shortage assessments & locality_summaries on latest experiment if present
    const exp = db
      .prepare('SELECT id FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as { id: number } | undefined;

    if (exp) {
      const locs = db
        .prepare('SELECT id, locality, forecast_mean FROM locality_summaries WHERE experiment_id = ?')
        .all(exp.id) as Array<{ id: number; locality: string; forecast_mean: number | null }>;

      const updLoc = db.prepare(
        `UPDATE locality_summaries SET available_supply = ?, supply_is_observed = 0, estimated_shortage = ?, deficit_pct = ?, risk_level = ? WHERE id = ?`,
      );
      const updShort = db.prepare(
        `UPDATE shortage_assessments SET available_supply = ?, estimated_shortage = ?, deficit_pct = ?, risk_classification = ?, assessment_mode = 'simulated' WHERE experiment_id = ? AND locality = ?`,
      );

      for (const l of locs) {
        const sup = supplyMap.get(l.locality);
        if (sup !== undefined && l.forecast_mean !== null) {
          const shortage = Number(Math.max(0, l.forecast_mean - sup).toFixed(3));
          const defPct = l.forecast_mean > 1e-6 ? Number(((shortage / l.forecast_mean) * 100).toFixed(2)) : 0;
          const risk = classifyShortageRisk(defPct, user);
          updLoc.run(sup, shortage, defPct, risk, l.id);
          updShort.run(sup, shortage, defPct, risk, exp.id, l.locality);
        }
      }
    }

    res.json({ updated: entries.length, mode: 'simulated' });
  });

  // --- DISTRIBUTION OPTIMIZER ---
  app.post('/api/v1/optimizer/run', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || '{}') as DatasetCapabilities;
    if (!capabilities.distribution_optimization?.enabled) {
      res.status(422).json({
        error: capabilities.distribution_optimization?.reason || 'Distribution optimization disabled for this dataset.',
      });
      return;
    }

    const exp = db
      .prepare('SELECT id, best_model_name, horizon FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as { id: number; best_model_name: string; horizon: number } | undefined;

    let localityInputs: LocalityAllocationInput[] = [];
    if (exp) {
      const locs = db
        .prepare('SELECT * FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC')
        .all(exp.id) as Array<{
        locality: string;
        forecast_mean: number | null;
        historical_mean: number;
        available_supply: number | null;
      }>;
      localityInputs = locs.map((l) => {
        const demand = l.forecast_mean ?? l.historical_mean;
        return {
          locality: l.locality,
          projected_demand: demand,
          current_supply: l.available_supply,
          min_essential_supply: Number((demand * (user.min_essential_pct / 100)).toFixed(3)),
          priority_weight: 1.0,
        };
      });
    } else {
      // Fallback to historical locality means if snapshot dataset (no forecasting)
      const mappings = getColumnMappings(db, ds.id);
      const analytics = computeHistoricalAnalytics(ds, mappings);
      localityInputs = analytics.locality_breakdown.map((l) => ({
        locality: l.locality,
        projected_demand: l.avg_consumption,
        current_supply: l.avg_supply,
        min_essential_supply: Number((l.avg_consumption * (user.min_essential_pct / 100)).toFixed(3)),
        priority_weight: 1.0,
      }));
    }

    // Apply user overrides per locality if sent
    const overrides = req.body?.localities as Array<{
      locality: string;
      priority_weight?: number;
      min_essential_supply?: number;
    }> | undefined;
    if (Array.isArray(overrides)) {
      const oMap = new Map(overrides.map((o) => [o.locality, o]));
      localityInputs = localityInputs.map((inp) => {
        const ov = oMap.get(inp.locality);
        if (!ov) return inp;
        return {
          ...inp,
          priority_weight: ov.priority_weight !== undefined ? Number(ov.priority_weight) : inp.priority_weight,
          min_essential_supply: ov.min_essential_supply !== undefined ? Number(ov.min_essential_supply) : inp.min_essential_supply,
        };
      });
    }

    const defaultSupply = localityInputs.reduce((s, r) => s + (r.current_supply ?? r.projected_demand * 0.9), 0);
    const totalAvailableSupply = req.body?.totalAvailableSupply !== undefined
      ? Number(req.body.totalAvailableSupply)
      : Number(defaultSupply.toFixed(2));
    const allowSurplus = Boolean(req.body?.allowSurplusAboveDemand ?? false);
    const scenarioName = String(req.body?.scenarioName || `Allocation Plan (${new Date().toISOString().slice(0, 10)})`).trim();

    const result = solveWaterAllocationLP(localityInputs, totalAvailableSupply, {
      allowSurplusAboveDemand: allowSurplus,
      hasPhysicalPipeConstraints: false,
    });

    const info = db
      .prepare(
        `INSERT INTO allocation_scenarios (
          dataset_id, experiment_id, user_id, scenario_name, total_available_supply,
          total_projected_demand, shortage_before, shortage_after, improvement_pct,
          solver_status, assumptions_note, explanation, allocations_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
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
        JSON.stringify(result.allocations),
      );

    res.status(201).json({
      id: Number(info.lastInsertRowid),
      scenario_name: scenarioName,
      shortage_before: result.total_shortage_before ?? 0,
      shortage_after: result.total_shortage_after,
      ...result,
    });
  });

  app.get('/api/v1/optimizer/scenarios', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const rows = db
      .prepare('SELECT * FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15')
      .all(ds.id, req.user!.id) as Array<Record<string, unknown>>;
    res.json({
      scenarios: rows.map((r) => ({
        ...r,
        allocations: JSON.parse(String(r.allocations_json || '[]')),
      })),
    });
  });

  // --- WHAT-IF SIMULATION LAB ---
  app.post('/api/v1/simulations/run', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const capabilities = JSON.parse(ds.capabilities_json || '{}') as DatasetCapabilities;
    const suitability = JSON.parse(ds.suitability_json || '{}') as DatasetSuitabilityReport;

    const exp = db
      .prepare('SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as
      | {
          id: number;
          target_locality: string;
          horizon: number;
          best_model_name: string;
          exogenous_supported_json: string;
        }
      | undefined;

    if (!exp) {
      res.status(422).json({ error: 'Run Demand Forecasting first before executing What-If simulations.' });
      return;
    }

    const baseForecastRows = db
      .prepare('SELECT period_label, predicted_demand FROM forecast_outputs WHERE experiment_id = ? AND locality = ? AND is_historical = 0 ORDER BY step_index ASC')
      .all(exp.id, exp.target_locality) as Array<{ period_label: string; predicted_demand: number }>;

    const baseMean = baseForecastRows.reduce((s, r) => s + r.predicted_demand, 0) / Math.max(1, baseForecastRows.length);

    const demandMultiplierPct = Number(req.body?.demandMultiplierPct ?? 0); // e.g. +10 or -10
    const supplyAdjustmentPct = Number(req.body?.supplyAdjustmentPct ?? 0);
    const rainfallDeltaPct = Number(req.body?.rainfallDeltaPct ?? 0);
    const temperatureDeltaC = Number(req.body?.temperatureDeltaC ?? 0);
    const scenarioName = String(req.body?.scenarioName || 'What-If Stress Scenario').trim();

    const mappings = getColumnMappings(db, ds.id);
    const { rows } = loadDatasetCsv(ds);
    const extracted = extractTimeSeriesFromRows(rows, mappings, exp.target_locality);
    const rainCol = mappings.find((m) => m.selected_role === 'rainfall')?.column_name ?? null;
    const tempCol = mappings.find((m) => m.selected_role === 'temperature')?.column_name ?? null;

    // Determine observed or user-specified supply
    const observedSupply = extracted.supplySeries.length > 0
      ? extracted.supplySeries[extracted.supplySeries.length - 1].supply
      : null;
    const baseSupply = req.body?.hypotheticalSupply !== undefined && req.body.hypotheticalSupply !== null
      ? Number(req.body.hypotheticalSupply)
      : observedSupply;

    const weatherModified = (Math.abs(rainfallDeltaPct) > 0.01 && Boolean(rainCol)) || (Math.abs(temperatureDeltaC) > 0.01 && Boolean(tempCol));
    const canModelWeather = Boolean(capabilities.weather_multivariate?.enabled) && weatherModified && exp.best_model_name.includes('Multivariate');

    let simulationMode: 'model_based' | 'rule_based' = 'rule_based';
    let modifiedSeries: Array<{ period: string; baseline: number; modified: number }> = [];
    let explanation = '';

    if (canModelWeather) {
      simulationMode = 'model_based';
      const exogOverrides: Record<string, number> = {};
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
        exogenousOverrides: exogOverrides,
      });
      const factor = 1 + demandMultiplierPct / 100;
      modifiedSeries = baseForecastRows.map((b, i) => ({
        period: b.period_label,
        baseline: Number(b.predicted_demand.toFixed(2)),
        modified: Number(((rerun.future_forecasts[i]?.predicted_demand ?? b.predicted_demand) * factor).toFixed(2)),
      }));
      explanation = `Model-based scenario: re-ran multivariate forecasting model with updated weather covariates${demandMultiplierPct !== 0 ? ` and ${demandMultiplierPct >= 0 ? '+' : ''}${demandMultiplierPct}% demand adjustment` : ''}.`;
    } else {
      simulationMode = 'rule_based';
      const factor = 1 + demandMultiplierPct / 100;
      modifiedSeries = baseForecastRows.map((b) => ({
        period: b.period_label,
        baseline: Number(b.predicted_demand.toFixed(2)),
        modified: Number(Math.max(0, b.predicted_demand * factor).toFixed(2)),
      }));
      explanation = weatherModified
        ? `Rule-based mathematical simulation: active model (${exp.best_model_name}) does not use weather covariates or weather changes were disabled; applied ${demandMultiplierPct >= 0 ? '+' : ''}${demandMultiplierPct}% demand scaling.`
        : `Rule-based mathematical simulation: applied ${demandMultiplierPct >= 0 ? '+' : ''}${demandMultiplierPct}% demand adjustment and ${supplyAdjustmentPct >= 0 ? '+' : ''}${supplyAdjustmentPct}% supply adjustment.`;
    }

    const modMean = modifiedSeries.reduce((s, r) => s + r.modified, 0) / Math.max(1, modifiedSeries.length);
    const modSupply = baseSupply !== null ? Number(Math.max(0, baseSupply * (1 + supplyAdjustmentPct / 100)).toFixed(3)) : null;

    const baseShortage = baseSupply !== null ? Number(Math.max(0, baseMean - baseSupply).toFixed(3)) : null;
    const modShortage = modSupply !== null ? Number(Math.max(0, modMean - modSupply).toFixed(3)) : null;

    const baseDefPct = baseShortage !== null && baseMean > 1e-6 ? (baseShortage / baseMean) * 100 : null;
    const modDefPct = modShortage !== null && modMean > 1e-6 ? (modShortage / modMean) * 100 : null;

    const baseRisk = classifyShortageRisk(baseDefPct, user);
    const modRisk = classifyShortageRisk(modDefPct, user);

    const info = db
      .prepare(
        `INSERT INTO simulation_results (
          dataset_id, experiment_id, user_id, scenario_name, simulation_mode, parameters_json,
          baseline_demand, modified_demand, available_supply, baseline_shortage, modified_shortage,
          baseline_risk, modified_risk, series_json, explanation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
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
        explanation,
      );

    res.status(201).json({
      id: Number(info.lastInsertRowid),
      scenario_name: scenarioName,
      simulation_mode: simulationMode,
      baseline_demand: Number(baseMean.toFixed(3)),
      modified_demand: Number(modMean.toFixed(3)),
      demand_delta: Number((modMean - baseMean).toFixed(3)),
      available_supply: modSupply,
      supply_is_observed: observedSupply !== null && (req.body?.hypotheticalSupply === undefined || req.body?.hypotheticalSupply === null),
      baseline_shortage: baseShortage,
      modified_shortage: modShortage,
      baseline_risk: baseRisk,
      modified_risk: modRisk,
      series: modifiedSeries,
      explanation,
    });
  });

  app.get('/api/v1/simulations', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const rows = db
      .prepare('SELECT * FROM simulation_results WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15')
      .all(ds.id, req.user!.id) as Array<Record<string, unknown>>;
    res.json({
      simulations: rows.map((r) => ({
        ...r,
        parameters: JSON.parse(String(r.parameters_json || '{}')),
        series: JSON.parse(String(r.series_json || '[]')),
      })),
    });
  });

  // --- RECOMMENDATIONS ---
  app.get('/api/v1/recommendations', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const recs = db
      .prepare('SELECT * FROM recommendations WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC')
      .all(ds.id, req.user!.id);
    res.json({ recommendations: recs });
  });

  // --- MONITORING & DRIFT ---
  app.get('/api/v1/monitoring', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const records = db
      .prepare('SELECT * FROM monitoring_records WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC')
      .all(ds.id, user.id) as Array<{
      id: number;
      period_label: string;
      locality: string;
      predicted_demand: number | null;
      actual_consumption: number;
      actual_supply: number | null;
      abs_error: number | null;
      pct_error: number | null;
      drift_status: string;
      drift_type: string;
      notes: string | null;
      created_at: string;
    }>;

    const { rows } = loadDatasetCsv(ds);
    const mappings = getColumnMappings(db, ds.id);
    const extracted = extractTimeSeriesFromRows(rows, mappings, '__ALL__');
    const histVals = extracted.series.map((s) => s.value);

    const driftSummary = evaluateMonitoringDrift(histVals, records, user.drift_alert_pct);
    res.json({
      dataset_name: ds.name,
      alert_threshold_pct: user.drift_alert_pct,
      drift_summary: driftSummary,
      records: [...records].reverse(),
    });
  });

  app.post('/api/v1/monitoring/observations', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }

    const periodLabel = String(req.body?.period_label || '').trim();
    const locality = String(req.body?.locality || '__ALL__').trim() || '__ALL__';
    const actualConsumption = Number(req.body?.actual_consumption);
    const actualSupply = req.body?.actual_supply !== undefined && req.body.actual_supply !== '' && req.body.actual_supply !== null
      ? Number(req.body.actual_supply)
      : null;

    if (!periodLabel || !Number.isFinite(actualConsumption) || actualConsumption < 0) {
      res.status(400).json({ error: 'Valid period label and non-negative actual consumption are required.' });
      return;
    }

    const exp = db
      .prepare('SELECT id FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as { id: number } | undefined;

    let predicted: number | null = null;
    if (exp) {
      const match = db
        .prepare('SELECT predicted_demand FROM forecast_outputs WHERE experiment_id = ? AND locality = ? AND period_label = ? AND is_historical = 0 LIMIT 1')
        .get(exp.id, locality, periodLabel) as { predicted_demand: number } | undefined;
      if (match) {
        predicted = match.predicted_demand;
      } else {
        // Fallback to next unlogged future forecast step
        const firstStep = db
          .prepare('SELECT predicted_demand FROM forecast_outputs WHERE experiment_id = ? AND locality = ? AND is_historical = 0 ORDER BY step_index ASC LIMIT 1')
          .get(exp.id, locality) as { predicted_demand: number } | undefined;
        predicted = firstStep?.predicted_demand ?? null;
      }
    }

    const absError = predicted !== null ? Number(Math.abs(actualConsumption - predicted).toFixed(4)) : null;
    const pctError = predicted !== null && actualConsumption > 1e-6
      ? Number(((Math.abs(actualConsumption - predicted) / actualConsumption) * 100).toFixed(2))
      : null;

    const isAlert = pctError !== null && pctError > user.drift_alert_pct;

    const info = db
      .prepare(
        `INSERT INTO monitoring_records (
          dataset_id, experiment_id, user_id, period_label, locality, predicted_demand,
          actual_consumption, actual_supply, abs_error, pct_error, drift_status, drift_type, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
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
        isAlert ? 'alert' : 'normal',
        isAlert ? 'performance_deterioration' : 'none',
        req.body?.notes ? String(req.body.notes) : null,
      );

    res.status(201).json({ id: Number(info.lastInsertRowid), abs_error: absError, pct_error: pctError, alert: isAlert });
  });

  app.post('/api/v1/monitoring/retrain', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const tsCol = mappings.find((m) => m.selected_role === 'timestamp')?.column_name;
    const consCol = mappings.find((m) => m.selected_role === 'consumption' || m.selected_role === 'demand')?.column_name;
    if (!tsCol || !consCol) {
      res.status(422).json({ error: 'Cannot retrain: dataset lacks timestamp or consumption mapping.' });
      return;
    }

    const records = db
      .prepare('SELECT * FROM monitoring_records WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC')
      .all(ds.id, user.id) as Array<{ period_label: string; locality: string; actual_consumption: number; actual_supply: number | null }>;

    if (records.length === 0) {
      res.status(400).json({ error: 'No new monitoring observations to incorporate into retraining.' });
      return;
    }

    const { headers, rows } = loadDatasetCsv(ds);
    const locCol = mappings.find((m) => m.selected_role === 'locality')?.column_name;
    const supCol = mappings.find((m) => m.selected_role === 'supply')?.column_name;

    for (const rec of records) {
      const newRow: Record<string, string> = {};
      for (const h of headers) newRow[h] = '';
      newRow[tsCol] = rec.period_label.length === 7 ? `${rec.period_label}-01` : rec.period_label.length === 4 ? `${rec.period_label}-01-01` : rec.period_label;
      newRow[consCol] = String(rec.actual_consumption);
      if (locCol && rec.locality !== '__ALL__') newRow[locCol] = rec.locality;
      if (supCol && rec.actual_supply !== null) newRow[supCol] = String(rec.actual_supply);
      rows.push(newRow);
    }

    const { cleanedDir } = getDataDirs();
    const updatedCleanedPath = path.resolve(cleanedDir, `retrained_${ds.id}_${safeSlug(ds.original_filename)}`);
    fs.writeFileSync(updatedCleanedPath, serializeCsvContent(headers, rows), 'utf-8');

    const analysis = analyzeDataset(headers, rows, mappings);
    db.prepare(
      `UPDATE datasets SET
        cleaned_csv_path = ?, cleaned_row_count = ?, is_cleaned = 1,
        date_max = ?, quality_report_json = ?, suitability_json = ?, capabilities_json = ?,
        updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      updatedCleanedPath,
      rows.length,
      analysis.suitability.date_max,
      JSON.stringify(analysis.quality),
      JSON.stringify(analysis.suitability),
      JSON.stringify(analysis.capabilities),
      ds.id,
    );

    res.json({
      retrained_rows_added: records.length,
      new_row_count: rows.length,
      message: 'Monitoring observations incorporated into working dataset. Run Demand Forecasting to refresh predictions.',
    });
  });

  // --- AI ASSISTANT ---
  app.get('/api/v1/assistant/messages', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const ds = getActiveOrOwnedDataset(db, req.user!.id);
    const msgs = db
      .prepare('SELECT * FROM assistant_messages WHERE user_id = ? AND (dataset_id = ? OR dataset_id IS NULL) ORDER BY id ASC LIMIT 50')
      .all(req.user!.id, ds?.id ?? null);
    res.json({ messages: msgs });
  });

  app.post('/api/v1/assistant/query', requireAuth(db), async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const question = String(req.body?.question || '').trim();
    if (!question) {
      res.status(400).json({ error: 'Question cannot be empty.' });
      return;
    }
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'Upload or select a dataset first so the assistant has grounded data.' });
      return;
    }

    db.prepare('INSERT INTO assistant_messages (user_id, dataset_id, role, content, mode) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, ds.id, 'user', question, 'user');

    const { answer, mode } = await queryGroundedAssistant(db, user, ds, question);

    db.prepare('INSERT INTO assistant_messages (user_id, dataset_id, role, content, mode) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, ds.id, 'assistant', answer, mode);

    res.json({ answer, mode });
  });

  // --- REPORTS ---
  app.get('/api/v1/reports/summary', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const mappings = getColumnMappings(db, ds.id);
    const analytics = computeHistoricalAnalytics(ds, mappings);
    const quality = JSON.parse(ds.quality_report_json || '{}');
    const suitability = JSON.parse(ds.suitability_json || '{}');
    const capabilities = JSON.parse(ds.capabilities_json || '{}');

    const exp = db
      .prepare('SELECT * FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as { id: number; best_model_name: string; horizon: number; validation_notes: string; created_at: string } | undefined;

    const models = exp
      ? db.prepare('SELECT model_name, is_multivariate, is_selected, val_mae, val_rmse, val_wape, test_mae, test_rmse, test_wape, test_r2, status, notes FROM model_evaluation_results WHERE experiment_id = ?').all(exp.id)
      : [];
    const forecasts = exp
      ? db.prepare('SELECT period_label, predicted_demand, lower_pi, upper_pi FROM forecast_outputs WHERE experiment_id = ? AND locality = \'__ALL__\' AND is_historical = 0 ORDER BY step_index ASC').all(exp.id)
      : [];
    const localities = exp
      ? db.prepare('SELECT locality, forecast_status, historical_mean, forecast_mean, growth_pct, available_supply, estimated_shortage, deficit_pct, risk_level, priority_rank FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC').all(exp.id)
      : [];
    const optimization = db
      .prepare('SELECT * FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as Record<string, unknown> | undefined;
    const recommendations = db
      .prepare('SELECT locality, category, finding, supporting_data, recommended_action, urgency, reliability FROM recommendations WHERE dataset_id = ? AND user_id = ?')
      .all(ds.id, user.id);

    res.json({
      generated_at: new Date().toISOString(),
      organization: user.organization,
      operator: user.full_name,
      dataset: {
        name: ds.name,
        rows: ds.cleaned_row_count ?? ds.row_count,
        frequency: ds.frequency,
        date_range: ds.date_min && ds.date_max ? `${ds.date_min} to ${ds.date_max}` : 'N/A',
        is_cleaned: Boolean(ds.is_cleaned),
      },
      quality,
      suitability,
      capabilities,
      historical_kpis: analytics.kpis,
      experiment: exp ?? null,
      models,
      forecasts,
      localities,
      optimization: optimization
        ? { ...optimization, allocations: JSON.parse(String(optimization.allocations_json || '[]')) }
        : null,
      recommendations,
    });
  });

  app.get('/api/v1/reports/export/csv', requireAuth(db), (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const ds = getActiveOrOwnedDataset(db, user.id);
    if (!ds) {
      res.status(404).json({ error: 'No active dataset found.' });
      return;
    }
    const exp = db
      .prepare('SELECT id, best_model_name FROM forecast_experiments WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1')
      .get(ds.id, user.id) as { id: number; best_model_name: string } | undefined;

    const lines: string[] = [];
    lines.push(`AQUORA Analytical Report,${ds.name},${new Date().toISOString()}`);
    if (exp) {
      lines.push('');
      lines.push('Period,Predicted Demand,Lower PI,Upper PI');
      const fRows = db
        .prepare('SELECT period_label, predicted_demand, lower_pi, upper_pi FROM forecast_outputs WHERE experiment_id = ? AND locality = \'__ALL__\' AND is_historical = 0 ORDER BY step_index ASC')
        .all(exp.id) as Array<{ period_label: string; predicted_demand: number; lower_pi: number; upper_pi: number }>;
      for (const r of fRows) {
        lines.push(`${r.period_label},${r.predicted_demand},${r.lower_pi},${r.upper_pi}`);
      }

      const lRows = db
        .prepare('SELECT locality, historical_mean, forecast_mean, available_supply, estimated_shortage, deficit_pct, risk_level, priority_rank FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC')
        .all(exp.id) as Array<Record<string, unknown>>;
      if (lRows.length > 0) {
        lines.push('');
        lines.push('Rank,Locality,Historical Mean,Forecast Mean,Available Supply,Estimated Shortage,Deficit %,Risk Level');
        for (const l of lRows) {
          lines.push(`${l.priority_rank},"${l.locality}",${l.historical_mean},${l.forecast_mean ?? ''},${l.available_supply ?? ''},${l.estimated_shortage ?? ''},${l.deficit_pct ?? ''},${l.risk_level}`);
        }
      }
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="aquora_report_${ds.id}.csv"`);
    res.send(lines.join('\n'));
  });

  return app;
}
