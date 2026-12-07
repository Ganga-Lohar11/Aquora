import React from 'react';
import {
  LayoutDashboard,
  Database,
  ShieldCheck,
  BarChart3,
  TrendingUp,
  MapPin,
  AlertTriangle,
  SlidersHorizontal,
  BrainCircuit,
  FlaskConical,
  Activity,
  MessageSquare,
  FileText,
  Settings,
  Droplets,
  X,
} from 'lucide-react';
import type { NavSection } from '../types/aquora';

export const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'data-center', label: 'Data Center', icon: Database },
  { id: 'data-quality', label: 'Data Quality', icon: ShieldCheck },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'forecasting', label: 'Demand Forecasting', icon: TrendingUp },
  { id: 'locality', label: 'Locality Intelligence', icon: MapPin },
  { id: 'shortage', label: 'Shortage Intelligence', icon: AlertTriangle },
  { id: 'optimizer', label: 'Distribution Optimizer', icon: SlidersHorizontal },
  { id: 'explainable', label: 'Explainable AI', icon: BrainCircuit },
  { id: 'simulation', label: 'Simulation Lab', icon: FlaskConical },
  { id: 'monitoring', label: 'Monitoring', icon: Activity },
  { id: 'assistant', label: 'AI Assistant', icon: MessageSquare },
  { id: 'reports', label: 'Reports and Exports', icon: FileText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

interface SidebarProps {
  active: NavSection;
  onSelect: (id: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  userOrg: string;
}

export const Sidebar: React.FC<SidebarProps> = ({ active, onSelect, mobileOpen, onCloseMobile, userOrg }) => {
  const navContent = (
    <div className="flex flex-col h-full bg-[#0B192C] text-slate-200 w-64 shrink-0 border-r border-slate-800">
      <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800/80">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-400">
            <Droplets className="w-4 h-4" />
          </div>
          <span className="font-display font-bold text-lg tracking-tight text-white">AQUORA</span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav aria-label="Primary Sidebar" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2 text-sm rounded-lg transition-colors text-left whitespace-nowrap select-none caret-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                isActive
                  ? 'bg-sky-600/20 text-white font-semibold border border-sky-400/30'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white font-normal border border-transparent'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 pointer-events-none ${isActive ? 'text-sky-400' : 'text-slate-400'}`} />
              <span className="truncate pointer-events-none select-none">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="px-4 py-3 border-t border-slate-800/80 text-xs text-slate-400 truncate">
        {userOrg}
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:flex shrink-0">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60" onClick={onCloseMobile} />
          <div className="relative z-10 flex h-full">{navContent}</div>
        </div>
      )}
    </>
  );
};
