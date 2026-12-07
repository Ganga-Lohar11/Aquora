import { computeMetrics, computePredictionInterval, type EvaluationMetrics } from './metrics.ts';
import { GradientBoostedModel, RandomForestModel } from './treeModels.ts';

export interface TimeSeriesPoint {
  period: string; // ISO date e.g. 2024-01-01
  value: number;
  exogenous: Record<string, number>;
}

export interface ModelComparisonRow {
  model_name: string;
  is_multivariate: boolean;
  is_selected: boolean;
  status: 'completed' | 'skipped';
  notes: string;
  val_metrics: EvaluationMetrics;
  test_metrics: EvaluationMetrics;
  hyperparams: Record<string, unknown>;
  actual_vs_predicted: Array<{
    period: string;
    split: 'validation' | 'test';
    actual: number;
    predicted: number;
  }>;
}

export interface ForecastStep {
  step_index: number;
  period_label: string;
  predicted_demand: number;
  lower_pi: number;
  upper_pi: number;
  uncertainty_width: number;
}

export interface FeatureContribution {
  feature: string;
  importance_abs: number;
  local_contribution: number;
  feature_value: number | null;
}

export interface ExplainabilityPayload {
  method: 'TreeSHAP (Exact)' | 'Statistical Component Decomposition';
  model_name: string;
  base_value: number;
  predicted_first_step: number;
  global_importance: FeatureContribution[];
  local_contributions: FeatureContribution[];
  summary_text: string;
  causality_disclaimer: string;
}

export interface ForecastRunResult {
  best_model_name: string;
  frequency: string;
  seasonal_period: number;
  features_used: string[];
  exogenous_supported: string[];
  lstm_status: { executed: boolean; reason: string };
  validation_notes: string;
  historical_series: Array<{ period: string; actual: number }>;
  future_forecasts: ForecastStep[];
  models: ModelComparisonRow[];
  explainability: ExplainabilityPayload;
  residual_std: number;
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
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
  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

function fitRidgeOLS(X: number[][], y: number[], ridgeLambda = 1e-3): number[] {
  if (X.length === 0 || X[0].length === 0) return [];
  const p = X[0].length;
  const XtX = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const Xty = new Array<number>(p).fill(0);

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

export function inferSeasonalPeriod(frequency: string): number {
  if (frequency === 'monthly') return 12;
  if (frequency === 'weekly') return 4;
  if (frequency === 'daily') return 7;
  return 1;
}

export function advancePeriodLabel(lastIso: string, frequency: string, step: number): string {
  const base = new Date(lastIso + 'T00:00:00Z');
  if (Number.isNaN(base.getTime())) return `T+${step}`;

  if (frequency === 'yearly') {
    const d = new Date(Date.UTC(base.getUTCFullYear() + step, base.getUTCMonth(), base.getUTCDate()));
    return String(d.getUTCFullYear());
  }
  if (frequency === 'monthly') {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + step, 1));
    return d.toISOString().slice(0, 7);
  }
  if (frequency === 'weekly') {
    const d = new Date(base.getTime() + step * 7 * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const d = new Date(base.getTime() + step * 86400000);
  return d.toISOString().slice(0, 10);
}

function fitSeasonalNaive(train: number[], m: number) {
  return {
    predictSequence(history: number[], steps: number): number[] {
      const out: number[] = [];
      const buf = [...history];
      for (let h = 0; h < steps; h++) {
        const idx = buf.length - m;
        const val = idx >= 0 ? buf[idx] : buf[buf.length - 1] ?? 0;
        out.push(Math.max(0, val));
        buf.push(val);
      }
      return out;
    },
    predictOneStepWalk(history: number[], testLen: number, fullSeries: number[]): number[] {
      const preds: number[] = [];
      const start = history.length;
      for (let i = 0; i < testLen; i++) {
        const curIdx = start + i;
        const lagIdx = curIdx - m;
        const val = lagIdx >= 0 ? fullSeries[lagIdx] : fullSeries[curIdx - 1];
        preds.push(Math.max(0, val));
      }
      return preds;
    },
  };
}

function fitMovingAverageDrift(train: number[]) {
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
    predictOneStepWalk(startIdx: number, count: number, fullSeries: number[]): number[] {
      const preds: number[] = [];
      for (let i = 0; i < count; i++) {
        const t = startIdx + i;
        const slice = fullSeries.slice(Math.max(0, t - bestW), t);
        const ma = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        const slope = slice.length >= 2 ? (slice[slice.length - 1] - slice[0]) / (slice.length - 1) : 0;
        preds.push(Math.max(0, ma + bestDriftWeight * slope));
      }
      return preds;
    },
    forecast(history: number[], steps: number): number[] {
      const buf = [...history];
      const preds: number[] = [];
      for (let h = 0; h < steps; h++) {
        const slice = buf.slice(Math.max(0, buf.length - bestW));
        const ma = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        const slope = slice.length >= 2 ? (slice[slice.length - 1] - slice[0]) / (slice.length - 1) : 0;
        const val = Math.max(0, ma + bestDriftWeight * slope);
        preds.push(val);
        buf.push(val);
      }
      return preds;
    },
  };
}

interface ArimaFit {
  p: number;
  d: number;
  q: number;
  intercept: number;
  arCoeffs: number[];
  maCoeff: number;
  aic: number;
}

function fitArima(train: number[]): ArimaFit {
  let best: ArimaFit = {
    p: 1,
    d: 0,
    q: 0,
    intercept: train.reduce((a, b) => a + b, 0) / Math.max(1, train.length),
    arCoeffs: [0],
    maCoeff: 0,
    aic: Infinity,
  };

  for (const d of [0, 1]) {
    const diffSeries = d === 0 ? [...train] : train.slice(1).map((v, i) => v - train[i]);
    if (diffSeries.length < 5) continue;

    for (const p of [1, 2, 3]) {
      if (diffSeries.length <= p + 2) continue;
      const X: number[][] = [];
      const y: number[] = [];
      for (let t = p; t < diffSeries.length; t++) {
        const row = [1];
        for (let k = 1; k <= p; k++) row.push(diffSeries[t - k]);
        X.push(row);
        y.push(diffSeries[t]);
      }
      const beta = fitRidgeOLS(X, y, 0.05);
      const resids = y.map((yi, i) => yi - X[i].reduce((s, xij, j) => s + xij * beta[j], 0));

      // Optional MA(1) residual stage (Hannan-Rissanen)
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
            aic,
          };
        }
      }
    }
  }
  return best;
}

function arimaForecastOneStep(history: number[], fit: ArimaFit): { pred: number; components: Record<string, number> } {
  const diff = fit.d === 0 ? history : history.slice(1).map((v, i) => v - history[i]);
  let dPred = fit.intercept;
  let arContrib = 0;
  for (let k = 1; k <= fit.p; k++) {
    const val = diff[diff.length - k] ?? 0;
    arContrib += (fit.arCoeffs[k - 1] ?? 0) * val;
  }
  dPred += arContrib;

  // Estimate last residual for MA(1)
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
      ma_correction: maContrib,
    },
  };
}

interface SarimaFit {
  m: number;
  ar1: number;
  sar1: number;
  intercept: number;
}

function fitSarima(train: number[], m: number): SarimaFit | null {
  if (m < 2 || train.length < m + 4) return null;
  // Seasonal difference D=1: sdiff[t] = train[t] - train[t - m]
  const sdiff: number[] = [];
  for (let t = m; t < train.length; t++) {
    sdiff.push(train[t] - train[t - m]);
  }
  const lagOffset = Math.max(1, Math.min(m, sdiff.length - 2));
  if (sdiff.length <= lagOffset + 1) return null;

  const X: number[][] = [];
  const y: number[] = [];
  for (let t = lagOffset; t < sdiff.length; t++) {
    X.push([1, sdiff[t - 1], sdiff[t - lagOffset]]);
    y.push(sdiff[t]);
  }
  const beta = fitRidgeOLS(X, y, 0.1);
  return {
    m,
    intercept: beta[0] ?? 0,
    ar1: Math.max(-0.95, Math.min(0.95, beta[1] ?? 0)),
    sar1: Math.max(-0.95, Math.min(0.95, beta[2] ?? 0)),
  };
}

function sarimaForecastOneStep(history: number[], fit: SarimaFit): { pred: number; components: Record<string, number> } {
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
      seasonal_ar: fit.sar1 * sdiffSeason,
    },
  };
}

interface FeatureMatrixSpec {
  featureNames: string[];
  X: number[][];
  y: number[];
  exogMeans: Record<string, number>;
}

function buildFeatureVector(
  historyValues: number[],
  periodIso: string,
  tIndex: number,
  m: number,
  exogValues: Record<string, number>,
  exogCols: string[],
  exogMeans: Record<string, number>,
): number[] {
  const n = historyValues.length;
  const lag1 = historyValues[n - 1] ?? 0;
  const lag2 = historyValues[n - 2] ?? lag1;
  const lag3 = historyValues[n - 3] ?? lag2;
  const lagM = m > 1 ? historyValues[n - m] ?? lag1 : lag1;

  const win3 = [lag1, lag2, lag3];
  const rollMean3 = win3.reduce((a, b) => a + b, 0) / 3;
  const rollStd3 = Math.sqrt(win3.reduce((acc, v) => acc + (v - rollMean3) ** 2, 0) / 3);

  const d = new Date(periodIso + 'T00:00:00Z');
  const monthIdx = Number.isNaN(d.getTime()) ? (tIndex % 12) : d.getUTCMonth();
  const angle = (monthIdx / 12) * Math.PI * 2;

  const row = [
    lag1,
    lag2,
    lag3,
    ...(m > 1 ? [lagM] : []),
    rollMean3,
    rollStd3,
    Math.sin(angle),
    Math.cos(angle),
    tIndex,
  ];

  for (const col of exogCols) {
    const val = exogValues[col];
    row.push(Number.isFinite(val) ? val : exogMeans[col] ?? 0);
  }
  return row;
}

function buildTabularDataset(
  series: TimeSeriesPoint[],
  trainEndIdx: number,
  m: number,
  exogCols: string[],
): FeatureMatrixSpec {
  // Fit exogenous imputation means strictly on train fold [0, trainEndIdx)
  const exogMeans: Record<string, number> = {};
  for (const col of exogCols) {
    const vals = series
      .slice(0, trainEndIdx)
      .map((s) => s.exogenous[col])
      .filter((v) => Number.isFinite(v));
    exogMeans[col] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  }

  const featureNames = [
    'lag_1',
    'lag_2',
    'lag_3',
    ...(m > 1 ? [`lag_${m}`] : []),
    'roll_mean_3',
    'roll_std_3',
    'season_sin',
    'season_cos',
    'trend_index',
    ...exogCols,
  ];

  const startOffset = Math.min(Math.max(3, m > 1 ? Math.min(m, 4) : 3), Math.max(1, series.length - 4));
  const X: number[][] = [];
  const y: number[] = [];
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
        exogMeans,
      ),
    );
    y.push(series[t].value);
  }

  return { featureNames, X, y, exogMeans };
}

export function runForecastingPipeline(
  rawSeries: TimeSeriesPoint[],
  options: {
    frequency: string;
    horizon: number;
    exogenousColumns: string[];
    exogenousOverrides?: Record<string, number>;
  },
): ForecastRunResult {
  const series = [...rawSeries].sort((a, b) => a.period.localeCompare(b.period));
  const n = series.length;
  const m = inferSeasonalPeriod(options.frequency);

  if (n < 8) {
    throw new Error(`Insufficient chronological observations (${n}); at least 8 periods are required.`);
  }

  // Chronological Split: Train (~60%), Validation (~20%), Test (~20%) — minimum 2 val & 2 test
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

  // Determine exogenous columns that actually vary in training data
  const activeExogCols = options.exogenousColumns.filter((col) => {
    const trainExog = series.slice(0, trainLen).map((s) => s.exogenous[col]).filter((v) => Number.isFinite(v));
    if (trainExog.length < 3) return false;
    const min = Math.min(...trainExog);
    const max = Math.max(...trainExog);
    return max - min > 1e-6;
  });

  const modelRows: ModelComparisonRow[] = [];
  const valWalkResiduals = new Map<string, number[]>();
  const refitPredictors = new Map<
    string,
    {
      forecast: (steps: number) => ForecastStep[];
      explain: () => ExplainabilityPayload;
      hyperparams: Record<string, unknown>;
    }
  >();

  // Helper to attach actual vs predicted
  const buildAvP = (valPreds: number[], testPreds: number[]) => [
    ...valPreds.map((p, i) => ({
      period: series[trainLen + i].period,
      split: 'validation' as const,
      actual: Number(valActuals[i].toFixed(4)),
      predicted: Number(p.toFixed(4)),
    })),
    ...testPreds.map((p, i) => ({
      period: series[trainLen + valLen + i].period,
      split: 'test' as const,
      actual: Number(testActuals[i].toFixed(4)),
      predicted: Number(p.toFixed(4)),
    })),
  ];

  // 1. Seasonal Naive
  {
    const effM = m > 1 && trainLen >= m ? m : 1;
    const sn = fitSeasonalNaive(trainVals, effM);
    const valPreds = sn.predictOneStepWalk(trainVals, valLen, values);
    const testPreds = sn.predictOneStepWalk(values.slice(0, trainLen + valLen), testLen, values);
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    valWalkResiduals.set('Seasonal Naive', resids);

    modelRows.push({
      model_name: 'Seasonal Naive',
      is_multivariate: false,
      is_selected: false,
      status: 'completed',
      notes: `Baseline repeating value from t - ${effM} period(s).`,
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: { seasonal_lag: effM },
      actual_vs_predicted: buildAvP(valPreds, testPreds),
    });

    refitPredictors.set('Seasonal Naive', {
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
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4)),
          };
        });
      },
      explain: () => {
        const anchor = values[values.length - effM] ?? values[values.length - 1];
        return {
          method: 'Statistical Component Decomposition',
          model_name: 'Seasonal Naive',
          base_value: anchor,
          predicted_first_step: anchor,
          global_importance: [{ feature: `lag_${effM}`, importance_abs: anchor, local_contribution: anchor, feature_value: anchor }],
          local_contributions: [{ feature: `lag_${effM}`, importance_abs: anchor, local_contribution: anchor, feature_value: anchor }],
          summary_text: `Seasonal Naive carries forward the historical observation from ${effM} period(s) ago (${anchor.toFixed(2)}).`,
          causality_disclaimer: 'Lag persistence reflects historical temporal continuity, not a causal driver.',
        };
      },
    });
  }

  // 2. Moving Average + Drift Baseline
  {
    const ma = fitMovingAverageDrift(trainVals);
    const valPreds = ma.predictOneStepWalk(trainLen, valLen, values);
    const testPreds = ma.predictOneStepWalk(trainLen + valLen, testLen, values);
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    valWalkResiduals.set('Moving Average Baseline', resids);

    modelRows.push({
      model_name: 'Moving Average Baseline',
      is_multivariate: false,
      is_selected: false,
      status: 'completed',
      notes: `Tuned ${ma.window}-period moving average (drift weight=${ma.driftWeight}).`,
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: { window: ma.window, drift_weight: ma.driftWeight },
      actual_vs_predicted: buildAvP(valPreds, testPreds),
    });

    refitPredictors.set('Moving Average Baseline', {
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
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4)),
          };
        });
      },
      explain: () => {
        const slice = values.slice(-ma.window);
        const avg = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
        const slope = slice.length >= 2 ? ((slice[slice.length - 1] - slice[0]) / (slice.length - 1)) * ma.driftWeight : 0;
        const contribs: FeatureContribution[] = [
          { feature: `rolling_mean_${ma.window}`, importance_abs: Math.abs(avg), local_contribution: Number(avg.toFixed(3)), feature_value: Number(avg.toFixed(3)) },
          { feature: 'linear_drift', importance_abs: Math.abs(slope), local_contribution: Number(slope.toFixed(3)), feature_value: Number(slope.toFixed(3)) },
        ];
        return {
          method: 'Statistical Component Decomposition',
          model_name: 'Moving Average Baseline',
          base_value: Number(avg.toFixed(3)),
          predicted_first_step: Number(Math.max(0, avg + slope).toFixed(3)),
          global_importance: contribs,
          local_contributions: contribs,
          summary_text: `Combines the trailing ${ma.window}-period average (${avg.toFixed(2)}) with a local linear trend adjustment (${slope.toFixed(2)}).`,
          causality_disclaimer: 'Moving-average smoothing reflects recent consumption trajectory rather than causal exogenous drivers.',
        };
      },
    });
  }

  // 3. ARIMA(p,d,q)
  {
    const arimaFit = fitArima(trainVals);
    const valPreds = valActuals.map((_, i) => arimaForecastOneStep(values.slice(0, trainLen + i), arimaFit).pred);
    const testPreds = testActuals.map((_, i) => arimaForecastOneStep(values.slice(0, trainLen + valLen + i), arimaFit).pred);
    const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
    valWalkResiduals.set('ARIMA', resids);

    // Refit on full series for future forecasting while preserving leak-free validation/test metrics
    const refitArima = fitArima(values);
    const orderLabel = `ARIMA(${arimaFit.p},${arimaFit.d},${arimaFit.q})`;

    modelRows.push({
      model_name: 'ARIMA',
      is_multivariate: false,
      is_selected: false,
      status: 'completed',
      notes: `AIC-selected ${orderLabel} autoregressive integrated moving-average model.`,
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: { p: arimaFit.p, d: arimaFit.d, q: arimaFit.q },
      actual_vs_predicted: buildAvP(valPreds, testPreds),
    });

    refitPredictors.set('ARIMA', {
      hyperparams: { p: refitArima.p, d: refitArima.d, q: refitArima.q },
      forecast: (steps) => {
        const buf = [...values];
        const out: ForecastStep[] = [];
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
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4)),
          });
        }
        return out;
      },
      explain: () => {
        const step1 = arimaForecastOneStep(values, refitArima);
        const contribs: FeatureContribution[] = Object.entries(step1.components).map(([k, v]) => ({
          feature: k,
          importance_abs: Number(Math.abs(v).toFixed(3)),
          local_contribution: Number(v.toFixed(3)),
          feature_value: Number(v.toFixed(3)),
        }));
        return {
          method: 'Statistical Component Decomposition',
          model_name: `ARIMA(${refitArima.p},${refitArima.d},${refitArima.q})`,
          base_value: Number((step1.components.baseline_level ?? 0).toFixed(3)),
          predicted_first_step: Number(step1.pred.toFixed(3)),
          global_importance: contribs,
          local_contributions: contribs,
          summary_text: `Decomposes the next-period forecast (${step1.pred.toFixed(2)}) into baseline level, autoregressive lag momentum, and MA residual correction.`,
          causality_disclaimer: 'Autoregressive coefficients measure serial statistical dependence, not causal triggers.',
        };
      },
    });
  }

  // 4. SARIMA (when sub-annual seasonality is supported)
  {
    const sarimaFit = fitSarima(trainVals, m);
    if (sarimaFit) {
      const valPreds = valActuals.map((_, i) => sarimaForecastOneStep(values.slice(0, trainLen + i), sarimaFit).pred);
      const testPreds = testActuals.map((_, i) => sarimaForecastOneStep(values.slice(0, trainLen + valLen + i), sarimaFit).pred);
      const resids = [...valActuals.map((a, i) => a - valPreds[i]), ...testActuals.map((a, i) => a - testPreds[i])];
      const refitSarima = fitSarima(values, m) ?? sarimaFit;

      modelRows.push({
        model_name: 'SARIMA',
        is_multivariate: false,
        is_selected: false,
        status: 'completed',
        notes: `Seasonal ARIMA with seasonal period m=${m}.`,
        val_metrics: computeMetrics(valActuals, valPreds),
        test_metrics: computeMetrics(testActuals, testPreds),
        hyperparams: { m, ar1: sarimaFit.ar1, sar1: sarimaFit.sar1 },
        actual_vs_predicted: buildAvP(valPreds, testPreds),
      });

      refitPredictors.set('SARIMA', {
        hyperparams: { m, ar1: refitSarima.ar1, sar1: refitSarima.sar1 },
        forecast: (steps) => {
          const buf = [...values];
          const out: ForecastStep[] = [];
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
              uncertainty_width: Number((pi.upper - pi.lower).toFixed(4)),
            });
          }
          return out;
        },
        explain: () => {
          const step1 = sarimaForecastOneStep(values, refitSarima);
          const contribs: FeatureContribution[] = Object.entries(step1.components).map(([k, v]) => ({
            feature: k,
            importance_abs: Number(Math.abs(v).toFixed(3)),
            local_contribution: Number(v.toFixed(3)),
            feature_value: Number(v.toFixed(3)),
          }));
          return {
            method: 'Statistical Component Decomposition',
            model_name: `SARIMA (m=${m})`,
            base_value: Number((step1.components.seasonal_anchor ?? 0).toFixed(3)),
            predicted_first_step: Number(step1.pred.toFixed(3)),
            global_importance: contribs,
            local_contributions: contribs,
            summary_text: `Anchors forecast on same-season period (${(step1.components.seasonal_anchor ?? 0).toFixed(2)}) plus seasonal and non-seasonal AR adjustments.`,
            causality_disclaimer: 'Seasonal cycles reflect recurring calendar periodicity rather than direct causal mechanisms.',
          };
        },
      });
    } else {
      modelRows.push({
        model_name: 'SARIMA',
        is_multivariate: false,
        is_selected: false,
        status: 'skipped',
        notes: m < 2
          ? `Skipped: dataset frequency "${options.frequency}" has no sub-annual seasonal cycle (m=1).`
          : `Skipped: training split (${trainLen} obs) is shorter than required m+4 (${m + 4}) seasonal cycle.`,
        val_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        test_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        hyperparams: { m },
        actual_vs_predicted: [],
      });
    }
  }

  // Helper to train & evaluate Tree Models (Univariate & Multivariate)
  const runTreeModel = (
    label: string,
    kind: 'rf' | 'xgb',
    exogColsForRun: string[],
  ) => {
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
        status: 'skipped',
        notes: 'Skipped: insufficient lagged rows after feature windowing.',
        val_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        test_metrics: { mae: null, rmse: null, wape: null, mape: null, r2: null },
        hyperparams: {},
        actual_vs_predicted: [],
      });
      return;
    }

    const fitInstance = (X: number[][], y: number[]) => {
      if (kind === 'rf') {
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

    // Refit on all tabular observations for future forecasting + TreeSHAP
    const fullSpec = buildTabularDataset(series, series.length, m, exogColsForRun);
    const fullModel = fitInstance(fullSpec.X, fullSpec.y);

    const lastExog: Record<string, number> = {};
    for (const col of exogColsForRun) {
      const override = options.exogenousOverrides?.[col];
      const latestObs = series[n - 1].exogenous[col];
      lastExog[col] = Number.isFinite(override)
        ? override!
        : Number.isFinite(latestObs)
          ? latestObs
          : fullSpec.exogMeans[col] ?? 0;
    }

    modelRows.push({
      model_name: label,
      is_multivariate: isMulti,
      is_selected: false,
      status: 'completed',
      notes: isMulti
        ? `Uses lagged demand, seasonality & ${exogColsForRun.join(', ')}.`
        : 'Univariate lag, rolling mean/std, and calendar seasonality features.',
      val_metrics: computeMetrics(valActuals, valPreds),
      test_metrics: computeMetrics(testActuals, testPreds),
      hyperparams: kind === 'rf' ? { n_trees: 24, max_depth: 5 } : { n_estimators: 32, lr: 0.12, reg_lambda: 1.5 },
      actual_vs_predicted: buildAvP(valPreds, testPreds),
    });

    refitPredictors.set(label, {
      hyperparams: kind === 'rf' ? { n_trees: 24, max_depth: 5 } : { n_estimators: 32, lr: 0.12, reg_lambda: 1.5 },
      forecast: (steps) => {
        const buf = [...values];
        const out: ForecastStep[] = [];
        for (let h = 1; h <= steps; h++) {
          const nextPeriod = advancePeriodLabel(series[n - 1].period, options.frequency, h);
          const featVec = buildFeatureVector(
            buf,
            nextPeriod.length === 4 ? `${nextPeriod}-01-01` : nextPeriod.length === 7 ? `${nextPeriod}-01` : nextPeriod,
            n + h - 1,
            m,
            lastExog,
            exogColsForRun,
            fullSpec.exogMeans,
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
            uncertainty_width: Number((pi.upper - pi.lower).toFixed(4)),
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
          fullSpec.exogMeans,
        );
        const localShap = fullModel.explainRowShap(firstVec);
        const firstPred = Math.max(0, fullModel.predictRow(firstVec));

        // Global mean |SHAP| over recent 20 training samples
        const sampleRows = fullSpec.X.slice(-Math.min(20, fullSpec.X.length));
        const globalAbs = new Array<number>(fullSpec.featureNames.length).fill(0);
        for (const r of sampleRows) {
          const exp = fullModel.explainRowShap(r);
          for (let j = 0; j < globalAbs.length; j++) {
            globalAbs[j] += Math.abs(exp.shapValues[j]) / sampleRows.length;
          }
        }

        const globalImportance: FeatureContribution[] = fullSpec.featureNames
          .map((f, j) => ({
            feature: f,
            importance_abs: Number(globalAbs[j].toFixed(4)),
            local_contribution: Number(localShap.shapValues[j].toFixed(4)),
            feature_value: Number(firstVec[j].toFixed(3)),
          }))
          .sort((a, b) => b.importance_abs - a.importance_abs);

        const localContribs = [...globalImportance].sort(
          (a, b) => Math.abs(b.local_contribution) - Math.abs(a.local_contribution),
        );

        const topDriver = localContribs[0];
        return {
          method: 'TreeSHAP (Exact)',
          model_name: label,
          base_value: Number(localShap.baseValue.toFixed(4)),
          predicted_first_step: Number(firstPred.toFixed(4)),
          global_importance: globalImportance,
          local_contributions: localContribs,
          summary_text: topDriver
            ? `Exact TreeSHAP attributes the largest first-step shift (${topDriver.local_contribution >= 0 ? '+' : ''}${topDriver.local_contribution.toFixed(2)}) relative to baseline (${localShap.baseValue.toFixed(2)}) to "${topDriver.feature}".`
            : 'TreeSHAP attribution computed.',
          causality_disclaimer: 'SHAP attributions quantify how features shift the model prediction, which reflects statistical association rather than proven causal effect.',
        };
      },
    });
  };

  // 5. Random Forest (Univariate + Multivariate if exogenous covariates exist)
  runTreeModel('Random Forest (Univariate)', 'rf', []);
  if (activeExogCols.length > 0) {
    runTreeModel('Random Forest (Multivariate)', 'rf', activeExogCols);
  }

  // 6. XGBoost Regressor (Univariate + Multivariate if exogenous covariates exist)
  runTreeModel('XGBoost (Univariate)', 'xgb', []);
  if (activeExogCols.length > 0) {
    runTreeModel('XGBoost (Multivariate)', 'xgb', activeExogCols);
  }

  // 7. LSTM Applicability Gate
  const lstmStatus = n >= 120
    ? { executed: false, reason: `Dataset has ${n} observations; in Node.js server runtime deep LSTM backpropagation is bypassed in favor of regularized tree & SARIMA/ARIMA models to maintain deterministic latency.` }
    : { executed: false, reason: `Skipped: ${n} periods available; deep LSTM requires >= 120 sequential observations to avoid severe parameter overfitting.` };

  // Select best model strictly by Validation RMSE (tie-break: MAE)
  const completed = modelRows.filter((r) => r.status === 'completed' && r.val_metrics.rmse !== null);
  completed.sort((a, b) => {
    const rDiff = (a.val_metrics.rmse ?? Infinity) - (b.val_metrics.rmse ?? Infinity);
    if (Math.abs(rDiff) > 1e-6) return rDiff;
    return (a.val_metrics.mae ?? Infinity) - (b.val_metrics.mae ?? Infinity);
  });

  const bestModelName = completed[0]?.model_name ?? 'Seasonal Naive';
  for (const row of modelRows) {
    row.is_selected = row.model_name === bestModelName;
  }

  const bestPredictor = refitPredictors.get(bestModelName)!;
  const futureForecasts = bestPredictor.forecast(options.horizon);
  const explainability = bestPredictor.explain();

  const bestResids = valWalkResiduals.get(bestModelName) ?? [];
  const residualStd =
    bestResids.length > 1
      ? Math.sqrt(bestResids.reduce((a, r) => a + r * r, 0) / (bestResids.length - 1))
      : 0;

  const featuresUsed = bestModelName.includes('Multivariate')
    ? ['historical_consumption', 'lags', 'rolling_stats', 'calendar_seasonality', ...activeExogCols]
    : ['historical_consumption', 'lags', 'calendar_seasonality'];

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
    residual_std: Number(residualStd.toFixed(4)),
  };
}
