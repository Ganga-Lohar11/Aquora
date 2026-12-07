import React, { useEffect, useState } from 'react';
import { Download, Sparkles } from 'lucide-react';
import { apiRequest, downloadAuthorizedFile } from '../../api/client';
import type { DataQualityReport, DatasetItem, NavSection } from '../../types/aquora';
import { EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface CleaningOpRow {
  id: number;
  operation_type: string;
  rows_before: number;
  rows_after: number;
  cells_modified: number;
  summary: string;
  created_at: string;
}

export const DataQualityView: React.FC<{
  activeDatasetId: number | null;
  onDatasetCleaned: () => void;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onDatasetCleaned, onNavigate }) => {
  const [dataset, setDataset] = useState<DatasetItem | null>(null);
  const [ops, setOps] = useState<CleaningOpRow[]>([]);
  const [imputation, setImputation] = useState<'chronological_ffill' | 'median' | 'mean' | 'drop' | 'none'>('chronological_ffill');
  const [outlierMethod, setOutlierMethod] = useState<'iqr_cap' | 'zscore_cap' | 'remove' | 'none'>('iqr_cap');
  const [removeDuplicates, setRemoveDuplicates] = useState(true);
  const [resolveCollisions, setResolveCollisions] = useState(true);
  const [clampNegatives, setClampNegatives] = useState(true);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    if (!activeDatasetId) {
      setDataset(null);
      return;
    }
    const res = await apiRequest<{
      dataset: DatasetItem;
      cleaning_operations: CleaningOpRow[];
    }>(`/datasets/${activeDatasetId}`);
    setDataset(res.dataset);
    setOps(res.cleaning_operations);
  };

  useEffect(() => {
    loadData().catch((e) => setError(e instanceof Error ? e.message : 'Failed to load quality profile'));
  }, [activeDatasetId]);

  if (!activeDatasetId || !dataset) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected for Quality Audit"
        description="Upload or activate a dataset in Data Center to inspect missingness, duplicates, outliers, and run cleaning operations."
        actionLabel="Go to Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }

  const q: DataQualityReport = dataset.quality_report;

  const handleClean = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        cleaned_row_count: number;
        cleaning_operations: CleaningOpRow[];
      }>(`/datasets/${dataset.id}/clean`, {
        method: 'POST',
        body: {
          remove_duplicates: removeDuplicates,
          resolve_collisions: resolveCollisions,
          imputation_method: imputation,
          outlier_method: outlierMethod,
          clamp_negatives: clampNegatives,
        },
      });
      setOps(res.cleaning_operations);
      setMessage(`Cleaned working dataset saved (${res.cleaned_row_count} rows). Original uploaded CSV remains preserved.`);
      await loadData();
      onDatasetCleaned();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cleaning failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
      {message && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800">{message}</div>}

      {/* Quality Summary KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Completeness Score</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{q.completeness_score_pct}%</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Missing Cells</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{q.total_missing_cells}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Exact Duplicates</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{q.duplicate_rows}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Entity-Period Collisions</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{q.entity_timestamp_collisions}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Statistical IQR Outliers</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{q.total_outliers_iqr}</p>
        </div>
      </div>

      {/* Cleaning Pipeline + Recommendations */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={handleClean} className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">Data Cleaning & Preprocessing Pipeline</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Reads preserved raw CSV, writes separate cleaned copy, and logs every operation.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => downloadAuthorizedFile(`/datasets/${dataset.id}/download/quality-report`, `quality_report_${dataset.id}.json`)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Quality JSON
              </button>
              <button
                type="button"
                onClick={() => downloadAuthorizedFile(`/datasets/${dataset.id}/download/cleaned`, `cleaned_${dataset.original_filename}`)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Cleaned CSV
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="impute-select" className="block text-xs font-medium text-slate-700 mb-1">
                Missing Value Strategy
              </label>
              <select
                id="impute-select"
                value={imputation}
                onChange={(e) => setImputation(e.target.value as typeof imputation)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="chronological_ffill">Chronological Forward-Fill (per locality)</option>
                <option value="median">Column Median Imputation</option>
                <option value="mean">Column Mean Imputation</option>
                <option value="drop">Drop Rows with Missing Numerics</option>
                <option value="none">Keep As-Is</option>
              </select>
            </div>

            <div>
              <label htmlFor="outlier-select" className="block text-xs font-medium text-slate-700 mb-1">
                Outlier Treatment
              </label>
              <select
                id="outlier-select"
                value={outlierMethod}
                onChange={(e) => setOutlierMethod(e.target.value as typeof outlierMethod)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="iqr_cap">IQR Fence Winsorization (1.5x IQR)</option>
                <option value="zscore_cap">Z-Score Cap (3.0 SD)</option>
                <option value="remove">Remove Outlier Rows</option>
                <option value="none">Retain Outliers</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap gap-5 pt-1 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={removeDuplicates} onChange={(e) => setRemoveDuplicates(e.target.checked)} />
              <span>Remove exact duplicates</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={resolveCollisions} onChange={(e) => setResolveCollisions(e.target.checked)} />
              <span>Consolidate locality-period collisions</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={clampNegatives} onChange={(e) => setClampNegatives(e.target.checked)} />
              <span>Clamp negative physical values to 0</span>
            </label>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={running}
              className="px-5 py-2.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-2 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              <span>{running ? 'Running Cleaning Pipeline...' : 'Apply Cleaning & Save Separate Dataset'}</span>
            </button>
          </div>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-3">Diagnostic Findings</h2>
          <ul className="space-y-2.5 text-xs text-slate-600">
            {q.recommendations.map((rec, i) => (
              <li key={i} className="pb-2.5 border-b border-slate-100 last:border-b-0">
                {rec}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Per-Column Profiling Audit */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-slate-900 mb-4">Column-Level Quality & Outlier Audit</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Column</th>
                <th className="py-2 px-3">Role</th>
                <th className="py-2 px-3 text-right">Missing</th>
                <th className="py-2 px-3 text-right">Negatives</th>
                <th className="py-2 px-3 text-right">IQR Outliers</th>
                <th className="py-2 px-3 text-right">Z&gt;3 Outliers</th>
                <th className="py-2 px-3 text-right">Min</th>
                <th className="py-2 px-3 text-right">Median</th>
                <th className="py-2 pl-3 text-right">Max</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {q.columns.map((c) => (
                <tr key={c.column} className="hover:bg-slate-50">
                  <td className="py-2 pr-3 font-medium text-slate-900">{c.column}</td>
                  <td className="py-2 px-3 text-slate-600">{c.role}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">
                    {c.missing_count} ({c.missing_pct}%)
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{c.negative_count}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{c.iqr_outlier_count}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{c.zscore_outlier_count}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{c.min ?? '—'}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{c.median ?? '—'}</td>
                  <td className="py-2 pl-3 text-right font-mono tabular-nums">{c.max ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Cleaning Operations Log */}
      {ops.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-3">Recorded Preprocessing Operations</h2>
          <div className="divide-y divide-slate-100 text-xs">
            {ops.map((op) => (
              <div key={op.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{op.operation_type}</span>
                  <span className="text-slate-500 ml-2">{op.summary}</span>
                </div>
                <span className="font-mono text-slate-500 tabular-nums shrink-0">
                  {op.rows_before} → {op.rows_after} rows · {op.cells_modified} cells modified
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
