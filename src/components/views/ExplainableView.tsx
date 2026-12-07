import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
} from 'recharts';
import { apiRequest } from '../../api/client';
import type { ExplainabilityData, LocalitySummaryItem, NavSection } from '../../types/aquora';
import { EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface LatestResponse {
  has_experiment: boolean;
  experiment?: {
    best_model_name: string;
    explainability: ExplainabilityData;
  };
  localities?: LocalitySummaryItem[];
}

export const ExplainableView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [data, setData] = useState<LatestResponse | null>(null);
  const [scope, setScope] = useState<string>('__SYSTEM__');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!activeDatasetId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    apiRequest<LatestResponse>(`/forecasts/latest?datasetId=${activeDatasetId}`)
      .then((res) => setData(res))
      .finally(() => setLoading(false));
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset and run Demand Forecasting to inspect TreeSHAP or statistical component explanations."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (loading && !data) return <div className="p-6 text-sm text-slate-500">Loading model explainability...</div>;

  if (!data?.has_experiment || !data.experiment) {
    return (
      <EmptyWorkspaceState
        title="No Trained Model to Explain"
        description="Run the Demand Forecasting pipeline first to compute exact TreeSHAP attributions or statistical component decompositions."
        actionLabel="Go to Demand Forecasting"
        onAction={() => onNavigate('forecasting')}
      />
    );
  }

  const forecastedLocalities = (data.localities ?? []).filter((l) => l.forecast_status === 'forecasted' && l.explainability?.global_importance);
  const activeExp: ExplainabilityData =
    scope === '__SYSTEM__'
      ? data.experiment.explainability
      : forecastedLocalities.find((l) => l.locality === scope)?.explainability ?? data.experiment.explainability;

  const globalData = activeExp.global_importance ?? [];
  const localData = activeExp.local_contributions ?? [];

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500">
            Attribution Method: {activeExp.method} · Model: {activeExp.model_name}
          </p>
          <h1 className="font-display text-xl font-semibold text-slate-900 mt-1">
            Explainable AI — Feature Importance & Local Attribution
          </h1>
          <p className="text-xs text-slate-600 mt-1">{activeExp.summary_text}</p>
        </div>

        {forecastedLocalities.length > 0 && (
          <div>
            <label htmlFor="xai-scope" className="block text-xs font-medium text-slate-600 mb-1">
              Explanation Scope
            </label>
            <select
              id="xai-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="__SYSTEM__">System Aggregate Forecast</option>
              {forecastedLocalities.map((l) => (
                <option key={l.locality} value={l.locality}>
                  {l.locality} ({l.best_model})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Methodological Disclaimer */}
      <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 text-xs text-slate-700">
        <strong className="text-slate-900">Correlation vs. Causality Notice:</strong>{' '}
        {activeExp.causality_disclaimer ??
          'Feature importance and Shapley values quantify how variables contribute to model predictions, not causal proof that changing a variable directly causes consumption shifts.'}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-1">Global Feature Importance</h2>
          <p className="text-xs text-slate-500 mb-4">Mean absolute attribution magnitude across recent observations</p>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={globalData} layout="vertical" margin={{ left: 30 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis type="category" dataKey="feature" width={120} tick={{ fontSize: 11, fill: '#0f172a' }} />
                <Tooltip />
                <Bar dataKey="importance_abs" name="Mean |Attribution|" fill="#0284C7" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-1">
            Local Prediction Attribution (Next Period = {activeExp.predicted_first_step?.toFixed(2)})
          </h2>
          <p className="text-xs text-slate-500 mb-4">
            Signed shift relative to model base value ({activeExp.base_value?.toFixed(2)})
          </p>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={localData} layout="vertical" margin={{ left: 30 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis type="category" dataKey="feature" width={120} tick={{ fontSize: 11, fill: '#0f172a' }} />
                <Tooltip />
                <Bar dataKey="local_contribution" name="Local Contribution" radius={[0, 4, 4, 0]}>
                  {localData.map((entry, idx) => (
                    <Cell key={idx} fill={entry.local_contribution >= 0 ? '#0D9488' : '#E11D48'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Cross-Locality Driver Comparison Table */}
      {forecastedLocalities.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
            Top Forecast Drivers Across Localities
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2 pr-3">Locality</th>
                  <th className="py-2 px-3">Selected Model</th>
                  <th className="py-2 px-3">Method</th>
                  <th className="py-2 px-3">Primary Driver</th>
                  <th className="py-2 pl-3 text-right">Top Attribution</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {forecastedLocalities.map((l) => {
                  const top = l.explainability?.global_importance?.[0];
                  return (
                    <tr key={l.locality}>
                      <td className="py-2 pr-3 font-semibold text-slate-900">{l.locality}</td>
                      <td className="py-2 px-3 text-slate-600">{l.best_model}</td>
                      <td className="py-2 px-3 text-slate-600">{l.explainability?.method ?? '—'}</td>
                      <td className="py-2 px-3 font-mono text-slate-800">{top?.feature ?? '—'}</td>
                      <td className="py-2 pl-3 text-right font-mono tabular-nums">{top ? top.importance_abs.toFixed(3) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
