export type NavSection =
  | 'overview'
  | 'data-center'
  | 'data-quality'
  | 'analytics'
  | 'forecasting'
  | 'locality'
  | 'shortage'
  | 'optimizer'
  | 'explainable'
  | 'simulation'
  | 'monitoring'
  | 'assistant'
  | 'reports'
  | 'settings';

export interface UserProfile {
  id: number;
  email: string;
  full_name: string;
  organization: string;
  role: string;
  moderate_threshold_pct: number;
  high_threshold_pct: number;
  critical_threshold_pct: number;
  default_horizon: number;
  min_essential_pct: number;
  drift_alert_pct: number;
  created_at: string;
}

export interface CapabilityFlag {
  enabled: boolean;
  reason: string;
}

export interface DatasetCapabilities {
  time_series_forecasting: CapabilityFlag;
  locality_forecasting: CapabilityFlag;
  actual_shortage_assessment: CapabilityFlag;
  weather_multivariate: CapabilityFlag;
  geospatial_map: CapabilityFlag;
  per_connection_efficiency: CapabilityFlag;
  distribution_optimization: CapabilityFlag;
}

export interface DatasetSuitability {
  overall_status: 'ready' | 'limited' | 'analytics_only';
  frequency: string;
  period_unit_label: string;
  observation_periods: number;
  localities_count: number;
  date_min: string | null;
  date_max: string | null;
  target_column: string | null;
  supply_column: string | null;
  locality_column: string | null;
  timestamp_column: string | null;
  exogenous_columns: string[];
  notes: string[];
}

export interface QualityColumn {
  column: string;
  role: string;
  missing_count: number;
  missing_pct: number;
  negative_count: number;
  iqr_outlier_count: number;
  zscore_outlier_count: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  median: number | null;
}

export interface DataQualityReport {
  total_rows: number;
  total_columns: number;
  duplicate_rows: number;
  entity_timestamp_collisions: number;
  total_missing_cells: number;
  missing_pct_overall: number;
  total_outliers_iqr: number;
  total_negative_invalid: number;
  completeness_score_pct: number;
  columns: QualityColumn[];
  recommendations: string[];
}

export interface DatasetItem {
  id: number;
  name: string;
  original_filename: string;
  row_count: number;
  cleaned_row_count: number | null;
  column_count: number;
  frequency: string;
  is_cleaned: boolean;
  is_active: boolean;
  date_min: string | null;
  date_max: string | null;
  localities_count: number;
  capabilities: DatasetCapabilities;
  suitability: DatasetSuitability;
  quality_report: DataQualityReport;
  created_at: string;
}

export interface ColumnMappingItem {
  column_name: string;
  inferred_role: string;
  selected_role: string;
  data_type: string;
  null_count: number;
  unique_count: number;
  sample_values: string[];
}

export interface SampleDatasetInfo {
  key: string;
  label: string;
  description: string;
  available: boolean;
}

export interface ModelEvalRow {
  model_name: string;
  is_multivariate: boolean;
  is_selected: boolean;
  status: 'completed' | 'skipped';
  notes: string;
  val_mae: number | null;
  val_rmse: number | null;
  val_wape: number | null;
  val_mape: number | null;
  val_r2: number | null;
  test_mae: number | null;
  test_rmse: number | null;
  test_wape: number | null;
  test_mape: number | null;
  test_r2: number | null;
  actual_vs_predicted: Array<{ period: string; split: string; actual: number; predicted: number }>;
}

export interface ForecastOutputRow {
  locality: string;
  step_index: number;
  period_label: string;
  predicted_demand: number;
  lower_pi: number;
  upper_pi: number;
  uncertainty_width: number;
  is_historical: number;
  actual_value: number | null;
}

export interface LocalitySummaryItem {
  locality: string;
  observation_count: number;
  forecast_status: 'forecasted' | 'insufficient_data';
  limitation_reason: string | null;
  best_model: string | null;
  historical_mean: number;
  historical_latest: number;
  forecast_mean: number | null;
  forecast_peak: number | null;
  growth_pct: number | null;
  z_score_anomaly: number;
  is_unusually_high: boolean;
  available_supply: number | null;
  supply_is_observed: boolean;
  estimated_shortage: number | null;
  deficit_pct: number | null;
  risk_level: string;
  priority_rank: number;
  latitude: number | null;
  longitude: number | null;
  explainability: ExplainabilityData;
}

export interface ExplainabilityData {
  method?: string;
  model_name?: string;
  base_value?: number;
  predicted_first_step?: number;
  global_importance?: Array<{
    feature: string;
    importance_abs: number;
    local_contribution: number;
    feature_value: number | null;
  }>;
  local_contributions?: Array<{
    feature: string;
    importance_abs: number;
    local_contribution: number;
    feature_value: number | null;
  }>;
  summary_text?: string;
  causality_disclaimer?: string;
}

export interface RecommendationItem {
  id?: number;
  locality: string;
  category: string;
  finding: string;
  supporting_data: string;
  why_it_matters: string;
  recommended_action: string;
  urgency: string;
  reliability: string;
}
