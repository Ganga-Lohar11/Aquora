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
import { apiRequest } from '../../api/client';
import type {
  DatasetCapabilities,
  ForecastOutputRow,
  LocalitySummaryItem,
  NavSection,
} from '../../types/aquora';
import { CapabilityDisabledNotice, EmptyWorkspaceState, RiskText } from '../ui/SharedPrimitives';

interface LatestForecastResponse {
  has_experiment: boolean;
  capabilities: DatasetCapabilities;
  locality_forecasts?: ForecastOutputRow[];
  localities?: LocalitySummaryItem[];
}

export const LocalityView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [data, setData] = useState<LatestForecastResponse | null>(null);
  const [selectedLoc, setSelectedLoc] = useState<string>('');
  const [histSeries, setHistSeries] = useState<Array<{ period: string; consumption: number; supply: number | null }>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!activeDatasetId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    apiRequest<LatestForecastResponse>(`/forecasts/latest?datasetId=${activeDatasetId}`)
      .then((res) => {
        setData(res);
        if (res.localities && res.localities.length > 0) {
          setSelectedLoc(res.localities[0].locality);
        }
      })
      .finally(() => setLoading(false));
  }, [activeDatasetId]);

  useEffect(() => {
    if (!activeDatasetId || !selectedLoc) return;
    apiRequest<{ trend_series: Array<{ period: string; consumption: number; supply: number | null }> }>(
      `/analytics?datasetId=${activeDatasetId}&locality=${encodeURIComponent(selectedLoc)}`,
    )
      .then((res) => setHistSeries(res.trend_series ?? []))
      .catch(() => setHistSeries([]));
  }, [activeDatasetId, selectedLoc]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset with locality/ward identifiers in Data Center."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (loading && !data) return <div className="p-6 text-sm text-slate-500">Loading locality intelligence...</div>;

  if (data && !data.capabilities.locality_forecasting?.enabled) {
    return (
      <CapabilityDisabledNotice
        title="Locality-Level Forecasting Unavailable"
        reason={data.capabilities.locality_forecasting.reason}
        onNavigate={onNavigate}
        navLabel="View Analytics"
        navTarget="analytics"
      />
    );
  }

  if (!data?.has_experiment || !data.localities?.length) {
    return (
      <EmptyWorkspaceState
        title="Run Demand Forecasting to Compute Locality Projections"
        description="AQUORA forecasts each locality separately using its own historical sequence and ranks localities by future demand and shortage risk."
        actionLabel="Go to Demand Forecasting"
        onAction={() => onNavigate('forecasting')}
      />
    );
  }

  const locs = data.localities;
  const currentLoc = locs.find((l) => l.locality === selectedLoc) ?? locs[0];
  const locFutures = (data.locality_forecasts ?? []).filter((f) => f.locality === currentLoc.locality);

  const combinedChart = [
    ...histSeries.map((h) => ({
      period: h.period,
      actual: h.consumption,
      supply: h.supply,
      forecast: null as number | null,
      piBand: null as [number, number] | null,
    })),
    ...locFutures.map((f) => ({
      period: f.period_label,
      actual: null as number | null,
      supply: currentLoc.available_supply,
      forecast: f.predicted_demand,
      piBand: [f.lower_pi, f.upper_pi] as [number, number],
    })),
  ];

  // Coordinate projection if verified coordinates exist
  const coordLocs = locs.filter((l) => l.latitude !== null && l.longitude !== null);
  const showGeoMap = data.capabilities.geospatial_map?.enabled && coordLocs.length >= 2;

  return (
    <div className="space-y-6">
      {/* Locality Selector + Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500">
            Priority Rank #{currentLoc.priority_rank} · {currentLoc.observation_count} periods · Model:{' '}
            {currentLoc.best_model ?? 'Insufficient data'}
          </p>
          <h1 className="font-display text-2xl font-semibold text-slate-900 mt-1">{currentLoc.locality}</h1>
          <p className="text-xs text-slate-600 mt-1 tabular-nums">
            Historical Mean: {currentLoc.historical_mean} · Projected Mean: {currentLoc.forecast_mean ?? 'N/A'} · Growth:{' '}
            {currentLoc.growth_pct !== null ? `${currentLoc.growth_pct >= 0 ? '+' : ''}${currentLoc.growth_pct}%` : 'N/A'} · Risk:{' '}
            <RiskText risk={currentLoc.risk_level} />
          </p>
        </div>

        <div>
          <label htmlFor="loc-select" className="block text-xs font-medium text-slate-600 mb-1">
            Inspect Locality
          </label>
          <select
            id="loc-select"
            value={currentLoc.locality}
            onChange={(e) => setSelectedLoc(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white min-w-[240px]"
          >
            {locs.map((l) => (
              <option key={l.locality} value={l.locality}>
                #{l.priority_rank} {l.locality} ({l.risk_level})
              </option>
            ))}
          </select>
        </div>
      </div>

      {currentLoc.forecast_status === 'insufficient_data' ? (
        <CapabilityDisabledNotice
          title={`Forecasting Disabled for ${currentLoc.locality}`}
          reason={currentLoc.limitation_reason ?? 'Insufficient historical observations.'}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
              {currentLoc.locality} — Historical & Projected Demand
            </h2>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={combinedChart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={16} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Legend />
                  <Area type="monotone" dataKey="piBand" name="95% Prediction Interval" fill="#38BDF8" fillOpacity={0.22} stroke="none" />
                  <Line type="monotone" dataKey="actual" name="Historical" stroke="#0B192C" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="supply" name="Available Supply" stroke="#0D9488" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
                  <Line type="monotone" dataKey="forecast" name="Forecast" stroke="#0284C7" strokeWidth={2.5} dot={{ r: 2.5 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">Locality Diagnostic</h2>
            <div className="space-y-3 text-xs">
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500">Projected Peak Demand</span>
                <span className="font-mono font-semibold tabular-nums">{currentLoc.forecast_peak ?? '—'}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500">Available Supply ({currentLoc.supply_is_observed ? 'Observed' : 'Configured'})</span>
                <span className="font-mono font-semibold tabular-nums">{currentLoc.available_supply ?? 'Unavailable'}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500">Estimated Shortage</span>
                <span className="font-mono font-semibold tabular-nums">{currentLoc.estimated_shortage ?? '—'}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500">Supply Deficit %</span>
                <span className="font-mono font-semibold tabular-nums">
                  {currentLoc.deficit_pct !== null ? `${currentLoc.deficit_pct}%` : '—'}
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500">Latest Consumption Z-Score</span>
                <span className="font-mono font-semibold tabular-nums">
                  {currentLoc.z_score_anomaly} SD {currentLoc.is_unusually_high ? '(Unusually High)' : ''}
                </span>
              </div>
            </div>
            {currentLoc.explainability?.summary_text && (
              <p className="text-xs text-slate-600 leading-relaxed pt-1">{currentLoc.explainability.summary_text}</p>
            )}
          </div>
        </div>
      )}

      {/* Geospatial Map ONLY when verified lat/lon coordinates exist */}
      {showGeoMap ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Verified Coordinate Distribution Map
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Plotted strictly from dataset latitude/longitude columns. Node size scales with forecasted demand; click any ward to inspect.
          </p>
          {(() => {
            const minLat = Math.min(...coordLocs.map((c) => c.latitude!));
            const maxLat = Math.max(...coordLocs.map((c) => c.latitude!));
            const minLon = Math.min(...coordLocs.map((c) => c.longitude!));
            const maxLon = Math.max(...coordLocs.map((c) => c.longitude!));
            const latSpan = Math.max(0.01, maxLat - minLat);
            const lonSpan = Math.max(0.01, maxLon - minLon);
            const maxDem = Math.max(...coordLocs.map((c) => c.forecast_mean ?? c.historical_mean), 1);

            return (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 overflow-x-auto">
                <svg viewBox="0 0 760 320" className="w-full h-64">
                  {/* Subtle coordinate grid */}
                  {[60, 140, 220, 280].map((y) => (
                    <line key={y} x1="40" y1={y} x2="720" y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
                  ))}
                  {coordLocs.map((c) => {
                    const cx = 80 + ((c.longitude! - minLon) / lonSpan) * 580;
                    const cy = 270 - ((c.latitude! - minLat) / latSpan) * 210;
                    const r = 8 + ((c.forecast_mean ?? c.historical_mean) / maxDem) * 14;
                    const fill =
                      c.risk_level === 'Critical'
                        ? '#e11d48'
                        : c.risk_level === 'High'
                          ? '#ea580c'
                          : c.risk_level === 'Moderate'
                            ? '#d97706'
                            : '#0284c7';
                    const isSel = c.locality === currentLoc.locality;
                    return (
                      <g key={c.locality} onClick={() => setSelectedLoc(c.locality)} className="cursor-pointer">
                        <circle
                          cx={cx}
                          cy={cy}
                          r={r}
                          fill={fill}
                          fillOpacity={0.78}
                          stroke={isSel ? '#0B192C' : '#ffffff'}
                          strokeWidth={isSel ? 3 : 1.5}
                        />
                        <text x={cx} y={cy - r - 5} textAnchor="middle" fontSize="10" fill="#0f172a" fontWeight={isSel ? '700' : '500'}>
                          {c.locality.split(' - ')[0]}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            );
          })()}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-3">
            Locality Forecast vs Historical Demand Comparison
          </h2>
          <p className="text-xs text-slate-500 mb-4">
            Geographic map hidden because dataset lacks verified coordinates. Comparing projected vs historical demand across localities:
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={locs.slice(0, 12)}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="locality" tick={{ fontSize: 10, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="historical_mean" name="Historical Mean" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                <Bar dataKey="forecast_mean" name="Forecasted Mean" fill="#0284C7" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Priority Ranking Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
          Locality Risk & Future Demand Ranking
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Rank</th>
                <th className="py-2 px-3">Locality</th>
                <th className="py-2 px-3 text-right">Hist Mean</th>
                <th className="py-2 px-3 text-right">Forecast Mean</th>
                <th className="py-2 px-3 text-right">Growth %</th>
                <th className="py-2 px-3 text-right">Supply</th>
                <th className="py-2 px-3 text-right">Deficit</th>
                <th className="py-2 pl-3">Risk Level</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {locs.map((l) => (
                <tr
                  key={l.locality}
                  onClick={() => setSelectedLoc(l.locality)}
                  className={`cursor-pointer ${l.locality === currentLoc.locality ? 'bg-sky-50/50' : 'hover:bg-slate-50'}`}
                >
                  <td className="py-2.5 pr-3 font-mono tabular-nums">#{l.priority_rank}</td>
                  <td className="py-2.5 px-3 font-semibold text-slate-900">{l.locality}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{l.historical_mean.toFixed(2)}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {l.forecast_mean !== null ? l.forecast_mean.toFixed(2) : 'Insufficient'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {l.growth_pct !== null ? `${l.growth_pct >= 0 ? '+' : ''}${l.growth_pct}%` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{l.available_supply ?? '—'}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {l.estimated_shortage !== null ? `${l.estimated_shortage.toFixed(2)} (${l.deficit_pct?.toFixed(1)}%)` : '—'}
                  </td>
                  <td className="py-2.5 pl-3">
                    <RiskText risk={l.risk_level} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
