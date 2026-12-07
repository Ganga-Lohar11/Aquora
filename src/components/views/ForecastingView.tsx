import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { Play } from 'lucide-react';
import { apiRequest } from '../../api/client';
import type {
  DatasetCapabilities,
  DatasetSuitability,
  ForecastOutputRow,
  LocalitySummaryItem,
  ModelEvalRow,
  NavSection,
  RecommendationItem,
} from '../../types/aquora';
import { CapabilityDisabledNotice, EmptyWorkspaceState, RiskText } from '../ui/SharedPrimitives';

interface LatestForecastResponse {
  has_experiment: boolean;
  capabilities: DatasetCapabilities;
  suitability: DatasetSuitability;
  experiment?: {
    id: number;
    target_locality: string;
    horizon: number;
    frequency: string;
    best_model_name: string;
    features_used: string[];
    exogenous_supported: string[];
    lstm_status: { executed: boolean; reason: string };
    validation_notes: string;
  };
  models?: ModelEvalRow[];
  historical_series?: ForecastOutputRow[];
  future_forecasts?: ForecastOutputRow[];
  localities?: LocalitySummaryItem[];
  recommendations?: RecommendationItem[];
}

export const ForecastingView: React.FC<{
  activeDatasetId: number | null;
  defaultHorizon: number;
  onExperimentComplete: () => void;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, defaultHorizon, onExperimentComplete, onNavigate }) => {
  const [data, setData] = useState<LatestForecastResponse | null>(null);
  const [horizon, setHorizon] = useState<number>(defaultHorizon || 15);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inspectModelName, setInspectModelName] = useState<string>('');

  const loadLatest = async () => {
    if (!activeDatasetId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<LatestForecastResponse>(`/forecasts/latest?datasetId=${activeDatasetId}`);
      setData(res);
      if (res.experiment?.best_model_name) {
        setInspectModelName(res.experiment.best_model_name);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load forecast state.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLatest();
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Upload or select a time-series dataset in Data Center before running the forecasting engine."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (loading && !data) return <div className="p-6 text-sm text-slate-500">Loading forecasting engine...</div>;

  const caps = data?.capabilities;
  const suit = data?.suitability;

  if (caps && !caps.time_series_forecasting?.enabled) {
    return (
      <div className="space-y-4">
        <CapabilityDisabledNotice
          title="Time-Series Forecasting Disabled for Active Dataset"
          reason={caps.time_series_forecasting.reason}
          onNavigate={onNavigate}
          navLabel="Inspect Dataset & Mappings"
          navTarget="data-center"
        />
        <p className="text-xs text-slate-500 px-1">
          AQUORA never fabricates synthetic dates or forecasts on snapshot-only datasets. You can still inspect cross-sectional
          comparisons in Analytics or run distribution allocation in Distribution Optimizer.
        </p>
      </div>
    );
  }

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    try {
      await apiRequest('/forecasts/run', {
        method: 'POST',
        body: { datasetId: activeDatasetId, horizon, targetLocality: '__ALL__' },
      });
      await loadLatest();
      onExperimentComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Forecasting failed.');
    } finally {
      setRunning(false);
    }
  };

  const chartSeries = [
    ...(data?.historical_series ?? []).map((h) => ({
      period: h.period_label,
      actual: h.actual_value ?? h.predicted_demand,
      predicted: null as number | null,
      piBand: null as [number, number] | null,
    })),
    ...(data?.future_forecasts ?? []).map((f) => ({
      period: f.period_label,
      actual: null as number | null,
      predicted: f.predicted_demand,
      piBand: [f.lower_pi, f.upper_pi] as [number, number],
    })),
  ];

  const selectedModelObj =
    data?.models?.find((m) => m.model_name === inspectModelName) ??
    data?.models?.find((m) => m.is_selected);

  const histVals = (data?.historical_series ?? []).map((h) => h.actual_value ?? h.predicted_demand);
  const histMean = histVals.length > 0 ? histVals.reduce((a, b) => a + b, 0) / histVals.length : 0;
  const futureList = data?.future_forecasts ?? [];
  const futMean = futureList.length > 0 ? futureList.reduce((a, b) => a + b.predicted_demand, 0) / futureList.length : 0;
  const trendChangePct = histMean > 1e-6 ? ((futMean - histMean) / histMean) * 100 : 0;
  const peakFuture = futureList.reduce<ForecastOutputRow | null>(
    (best, cur) => (!best || cur.predicted_demand > best.predicted_demand ? cur : best),
    null,
  );
  const avgHalfPi =
    futureList.length > 0 ? futureList.reduce((s, f) => s + f.uncertainty_width / 2, 0) / futureList.length : 0;
  const atRiskLocalities = (data?.localities ?? []).filter((l) =>
    ['Moderate', 'High', 'Critical'].includes(l.risk_level),
  );
  const criticalCount = atRiskLocalities.filter((l) => l.risk_level === 'Critical').length;
  const forecastRecs = data?.recommendations ?? [];

  return (
    <div className="space-y-6">
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}

      {/* Controls Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-semibold text-slate-900">Multivariate Water Demand Forecasting</h1>
          <p className="text-xs text-slate-600 mt-1">
            Detected frequency: <strong className="text-slate-900">{suit?.frequency}</strong> — each forecast step represents 1{' '}
            <strong className="text-slate-900">{suit?.period_unit_label}</strong>.{' '}
            {suit?.exogenous_columns && suit.exogenous_columns.length > 0
              ? `Exogenous covariates used in multivariate tree models: ${suit.exogenous_columns.join(', ')}.`
              : 'No exogenous weather/population covariates present; univariate lag and seasonality models applied.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Forecast Horizon">
            {[7, 15, 30].map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHorizon(h)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  horizon === h ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {h} Periods
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={running}
            onClick={handleRun}
            className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'Training & Validating...' : 'Run Forecasting Pipeline'}</span>
          </button>
        </div>
      </div>

      {!data?.has_experiment ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <h2 className="font-display text-base font-semibold text-slate-900">Ready to Train Forecasting Models</h2>
          <p className="text-xs text-slate-500 mt-2 max-w-lg mx-auto">
            Click "Run Forecasting Pipeline" to evaluate Seasonal Naive, Moving Average, ARIMA, SARIMA, Random Forest, and
            XGBoost chronologically on your dataset and generate locality-level predictions.
          </p>
        </div>
      ) : (
        <>
          {/* Validation Protocol Summary */}
          <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 text-xs text-slate-700 space-y-1">
            <p>
              <strong className="text-slate-900">Selected Best Model:</strong> {data.experiment?.best_model_name} ·{' '}
              <strong className="text-slate-900">Validation Protocol:</strong> {data.experiment?.validation_notes}
            </p>
            <p className="text-slate-600">
              <strong className="text-slate-800">LSTM Applicability Gate:</strong> {data.experiment?.lstm_status?.reason}
            </p>
          </div>

          {/* Forecast Plot with Prediction Intervals */}
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Historical Consumption & {data.experiment?.horizon}-Period Forecast ({data.experiment?.best_model_name})
                </h2>
                <p className="text-xs text-slate-500">
                  Shaded envelope shows 95% out-of-sample prediction intervals for future observations (distinct from parameter confidence intervals).
                </p>
              </div>
            </div>
            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={20} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Legend />
                  <Area type="monotone" dataKey="piBand" name="95% Prediction Interval" fill="#38BDF8" fillOpacity={0.22} stroke="none" />
                  <Line type="monotone" dataKey="actual" name="Historical Consumption" stroke="#0B192C" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="predicted" name="Forecasted Demand" stroke="#0284C7" strokeWidth={2.5} dot={{ r: 2.5 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Model Comparison Table */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">Chronological Model Benchmark</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-medium">
                    <th className="py-2 pr-3">Model</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3 text-right">Val MAE</th>
                    <th className="py-2 px-3 text-right">Val RMSE</th>
                    <th className="py-2 px-3 text-right">Test MAE</th>
                    <th className="py-2 px-3 text-right">Test RMSE</th>
                    <th className="py-2 px-3 text-right">Test WAPE</th>
                    <th className="py-2 px-3 text-right">Test MAPE</th>
                    <th className="py-2 px-3 text-right">Test R²</th>
                    <th className="py-2 pl-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.models?.map((m) => (
                    <tr
                      key={m.model_name}
                      onClick={() => m.status === 'completed' && setInspectModelName(m.model_name)}
                      className={`${m.is_selected ? 'bg-sky-50/60 font-medium' : 'hover:bg-slate-50'} ${
                        m.status === 'completed' ? 'cursor-pointer' : 'text-slate-400'
                      }`}
                    >
                      <td className="py-2.5 pr-3 text-slate-900">
                        {m.model_name} {m.is_selected && <span className="text-sky-700 font-semibold">(Selected)</span>}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{m.is_multivariate ? 'Multivariate' : 'Univariate'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.val_mae ?? '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.val_rmse ?? '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.test_mae ?? '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.test_rmse ?? '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.test_wape !== null ? `${m.test_wape}%` : '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.test_mape !== null ? `${m.test_mape}%` : 'N/A'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{m.test_r2 ?? '—'}</td>
                      <td className="py-2.5 pl-3 text-xs">{m.status === 'completed' ? 'Evaluated' : m.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
              <p><strong className="text-slate-700">MAE:</strong> Average absolute error in consumption units.</p>
              <p><strong className="text-slate-700">RMSE:</strong> Root mean squared error; penalizes large peak misses.</p>
              <p><strong className="text-slate-700">WAPE:</strong> Total absolute error divided by total volume (%).</p>
              <p><strong className="text-slate-700">R²:</strong> Proportion of variance explained vs constant mean baseline.</p>
            </div>
          </div>

          {/* Actual vs Predicted Inspection + Horizon Table */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {selectedModelObj && selectedModelObj.actual_vs_predicted.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-6">
                <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">
                  Out-of-Sample Actual vs Predicted — {selectedModelObj.model_name}
                </h3>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={selectedModelObj.actual_vs_predicted}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="period" tick={{ fontSize: 10, fill: '#64748b' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} />
                      <Tooltip />
                      <Legend />
                      <Bar dataKey="actual" name="Actual" fill="#0B192C" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="predicted" name="Predicted" fill="#0284C7" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">Future Period Predictions & Intervals</h3>
              <div className="overflow-y-auto max-h-64">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 font-medium">
                      <th className="py-1.5 pr-3">Period</th>
                      <th className="py-1.5 px-3 text-right">Forecast</th>
                      <th className="py-1.5 px-3 text-right">Lower PI</th>
                      <th className="py-1.5 px-3 text-right">Upper PI</th>
                      <th className="py-1.5 pl-3 text-right">Width</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.future_forecasts?.map((f) => (
                      <tr key={f.step_index}>
                        <td className="py-1.5 pr-3 font-mono text-slate-800">{f.period_label}</td>
                        <td className="py-1.5 px-3 text-right font-mono font-semibold text-sky-700 tabular-nums">
                          {f.predicted_demand.toFixed(2)}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono text-slate-600 tabular-nums">{f.lower_pi.toFixed(2)}</td>
                        <td className="py-1.5 px-3 text-right font-mono text-slate-600 tabular-nums">{f.upper_pi.toFixed(2)}</td>
                        <td className="py-1.5 pl-3 text-right font-mono text-slate-500 tabular-nums">±{(f.uncertainty_width / 2).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Simple Summary & What To Do Next */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Simple Summary &amp; What To Do Next
                </h2>
                <p className="text-sm text-slate-700">
                  {(() => {
                    const trendPhrase =
                      trendChangePct >= 2
                        ? `go up by about ${trendChangePct.toFixed(1)}%`
                        : trendChangePct <= -2
                          ? `go down by about ${Math.abs(trendChangePct).toFixed(1)}%`
                          : 'stay close to normal';
                    if (caps?.actual_shortage_assessment?.enabled && criticalCount > 0) {
                      return `Water use is expected to ${trendPhrase}. ${criticalCount} area(s) are at urgent risk of running short of water, so crews should move extra water there and check pipes for leaks soon.`;
                    }
                    if (caps?.actual_shortage_assessment?.enabled && atRiskLocalities.length > 0) {
                      return `Water use is expected to ${trendPhrase}. ${atRiskLocalities.length} area(s) may run tight on water supply, so plan ahead to share water from areas with extra supply.`;
                    }
                    if (caps?.actual_shortage_assessment?.enabled) {
                      return `Water use is expected to ${trendPhrase}, and current water supply looks enough to cover every area.`;
                    }
                    return `Water use is expected to ${trendPhrase}. Add water supply numbers in Shortage Intelligence to check if any area could run short.`;
                  })()}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {caps?.locality_forecasting?.enabled && (
                  <button
                    type="button"
                    onClick={() => onNavigate('shortage')}
                    className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    Check Areas Running Short
                  </button>
                )}
                {caps?.distribution_optimization?.enabled && (
                  <button
                    type="button"
                    onClick={() => onNavigate('optimizer')}
                    className="px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 whitespace-nowrap"
                  >
                    Balance Water Supply
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('simulation')}
                  className="px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 whitespace-nowrap"
                >
                  Test What-If Changes
                </button>
              </div>
            </div>

            {/* Plain-Language Numbers */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-xs text-slate-500">Water Needed Soon</p>
                <p className="font-mono text-lg font-semibold text-slate-900 mt-1 tabular-nums">
                  {trendChangePct >= 0 ? '+' : ''}
                  {trendChangePct.toFixed(1)}% vs usual
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  About {futMean.toFixed(1)} per {suit?.period_unit_label ?? 'period'} (usually {histMean.toFixed(1)} before).
                </p>
              </div>
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-xs text-slate-500">Busiest Period Ahead</p>
                <p className="font-mono text-lg font-semibold text-sky-700 mt-1 tabular-nums">
                  {peakFuture ? `${peakFuture.predicted_demand.toFixed(1)} (${peakFuture.period_label})` : '—'}
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  Real water use could vary by about ±{avgHalfPi.toFixed(1)} around this number.
                </p>
              </div>
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-xs text-slate-500">Areas Running Short</p>
                <p className="font-mono text-lg font-semibold text-slate-900 mt-1 tabular-nums">
                  {caps?.actual_shortage_assessment?.enabled
                    ? `${atRiskLocalities.length} area(s) short (${criticalCount} urgent)`
                    : 'No supply numbers yet'}
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  {caps?.actual_shortage_assessment?.enabled
                    ? 'Use Balance Water Supply to move extra water to areas that need it.'
                    : 'Add water supply numbers in Shortage Intelligence to test supply gaps.'}
                </p>
              </div>
            </div>

            {/* Plain Action Checklist */}
            {forecastRecs.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {forecastRecs.slice(0, 5).map((rec, idx) => (
                  <div key={rec.id ?? idx} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-slate-900">
                        {rec.locality} · {rec.category}
                      </p>
                      <p className="text-xs text-slate-800">{rec.finding}</p>
                      <p className="text-xs text-slate-600">
                        <strong className="text-slate-800">Why this matters:</strong> {rec.why_it_matters}
                      </p>
                      <p className="text-xs text-sky-800 font-medium">
                        What to do: {rec.recommended_action}
                      </p>
                    </div>
                    <div className="shrink-0 text-right space-y-0.5">
                      <RiskText risk={rec.urgency} />
                      <p className="text-[11px] text-slate-500">Confidence: {rec.reliability}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900 space-y-1">
                <p className="font-semibold">Everything Looks Steady Right Now</p>
                <p>
                  What to do: Keep entering daily meter readings in Monitoring, and test a hot-weather spike or supply drop
                  in Test What-If Changes before the busy season starts.
                </p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
