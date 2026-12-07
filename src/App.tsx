import React, { useEffect, useState } from 'react';
import { ArrowLeft, Menu, LogOut } from 'lucide-react';
import { apiRequest, setAuthToken } from './api/client';
import type { DatasetItem, NavSection, UserProfile } from './types/aquora';
import { AuthScreen } from './components/AuthScreen';
import { NAV_ITEMS, Sidebar } from './components/Sidebar';
import { OverviewView } from './components/views/OverviewView';
import { DataCenterView } from './components/views/DataCenterView';
import { DataQualityView } from './components/views/DataQualityView';
import { AnalyticsView } from './components/views/AnalyticsView';
import { ForecastingView } from './components/views/ForecastingView';
import { LocalityView } from './components/views/LocalityView';
import { ShortageView } from './components/views/ShortageView';
import { OptimizerView } from './components/views/OptimizerView';
import { ExplainableView } from './components/views/ExplainableView';
import { SimulationView } from './components/views/SimulationView';
import { MonitoringView } from './components/views/MonitoringView';
import { AssistantView } from './components/views/AssistantView';
import { ReportsView } from './components/views/ReportsView';
import { SettingsView } from './components/views/SettingsView';

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [navHistory, setNavHistory] = useState<NavSection[]>(['overview']);
  const [activeDatasetId, setActiveDatasetId] = useState<number | null>(null);
  const [activeDatasetName, setActiveDatasetName] = useState<string>('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const activeSection = navHistory[navHistory.length - 1] ?? 'overview';

  const navigateTo = (next: NavSection) => {
    setNavHistory((prev) => {
      const current = prev[prev.length - 1] ?? 'overview';
      if (current === next) return prev;
      return [...prev, next];
    });
  };

  const handleGoBack = () => {
    setNavHistory((prev) => {
      if (prev.length > 1) return prev.slice(0, -1);
      if (prev[0] !== 'overview') return ['overview'];
      return prev;
    });
  };

  const syncActiveDataset = async () => {
    try {
      const res = await apiRequest<{ datasets: DatasetItem[] }>('/datasets');
      const active = res.datasets.find((d) => d.is_active) ?? res.datasets[0] ?? null;
      setActiveDatasetId(active?.id ?? null);
      setActiveDatasetName(active?.name ?? '');
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1' && !user) {
        apiRequest<{ token: string; user: UserProfile }>('/auth/demo', { method: 'POST' })
          .then((res) => {
            setAuthToken(res.token);
            setUser(res.user);
          })
          .catch(() => {});
      }
    }
  }, []);

  useEffect(() => {
    if (user) {
      syncActiveDataset();
    }
  }, [user, refreshKey]);

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
    setActiveDatasetId(null);
    setActiveDatasetName('');
    setNavHistory(['overview']);
  };

  if (!user) {
    return (
      <AuthScreen
        onAuthenticated={(u) => {
          setUser(u);
          setNavHistory(['overview']);
        }}
      />
    );
  }

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeSection)?.label ?? 'Overview';
  const canGoBack = navHistory.length > 1 || activeSection !== 'overview';
  const prevSection = navHistory.length > 1 ? navHistory[navHistory.length - 2] : null;
  const prevNavLabel = prevSection ? (NAV_ITEMS.find((n) => n.id === prevSection)?.label ?? 'Overview') : 'Overview';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <Sidebar
        active={activeSection}
        onSelect={navigateTo}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        userOrg={user.organization}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-Zone Top Bar */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 select-none caret-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <Menu className="w-5 h-5 pointer-events-none" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                handleGoBack();
              }}
              disabled={!canGoBack}
              aria-label={canGoBack ? `Go back to ${prevNavLabel}` : 'Back'}
              title={canGoBack ? `Back to ${prevNavLabel}` : 'At start of workspace'}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed transition-colors select-none caret-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <ArrowLeft className="w-3.5 h-3.5 pointer-events-none select-none" />
              <span className="pointer-events-none select-none">Back</span>
            </button>
            <div className="text-sm font-medium text-slate-500 truncate select-none">
              <span className="text-slate-900 font-semibold">{activeNavLabel}</span>
              {activeDatasetName && (
                <>
                  <span className="mx-2 text-slate-300">/</span>
                  <span className="text-slate-600 truncate">{activeDatasetName}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-500 whitespace-nowrap select-none">{user.full_name}</span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 select-none caret-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <LogOut className="w-3.5 h-3.5 pointer-events-none select-none" />
              <span className="pointer-events-none select-none">Sign Out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          {activeSection === 'overview' && (
            <OverviewView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'data-center' && (
            <DataCenterView
              activeDatasetId={activeDatasetId}
              onDatasetChanged={(id) => {
                setActiveDatasetId(id);
                setRefreshKey((k) => k + 1);
              }}
              onNavigate={navigateTo}
            />
          )}
          {activeSection === 'data-quality' && (
            <DataQualityView
              activeDatasetId={activeDatasetId}
              onDatasetCleaned={() => setRefreshKey((k) => k + 1)}
              onNavigate={navigateTo}
            />
          )}
          {activeSection === 'analytics' && (
            <AnalyticsView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'forecasting' && (
            <ForecastingView
              activeDatasetId={activeDatasetId}
              defaultHorizon={user.default_horizon}
              onExperimentComplete={() => setRefreshKey((k) => k + 1)}
              onNavigate={navigateTo}
            />
          )}
          {activeSection === 'locality' && (
            <LocalityView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'shortage' && (
            <ShortageView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'optimizer' && (
            <OptimizerView
              activeDatasetId={activeDatasetId}
              minEssentialPct={user.min_essential_pct}
              onNavigate={navigateTo}
            />
          )}
          {activeSection === 'explainable' && (
            <ExplainableView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'simulation' && (
            <SimulationView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'monitoring' && (
            <MonitoringView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'assistant' && (
            <AssistantView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'reports' && (
            <ReportsView activeDatasetId={activeDatasetId} onNavigate={navigateTo} />
          )}
          {activeSection === 'settings' && (
            <SettingsView user={user} onUserUpdated={setUser} />
          )}
        </main>
      </div>
    </div>
  );
}
