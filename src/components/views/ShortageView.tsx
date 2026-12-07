import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../api/client';
import type { NavSection } from '../../types/aquora';
import { EmptyWorkspaceState, RiskText } from '../ui/SharedPrimitives';

interface ShortageResponse {
  dataset_name: string;
  has_observed_supply: boolean;
  supply_capability_reason: string;
  thresholds: { moderate: number; high: number; critical: number };
  assessments: Array<{
    locality: string;
    forecasted_demand: number;
    available_supply: number | null;
    estimated_shortage: number | null;
    deficit_pct: number | null;
    risk_classification: string;
    assessment_mode: 'observed' | 'simulated' | 'unavailable';
    uncertainty_margin: number;
    recommended_intervention: string;
  }>;
}

export const ShortageView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [data, setData] = useState<ShortageResponse | null>(null);
  const [supplyEdits, setSupplyEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    if (!activeDatasetId) return;
    const res = await apiRequest<ShortageResponse>('/shortages');
    setData(res);
    const map: Record<string, string> = {};
    for (const a of res.assessments) {
      map[a.locality] = a.available_supply !== null ? String(a.available_supply) : String((a.forecasted_demand * 0.9).toFixed(2));
    }
    setSupplyEdits(map);
  };

  useEffect(() => {
    loadData().catch((e) => setError(e instanceof Error ? e.message : 'Failed to load shortage assessment'));
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset and run Demand Forecasting to evaluate water shortage risk."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }

  if (!data) return <div className="p-6 text-sm text-slate-500">Loading shortage intelligence...</div>;
  if (data.assessments.length === 0) {
    return (
      <EmptyWorkspaceState
        title="No Locality Forecasts Available Yet"
        description="Run the Demand Forecasting pipeline on a dataset with localities and timestamps to calculate projected deficits and risk classifications."
        actionLabel="Go to Demand Forecasting"
        onAction={() => onNavigate('forecasting')}
      />
    );
  }

  const handleSaveSimulatedSupply = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const entries = Object.entries(supplyEdits).map(([locality, val]) => ({
        locality,
        available_supply: Math.max(0, Number(val) || 0),
      }));
      await apiRequest('/shortages/supply-config', { method: 'POST', body: { entries } });
      setMessage('Supply configuration saved. Shortage estimates below are now labeled as simulated.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update supply configuration.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
      {message && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800">{message}</div>}

      {/* Threshold & Data Integrity Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-semibold text-slate-900">Water Shortage Risk Intelligence</h1>
          <p className="text-xs text-slate-600 mt-1">
            {data.has_observed_supply
              ? 'Actual Data-Supported Assessment: dataset contains observed water supply volumes.'
              : 'Simulated Assessment Only: dataset lacks an observed supply column. Configure hypothetical supply values below to run deficit stress tests.'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            Thresholds — Normal: &lt;{data.thresholds.moderate}% · Moderate: {data.thresholds.moderate}%–{data.thresholds.high}% · High:{' '}
            {data.thresholds.high}%–{data.thresholds.critical}% · Critical: &ge;{data.thresholds.critical}%
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 shrink-0"
        >
          Configure Risk Thresholds
        </button>
      </div>

      {/* Shortage Assessment Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-slate-900 mb-4">Locality Shortage & Deficit Matrix</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Locality</th>
                <th className="py-2 px-3 text-right">Forecast Demand</th>
                <th className="py-2 px-3 text-right">Available Supply</th>
                <th className="py-2 px-3 text-right">Est. Shortage</th>
                <th className="py-2 px-3 text-right">Deficit %</th>
                <th className="py-2 px-3 text-right">PI Margin</th>
                <th className="py-2 px-3">Mode</th>
                <th className="py-2 px-3">Risk</th>
                <th className="py-2 pl-3">Recommended Intervention</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.assessments.map((a) => (
                <tr key={a.locality} className="hover:bg-slate-50">
                  <td className="py-2.5 pr-3 font-semibold text-slate-900">{a.locality}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{a.forecasted_demand.toFixed(2)}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {a.available_supply !== null ? a.available_supply.toFixed(2) : 'Unconfigured'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums">
                    {a.estimated_shortage !== null ? a.estimated_shortage.toFixed(2) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {a.deficit_pct !== null ? `${a.deficit_pct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono text-slate-500 tabular-nums">±{a.uncertainty_margin.toFixed(2)}</td>
                  <td className="py-2.5 px-3 text-slate-600 capitalize">{a.assessment_mode}</td>
                  <td className="py-2.5 px-3">
                    <RiskText risk={a.risk_classification} />
                  </td>
                  <td className="py-2.5 pl-3 text-slate-600">{a.recommended_intervention}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Hypothetical / Override Supply Form */}
      <form onSubmit={handleSaveSimulatedSupply} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              {data.has_observed_supply ? 'Simulated Supply Override (Optional)' : 'Configure Hypothetical Supply for Simulation'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Saving custom supply values explicitly labels shortage outputs as simulated rather than observed dataset supply.
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50"
          >
            {saving ? 'Applying...' : 'Apply Simulated Supply'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {data.assessments.map((a) => (
            <div key={a.locality}>
              <label htmlFor={`sup-${a.locality}`} className="block text-xs font-medium text-slate-700 mb-1 truncate">
                {a.locality}
              </label>
              <input
                id={`sup-${a.locality}`}
                type="number"
                step="any"
                min="0"
                value={supplyEdits[a.locality] ?? ''}
                onChange={(e) => setSupplyEdits((prev) => ({ ...prev, [a.locality]: e.target.value }))}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
          ))}
        </div>
      </form>
    </div>
  );
};
