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
import { FlaskConical } from 'lucide-react';
import { apiRequest } from '../../api/client';
import type { DatasetCapabilities, NavSection } from '../../types/aquora';
import { EmptyWorkspaceState, RiskText } from '../ui/SharedPrimitives';

interface SimulationResultItem {
  id: number;
  scenario_name: string;
  simulation_mode: 'model_based' | 'rule_based';
  baseline_demand: number;
  modified_demand: number;
  demand_delta?: number;
  available_supply: number | null;
  supply_is_observed?: boolean;
  baseline_shortage: number | null;
  modified_shortage: number | null;
  baseline_risk: string;
  modified_risk: string;
  series: Array<{ period: string; baseline: number; modified: number }>;
  explanation: string;
  created_at?: string;
}

export const SimulationView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [caps, setCaps] = useState<DatasetCapabilities | null>(null);
  const [hasExp, setHasExp] = useState(false);
  const [bestModelName, setBestModelName] = useState('');
  const [scenarioName, setScenarioName] = useState('Summer Demand Surge & Drought Stress');
  const [demandPct, setDemandPct] = useState(12);
  const [supplyPct, setSupplyPct] = useState(-10);
  const [hypoSupply, setHypoSupply] = useState<string>('');
  const [rainPct, setRainPct] = useState(0);
  const [tempDelta, setTempDelta] = useState(0);
  const [current, setCurrent] = useState<SimulationResultItem | null>(null);
  const [history, setHistory] = useState<SimulationResultItem[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeDatasetId) return;
    Promise.all([
      apiRequest<{
        has_experiment: boolean;
        capabilities: DatasetCapabilities;
        experiment?: { best_model_name: string };
      }>(`/forecasts/latest?datasetId=${activeDatasetId}`),
      apiRequest<{ simulations: SimulationResultItem[] }>('/simulations').catch(() => ({ simulations: [] })),
    ])
      .then(([fc, sim]) => {
        setCaps(fc.capabilities);
        setHasExp(fc.has_experiment);
        setBestModelName(fc.experiment?.best_model_name ?? '');
        setHistory(sim.simulations ?? []);
        if (sim.simulations?.length) setCurrent(sim.simulations[0]);
      })
      .catch(() => {});
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset and run Demand Forecasting to test What-If scenarios."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (!hasExp) {
    return (
      <EmptyWorkspaceState
        title="Run Demand Forecasting First"
        description="Simulation Lab compares modified scenarios against your trained baseline forecast."
        actionLabel="Go to Demand Forecasting"
        onAction={() => onNavigate('forecasting')}
      />
    );
  }

  const weatherSupported = Boolean(caps?.weather_multivariate?.enabled) && bestModelName.includes('Multivariate');
  const hasObservedSupply = Boolean(caps?.actual_shortage_assessment?.enabled);

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const res = await apiRequest<SimulationResultItem>('/simulations/run', {
        method: 'POST',
        body: {
          scenarioName,
          demandMultiplierPct: demandPct,
          supplyAdjustmentPct: supplyPct,
          hypotheticalSupply: hypoSupply.trim() !== '' ? Number(hypoSupply) : undefined,
          rainfallDeltaPct: weatherSupported ? rainPct : 0,
          temperatureDeltaC: weatherSupported ? tempDelta : 0,
        },
      });
      setCurrent(res);
      const list = await apiRequest<{ simulations: SimulationResultItem[] }>('/simulations');
      setHistory(list.simulations ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}

      <form onSubmit={handleRun} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-xl font-semibold text-slate-900">What-If Scenario Simulation Lab</h1>
            <p className="text-xs text-slate-600 mt-1">
              {weatherSupported
                ? `Multivariate model (${bestModelName}) supports model-based weather re-simulation alongside demand/supply scaling.`
                : `Active model (${bestModelName}) uses rule-based demand/supply scenario simulation; weather sliders are locked because the model does not use weather covariates.`}
            </p>
          </div>
          <button
            type="submit"
            disabled={running}
            className="px-5 py-2.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-2 shrink-0 disabled:opacity-50"
          >
            <FlaskConical className="w-4 h-4" />
            <span>{running ? 'Simulating...' : 'Run Scenario'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="sim-name" className="block text-xs font-medium text-slate-700 mb-1">
              Scenario Name
            </label>
            <input
              id="sim-name"
              type="text"
              value={scenarioName}
              onChange={(e) => setScenarioName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="sim-demand" className="block text-xs font-medium text-slate-700 mb-1">
              Demand Adjustment ({demandPct >= 0 ? '+' : ''}{demandPct}%)
            </label>
            <input
              id="sim-demand"
              type="range"
              min="-30"
              max="40"
              step="1"
              value={demandPct}
              onChange={(e) => setDemandPct(Number(e.target.value))}
              className="w-full accent-sky-600 mt-2"
            />
          </div>

          <div>
            <label htmlFor="sim-supply" className="block text-xs font-medium text-slate-700 mb-1">
              Available Supply Adjustment ({supplyPct >= 0 ? '+' : ''}{supplyPct}%)
            </label>
            <input
              id="sim-supply"
              type="range"
              min="-40"
              max="40"
              step="1"
              value={supplyPct}
              onChange={(e) => setSupplyPct(Number(e.target.value))}
              className="w-full accent-teal-600 mt-2"
            />
          </div>

          {!hasObservedSupply && (
            <div>
              <label htmlFor="sim-hyposup" className="block text-xs font-medium text-slate-700 mb-1">
                Hypothetical Baseline Supply (Optional)
              </label>
              <input
                id="sim-hyposup"
                type="number"
                step="0.5"
                min="0"
                value={hypoSupply}
                onChange={(e) => setHypoSupply(e.target.value)}
                placeholder="Enter supply to compute simulated shortage"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          <div>
            <label htmlFor="sim-rain" className="block text-xs font-medium text-slate-700 mb-1">
              Rainfall Change ({rainPct >= 0 ? '+' : ''}{rainPct}%) {!weatherSupported && '· Disabled'}
            </label>
            <input
              id="sim-rain"
              type="range"
              min="-50"
              max="50"
              step="5"
              disabled={!weatherSupported}
              value={rainPct}
              onChange={(e) => setRainPct(Number(e.target.value))}
              className="w-full accent-sky-600 mt-2 disabled:opacity-40"
            />
          </div>

          <div>
            <label htmlFor="sim-temp" className="block text-xs font-medium text-slate-700 mb-1">
              Temperature Shift ({tempDelta >= 0 ? '+' : ''}{tempDelta}°C) {!weatherSupported && '· Disabled'}
            </label>
            <input
              id="sim-temp"
              type="range"
              min="-5"
              max="8"
              step="0.5"
              disabled={!weatherSupported}
              value={tempDelta}
              onChange={(e) => setTempDelta(Number(e.target.value))}
              className="w-full accent-orange-600 mt-2 disabled:opacity-40"
            />
          </div>
        </div>
      </form>

      {current && (
        <>
          <div className="bg-slate-100 border border-slate-200 rounded-xl p-4 text-xs text-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span>
              <strong className="text-slate-900">
                {current.simulation_mode === 'model_based' ? 'Model-Based Scenario' : 'Rule-Based Mathematical Simulation'}:
              </strong>{' '}
              {current.explanation}
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Baseline Mean Demand</p>
              <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">{current.baseline_demand}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Modified Mean Demand</p>
              <p className="font-mono text-xl font-semibold text-sky-700 mt-1 tabular-nums">{current.modified_demand}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Shortage (Base → Mod)</p>
              <p className="font-mono text-xl font-semibold text-slate-900 mt-1 tabular-nums">
                {current.baseline_shortage !== null && current.modified_shortage !== null
                  ? `${current.baseline_shortage} → ${current.modified_shortage}`
                  : 'No supply'}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Risk Shift</p>
              <p className="text-sm mt-2">
                <RiskText risk={current.baseline_risk} /> → <RiskText risk={current.modified_risk} />
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
              Baseline vs Modified Scenario Trajectory
            </h2>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={current.series}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="baseline" name="Baseline Forecast" stroke="#64748b" strokeWidth={2} strokeDasharray="4 4" />
                  <Line type="monotone" dataKey="modified" name="Simulated Demand" stroke="#0284C7" strokeWidth={2.5} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}

      {history.length > 1 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">Saved Simulation Runs</h3>
          <div className="divide-y divide-slate-100 text-xs">
            {history.map((s) => (
              <div key={s.id} className="py-2 flex items-center justify-between gap-4">
                <button type="button" onClick={() => setCurrent(s)} className="font-semibold text-sky-700 hover:underline text-left">
                  {s.scenario_name} ({s.simulation_mode === 'model_based' ? 'Model-Based' : 'Rule-Based'})
                </button>
                <span className="font-mono text-slate-500 tabular-nums">
                  {s.baseline_demand} → {s.modified_demand}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
