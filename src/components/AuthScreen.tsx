import React, { useState } from 'react';
import { Droplets, ShieldCheck, ArrowRight } from 'lucide-react';
import { apiRequest, setAuthToken } from '../api/client';
import type { UserProfile } from '../types/aquora';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile, token: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [organization, setOrganization] = useState('Municipal Water Authority');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !email.includes('@')) {
      setError('Enter a valid operator email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/auth/login' : '/auth/register';
      const payload =
        mode === 'login'
          ? { email, password }
          : { email, password, full_name: fullName || 'Water Operator', organization };
      const data = await apiRequest<{ token: string; user: UserProfile }>(endpoint, {
        method: 'POST',
        body: payload,
      });
      setAuthToken(data.token);
      onAuthenticated(data.user, data.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoAccess = async () => {
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<{ token: string; user: UserProfile }>('/auth/demo', {
        method: 'POST',
      });
      setAuthToken(data.token);
      onAuthenticated(data.user, data.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open demo workspace.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B192C] flex flex-col lg:flex-row">
      <div className="lg:w-1/2 p-8 lg:p-16 flex flex-col justify-between text-slate-100 border-b lg:border-b-0 lg:border-r border-slate-800">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-400">
              <Droplets className="w-5 h-5" />
            </div>
            <span className="font-display text-xl font-bold tracking-tight text-white">AQUORA</span>
          </div>

          <h1 className="font-display text-3xl lg:text-4xl font-semibold text-white mt-12 leading-tight max-w-lg">
            Water Demand Forecasting & Distribution Intelligence
          </h1>
          <p className="mt-4 text-slate-300 text-base leading-relaxed max-w-lg">
            Schema-adaptive municipal water analytics connecting historical consumption profiling, chronological
            multivariate forecasting, locality shortage assessment, and linear-programming allocation optimization.
          </p>

          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-xl border-t border-slate-800 pt-8">
            <div>
              <p className="text-sm font-semibold text-white">Chronological ML Pipeline</p>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Compares Seasonal Naive, ARIMA, SARIMA, Random Forest, and XGBoost with strict leakage prevention.
              </p>
            </div>
            <div>
              <p className="text-sm font-semibold text-white">LP Allocation & TreeSHAP</p>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Minimizes priority-weighted deficits while surfacing exact Shapley drivers and data-grounded guidance.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-10 flex items-center gap-2 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
          <span>Strict user-level workspace isolation · Zero fabricated supply or coordinate estimates</span>
        </div>
      </div>

      <div className="lg:w-1/2 bg-slate-50 flex items-center justify-center p-6 lg:p-16">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Operator Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
          </div>

          <h2 className="font-display text-xl font-semibold text-slate-900">
            {mode === 'login' ? 'Access Water Operations Workspace' : 'Register Utility Operator'}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {mode === 'login'
              ? 'Sign in with your authority credentials or launch the pre-seeded demo workspace.'
              : 'Create an isolated database workspace for your municipal CSV datasets.'}
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700" role="alert">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label htmlFor="auth-fullname" className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    id="auth-fullname"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Dr. Maya Lin"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
                <div>
                  <label htmlFor="auth-org" className="block text-xs font-medium text-slate-700 mb-1">
                    Water Authority / Organization
                  </label>
                  <input
                    id="auth-org"
                    type="text"
                    value={organization}
                    onChange={(e) => setOrganization(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 mb-1">
                Work Email
              </label>
              <input
                id="auth-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@utility.org"
                required
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                required
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-[#0B192C] text-white text-sm font-semibold hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              {loading ? 'Authenticating...' : mode === 'login' ? 'Sign In' : 'Create Workspace'}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-200">
            <button
              type="button"
              onClick={handleDemoAccess}
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <span>Launch Pre-Seeded Demo Workspace</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <p className="text-[11px] text-slate-500 text-center mt-2">
              Includes Metro Ward Supply & Demand (2023–2025) and Global Water Consumption (2000–2024).
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
