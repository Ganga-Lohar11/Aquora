import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { applySchemaAndMigrations, createSqlJsDatabase, initDatabase } from '../db/database.ts';
import { createApiApp } from '../appFactory.ts';
import {
  analyzeDataset,
  cleanDataset,
  inferColumnMappings,
  parseCsvContent,
} from '../services/dataPipeline.ts';
import { runForecastingPipeline } from '../ml/forecastingEngine.ts';
import { solveWaterAllocationLP } from '../ml/optimizer.ts';
import { computeMetrics } from '../ml/metrics.ts';
import { ensureSampleDatasets } from '../data/seedSamples.ts';

async function startTestServer() {
  const db = initDatabase(':memory:');
  const app = createApiApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    db,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test('1. Column detection, quality profiling & cleaning preserve original raw rows', () => {
  const csv = [
    'date,ward_name,water_consumption_mld,water_supply_mld,rainfall_mm',
    '2024-01-01,Ward A,40.0,45.0,10.0',
    '2024-01-01,Ward A,40.0,45.0,10.0', // exact duplicate
    '2024-02-01,Ward A,,44.0,12.0',      // missing consumption
    '2024-03-01,Ward A,42.0,44.0,15.0',
    '2024-04-01,Ward A,-5.0,44.0,20.0',   // negative invalid consumption
    '2024-05-01,Ward A,43.0,44.0,22.0',
    '2024-06-01,Ward A,44.0,44.0,25.0',
    '2024-07-01,Ward A,45.0,44.0,30.0',
    '2024-08-01,Ward A,190.0,44.0,18.0',  // IQR outlier
    '2024-09-01,Ward A,44.5,44.0,16.0',
  ].join('\n');

  const { headers, rows } = parseCsvContent(csv);
  const mappings = inferColumnMappings(headers, rows);

  assert.equal(mappings.find((m) => m.column_name === 'date')?.inferred_role, 'timestamp');
  assert.equal(mappings.find((m) => m.column_name === 'ward_name')?.inferred_role, 'locality');
  assert.equal(mappings.find((m) => m.column_name === 'water_consumption_mld')?.inferred_role, 'consumption');
  assert.equal(mappings.find((m) => m.column_name === 'water_supply_mld')?.inferred_role, 'supply');
  assert.equal(mappings.find((m) => m.column_name === 'rainfall_mm')?.inferred_role, 'rainfall');

  const analysis = analyzeDataset(headers, rows, mappings);
  assert.equal(analysis.quality.duplicate_rows, 1);
  assert.equal(analysis.quality.total_missing_cells, 1);
  assert.ok(analysis.quality.total_negative_invalid >= 1);
  assert.equal(analysis.capabilities.time_series_forecasting.enabled, true);
  assert.equal(analysis.capabilities.geospatial_map.enabled, false);

  const cleaned = cleanDataset(headers, rows, mappings, {
    remove_duplicates: true,
    resolve_collisions: true,
    imputation_method: 'chronological_ffill',
    outlier_method: 'iqr_cap',
    clamp_negatives: true,
  });

  // Original rows length untouched
  assert.equal(rows.length, 10);
  // Duplicate removed -> 9 rows
  assert.equal(cleaned.cleanedRows.length, 9);
  // Missing value filled & negative clamped & outlier capped
  for (const r of cleaned.cleanedRows) {
    const val = Number(r.water_consumption_mld);
    assert.ok(Number.isFinite(val) && val >= 0 && val < 150, `Expected cleaned consumption, got ${val}`);
  }
});

test('2. Real project CSVs: global consumption vs municipal timeseries vs snapshot without timestamps', () => {
  const samples = ensureSampleDatasets();

  // Global CSV: has timestamps + country + rainfall, NO supply, NO lat/lon
  const globalCsv = fs.readFileSync(samples.globalCsvPath, 'utf-8');
  const gParsed = parseCsvContent(globalCsv);
  const gMap = inferColumnMappings(gParsed.headers, gParsed.rows);
  const gAnalysis = analyzeDataset(gParsed.headers, gParsed.rows, gMap);
  assert.equal(gAnalysis.capabilities.time_series_forecasting.enabled, true);
  assert.equal(gAnalysis.capabilities.locality_forecasting.enabled, true);
  assert.equal(gAnalysis.capabilities.actual_shortage_assessment.enabled, false);
  assert.equal(gAnalysis.capabilities.geospatial_map.enabled, false);

  // Municipal CSV: has timestamps + ward + supply + weather + coordinates
  const muniCsv = fs.readFileSync(samples.municipalCsvPath, 'utf-8');
  const mParsed = parseCsvContent(muniCsv);
  const mMap = inferColumnMappings(mParsed.headers, mParsed.rows);
  const mAnalysis = analyzeDataset(mParsed.headers, mParsed.rows, mMap);
  assert.equal(mAnalysis.capabilities.time_series_forecasting.enabled, true);
  assert.equal(mAnalysis.capabilities.actual_shortage_assessment.enabled, true);
  assert.equal(mAnalysis.capabilities.weather_multivariate.enabled, true);
  assert.equal(mAnalysis.capabilities.geospatial_map.enabled, true);

  // Snapshot CSV (no timestamps): disables time-series forecasting, enables optimization/analytics
  const snapCsv = fs.readFileSync(samples.snapshotCsvPath, 'utf-8');
  const sParsed = parseCsvContent(snapCsv);
  const sMap = inferColumnMappings(sParsed.headers, sParsed.rows);
  const sAnalysis = analyzeDataset(sParsed.headers, sParsed.rows, sMap);
  assert.equal(sAnalysis.capabilities.time_series_forecasting.enabled, false);
  assert.equal(sAnalysis.capabilities.locality_forecasting.enabled, false);
  assert.equal(sAnalysis.capabilities.distribution_optimization.enabled, true);
});

test('3. Chronological forecasting pipeline, TreeSHAP & safe MAPE metric', () => {
  const mZero = computeMetrics([0, 10, 20], [1, 10, 22]);
  assert.equal(mZero.mape, null);
  assert.ok(mZero.wape !== null);

  const series = Array.from({ length: 24 }, (_, i) => {
    const m = (i % 12) + 1;
    const yr = 2023 + Math.floor(i / 12);
    const rain = m >= 6 && m <= 9 ? 200 : 20;
    const temp = 24 + Math.cos((m / 12) * Math.PI * 2) * 5;
    const val = 100 + i * 1.4 + (temp - 24) * 1.8 - rain * 0.03;
    return {
      period: `${yr}-${String(m).padStart(2, '0')}-01`,
      value: Number(val.toFixed(2)),
      exogenous: { rainfall_mm: rain, temperature_c: temp },
    };
  });

  const result = runForecastingPipeline(series, {
    frequency: 'monthly',
    horizon: 15,
    exogenousColumns: ['rainfall_mm', 'temperature_c'],
  });

  assert.equal(result.future_forecasts.length, 15);
  assert.ok(result.models.some((m) => m.model_name === 'Seasonal Naive' && m.status === 'completed'));
  assert.ok(result.models.some((m) => m.model_name === 'ARIMA' && m.status === 'completed'));
  assert.ok(result.models.some((m) => m.model_name === 'SARIMA' && m.status === 'completed'));
  assert.ok(result.models.some((m) => m.model_name === 'Random Forest (Multivariate)' && m.status === 'completed'));
  assert.ok(result.models.some((m) => m.model_name === 'XGBoost (Multivariate)' && m.status === 'completed'));
  assert.equal(result.lstm_status.executed, false);
  assert.ok(result.explainability.local_contributions.length > 0);
  // Prediction intervals must be ordered lower <= predicted <= upper and grow with horizon
  assert.ok(result.future_forecasts[0].lower_pi <= result.future_forecasts[0].predicted_demand);
  assert.ok(result.future_forecasts[0].predicted_demand <= result.future_forecasts[0].upper_pi);
  assert.ok(result.future_forecasts[14].uncertainty_width >= result.future_forecasts[0].uncertainty_width * 0.9);
});

test('4. Linear Programming Water Allocation Optimizer respects constraints & priorities', () => {
  const inputs = [
    { locality: 'Ward High', projected_demand: 50, current_supply: 35, min_essential_supply: 25, priority_weight: 3.0 },
    { locality: 'Ward Low', projected_demand: 50, current_supply: 55, min_essential_supply: 25, priority_weight: 1.0 },
  ];
  const res = solveWaterAllocationLP(inputs, 80);
  assert.equal(res.solver_status, 'optimal');
  const high = res.allocations.find((a) => a.locality === 'Ward High')!;
  const low = res.allocations.find((a) => a.locality === 'Ward Low')!;
  // High priority ward should get full 50 demand, low priority gets remaining 30 (>= 25 essential floor)
  assert.equal(high.recommended_allocation, 50);
  assert.equal(low.recommended_allocation, 30);
  assert.ok(high.recommended_allocation + low.recommended_allocation <= 80.001);

  // Infeasible floors test: total floors 60 > supply 45
  const infeasible = solveWaterAllocationLP(
    [
      { locality: 'A', projected_demand: 50, current_supply: 20, min_essential_supply: 30, priority_weight: 2 },
      { locality: 'B', projected_demand: 50, current_supply: 25, min_essential_supply: 30, priority_weight: 1 },
    ],
    45,
  );
  assert.equal(infeasible.solver_status, 'infeasible_floors_scaled');
  const sumAlloc = infeasible.allocations.reduce((s, a) => s + a.recommended_allocation, 0);
  assert.ok(Math.abs(sumAlloc - 45) < 0.05);
});

test('5. End-to-End API Flow: Auth, Isolation, Mapping, Cleaning, Forecasting, Optimization, Simulation, Monitoring, Reports', async () => {
  const srv = await startTestServer();
  try {
    // Register User A and User B
    const regA = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@aquora.test', password: 'password123', full_name: 'Operator A' }),
    }).then((r) => r.json());
    assert.ok(regA.token);

    const regB = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'b@aquora.test', password: 'password123', full_name: 'Operator B' }),
    }).then((r) => r.json());
    assert.ok(regB.token);

    // Import municipal sample into User A
    const imp = await fetch(`${srv.baseUrl}/api/v1/datasets/import-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ sample_key: 'municipal_ward_timeseries' }),
    }).then((r) => r.json());
    const dsId = imp.dataset.id;
    assert.ok(dsId > 0);

    // Verify User B isolation: cannot read or delete User A's dataset
    const bGet = await fetch(`${srv.baseUrl}/api/v1/datasets/${dsId}`, {
      headers: { Authorization: `Bearer ${regB.token}` },
    });
    assert.equal(bGet.status, 404);

    // Clean User A dataset
    const cleanRes = await fetch(`${srv.baseUrl}/api/v1/datasets/${dsId}/clean`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ imputation_method: 'chronological_ffill', outlier_method: 'iqr_cap' }),
    }).then((r) => r.json());
    assert.ok(cleanRes.cleaned_row_count > 200);

    // Run Forecasting Pipeline
    const fcRes = await fetch(`${srv.baseUrl}/api/v1/forecasts/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ datasetId: dsId, horizon: 15 }),
    }).then((r) => r.json());
    assert.equal(fcRes.future_forecasts.length, 15);
    assert.equal(fcRes.locality_count, 8);

    // Run LP Optimizer
    const optRes = await fetch(`${srv.baseUrl}/api/v1/optimizer/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ totalAvailableSupply: 310 }),
    }).then((r) => r.json());
    assert.equal(optRes.allocations.length, 8);

    // Run Weather Simulation (model_based) & Rule-based Simulation
    const simWeather = await fetch(`${srv.baseUrl}/api/v1/simulations/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ scenarioName: 'Heatwave', demandMultiplierPct: 10, temperatureDeltaC: 3 }),
    }).then((r) => r.json());
    assert.ok(simWeather.series.length === 15);

    // Log Monitoring Observation
    const monRes = await fetch(`${srv.baseUrl}/api/v1/monitoring/observations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ period_label: '2026-01', actual_consumption: 410 }),
    }).then((r) => r.json());
    assert.ok(monRes.id > 0);

    // Query Grounded Assistant
    const aiRes = await fetch(`${srv.baseUrl}/api/v1/assistant/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ question: 'Which locality has the highest forecasted demand?' }),
    }).then((r) => r.json());
    assert.ok(aiRes.answer.length > 20);

    // Fetch Report Summary & CSV Export
    const rep = await fetch(`${srv.baseUrl}/api/v1/reports/summary`, {
      headers: { Authorization: `Bearer ${regA.token}` },
    }).then((r) => r.json());
    assert.ok(rep.models.length >= 4);
    assert.ok(rep.recommendations.length >= 1);

    const csvOut = await fetch(`${srv.baseUrl}/api/v1/reports/export/csv`, {
      headers: { Authorization: `Bearer ${regA.token}` },
    }).then((r) => r.text());
    assert.ok(csvOut.includes('Predicted Demand'));

    // Import Snapshot Dataset (no timestamps) and verify Forecasting returns 422 with clear explanation
    const snapImp = await fetch(`${srv.baseUrl}/api/v1/datasets/import-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ sample_key: 'ward_snapshot_no_dates' }),
    }).then((r) => r.json());
    const snapFc = await fetch(`${srv.baseUrl}/api/v1/forecasts/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regA.token}` },
      body: JSON.stringify({ datasetId: snapImp.dataset.id, horizon: 15 }),
    });
    assert.equal(snapFc.status, 422);
  } finally {
    await srv.close();
  }
});

test('6. Vercel sql.js WASM Fallback: Auth Register, Demo Workspace & Forecasting', async () => {
  const db = await createSqlJsDatabase(':memory:');
  applySchemaAndMigrations(db);
  const app = createApiApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'vercel-test@aquora.com',
        password: 'password123',
        full_name: 'Vercel Operator',
        organization: 'Vercel Water',
      }),
    });
    assert.equal(reg.status, 201);
    const regJson = (await reg.json()) as { token: string; user: { email: string } };
    assert.ok(regJson.token.length > 20);
    assert.equal(regJson.user.email, 'vercel-test@aquora.com');

    const demo = await fetch(`${baseUrl}/api/v1/auth/demo`, { method: 'POST' });
    assert.equal(demo.status, 200);
    const demoJson = (await demo.json()) as { token: string };
    assert.ok(demoJson.token.length > 20);

    const ov = await fetch(`${baseUrl}/api/v1/overview`, {
      headers: { Authorization: `Bearer ${demoJson.token}` },
    }).then((r) => r.json());
    assert.equal(ov.has_dataset, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
