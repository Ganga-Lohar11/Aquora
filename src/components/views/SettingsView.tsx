import React, { useState } from 'react';
import { apiRequest } from '../../api/client';
import type { UserProfile } from '../../types/aquora';

export const SettingsView: React.FC<{
  user: UserProfile;
  onUserUpdated: (u: UserProfile) => void;
}> = ({ user, onUserUpdated }) => {
  const [fullName, setFullName] = useState(user.full_name);
  const [organization, setOrganization] = useState(user.organization);
  const [moderate, setModerate] = useState(user.moderate_threshold_pct);
  const [high, setHigh] = useState(user.high_threshold_pct);
  const [critical, setCritical] = useState(user.critical_threshold_pct);
  const [defaultHorizon, setDefaultHorizon] = useState(user.default_horizon);
  const [minEssentialPct, setMinEssentialPct] = useState(user.min_essential_pct);
  const [driftAlertPct, setDriftAlertPct] = useState(user.drift_alert_pct);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ user: UserProfile }>('/auth/settings', {
        method: 'PUT',
        body: {
          full_name: fullName,
          organization,
          moderate_threshold_pct: moderate,
          high_threshold_pct: high,
          critical_threshold_pct: critical,
          default_horizon: defaultHorizon,
          min_essential_pct: minEssentialPct,
          drift_alert_pct: driftAlertPct,
        },
      });
      onUserUpdated(res.user);
      setMessage('Operator settings and risk thresholds saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-5">
      <div>
        <h1 className="font-display text-xl font-semibold text-slate-900">Platform & Threshold Settings</h1>
        <p className="text-xs text-slate-500 mt-1">
          Configure shortage risk deficit thresholds, default forecast horizon, and drift monitoring tolerances.
        </p>
      </div>

      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
      {message && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800">{message}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="set-name" className="block text-xs font-medium text-slate-700 mb-1">Operator Name</label>
          <input
            id="set-name"
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label htmlFor="set-org" className="block text-xs font-medium text-slate-700 mb-1">Authority / Organization</label>
          <input
            id="set-org"
            type="text"
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      <div className="pt-2 border-t border-slate-100">
        <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Shortage Risk Classification Thresholds (Deficit %)</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="set-mod" className="block text-xs font-medium text-slate-700 mb-1">Moderate (&ge; %)</label>
            <input
              id="set-mod"
              type="number"
              step="any"
              value={moderate}
              onChange={(e) => setModerate(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="set-high" className="block text-xs font-medium text-slate-700 mb-1">High (&ge; %)</label>
            <input
              id="set-high"
              type="number"
              step="any"
              value={high}
              onChange={(e) => setHigh(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="set-crit" className="block text-xs font-medium text-slate-700 mb-1">Critical (&ge; %)</label>
            <input
              id="set-crit"
              type="number"
              step="any"
              value={critical}
              onChange={(e) => setCritical(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
        <div>
          <label htmlFor="set-hor" className="block text-xs font-medium text-slate-700 mb-1">Default Horizon</label>
          <select
            id="set-hor"
            value={defaultHorizon}
            onChange={(e) => setDefaultHorizon(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value={7}>7 Periods</option>
            <option value={15}>15 Periods</option>
            <option value={30}>30 Periods</option>
          </select>
        </div>
        <div>
          <label htmlFor="set-ess" className="block text-xs font-medium text-slate-700 mb-1">Min Essential Supply (%)</label>
          <input
            id="set-ess"
            type="number"
            min="0"
            max="100"
            value={minEssentialPct}
            onChange={(e) => setMinEssentialPct(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label htmlFor="set-drift" className="block text-xs font-medium text-slate-700 mb-1">Drift Alert WAPE (%)</label>
          <input
            id="set-drift"
            type="number"
            min="1"
            max="100"
            value={driftAlertPct}
            onChange={(e) => setDriftAlertPct(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={saving}
        className="px-5 py-2.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50"
      >
        {saving ? 'Saving...' : 'Save Configuration'}
      </button>
    </form>
  );
};
