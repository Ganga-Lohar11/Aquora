import fs from 'node:fs';
import {
  parseCsvContent,
  toPeriodIso,
  type ColumnMappingInfo,
  type CsvRow,
  type DatasetCapabilities,
  type DatasetSuitabilityReport,
} from './dataPipeline.ts';
import type { DatasetRow, UserRow } from '../db/database.ts';
import { runForecastingPipeline, type ForecastRunResult, type TimeSeriesPoint } from '../ml/forecastingEngine.ts';

export function loadDatasetCsv(dataset: DatasetRow): { headers: string[]; rows: CsvRow[] } {
  const filePath = dataset.is_cleaned && dataset.cleaned_csv_path && fs.existsSync(dataset.cleaned_csv_path)
    ? dataset.cleaned_csv_path
    : dataset.raw_csv_path;
  const content = fs.readFileSync(filePath, 'utf-8');
  return parseCsvContent(content);
}

export function classifyShortageRisk(
  deficitPct: number | null,
  user: Pick<UserRow, 'moderate_threshold_pct' | 'high_threshold_pct' | 'critical_threshold_pct'>,
): 'Normal' | 'Moderate' | 'High' | 'Critical' | 'Unknown' {
  if (deficitPct === null || !Number.isFinite(deficitPct)) return 'Unknown';
  if (deficitPct >= user.critical_threshold_pct) return 'Critical';
  if (deficitPct >= user.high_threshold_pct) return 'High';
  if (deficitPct >= user.moderate_threshold_pct) return 'Moderate';
  return 'Normal';
}

export function extractTimeSeriesFromRows(
  rows: CsvRow[],
  mappings: ColumnMappingInfo[],
  targetLocality?: string,
): {
  series: TimeSeriesPoint[];
  supplySeries: Array<{ period: string; supply: number }>;
  coordinates: { lat: number | null; lon: number | null };
  exogenousCols: string[];
} {
  const getCol = (role: ColumnMappingInfo['selected_role']) =>
    mappings.find((m) => m.selected_role === role)?.column_name ?? null;

  const tsCol = getCol('timestamp');
  const consCol = getCol('consumption') ?? getCol('demand');
  const supplyCol = getCol('supply');
  const locCol = getCol('locality');
  const latCol = getCol('latitude');
  const lonCol = getCol('longitude');

  const exogRoles: ColumnMappingInfo['selected_role'][] = [
    'rainfall',
    'temperature',
    'humidity',
    'population',
    'connections',
    'reservoir_level',
  ];
  const exogMap = exogRoles
    .map((r) => ({ role: r, col: getCol(r) }))
    .filter((x): x is { role: ColumnMappingInfo['selected_role']; col: string } => Boolean(x.col));

  const filtered = targetLocality && targetLocality !== '__ALL__' && locCol
    ? rows.filter((r) => (r[locCol] ?? '').trim() === targetLocality)
    : rows;

  // Compute coordinates if valid
  let lat: number | null = null;
  let lon: number | null = null;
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

  // Group by period ISO date (summing consumption/supply across localities for __ALL__, averaging weather/rates)
  const grouped = new Map<
    string,
    {
      consVals: number[];
      supplyVals: number[];
      exogBuckets: Record<string, number[]>;
    }
  >();

  for (const r of filtered) {
    const period = toPeriodIso(r[tsCol] ?? '');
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
  const series: TimeSeriesPoint[] = [];
  const supplySeries: Array<{ period: string; supply: number }> = [];

  for (const p of periods) {
    const g = grouped.get(p)!;
    const totalCons = g.consVals.reduce((a, b) => a + b, 0);
    const exogObj: Record<string, number> = {};
    for (const ex of exogMap) {
      const arr = g.exogBuckets[ex.col];
      if (arr && arr.length > 0) {
        // Sum population/connections when aggregating across localities, average weather/reservoir
        const shouldSum = (targetLocality === '__ALL__' || !targetLocality) && ['population', 'connections'].includes(ex.role);
        exogObj[ex.col] = shouldSum
          ? arr.reduce((a, b) => a + b, 0)
          : arr.reduce((a, b) => a + b, 0) / arr.length;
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
    exogenousCols: exogMap.map((x) => x.col),
  };
}

export function computeHistoricalAnalytics(
  dataset: DatasetRow,
  mappings: ColumnMappingInfo[],
  filters: { locality?: string; dateFrom?: string; dateTo?: string } = {},
) {
  const { rows } = loadDatasetCsv(dataset);
  const suitability = JSON.parse(dataset.suitability_json || '{}') as DatasetSuitabilityReport;
  const capabilities = JSON.parse(dataset.capabilities_json || '{}') as DatasetCapabilities;

  const getCol = (role: ColumnMappingInfo['selected_role']) =>
    mappings.find((m) => m.selected_role === role)?.column_name ?? null;
  const consCol = getCol('consumption') ?? getCol('demand');
  const supplyCol = getCol('supply');
  const locCol = getCol('locality');
  const tsCol = getCol('timestamp');
  const connCol = getCol('connections');
  const popCol = getCol('population');

  const allLocalities = locCol
    ? Array.from(new Set(rows.map((r) => (r[locCol] ?? '').trim()).filter(Boolean))).sort()
    : [];

  let filteredRows = rows;
  if (filters.locality && filters.locality !== '__ALL__' && locCol) {
    filteredRows = filteredRows.filter((r) => (r[locCol] ?? '').trim() === filters.locality);
  }
  if (tsCol && (filters.dateFrom || filters.dateTo)) {
    filteredRows = filteredRows.filter((r) => {
      const iso = toPeriodIso(r[tsCol] ?? '');
      if (!iso) return false;
      if (filters.dateFrom && iso < filters.dateFrom) return false;
      if (filters.dateTo && iso > filters.dateTo) return false;
      return true;
    });
  }

  const consNums = consCol
    ? filteredRows.map((r) => Number(r[consCol])).filter((v) => Number.isFinite(v))
    : [];
  const sortedCons = [...consNums].sort((a, b) => a - b);
  const mean = consNums.length > 0 ? consNums.reduce((a, b) => a + b, 0) / consNums.length : 0;
  const median =
    sortedCons.length > 0
      ? sortedCons.length % 2 === 0
        ? (sortedCons[sortedCons.length / 2 - 1] + sortedCons[sortedCons.length / 2]) / 2
        : sortedCons[Math.floor(sortedCons.length / 2)]
      : 0;
  const peak = sortedCons.length > 0 ? sortedCons[sortedCons.length - 1] : 0;
  const min = sortedCons.length > 0 ? sortedCons[0] : 0;
  const std =
    consNums.length > 1
      ? Math.sqrt(consNums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / consNums.length)
      : 0;
  const cvPct = mean > 1e-6 ? (std / mean) * 100 : 0;

  // Time-series trend
  let trendSeries: Array<{ period: string; consumption: number; supply: number | null }> = [];
  let trendGrowthPct: number | null = null;
  let monthlyProfile: Array<{ month: string; avg_consumption: number }> = [];

  if (tsCol && consCol && suitability.frequency !== 'snapshot') {
    const extracted = extractTimeSeriesFromRows(filteredRows, mappings, filters.locality);
    const supplyMap = new Map(extracted.supplySeries.map((s) => [s.period, s.supply]));
    trendSeries = extracted.series.map((pt) => ({
      period: pt.period,
      consumption: Number(pt.value.toFixed(2)),
      supply: supplyMap.has(pt.period) ? Number(supplyMap.get(pt.period)!.toFixed(2)) : null,
    }));

    if (trendSeries.length >= 4) {
      const half = Math.floor(trendSeries.length / 2);
      const firstAvg = trendSeries.slice(0, half).reduce((a, b) => a + b.consumption, 0) / half;
      const secondAvg = trendSeries.slice(half).reduce((a, b) => a + b.consumption, 0) / (trendSeries.length - half);
      if (firstAvg > 1e-6) {
        trendGrowthPct = Number((((secondAvg - firstAvg) / firstAvg) * 100).toFixed(2));
      }
    }

    // Seasonal monthly breakdown only when sub-annual frequency exists
    if (['daily', 'weekly', 'monthly'].includes(suitability.frequency)) {
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const buckets = Array.from({ length: 12 }, () => [] as number[]);
      for (const pt of trendSeries) {
        const m = Number(pt.period.slice(5, 7));
        if (m >= 1 && m <= 12) buckets[m - 1].push(pt.consumption);
      }
      monthlyProfile = buckets
        .map((vals, i) => ({
          month: monthNames[i],
          avg_consumption: vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : 0,
        }))
        .filter((x) => x.avg_consumption > 0);
    }
  }

  // Cross-sectional locality summary
  const localityBreakdown: Array<{
    locality: string;
    observations: number;
    avg_consumption: number;
    total_consumption: number;
    avg_supply: number | null;
    per_connection_use: number | null;
    per_capita_use: number | null;
  }> = [];

  if (locCol && consCol) {
    const byLoc = new Map<string, CsvRow[]>();
    for (const r of filteredRows) {
      const loc = (r[locCol] ?? '').trim();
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
        per_connection_use: avgConn ? Number(((avgC * 1000) / avgConn).toFixed(3)) : null,
        per_capita_use: avgPop ? Number(((avgC * 1e6) / avgPop).toFixed(2)) : null,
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
      trend_growth_pct: trendGrowthPct,
    },
    trend_series: trendSeries,
    monthly_profile: monthlyProfile,
    locality_breakdown: localityBreakdown,
  };
}

export interface LocalityComputation {
  locality: string;
  observation_count: number;
  forecast_status: 'forecasted' | 'insufficient_data';
  limitation_reason: string | null;
  best_model: string | null;
  historical_mean: number;
  historical_latest: number;
  forecast_mean: number | null;
  forecast_peak: number | null;
  growth_pct: number | null;
  z_score_anomaly: number;
  is_unusually_high: boolean;
  available_supply: number | null;
  supply_is_observed: boolean;
  estimated_shortage: number | null;
  deficit_pct: number | null;
  risk_level: string;
  priority_rank: number;
  latitude: number | null;
  longitude: number | null;
  forecast_steps: ForecastRunResult['future_forecasts'];
  historical_series: Array<{ period: string; actual: number }>;
  explainability: ForecastRunResult['explainability'] | null;
}

export function computeLocalityIntelligence(
  dataset: DatasetRow,
  mappings: ColumnMappingInfo[],
  user: UserRow,
  horizon: number,
  supplyOverrides: Map<string, number>,
): LocalityComputation[] {
  const { rows } = loadDatasetCsv(dataset);
  const suitability = JSON.parse(dataset.suitability_json || '{}') as DatasetSuitabilityReport;
  const locCol = mappings.find((m) => m.selected_role === 'locality')?.column_name;
  if (!locCol) return [];

  const localities = Array.from(new Set(rows.map((r) => (r[locCol] ?? '').trim()).filter(Boolean))).sort();
  const results: LocalityComputation[] = [];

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

    const latestObservedSupply =
      extracted.supplySeries.length > 0
        ? extracted.supplySeries[extracted.supplySeries.length - 1].supply
        : null;
    const overrideSupply = supplyOverrides.get(loc);
    const effectiveSupply = overrideSupply !== undefined ? overrideSupply : latestObservedSupply;
    const supplyIsObserved = overrideSupply === undefined && latestObservedSupply !== null;

    if (n < 8) {
      results.push({
        locality: loc,
        observation_count: n,
        forecast_status: 'insufficient_data',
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
        risk_level: 'Unknown',
        priority_rank: 999,
        latitude: extracted.coordinates.lat,
        longitude: extracted.coordinates.lon,
        forecast_steps: [],
        historical_series: extracted.series.map((s) => ({ period: s.period, actual: s.value })),
        explainability: null,
      });
      continue;
    }

    const run = runForecastingPipeline(extracted.series, {
      frequency: suitability.frequency,
      horizon,
      exogenousColumns: extracted.exogenousCols,
    });

    const fVals = run.future_forecasts.map((f) => f.predicted_demand);
    const fMean = fVals.reduce((a, b) => a + b, 0) / Math.max(1, fVals.length);
    const fPeak = Math.max(...fVals);
    const growthPct = histMean > 1e-6 ? Number((((fMean - histMean) / histMean) * 100).toFixed(2)) : 0;

    let estShortage: number | null = null;
    let deficitPct: number | null = null;
    let riskLevel = 'Unknown';
    if (effectiveSupply !== null) {
      estShortage = Number(Math.max(0, fMean - effectiveSupply).toFixed(3));
      deficitPct = fMean > 1e-6 ? Number(((estShortage / fMean) * 100).toFixed(2)) : 0;
      riskLevel = classifyShortageRisk(deficitPct, user);
    }

    results.push({
      locality: loc,
      observation_count: n,
      forecast_status: 'forecasted',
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
      explainability: run.explainability,
    });
  }

  // Rank localities by composite future risk + projected demand + growth (NOT historical consumption alone)
  const riskScoreMap: Record<string, number> = {
    Critical: 400,
    High: 300,
    Moderate: 200,
    Normal: 100,
    Unknown: 50,
  };
  results.sort((a, b) => {
    const scoreA =
      (riskScoreMap[a.risk_level] ?? 0) +
      (a.deficit_pct ?? 0) * 2.5 +
      (a.forecast_mean ?? a.historical_mean) * 0.5 +
      Math.max(0, a.growth_pct ?? 0);
    const scoreB =
      (riskScoreMap[b.risk_level] ?? 0) +
      (b.deficit_pct ?? 0) * 2.5 +
      (b.forecast_mean ?? b.historical_mean) * 0.5 +
      Math.max(0, b.growth_pct ?? 0);
    return scoreB - scoreA;
  });

  results.forEach((r, idx) => {
    r.priority_rank = idx + 1;
  });

  return results;
}

export interface GeneratedRecommendation {
  locality: string;
  category: string;
  finding: string;
  supporting_data: string;
  why_it_matters: string;
  recommended_action: string;
  urgency: 'Critical' | 'High' | 'Medium' | 'Low';
  reliability: 'High' | 'Moderate' | 'Low';
}

export function buildGroundedRecommendations(
  dataset: DatasetRow,
  experiment: { best_model_name: string; horizon: number; test_wape: number | null },
  localities: Array<{
    locality: string;
    observation_count: number;
    forecast_status: string;
    limitation_reason: string | null;
    historical_mean: number;
    forecast_mean: number | null;
    growth_pct: number | null;
    z_score_anomaly: number;
    is_unusually_high: number | boolean;
    available_supply: number | null;
    supply_is_observed: number | boolean;
    estimated_shortage: number | null;
    deficit_pct: number | null;
    risk_level: string;
  }>,
  latestOptimization?: {
    shortage_before: number | null;
    shortage_after: number;
    improvement_pct: number | null;
  } | null,
): GeneratedRecommendation[] {
  const recs: GeneratedRecommendation[] = [];
  const reliability: 'High' | 'Moderate' | 'Low' =
    experiment.test_wape !== null && experiment.test_wape <= 10
      ? 'High'
      : experiment.test_wape !== null && experiment.test_wape <= 20
        ? 'Moderate'
        : 'Low';

  const wapeText = experiment.test_wape !== null ? `test WAPE ${experiment.test_wape.toFixed(1)}%` : 'chronological validation';

  for (const loc of localities) {
    if (loc.forecast_status === 'insufficient_data') {
      recs.push({
        locality: loc.locality,
        category: 'Need More Past Records',
        finding: `${loc.locality} does not have enough past water readings to make a reliable forecast.`,
        supporting_data: `Only ${loc.observation_count} past period(s) recorded (at least 8 needed).`,
        why_it_matters: 'Without enough history, the forecast can miss busy days or seasonal water spikes.',
        recommended_action: 'Add older meter readings or daily water logs for this area, then run the forecast again.',
        urgency: 'Medium',
        reliability: 'High',
      });
      continue;
    }

    if (loc.estimated_shortage !== null && loc.estimated_shortage > 0 && ['Critical', 'High', 'Moderate'].includes(loc.risk_level)) {
      const supLabel = loc.supply_is_observed ? 'recorded water supply' : 'entered water supply';
      recs.push({
        locality: loc.locality,
        category: 'Water Shortage Risk',
        finding: `${loc.locality} may run short of water by about ${loc.estimated_shortage.toFixed(2)} units each period (${loc.deficit_pct?.toFixed(1)}% short).`,
        supporting_data: `Expected water use is ${loc.forecast_mean?.toFixed(2)} vs ${supLabel} of ${loc.available_supply?.toFixed(2)} over the next ${experiment.horizon} periods.`,
        why_it_matters: 'When supply is lower than demand, pipe pressure drops and homes or businesses can run out of water.',
        recommended_action: loc.risk_level === 'Critical'
          ? 'Send extra water here first using Distribution Optimizer, lower pressure in off-peak hours, and send a crew to check for pipe leaks.'
          : 'Move spare water from nearby areas that have extra supply, and ask large users to cut back during peak hours.',
        urgency: loc.risk_level === 'Critical' ? 'Critical' : loc.risk_level === 'High' ? 'High' : 'Medium',
        reliability,
      });
    }

    if (loc.growth_pct !== null && loc.growth_pct >= 8) {
      recs.push({
        locality: loc.locality,
        category: 'Water Use Rising Fast',
        finding: `${loc.locality} is expected to use ${loc.growth_pct.toFixed(1)}% more water than its usual past average.`,
        supporting_data: `Past average was ${loc.historical_mean.toFixed(2)}, while expected use ahead is ${loc.forecast_mean?.toFixed(2)}.`,
        why_it_matters: 'If water use keeps climbing this fast, backup tanks and reserves can run low even on normal days.',
        recommended_action: 'Check new water connections, review large commercial water use, and plan extra pump capacity.',
        urgency: loc.growth_pct >= 15 ? 'High' : 'Medium',
        reliability,
      });
    }

    if (loc.is_unusually_high) {
      recs.push({
        locality: loc.locality,
        category: 'Sudden Jump in Water Use',
        finding: `${loc.locality} recently used much more water than normal.`,
        supporting_data: `Recent reading jumped well above its usual average of ${loc.historical_mean.toFixed(2)}.`,
        why_it_matters: 'A sudden spike often means an underground pipe leak, burst main, or a faulty water meter.',
        recommended_action: 'Send a field team to check the main pipes and flow meters in this area for leaks or broken meters.',
        urgency: 'High',
        reliability: 'High',
      });
    }
  }

  if (latestOptimization && latestOptimization.shortage_before !== null && latestOptimization.improvement_pct !== null && latestOptimization.improvement_pct > 1) {
    recs.push({
      locality: 'All Areas',
      category: 'Better Water Sharing Plan',
      finding: `Moving water between areas can cut total water shortages by ${latestOptimization.improvement_pct.toFixed(1)}%.`,
      supporting_data: `Total shortage drops from ${latestOptimization.shortage_before.toFixed(2)} down to ${latestOptimization.shortage_after.toFixed(2)} using your current water supply.`,
      why_it_matters: 'Sending spare water to the areas running lowest keeps taps running without needing new water sources.',
      recommended_action: 'Open Distribution Optimizer to see how much water to shift and which valves or pumps to adjust.',
      urgency: 'High',
      reliability,
    });
  }

  if (recs.length === 0) {
    recs.push({
      locality: 'All Areas',
      category: 'Water Supply Looks Steady',
      finding: `Expected water use in "${dataset.name}" stays close to normal past levels with no shortages flagged.`,
      supporting_data: `Checked over the next ${experiment.horizon} periods using ${experiment.best_model_name}.`,
      why_it_matters: 'Steady water demand gives field teams a good window to service pumps, fix minor leaks, and check meters.',
      recommended_action: 'Keep entering new meter readings in Monitoring so you spot any sudden jumps early.',
      urgency: 'Low',
      reliability,
    });
  }

  const urgencyOrder: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  return recs.sort((a, b) => (urgencyOrder[a.urgency] ?? 9) - (urgencyOrder[b.urgency] ?? 9)).slice(0, 18);
}

export function evaluateMonitoringDrift(
  historicalValues: number[],
  records: Array<{ actual_consumption: number; predicted_demand: number | null }>,
  errorThresholdPct: number,
) {
  if (records.length === 0) {
    return {
      observation_count: 0,
      mean_mae: null,
      mean_wape: null,
      mean_bias: null,
      drift_detected: false,
      drift_type: 'none' as const,
      summary: 'No post-forecast actual observations logged yet.',
    };
  }

  const withPred = records.filter((r) => r.predicted_demand !== null && Number.isFinite(r.predicted_demand));
  let mae: number | null = null;
  let wape: number | null = null;
  let bias: number | null = null;

  if (withPred.length > 0) {
    const absErrs = withPred.map((r) => Math.abs(r.actual_consumption - r.predicted_demand!));
    const signedErrs = withPred.map((r) => r.actual_consumption - r.predicted_demand!);
    const sumAct = withPred.reduce((s, r) => s + Math.abs(r.actual_consumption), 0);
    mae = Number((absErrs.reduce((a, b) => a + b, 0) / withPred.length).toFixed(3));
    wape = sumAct > 1e-6 ? Number(((absErrs.reduce((a, b) => a + b, 0) / sumAct) * 100).toFixed(2)) : null;
    bias = Number((signedErrs.reduce((a, b) => a + b, 0) / withPred.length).toFixed(3));
  }

  // Statistical concept drift test (comparing new actuals distribution vs historical training distribution)
  const histMean = historicalValues.length > 0
    ? historicalValues.reduce((a, b) => a + b, 0) / historicalValues.length
    : 0;
  const histStd = historicalValues.length > 1
    ? Math.sqrt(historicalValues.reduce((acc, v) => acc + (v - histMean) ** 2, 0) / (historicalValues.length - 1))
    : 1;
  const newMean = records.reduce((s, r) => s + r.actual_consumption, 0) / records.length;
  const seDiff = histStd / Math.sqrt(Math.max(1, records.length));
  const distZ = seDiff > 1e-6 ? Math.abs(newMean - histMean) / seDiff : 0;

  const perfDeteriorated = wape !== null && wape > errorThresholdPct;
  const conceptShift = records.length >= 2 && distZ >= 2.2;

  let driftType: 'none' | 'performance_deterioration' | 'concept_drift' | 'both' = 'none';
  if (perfDeteriorated && conceptShift) driftType = 'both';
  else if (conceptShift) driftType = 'concept_drift';
  else if (perfDeteriorated) driftType = 'performance_deterioration';

  let summary = 'Forecast accuracy remains within configured tolerance.';
  if (driftType === 'both') {
    summary = `Both statistical concept drift (consumption distribution shifted by ${distZ.toFixed(2)} SE) and error threshold breach (WAPE ${wape?.toFixed(1)}% > ${errorThresholdPct}%) detected. Retraining strongly recommended.`;
  } else if (driftType === 'concept_drift') {
    summary = `Statistical concept drift detected: recent consumption mean (${newMean.toFixed(2)}) shifted significantly from historical mean (${histMean.toFixed(2)}, Z=${distZ.toFixed(2)}).`;
  } else if (driftType === 'performance_deterioration') {
    summary = `Model performance deterioration detected: realized WAPE (${wape?.toFixed(1)}%) exceeds alert threshold (${errorThresholdPct}%) without a statistically significant mean regime shift.`;
  }

  return {
    observation_count: records.length,
    mean_mae: mae,
    mean_wape: wape,
    mean_bias: bias,
    distribution_z_score: Number(distZ.toFixed(2)),
    drift_detected: driftType !== 'none',
    drift_type: driftType,
    summary,
  };
}
