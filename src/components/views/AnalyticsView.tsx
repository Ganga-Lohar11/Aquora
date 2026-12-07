import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { apiRequest } from '../../api/client';
import type { NavSection } from '../../types/aquora';
import { EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface AnalyticsResponse {
  dataset_name: string;
  target_column: string | null;
  supply_column: string | null;
  frequency: string;
  localities: string[];
  kpis: {
    record_count: number;
    mean_consumption: number;
    median_consumption: number;
    peak_consumption: number;
    min_consumption: number;
    volatility_cv_pct: number;
    trend_growth_pct: number | null;
  };
  trend_series: Array<{ period: string; consumption: number; supply: number | null }>;
  monthly_profile: Array<{ month: string; avg_consumption: number }>;
  locality_breakdown: Array<{
    locality: string;
    observations: number;
    avg_consumption: number;
    total_consumption: number;
    avg_supply: number | null;
    per_connection_use: number | null;
    per_capita_use: number | null;
  }>;
}

export const AnalyticsView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [locality, setLocality] = useState('__ALL__');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAnalytics = () => {
    if (!activeDatasetId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const params = new URLSearchParams();
    params.set('datasetId', String(activeDatasetId));
    if (locality !== '__ALL__') params.set('locality', locality);
    if (dateFrom) params.set('dateFrom', dateFrom);
    if (dateTo) params.set('dateTo', dateTo);

    apiRequest<AnalyticsResponse>(`/analytics?${params.toString()}`)
      .then((res) => {
        setData(res);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Analytics failed'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setLocality('__ALL__');
    setDateFrom('');
    setDateTo('');
  }, [activeDatasetId]);

  useEffect(() => {
    fetchAnalytics();
  }, [activeDatasetId, locality, dateFrom, dateTo]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset in Data Center to inspect historical water consumption trends and locality distributions."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (loading && !data) return <div className="p-6 text-sm text-slate-500">Computing historical analytics...</div>;
  if (error) return <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>;
  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-4">
        {data.localities.length > 0 && (
          <div>
            <label htmlFor="ana-loc" className="block text-xs font-medium text-slate-600 mb-1">
              Locality Filter
            </label>
            <select
              id="ana-loc"
              value={locality}
              onChange={(e) => setLocality(e.target.value)}
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="__ALL__">All Localities (System Aggregate)</option>
              {data.localities.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        )}

        {data.frequency !== 'snapshot' && (
          <>
            <div>
              <label htmlFor="ana-from" className="block text-xs font-medium text-slate-600 mb-1">
                From Date
              </label>
              <input
                id="ana-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label htmlFor="ana-to" className="block text-xs font-medium text-slate-600 mb-1">
                To Date
              </label>
              <input
                id="ana-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              />
            </div>
          </>
        )}

        {(locality !== '__ALL__' || dateFrom || dateTo) && (
          <button
            type="button"
            onClick={() => {
              setLocality('__ALL__');
              setDateFrom('');
              setDateTo('');
            }}
            className="px-3 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Reset Filters
          </button>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Filtered Records</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{data.kpis.record_count}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Mean Consumption</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{data.kpis.mean_consumption.toLocaleString()}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Median Consumption</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{data.kpis.median_consumption.toLocaleString()}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Peak Observed</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{data.kpis.peak_consumption.toLocaleString()}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Period Trend / CV</p>
          <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">
            {data.kpis.trend_growth_pct !== null ? `${data.kpis.trend_growth_pct >= 0 ? '+' : ''}${data.kpis.trend_growth_pct}%` : 'Snapshot'}
          </p>
          <p className="text-[11px] text-slate-500 tabular-nums">Volatility CV: {data.kpis.volatility_cv_pct}%</p>
        </div>
      </div>

      {/* Historical Series */}
      {data.trend_series.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
            Historical Water Consumption {data.supply_column ? '& Observed Supply' : ''} ({data.target_column})
          </h2>
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.trend_series}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={20} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="consumption" name="Consumption" stroke="#0284C7" strokeWidth={2} dot={false} />
                {data.supply_column && (
                  <Line type="monotone" dataKey="supply" name="Observed Supply" stroke="#0D9488" strokeWidth={2} strokeDasharray="5 5" dot={false} />
                )}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Seasonal Profile + Locality Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {data.monthly_profile.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">Seasonal Monthly Demand Profile</h2>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.monthly_profile}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Bar dataKey="avg_consumption" name="Avg Consumption" fill="#0284C7" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {data.locality_breakdown.length > 0 && (
          <div className={`bg-white border border-slate-200 rounded-xl p-6 ${data.monthly_profile.length === 0 ? 'lg:col-span-2' : ''}`}>
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">Cross-Locality Consumption Comparison</h2>
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-medium">
                    <th className="py-2 pr-3">Locality</th>
                    <th className="py-2 px-3 text-right">Obs</th>
                    <th className="py-2 px-3 text-right">Mean Use</th>
                    <th className="py-2 px-3 text-right">Mean Supply</th>
                    <th className="py-2 pl-3 text-right">Per-Conn</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.locality_breakdown.map((l) => (
                    <tr key={l.locality}>
                      <td className="py-2 pr-3 font-medium text-slate-900">{l.locality}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{l.observations}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{l.avg_consumption.toLocaleString()}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{l.avg_supply !== null ? l.avg_supply.toLocaleString() : '—'}</td>
                      <td className="py-2 pl-3 text-right font-mono tabular-nums">{l.per_connection_use ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
