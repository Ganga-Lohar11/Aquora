import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { SlidersHorizontal } from 'lucide-react';
import { apiRequest } from '../../api/client';
import type { LocalitySummaryItem, NavSection } from '../../types/aquora';
import { CapabilityDisabledNotice, EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface AllocationRow {
  locality: string;
  projected_demand: number;
  current_supply: number | null;
  min_essential_supply: number;
  priority_weight: number;
  recommended_allocation: number;
  allocation_delta: number | null;
  shortage_before: number | null;
  shortage_after: number;
  deficit_pct_after: number;
  status: string;
  is_priority_intervention: boolean;
}

interface OptimizationScenario {
  id: number;
  scenario_name: string;
  total_available_supply: number;
  total_projected_demand: number;
  shortage_before: number;
  shortage_after: number;
  improvement_pct: number;
  solver_status: string;
  assumptions_note: string;
  explanation?: string;
  allocations: AllocationRow[];
  created_at: string;
}

export const OptimizerView: React.FC<{
  activeDatasetId: number | null;
  minEssentialPct: number;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, minEssentialPct, onNavigate }) => {
  const [localities, setLocalities] = useState<Array<{ locality: string; demand: number; supply: number | null }>>([]);
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [floors, setFloors] = useState<Record<string, number>>({});
  const [totalSupply, setTotalSupply] = useState<number>(0);
  const [totalDemand, setTotalDemand] = useState<number>(0);
  const [scenarioName, setScenarioName] = useState('Priority Allocation Plan');
  const [result, setResult] = useState<OptimizationScenario | null>(null);
  const [history, setHistory] = useState<OptimizationScenario[]>([]);
  const [disabledReason, setDisabledReason] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeDatasetId) return;
    setDisabledReason(null);
    Promise.all([
      apiRequest<{
        has_experiment: boolean;
        capabilities: Record<string, { enabled: boolean; reason: string }>;
        localities?: LocalitySummaryItem[];
      }>(`/forecasts/latest?datasetId=${activeDatasetId}`),
      apiRequest<{ scenarios: OptimizationScenario[] }>('/optimizer/scenarios').catch(() => ({ scenarios: [] })),
    ])
      .then(([fc, sc]) => {
        if (!fc.capabilities.distribution_optimization?.enabled) {
          setDisabledReason(fc.capabilities.distribution_optimization?.reason ?? 'Distribution optimization unavailable.');
          return;
        }
        const locs = (fc.localities ?? []).map((l) => ({
          locality: l.locality,
          demand: l.forecast_mean ?? l.historical_mean,
          supply: l.available_supply,
        }));
        setLocalities(locs);
        const demSum = locs.reduce((s, r) => s + r.demand, 0);
        const supSum = locs.reduce((s, r) => s + (r.supply ?? r.demand * 0.9), 0);
        setTotalDemand(Number(demSum.toFixed(2)));
        setTotalSupply(Number(supSum.toFixed(2)));
        const wMap: Record<string, number> = {};
        const fMap: Record<string, number> = {};
        for (const l of locs) {
          wMap[l.locality] = 1.0;
          fMap[l.locality] = Number((l.demand * (minEssentialPct / 100)).toFixed(2));
        }
        setWeights(wMap);
        setFloors(fMap);
        setHistory(sc.scenarios ?? []);
        if (sc.scenarios?.length) setResult(sc.scenarios[0]);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load optimizer data'));
  }, [activeDatasetId, minEssentialPct]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a multi-locality dataset in Data Center to optimize water distribution."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (disabledReason) {
    return <CapabilityDisabledNotice title="Distribution Optimizer Disabled" reason={disabledReason} />;
  }
  if (localities.length === 0) {
    return (
      <EmptyWorkspaceState
        title="Run Demand Forecasting First"
        description="Run Demand Forecasting to compute per-locality projected demand before optimizing supply allocations."
        actionLabel="Go to Demand Forecasting"
        onAction={() => onNavigate('forecasting')}
      />
    );
  }

  const handleOptimize = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const res = await apiRequest<OptimizationScenario>('/optimizer/run', {
        method: 'POST',
        body: {
          scenarioName,
          totalAvailableSupply: totalSupply,
          localities: localities.map((l) => ({
            locality: l.locality,
            priority_weight: weights[l.locality] ?? 1.0,
            min_essential_supply: floors[l.locality] ?? 0,
          })),
        },
      });
      setResult(res);
      const sc = await apiRequest<{ scenarios: OptimizationScenario[] }>('/optimizer/scenarios');
      setHistory(sc.scenarios ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Optimization failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}

      {/* LP Controls */}
      <form onSubmit={handleOptimize} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-xl font-semibold text-slate-900">
              Linear Programming Water Distribution Optimizer
            </h1>
            <p className="text-xs text-slate-600 mt-1">
              Minimizes priority-weighted unmet demand subject to total available supply and per-locality minimum essential requirements.
            </p>
          </div>
          <button
            type="submit"
            disabled={running}
            className="px-5 py-2.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-2 shrink-0 disabled:opacity-50"
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>{running ? 'Solving LP...' : 'Solve Optimal Allocation'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="opt-name" className="block text-xs font-medium text-slate-700 mb-1">
              Scenario Name
            </label>
            <input
              id="opt-name"
              type="text"
              value={scenarioName}
              onChange={(e) => setScenarioName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="opt-supply" className="block text-xs font-medium text-slate-700 mb-1">
              Total Available Supply ({totalSupply.toLocaleString()} vs Demand {totalDemand.toLocaleString()})
            </label>
            <input
              id="opt-supply"
              type="number"
              step="any"
              min="0"
              value={totalSupply}
              onChange={(e) => setTotalSupply(Math.max(0, Number(e.target.value)))}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="opt-slider" className="block text-xs font-medium text-slate-700 mb-1">
              Quick Supply Adjust
            </label>
            <input
              id="opt-slider"
              type="range"
              min={Math.round(totalDemand * 0.4)}
              max={Math.round(totalDemand * 1.25)}
              step="0.5"
              value={totalSupply}
              onChange={(e) => setTotalSupply(Number(e.target.value))}
              className="w-full mt-2 accent-sky-600"
            />
          </div>
        </div>

        {/* Per-locality Priority Weights & Essential Floors */}
        <div className="overflow-x-auto pt-2">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Locality</th>
                <th className="py-2 px-3 text-right">Projected Demand</th>
                <th className="py-2 px-3 text-right">Baseline Supply</th>
                <th className="py-2 px-3">Min Essential Floor</th>
                <th className="py-2 pl-3">Priority Weight (0.5–5.0)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {localities.map((l) => (
                <tr key={l.locality}>
                  <td className="py-2 pr-3 font-medium text-slate-900">{l.locality}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{l.demand.toFixed(2)}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{l.supply !== null ? l.supply.toFixed(2) : '—'}</td>
                  <td className="py-2 px-3">
                    <input
                      type="number"
                      aria-label={`Minimum essential supply for ${l.locality}`}
                      step="any"
                      min="0"
                      max={l.demand}
                      value={floors[l.locality] ?? 0}
                      onChange={(e) => setFloors((p) => ({ ...p, [l.locality]: Math.max(0, Number(e.target.value)) }))}
                      className="w-28 px-2 py-1 text-xs font-mono border border-slate-300 rounded tabular-nums"
                    />
                  </td>
                  <td className="py-2 pl-3">
                    <input
                      type="number"
                      aria-label={`Priority weight for ${l.locality}`}
                      step="any"
                      min="0.5"
                      max="5"
                      value={weights[l.locality] ?? 1.0}
                      onChange={(e) => setWeights((p) => ({ ...p, [l.locality]: Math.max(0.1, Number(e.target.value)) }))}
                      className="w-24 px-2 py-1 text-xs font-mono border border-slate-300 rounded tabular-nums"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </form>

      {result && (
        <>
          {/* Optimization Outcomes */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Total Projected Demand</p>
              <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{result.total_projected_demand}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Shortage Before LP</p>
              <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{result.shortage_before}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Shortage After LP</p>
              <p className="font-mono text-xl font-semibold text-teal-700 mt-1 tabular-nums">{result.shortage_after}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Weighted Deficit Reduction</p>
              <p className="font-mono text-xl font-semibold text-sky-700 mt-1 tabular-nums">{result.improvement_pct}%</p>
            </div>
          </div>

          <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 text-xs text-slate-700 space-y-1">
            <p><strong className="text-slate-900">Solver Explanation:</strong> {result.explanation}</p>
            <p className="text-slate-500"><strong className="text-slate-700">Assumptions:</strong> {result.assumptions_note}</p>
          </div>

          {/* Chart + Result Table */}
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
              Current vs Recommended Allocation by Locality
            </h2>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={result.allocations}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="locality" tick={{ fontSize: 10, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="projected_demand" name="Projected Demand" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="current_supply" name="Current Supply" fill="#0B192C" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="recommended_allocation" name="LP Recommended" fill="#0D9488" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">Allocation Adjustments Table</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-medium">
                    <th className="py-2 pr-3">Locality</th>
                    <th className="py-2 px-3 text-right">Demand</th>
                    <th className="py-2 px-3 text-right">Current</th>
                    <th className="py-2 px-3 text-right">Recommended</th>
                    <th className="py-2 px-3 text-right">Delta</th>
                    <th className="py-2 px-3 text-right">Shortage Before</th>
                    <th className="py-2 px-3 text-right">Shortage After</th>
                    <th className="py-2 pl-3">Adjustment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.allocations.map((a) => (
                    <tr key={a.locality}>
                      <td className="py-2 pr-3 font-semibold text-slate-900">{a.locality}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{a.projected_demand.toFixed(2)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{a.current_supply !== null ? a.current_supply.toFixed(2) : '—'}</td>
                      <td className="py-2 px-3 text-right font-mono font-semibold text-sky-700 tabular-nums">{a.recommended_allocation.toFixed(2)}</td>
                      <td className={`py-2 px-3 text-right font-mono tabular-nums ${(a.allocation_delta ?? 0) >= 0 ? 'text-teal-700' : 'text-amber-700'}`}>
                        {a.allocation_delta !== null ? `${a.allocation_delta >= 0 ? '+' : ''}${a.allocation_delta.toFixed(2)}` : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{a.shortage_before !== null ? a.shortage_before.toFixed(2) : '—'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{a.shortage_after.toFixed(2)}</td>
                      <td className="py-2 pl-3 capitalize text-slate-600">
                        {a.status.replace(/_/g, ' ')} {a.is_priority_intervention ? '(Priority)' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {history.length > 1 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">Saved Allocation Scenarios</h3>
          <div className="divide-y divide-slate-100 text-xs">
            {history.map((s) => (
              <div key={s.id} className="py-2 flex items-center justify-between">
                <button type="button" onClick={() => setResult(s)} className="font-semibold text-sky-700 hover:underline text-left">
                  {s.scenario_name}
                </button>
                <span className="font-mono text-slate-500 tabular-nums">
                  Supply {s.total_available_supply} · Shortage {s.shortage_before} → {s.shortage_after}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
