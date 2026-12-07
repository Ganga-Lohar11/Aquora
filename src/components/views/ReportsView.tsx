import React, { useEffect, useState } from 'react';
import { jsPDF } from 'jspdf';
import { Download, FileSpreadsheet } from 'lucide-react';
import { apiRequest, downloadAuthorizedFile } from '../../api/client';
import type { NavSection } from '../../types/aquora';
import { EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface ReportPayload {
  generated_at: string;
  organization: string;
  operator: string;
  dataset: {
    name: string;
    rows: number;
    frequency: string;
    date_range: string;
    is_cleaned: boolean;
  };
  quality: {
    completeness_score_pct: number;
    total_missing_cells: number;
    duplicate_rows: number;
    total_outliers_iqr: number;
  };
  suitability: { notes: string[] };
  historical_kpis: {
    mean_consumption: number;
    median_consumption: number;
    peak_consumption: number;
    trend_growth_pct: number | null;
  };
  experiment: { best_model_name: string; horizon: number; validation_notes: string } | null;
  models: Array<{ model_name: string; status: string; val_rmse: number | null; test_rmse: number | null; test_wape: number | null; is_selected: number }>;
  forecasts: Array<{ period_label: string; predicted_demand: number; lower_pi: number; upper_pi: number }>;
  localities: Array<{ priority_rank: number; locality: string; historical_mean: number; forecast_mean: number | null; available_supply: number | null; estimated_shortage: number | null; risk_level: string }>;
  optimization: { total_available_supply: number; total_projected_demand: number; shortage_before: number; shortage_after: number; improvement_pct: number; assumptions_note: string } | null;
  recommendations: Array<{ locality: string; urgency: string; finding: string; recommended_action: string }>;
}

export const ReportsView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!activeDatasetId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    apiRequest<ReportPayload>('/reports/summary')
      .then((res) => setReport(res))
      .finally(() => setLoading(false));
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Activate a dataset in Data Center to generate downloadable CSV and PDF analytical reports."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }
  if (loading || !report) return <div className="p-6 text-sm text-slate-500">Compiling report summary...</div>;

  const handleDownloadPdf = () => {
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    let y = 48;
    const addLine = (text: string, size = 10, bold = false) => {
      if (y > 760) {
        doc.addPage();
        y = 48;
      }
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      const wrapped = doc.splitTextToSize(text, 500);
      doc.text(wrapped, 48, y);
      y += wrapped.length * (size + 4) + 4;
    };

    addLine('AQUORA — Water Demand & Distribution Intelligence Report', 16, true);
    addLine(`Organization: ${report.organization} | Operator: ${report.operator} | Generated: ${report.generated_at.slice(0, 10)}`, 9);
    y += 8;

    addLine('1. Dataset & Quality Summary', 12, true);
    addLine(`Dataset: ${report.dataset.name} (${report.dataset.rows} rows, frequency: ${report.dataset.frequency}, span: ${report.dataset.date_range})`);
    addLine(`Completeness: ${report.quality.completeness_score_pct}% | Missing cells: ${report.quality.total_missing_cells} | Duplicates: ${report.quality.duplicate_rows} | IQR outliers: ${report.quality.total_outliers_iqr}`);
    addLine(`Historical Mean: ${report.historical_kpis.mean_consumption} | Peak: ${report.historical_kpis.peak_consumption}`);
    y += 6;

    if (report.experiment) {
      addLine('2. Forecasting Model Benchmark', 12, true);
      addLine(`Best Model: ${report.experiment.best_model_name} (Horizon: ${report.experiment.horizon} periods)`);
      addLine(report.experiment.validation_notes, 9);
      for (const m of report.models.filter((x) => x.status === 'completed')) {
        addLine(`• ${m.model_name}${m.is_selected ? ' [SELECTED]' : ''}: Val RMSE=${m.val_rmse ?? 'N/A'}, Test RMSE=${m.test_rmse ?? 'N/A'}, Test WAPE=${m.test_wape ?? 'N/A'}%`);
      }
      y += 6;
    }

    if (report.localities.length > 0) {
      addLine('3. Locality Shortage & Priority Ranking', 12, true);
      for (const l of report.localities.slice(0, 12)) {
        addLine(`#${l.priority_rank} ${l.locality}: Hist=${l.historical_mean}, Forecast=${l.forecast_mean ?? 'N/A'}, Supply=${l.available_supply ?? 'N/A'}, Shortage=${l.estimated_shortage ?? 'N/A'}, Risk=${l.risk_level}`);
      }
      y += 6;
    }

    if (report.optimization) {
      addLine('4. Distribution Optimization Summary', 12, true);
      addLine(`Total Demand: ${report.optimization.total_projected_demand} | Available Supply: ${report.optimization.total_available_supply} | Shortage: ${report.optimization.shortage_before} -> ${report.optimization.shortage_after} (${report.optimization.improvement_pct}% weighted improvement)`);
      addLine(`Assumptions: ${report.optimization.assumptions_note}`, 9);
      y += 6;
    }

    if (report.recommendations.length > 0) {
      addLine('5. Actionable Recommendations', 12, true);
      for (const r of report.recommendations.slice(0, 8)) {
        addLine(`[${r.urgency}] ${r.locality}: ${r.finding} -> ${r.recommended_action}`);
      }
      y += 6;
    }

    addLine('6. Limitations & Notes', 12, true);
    for (const note of report.suitability.notes ?? []) {
      addLine(`• ${note}`, 9);
    }

    doc.save(`aquora_report_${activeDatasetId}.pdf`);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-semibold text-slate-900">Analytical Reports & Exports</h1>
          <p className="text-xs text-slate-500 mt-1">
            All metrics, forecasts, shortages, optimization deltas, and recommendations below are compiled directly from computed database records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => downloadAuthorizedFile('/reports/export/csv', `aquora_report_${activeDatasetId}.csv`)}
            className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-4 h-4" /> Export CSV
          </button>
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" /> Download PDF Report
          </button>
        </div>
      </div>

      {/* Structured Report Preview */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6 text-xs">
        <div>
          <h2 className="font-display text-sm font-semibold text-slate-900">1. Dataset & Quality Profile</h2>
          <p className="text-slate-600 mt-1">
            {report.dataset.name} · {report.dataset.rows} rows · {report.dataset.frequency} · {report.dataset.date_range} ·
            Completeness {report.quality.completeness_score_pct}% · Historical Mean {report.historical_kpis.mean_consumption}
          </p>
        </div>

        {report.experiment && (
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">2. Forecast Model Evaluation</h2>
            <p className="text-slate-600 mt-1 mb-2">{report.experiment.validation_notes}</p>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 pr-3">Model</th>
                    <th className="py-1.5 px-3 text-right">Val RMSE</th>
                    <th className="py-1.5 px-3 text-right">Test RMSE</th>
                    <th className="py-1.5 pl-3 text-right">Test WAPE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.models.map((m) => (
                    <tr key={m.model_name}>
                      <td className="py-1.5 pr-3 font-medium">{m.model_name} {m.is_selected ? '(Selected)' : ''}</td>
                      <td className="py-1.5 px-3 text-right font-mono tabular-nums">{m.val_rmse ?? '—'}</td>
                      <td className="py-1.5 px-3 text-right font-mono tabular-nums">{m.test_rmse ?? '—'}</td>
                      <td className="py-1.5 pl-3 text-right font-mono tabular-nums">{m.test_wape !== null ? `${m.test_wape}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {report.localities.length > 0 && (
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 mb-2">3. Locality & Shortage Summary</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 pr-3">Rank</th>
                    <th className="py-1.5 px-3">Locality</th>
                    <th className="py-1.5 px-3 text-right">Forecast Mean</th>
                    <th className="py-1.5 px-3 text-right">Supply</th>
                    <th className="py-1.5 px-3 text-right">Shortage</th>
                    <th className="py-1.5 pl-3">Risk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.localities.map((l) => (
                    <tr key={l.locality}>
                      <td className="py-1.5 pr-3 font-mono">#{l.priority_rank}</td>
                      <td className="py-1.5 px-3 font-medium">{l.locality}</td>
                      <td className="py-1.5 px-3 text-right font-mono tabular-nums">{l.forecast_mean ?? 'N/A'}</td>
                      <td className="py-1.5 px-3 text-right font-mono tabular-nums">{l.available_supply ?? 'N/A'}</td>
                      <td className="py-1.5 px-3 text-right font-mono tabular-nums">{l.estimated_shortage ?? 'N/A'}</td>
                      <td className="py-1.5 pl-3">{l.risk_level}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div>
          <h2 className="font-display text-sm font-semibold text-slate-900">4. Limitations & Assumptions</h2>
          <ul className="list-disc pl-5 mt-1 space-y-1 text-slate-600">
            {(report.suitability.notes ?? []).map((n, i) => (
              <li key={i}>{n}</li>
            ))}
            {report.optimization && <li>{report.optimization.assumptions_note}</li>}
          </ul>
        </div>
      </div>
    </div>
  );
};
