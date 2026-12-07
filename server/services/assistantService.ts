import { GoogleGenAI } from '@google/genai';
import type { DatabaseSync } from 'node:sqlite';
import type { DatasetRow, UserRow } from '../db/database.ts';
import type { DatasetCapabilities, DatasetSuitabilityReport, DataQualityReport } from './dataPipeline.ts';

export interface GroundedContext {
  dataset: {
    id: number;
    name: string;
    row_count: number;
    cleaned_row_count: number | null;
    is_cleaned: boolean;
    frequency: string;
    date_range: string;
    localities_count: number;
    target_column: string | null;
    supply_column: string | null;
    exogenous_columns: string[];
  };
  capabilities: DatasetCapabilities;
  quality: Partial<DataQualityReport>;
  experiment: {
    id: number;
    best_model_name: string;
    horizon: number;
    features_used: string[];
    models: Array<{
      model_name: string;
      status: string;
      val_mae: number | null;
      val_rmse: number | null;
      val_wape: number | null;
      test_mae: number | null;
      test_rmse: number | null;
      test_wape: number | null;
      test_r2: number | null;
    }>;
    forecast_mean: number | null;
    forecast_peak: number | null;
    forecast_total: number | null;
    explainability_summary: string | null;
  } | null;
  localities: Array<{
    locality: string;
    forecast_status: string;
    limitation_reason: string | null;
    historical_mean: number;
    forecast_mean: number | null;
    growth_pct: number | null;
    available_supply: number | null;
    supply_is_observed: boolean;
    estimated_shortage: number | null;
    deficit_pct: number | null;
    risk_level: string;
    priority_rank: number;
  }>;
  latest_optimization: {
    total_projected_demand: number;
    total_available_supply: number;
    shortage_before: number;
    shortage_after: number;
    improvement_pct: number;
    explanation: string;
  } | null;
  recommendations_top: Array<{
    locality: string;
    finding: string;
    recommended_action: string;
    urgency: string;
  }>;
}

export function gatherGroundedContext(db: DatabaseSync, user: UserRow, dataset: DatasetRow): GroundedContext {
  const suitability = JSON.parse(dataset.suitability_json || '{}') as DatasetSuitabilityReport;
  const capabilities = JSON.parse(dataset.capabilities_json || '{}') as DatasetCapabilities;
  const quality = JSON.parse(dataset.quality_report_json || '{}') as DataQualityReport;

  const exp = db
    .prepare(
      `SELECT * FROM forecast_experiments
       WHERE dataset_id = ? AND user_id = ? AND target_locality = '__ALL__'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(dataset.id, user.id) as
    | {
        id: number;
        best_model_name: string;
        horizon: number;
        features_used_json: string;
        explainability_json: string;
      }
    | undefined;

  let expPayload: GroundedContext['experiment'] = null;
  let localities: GroundedContext['localities'] = [];

  if (exp) {
    const models = db
      .prepare(
        `SELECT model_name, status, val_mae, val_rmse, val_wape, test_mae, test_rmse, test_wape, test_r2
         FROM model_evaluation_results WHERE experiment_id = ? ORDER BY val_rmse ASC`,
      )
      .all(exp.id) as GroundedContext['experiment'] extends null ? never : NonNullable<GroundedContext['experiment']>['models'];

    const outputs = db
      .prepare(
        `SELECT predicted_demand FROM forecast_outputs
         WHERE experiment_id = ? AND locality = '__ALL__' AND is_historical = 0`,
      )
      .all(exp.id) as Array<{ predicted_demand: number }>;

    const fVals = outputs.map((o) => o.predicted_demand);
    const fMean = fVals.length > 0 ? Number((fVals.reduce((a, b) => a + b, 0) / fVals.length).toFixed(2)) : null;
    const fPeak = fVals.length > 0 ? Number(Math.max(...fVals).toFixed(2)) : null;
    const fTotal = fVals.length > 0 ? Number(fVals.reduce((a, b) => a + b, 0).toFixed(2)) : null;
    const expExplain = JSON.parse(exp.explainability_json || '{}') as { summary_text?: string };

    expPayload = {
      id: exp.id,
      best_model_name: exp.best_model_name,
      horizon: exp.horizon,
      features_used: JSON.parse(exp.features_used_json || '[]'),
      models,
      forecast_mean: fMean,
      forecast_peak: fPeak,
      forecast_total: fTotal,
      explainability_summary: expExplain.summary_text ?? null,
    };

    const locRows = db
      .prepare(
        `SELECT locality, forecast_status, limitation_reason, historical_mean, forecast_mean, growth_pct,
                available_supply, supply_is_observed, estimated_shortage, deficit_pct, risk_level, priority_rank
         FROM locality_summaries WHERE experiment_id = ? ORDER BY priority_rank ASC`,
      )
      .all(exp.id) as Array<{
      locality: string;
      forecast_status: string;
      limitation_reason: string | null;
      historical_mean: number;
      forecast_mean: number | null;
      growth_pct: number | null;
      available_supply: number | null;
      supply_is_observed: number;
      estimated_shortage: number | null;
      deficit_pct: number | null;
      risk_level: string;
      priority_rank: number;
    }>;

    localities = locRows.map((r) => ({
      ...r,
      supply_is_observed: Boolean(r.supply_is_observed),
    }));
  }

  const opt = db
    .prepare(
      `SELECT total_projected_demand, total_available_supply, shortage_before, shortage_after, improvement_pct, explanation
       FROM allocation_scenarios WHERE dataset_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(dataset.id, user.id) as GroundedContext['latest_optimization'] | undefined;

  const recs = db
    .prepare(
      `SELECT locality, finding, recommended_action, urgency
       FROM recommendations WHERE dataset_id = ? AND user_id = ? ORDER BY id ASC LIMIT 6`,
    )
    .all(dataset.id, user.id) as GroundedContext['recommendations_top'];

  return {
    dataset: {
      id: dataset.id,
      name: dataset.name,
      row_count: dataset.row_count,
      cleaned_row_count: dataset.cleaned_row_count,
      is_cleaned: Boolean(dataset.is_cleaned),
      frequency: dataset.frequency,
      date_range: dataset.date_min && dataset.date_max ? `${dataset.date_min} to ${dataset.date_max}` : 'No timestamps',
      localities_count: dataset.localities_count,
      target_column: suitability.target_column ?? null,
      supply_column: suitability.supply_column ?? null,
      exogenous_columns: suitability.exogenous_columns ?? [],
    },
    capabilities,
    quality: {
      completeness_score_pct: quality.completeness_score_pct,
      total_missing_cells: quality.total_missing_cells,
      duplicate_rows: quality.duplicate_rows,
      total_outliers_iqr: quality.total_outliers_iqr,
    },
    experiment: expPayload,
    localities,
    latest_optimization: opt ?? null,
    recommendations_top: recs,
  };
}

export function answerDeterministically(question: string, ctx: GroundedContext): string {
  const q = question.toLowerCase();

  // Check supply reduction / what-if question
  const pctMatch = q.match(/(?:decreas|reduc|drop|cut|fall)[^\d]*(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch && (q.includes('supply') || q.includes('water'))) {
    const dropPct = Number(pctMatch[1]);
    const totalSupply = ctx.localities.reduce((s, l) => s + (l.available_supply ?? 0), 0);
    const totalDemand = ctx.localities.reduce((s, l) => s + (l.forecast_mean ?? l.historical_mean), 0);
    if (totalSupply <= 0) {
      return `Cannot compute a ${dropPct}% supply drop from observed data because "${ctx.dataset.name}" does not contain a supply column or configured locality supply values. Configure supply in Shortage Intelligence or run a rule-based test in Simulation Lab.`;
    }
    const newSupply = totalSupply * (1 - dropPct / 100);
    const curShortage = Math.max(0, totalDemand - totalSupply);
    const newShortage = Math.max(0, totalDemand - newSupply);
    return `Based on the latest locality projections in "${ctx.dataset.name}" (total forecasted demand ${totalDemand.toFixed(2)} vs current supply ${totalSupply.toFixed(2)}), a ${dropPct}% supply reduction lowers available supply to ${newSupply.toFixed(2)}, increasing estimated system shortage from ${curShortage.toFixed(2)} to ${newShortage.toFixed(2)} units/period (a rule-based calculation).`;
  }

  if (q.includes('highest') && (q.includes('demand') || q.includes('consumption'))) {
    if (ctx.localities.length === 0) {
      return ctx.capabilities.locality_forecasting?.enabled
        ? `Run the Demand Forecasting pipeline first to compute locality-level future demand rankings for "${ctx.dataset.name}".`
        : `Locality-level demand ranking is unavailable: ${ctx.capabilities.locality_forecasting?.reason ?? 'no locality column mapped'}.`;
    }
    const forecasted = ctx.localities.filter((l) => l.forecast_mean !== null).sort((a, b) => (b.forecast_mean ?? 0) - (a.forecast_mean ?? 0));
    if (forecasted.length > 0) {
      const top = forecasted[0];
      return `The locality with the highest projected demand is **${top.locality}** with a forecasted mean of **${top.forecast_mean?.toFixed(2)}** units/period (${top.growth_pct !== null ? `${top.growth_pct >= 0 ? '+' : ''}${top.growth_pct}% vs historical mean ${top.historical_mean.toFixed(2)}` : ''}). Runner-up: ${forecasted[1]?.locality ?? 'N/A'} (${forecasted[1]?.forecast_mean?.toFixed(2) ?? 'N/A'}).`;
    }
    const byHist = [...ctx.localities].sort((a, b) => b.historical_mean - a.historical_mean)[0];
    return `Forecasting has not completed for individual localities; by historical mean, ${byHist.locality} is highest at ${byHist.historical_mean.toFixed(2)}.`;
  }

  if (q.includes('shortage') || q.includes('deficit') || q.includes('ward') && q.includes('risk') || q.includes('additional supply')) {
    const withShortage = ctx.localities.filter((l) => l.estimated_shortage !== null && l.estimated_shortage > 0);
    if (!ctx.capabilities.actual_shortage_assessment?.enabled && withShortage.length === 0) {
      return `Confirmed shortage cannot be calculated because "${ctx.dataset.name}" does not include a water supply column (${ctx.capabilities.actual_shortage_assessment?.reason ?? ''}). Configure hypothetical supply in Shortage Intelligence or Distribution Optimizer to run simulated assessments.`;
    }
    if (withShortage.length === 0) {
      return ctx.localities.length > 0
        ? `No localities in "${ctx.dataset.name}" show a projected supply deficit under current supply levels.`
        : 'Run Demand Forecasting first to evaluate locality-level supply deficits.';
    }
    const totalReq = withShortage.reduce((s, l) => s + (l.estimated_shortage ?? 0), 0);
    const sorted = [...withShortage].sort((a, b) => (b.estimated_shortage ?? 0) - (a.estimated_shortage ?? 0));
    const list = sorted.slice(0, 4).map((l) => `${l.locality} (${l.risk_level}: deficit ${l.estimated_shortage?.toFixed(2)}, ${l.deficit_pct?.toFixed(1)}%)`).join('; ');
    return `**${withShortage.length} locality/ies** face projected supply deficits totaling **${totalReq.toFixed(2)}** additional units/period required: ${list}.`;
  }

  if (q.includes('best') && q.includes('model') || q.includes('accuracy') || q.includes('rmse') || q.includes('mae')) {
    if (!ctx.experiment) {
      return `No forecasting experiment has been executed yet for "${ctx.dataset.name}". Open Demand Forecasting and click "Run Forecasting Pipeline".`;
    }
    const bestRow = ctx.experiment.models.find((m) => m.model_name === ctx.experiment?.best_model_name);
    return `The selected best model is **${ctx.experiment.best_model_name}** (selected by lowest chronological validation RMSE). Validation RMSE: ${bestRow?.val_rmse ?? 'N/A'}, Test RMSE: ${bestRow?.test_rmse ?? 'N/A'}, Test MAE: ${bestRow?.test_mae ?? 'N/A'}, Test WAPE: ${bestRow?.test_wape !== null && bestRow?.test_wape !== undefined ? `${bestRow.test_wape}%` : 'N/A'}, Test R²: ${bestRow?.test_r2 ?? 'N/A'}.`;
  }

  if (q.includes('why') && q.includes('increas') || q.includes('driver') || q.includes('shap') || q.includes('explain')) {
    if (!ctx.experiment) {
      return 'No forecast model has been trained yet. Run Demand Forecasting to generate SHAP and statistical component explanations.';
    }
    const growing = ctx.localities.filter((l) => (l.growth_pct ?? 0) > 0).sort((a, b) => (b.growth_pct ?? 0) - (a.growth_pct ?? 0));
    const growthNote = growing.length > 0
      ? `Top growing localities: ${growing.slice(0, 3).map((g) => `${g.locality} (+${g.growth_pct}%)`).join(', ')}.`
      : 'No localities show positive growth over historical mean.';
    return `${ctx.experiment.explainability_summary ?? ''} ${growthNote} Note: model feature importance reflects statistical predictive association, not guaranteed causation.`;
  }

  if (q.includes('priorit') || q.includes('allocat') || q.includes('optimi')) {
    if (ctx.localities.length === 0) {
      return 'Run Demand Forecasting first to rank priority localities.';
    }
    const top = ctx.localities[0];
    const optNote = ctx.latest_optimization
      ? ` Latest LP optimization reduced shortage from ${ctx.latest_optimization.shortage_before} to ${ctx.latest_optimization.shortage_after} (${ctx.latest_optimization.improvement_pct}% weighted improvement).`
      : '';
    return `Top priority locality (ranked by composite shortage risk, deficit %, and projected demand) is **${top.locality}** (Risk: ${top.risk_level}, Forecast: ${top.forecast_mean?.toFixed(2) ?? top.historical_mean.toFixed(2)}, Deficit: ${top.deficit_pct !== null ? `${top.deficit_pct}%` : 'Supply unconfigured'}).${optNote}`;
  }

  if (q.includes('limitation') || q.includes('quality') || q.includes('missing') || q.includes('assumption')) {
    const disabledCaps = Object.entries(ctx.capabilities)
      .filter(([, v]) => !v.enabled)
      .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v.reason}`);
    return `Dataset "${ctx.dataset.name}" (${ctx.dataset.row_count} rows, frequency: ${ctx.dataset.frequency}, completeness: ${ctx.quality.completeness_score_pct ?? 'N/A'}%). ${disabledCaps.length > 0 ? `Limitations: ${disabledCaps.join(' | ')}` : 'All core analytical capabilities are enabled.'} Allocation optimization uses simplified demand-priority LP assumptions without physical pipe capacities unless supplied.`;
  }

  // General summary response strictly grounded in dataset & experiment
  return `Active dataset "${ctx.dataset.name}" has ${ctx.dataset.row_count} rows (${ctx.dataset.date_range}, frequency: ${ctx.dataset.frequency}, target: ${ctx.dataset.target_column ?? 'none'}). ${
    ctx.experiment
      ? `Latest forecast uses **${ctx.experiment.best_model_name}** over a ${ctx.experiment.horizon}-period horizon with projected mean demand ${ctx.experiment.forecast_mean} and peak ${ctx.experiment.forecast_peak}.`
      : 'No forecast experiment has been run yet.'
  } Ask about highest-demand localities, projected shortages, best model metrics, feature drivers, supply-drop impacts, or forecast limitations.`;
}

export async function queryGroundedAssistant(
  db: DatabaseSync,
  user: UserRow,
  dataset: DatasetRow,
  question: string,
): Promise<{ answer: string; mode: 'gemini' | 'deterministic' }> {
  const ctx = gatherGroundedContext(db, user, dataset);
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.length > 10) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `User Question: ${question}\n\nGrounded Analytical Database Context (JSON):\n${JSON.stringify(ctx, null, 2)}`,
        config: {
          systemInstruction:
            'You are the AQUORA Water Management Decision Support Assistant. Answer strictly using the provided Grounded Analytical Database Context JSON. Never invent numbers, localities, supply values, or coordinates. If information is missing or a capability is disabled in the JSON, explicitly state what is missing and why. Distinguish statistical feature importance from causality, and distinguish simulated vs observed supply.',
        },
      });
      if (response.text && response.text.trim().length > 0) {
        return { answer: response.text.trim(), mode: 'gemini' };
      }
    } catch {
      // Fall back cleanly to deterministic grounded engine if upstream key/quota fails
    }
  }

  return {
    answer: answerDeterministically(question, ctx),
    mode: 'deterministic',
  };
}
