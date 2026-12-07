export interface EvaluationMetrics {
  mae: number | null;
  rmse: number | null;
  wape: number | null;
  mape: number | null;
  r2: number | null;
  mape_note?: string;
}

export function computeMetrics(actual: number[], predicted: number[]): EvaluationMetrics {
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
  const wape = sumAbsActual > 1e-9 ? Number(((sumAbs / sumAbsActual) * 100).toFixed(2)) : null;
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
    mape_note: zeroCount > 0 ? 'MAPE omitted because actual values contain zeros.' : undefined,
  };
}

/**
 * Statistically defensible out-of-sample prediction interval for horizon step h >= 1.
 * Uses Student-t multiplier approximation (df-adjusted) and multi-step variance growth sqrt(1 + 0.08*(h-1))
 * rather than arbitrary fixed bands. Clearly distinguished from parameter confidence intervals.
 */
export function computePredictionInterval(
  predicted: number,
  residuals: number[],
  stepIndex: number,
): { lower: number; upper: number; halfWidth: number } {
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
  // 95% two-sided t-critical approximation for small df
  const tCrit =
    df <= 2 ? 4.303 : df <= 4 ? 2.776 : df <= 7 ? 2.365 : df <= 12 ? 2.179 : df <= 20 ? 2.086 : 1.96;

  const horizonScale = Math.sqrt(1 + 0.08 * Math.max(0, stepIndex - 1));
  const halfWidth = tCrit * sigma * horizonScale;
  const lower = Math.max(0, Number((predicted - halfWidth).toFixed(4)));
  const upper = Number((predicted + halfWidth).toFixed(4));
  return {
    lower,
    upper,
    halfWidth: Number(halfWidth.toFixed(4)),
  };
}
