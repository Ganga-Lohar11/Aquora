import React from 'react';
import { AlertCircle } from 'lucide-react';
import type { NavSection } from '../../types/aquora';

export const RiskText: React.FC<{ risk: string }> = ({ risk }) => {
  const colorMap: Record<string, string> = {
    Critical: 'text-rose-700 font-semibold',
    High: 'text-orange-700 font-semibold',
    Moderate: 'text-amber-700 font-semibold',
    Normal: 'text-emerald-700 font-semibold',
    Unknown: 'text-slate-500 font-medium',
  };
  return <span className={colorMap[risk] ?? 'text-slate-700 font-medium'}>{risk}</span>;
};

export const EmptyWorkspaceState: React.FC<{
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, description, actionLabel, onAction }) => (
  <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-xl mx-auto mt-8">
    <h3 className="font-display text-lg font-semibold text-slate-900">{title}</h3>
    <p className="text-sm text-slate-600 mt-2 leading-relaxed">{description}</p>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-5 px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 transition-colors"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

export const CapabilityDisabledNotice: React.FC<{
  title: string;
  reason: string;
  onNavigate?: (sec: NavSection) => void;
  navLabel?: string;
  navTarget?: NavSection;
}> = ({ title, reason, onNavigate, navLabel, navTarget }) => (
  <div className="bg-slate-100 border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
    <div className="flex items-start gap-3">
      <AlertCircle className="w-5 h-5 text-slate-500 shrink-0 mt-0.5" />
      <div>
        <h3 className="font-display text-sm font-semibold text-slate-900">{title}</h3>
        <p className="text-sm text-slate-600 mt-1">{reason}</p>
      </div>
    </div>
    {onNavigate && navLabel && navTarget && (
      <button
        type="button"
        onClick={() => onNavigate(navTarget)}
        className="px-4 py-2 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
      >
        {navLabel}
      </button>
    )}
  </div>
);
