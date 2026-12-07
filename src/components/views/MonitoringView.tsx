import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { RefreshCw } from 'lucide-react';
import { apiRequest } from '../../api/client';
import type { NavSection } from '../../types/aquora';
import { EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface MonitoringResponse {
  dataset_name: string;
  alert_threshold_pct: number;
  drift_summary: {
    observation_count: number;
    mean_mae: number | null;
    mean_wape: number | null;
    mean_bias: number | null;
    distribution_z_score?: number;
    drift_detected: boolean;
    drift_type: 'none' | 'performance_deterioration' | 'concept_drift' | 'both';
    summary: string;
  };
  records: Array<{
    id: number;
    period_label: string;
    locality: string;
    predicted_demand: number | null;
    actual_consumption: number;
    actual_supply: number | null;
    abs_error: number | null;
    pct_error: number | null;
    drift_status: string;
    created_at: string;
  }>;
}

export const MonitoringView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [data, setData] = useState<MonitoringResponse | null>(null);
  const [periodLabel, setPeriodLabel] = useState('2026-01');
  const [actualCons, setActualCons] = useState('');
  const [actualSupply, setActualSupply] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    if (!activeDatasetId) return;
    const res = await apiRequest<MonitoringResponse>('/monitoring');
    setData(res);
  };

  useEffect(() => {
    loadData().catch((e) => setError(e instanceof Error ? e.message : 'Failed to load monitoring state'));
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset and run Demand Forecasting to monitor post-forecast observations."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (!data) return <div className="p-6 text-sm text-slate-500">Loading forecast monitoring...</div>;

  const handleLog = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const val = Number(actualCons);
    if (!periodLabel.trim() || !Number.isFinite(val) || val < 0) {
      setError('Enter a valid period label and non-negative observed consumption.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest('/monitoring/observations', {
        method: 'POST',
        body: {
          period_label: periodLabel.trim(),
          actual_consumption: val,
          actual_supply: actualSupply.trim() !== '' ? Number(actualSupply) : null,
          notes,
        },
      });
      setActualCons('');
      setActualSupply('');
      setNotes('');
      setMessage('New observation logged and compared against forecast.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log observation.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetrain = async () => {
    setError(null);
    setMessage(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string; new_row_count: number }>('/monitoring/retrain', {
        method: 'POST',
      });
      setMessage(`${res.message} (Working dataset now has ${res.new_row_count} rows.)`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retraining preparation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const ds = data.drift_summary;

  return (
    <div className="space-y-6">
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
      {message && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800">{message}</div>}

      {/* Drift Alert Banner */}
      <div
        className={`border rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
          ds.drift_detected ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200'
        }`}
      >
        <div>
          <p className="text-xs text-slate-600">
            Post-Forecast Observation Monitoring · Alert Threshold: {data.alert_threshold_pct}% WAPE ·{' '}
            {ds.drift_type === 'none' ? 'Stable' : ds.drift_type.replace(/_/g, ' ').toUpperCase()}
          </p>
          <h1 className="font-display text-lg font-semibold text-slate-900 mt-1">{ds.summary}</h1>
          <p className="text-xs text-slate-500 mt-1">
            Note: Monitoring reflects manually uploaded or submitted new actuals, not simulated real-time telemetry.
          </p>
        </div>

        <button
          type="button"
          disabled={submitting || data.records.length === 0}
          onClick={handleRetrain}
          className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-2 shrink-0 disabled:opacity-40"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Incorporate Actuals & Retrain</span>
        </button>
      </div>

      {/* Monitoring KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Logged Observations</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{ds.observation_count}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Realized MAE</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{ds.mean_mae ?? '—'}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Realized WAPE</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">
            {ds.mean_wape !== null ? `${ds.mean_wape}%` : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Distribution Shift Z-Score</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{ds.distribution_z_score ?? '—'}</p>
        </div>
      </div>

      {/* Log New Actual Form + Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={handleLog} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900">Submit New Actual Observation</h2>
          <div>
            <label htmlFor="mon-period" className="block text-xs font-medium text-slate-700 mb-1">
              Period Label (e.g. 2026-01 or 2025)
            </label>
            <input
              id="mon-period"
              type="text"
              value={periodLabel}
              onChange={(e) => setPeriodLabel(e.target.value)}
              required
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="mon-actual" className="block text-xs font-medium text-slate-700 mb-1">
              Observed Consumption
            </label>
            <input
              id="mon-actual"
              type="number"
              step="any"
              min="0"
              value={actualCons}
              onChange={(e) => setActualCons(e.target.value)}
              required
              placeholder="e.g. 342.5"
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="mon-supply" className="block text-xs font-medium text-slate-700 mb-1">
              Observed Supply (Optional)
            </label>
            <input
              id="mon-supply"
              type="number"
              step="any"
              min="0"
              value={actualSupply}
              onChange={(e) => setActualSupply(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="mon-notes" className="block text-xs font-medium text-slate-700 mb-1">
              Operator Notes
            </label>
            <input
              id="mon-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Verified trunk meter reading"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50"
          >
            Log Observation & Check Drift
          </button>
        </form>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
            Forecast vs Realized Actuals Over Time
          </h2>
          {data.records.length > 0 ? (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.records}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="period_label" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="predicted_demand" name="Predicted Demand" stroke="#0284C7" strokeWidth={2} />
                  <Line type="monotone" dataKey="actual_consumption" name="Actual Consumption" stroke="#0B192C" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 flex items-center justify-center bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
              Submit new actual observations on the left to track realized error and detect concept drift.
            </div>
          )}
        </div>
      </div>

      {data.records.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-3">Monitoring Log</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2 pr-3">Period</th>
                  <th className="py-2 px-3 text-right">Predicted</th>
                  <th className="py-2 px-3 text-right">Actual</th>
                  <th className="py-2 px-3 text-right">Abs Error</th>
                  <th className="py-2 px-3 text-right">Error %</th>
                  <th className="py-2 pl-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.records.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-mono text-slate-900">{r.period_label}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.predicted_demand?.toFixed(2) ?? '—'}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.actual_consumption.toFixed(2)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.abs_error?.toFixed(2) ?? '—'}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.pct_error !== null ? `${r.pct_error}%` : '—'}</td>
                    <td className={`py-2 pl-3 font-semibold ${r.drift_status === 'alert' ? 'text-rose-700' : 'text-emerald-700'}`}>
                      {r.drift_status === 'alert' ? 'Threshold Breach' : 'Within Tolerance'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
