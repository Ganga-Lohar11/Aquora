import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { apiRequest } from '../../api/client';
import type { NavSection, RecommendationItem } from '../../types/aquora';
import { EmptyWorkspaceState, RiskText } from '../ui/SharedPrimitives';

interface OverviewResponse {
  has_dataset: boolean;
  dataset?: {
    id: number;
    name: string;
    row_count: number;
    is_cleaned: boolean;
    frequency: string;
    date_min: string | null;
    date_max: string | null;
    localities_count: number;
    completeness_score_pct: number;
  };
  capabilities?: Record<string, { enabled: boolean; reason: string }>;
  analytics_kpis?: {
    record_count: number;
    mean_consumption: number;
    peak_consumption: number;
    trend_growth_pct: number | null;
  };
  trend_series?: Array<{ period: string; consumption: number; supply: number | null }>;
  experiment?: {
    id: number;
    best_model_name: string;
    horizon: number;
    metrics?: { test_rmse: number | null; test_wape: number | null; test_r2: number | null };
    forecast_summary?: {
      mean: number;
      peak: number;
      steps: Array<{ period_label: string; predicted_demand: number; lower_pi: number; upper_pi: number }>;
    };
  } | null;
  shortage_overview?: {
    at_risk_localities: number;
    total_estimated_shortage: number;
    supply_observed: boolean;
  };
  latest_optimization?: {
    shortage_before: number;
    shortage_after: number;
    improvement_pct: number;
  } | null;
  recommendations?: RecommendationItem[];
}

export const OverviewView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiRequest<OverviewResponse>('/overview')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load overview.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeDatasetId]);

  if (loading) {
    return <div className="p-6 text-sm text-slate-500">Loading operational summary...</div>;
  }
  if (error) {
    return <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>;
  }
  if (!data?.has_dataset || !data.dataset) {
    return (
      <EmptyWorkspaceState
        title="No Active Water Dataset"
        description="Upload a CSV dataset or import one of the included municipal or global water datasets in Data Center to begin profiling, forecasting, and distribution planning."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }

  const ds = data.dataset;
  const kpis = data.analytics_kpis;
  const exp = data.experiment;

  return (
    <div className="space-y-6">
      {/* Executive Header Strip */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500">
            Active Dataset · {ds.frequency} frequency · {ds.is_cleaned ? 'Cleaned working copy' : 'Raw uploaded copy'}
          </p>
          <h1 className="font-display text-2xl font-semibold text-slate-900 mt-1">{ds.name}</h1>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {ds.row_count.toLocaleString()} records · {ds.localities_count} localities ·{' '}
            {ds.date_min && ds.date_max ? `${ds.date_min} to ${ds.date_max}` : 'No timestamps'} · Completeness {ds.completeness_score_pct ?? 100}%
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!exp && data.capabilities?.time_series_forecasting?.enabled && (
            <button
              type="button"
              onClick={() => onNavigate('forecasting')}
              className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 transition-colors"
            >
              Run Forecasting Pipeline
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('data-center')}
            className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors"
          >
            Manage Datasets
          </button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Historical Mean Consumption</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">
            {kpis?.mean_consumption.toLocaleString() ?? '—'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            Peak observed: {kpis?.peak_consumption.toLocaleString() ?? '—'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Selected Forecasting Model</p>
          <p className="font-display text-lg font-semibold text-slate-900 mt-2 truncate">
            {exp ? exp.best_model_name : 'Not trained yet'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {exp?.metrics?.test_wape !== null && exp?.metrics?.test_wape !== undefined
              ? `Test WAPE ${exp.metrics.test_wape}% · Test RMSE ${exp.metrics.test_rmse}`
              : data.capabilities?.time_series_forecasting?.enabled
                ? 'Run Demand Forecasting to evaluate models'
                : 'Time-series forecasting disabled'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Projected Demand (Horizon Mean)</p>
          <p className="font-mono text-2xl font-semibold text-sky-700 mt-2 tabular-nums">
            {exp?.forecast_summary ? exp.forecast_summary.mean.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {exp?.forecast_summary ? `Horizon peak: ${exp.forecast_summary.peak.toLocaleString()} (${exp.horizon} periods)` : 'Awaiting forecast run'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Shortage & Distribution Status</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">
            {exp
              ? `${data.shortage_overview?.at_risk_localities ?? 0} at-risk`
              : '—'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {data.shortage_overview?.supply_observed
              ? `Projected deficit: ${data.shortage_overview.total_estimated_shortage.toLocaleString()} units/period`
              : 'Supply column absent · Configure in Shortage Intelligence'}
          </p>
        </div>
      </div>

      {/* Main Chart + Workflow Capability Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {exp?.forecast_summary ? 'Demand Trajectory (Historical & Projected)' : 'Historical Water Consumption'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {data.trend_series && data.trend_series.length > 0
                  ? 'Chronological consumption and observed supply series'
                  : 'Time-series plot unavailable for non-temporal snapshot datasets'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(exp ? 'forecasting' : 'analytics')}
              className="text-xs font-semibold text-sky-700 hover:text-sky-800"
            >
              View Details
            </button>
          </div>

          {data.trend_series && data.trend_series.length > 0 ? (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={[
                    ...data.trend_series.map((t) => ({
                      period: t.period,
                      actual: t.consumption,
                      supply: t.supply,
                      forecast: null as number | null,
                    })),
                    ...(exp?.forecast_summary?.steps.map((f) => ({
                      period: f.period_label,
                      actual: null as number | null,
                      supply: null as number | null,
                      forecast: f.predicted_demand,
                    })) ?? []),
                  ]}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Area type="monotone" dataKey="actual" name="Actual Consumption" stroke="#0B192C" fill="#0284C7" fillOpacity={0.12} strokeWidth={2} />
                  <Area type="monotone" dataKey="supply" name="Observed Supply" stroke="#0D9488" fill="#0D9488" fillOpacity={0.05} strokeWidth={1.5} strokeDasharray="4 4" />
                  <Area type="monotone" dataKey="forecast" name="Forecasted Demand" stroke="#0284C7" fill="#38BDF8" fillOpacity={0.18} strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-56 flex items-center justify-center bg-slate-50 rounded-lg border border-slate-200 text-sm text-slate-500">
              No timestamp dimension in active dataset. Open Analytics for cross-sectional comparisons.
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-3">Dataset Capability Matrix</h2>
          <div className="divide-y divide-slate-100">
            {Object.entries(data.capabilities ?? {}).map(([key, cap]) => (
              <div key={key} className="py-2.5 flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-slate-800 capitalize">{key.replace(/_/g, ' ')}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">{cap.reason}</p>
                </div>
                <span className={`text-xs font-semibold shrink-0 ${cap.enabled ? 'text-teal-700' : 'text-slate-400'}`}>
                  {cap.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Top Actionable Recommendations */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-base font-semibold text-slate-900">What To Do Next</h2>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="text-xs font-semibold text-sky-700 hover:text-sky-800"
          >
            Export Full Report
          </button>
        </div>

        {data.recommendations && data.recommendations.length > 0 ? (
          <div className="divide-y divide-slate-100">
            {data.recommendations.map((rec, idx) => (
              <div key={idx} className="py-3.5 flex flex-col md:flex-row md:items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs text-slate-500">
                    {rec.locality} · {rec.category} · Confidence: {rec.reliability}
                  </p>
                  <p className="text-sm font-semibold text-slate-900">{rec.finding}</p>
                  <p className="text-xs text-slate-600">{rec.supporting_data}</p>
                  <p className="text-xs text-sky-800 font-medium">What to do: {rec.recommended_action}</p>
                </div>
                <div className="shrink-0">
                  <RiskText risk={rec.urgency} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-500">
            Run Demand Forecasting to get simple next steps for this dataset.
          </p>
        )}
      </div>
    </div>
  );
};
