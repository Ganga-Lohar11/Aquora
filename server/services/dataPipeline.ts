import Papa from 'papaparse';

export type ColumnRole =
  | 'timestamp'
  | 'consumption'
  | 'demand'
  | 'supply'
  | 'locality'
  | 'rainfall'
  | 'temperature'
  | 'humidity'
  | 'population'
  | 'connections'
  | 'reservoir_level'
  | 'latitude'
  | 'longitude'
  | 'scarcity_label'
  | 'numeric_other'
  | 'categorical_other'
  | 'ignore';

export interface ColumnMappingInfo {
  column_name: string;
  inferred_role: ColumnRole;
  selected_role: ColumnRole;
  data_type: 'date' | 'number' | 'string';
  null_count: number;
  unique_count: number;
  sample_values: string[];
}

export interface QualityIssueColumn {
  column: string;
  role: ColumnRole;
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
  columns: QualityIssueColumn[];
  recommendations: string[];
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

export interface DatasetSuitabilityReport {
  overall_status: 'ready' | 'limited' | 'analytics_only';
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'snapshot' | 'irregular';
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

export type CsvRow = Record<string, string>;

export function parseCsvContent(csvText: string): { headers: string[]; rows: CsvRow[] } {
  const parsed = Papa.parse<CsvRow>(csvText.trim(), {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim(),
  });
  const headers = (parsed.meta.fields ?? []).filter((h) => h.length > 0);
  const rows = parsed.data.map((row) => {
    const clean: CsvRow = {};
    for (const h of headers) {
      clean[h] = row[h] !== undefined && row[h] !== null ? String(row[h]).trim() : '';
    }
    return clean;
  });
  return { headers, rows };
}

export function serializeCsvContent(headers: string[], rows: CsvRow[]): string {
  return Papa.unparse({
    fields: headers,
    data: rows.map((r) => headers.map((h) => r[h] ?? '')),
  });
}

export function parseDateValue(raw: string): Date | null {
  const val = raw.trim();
  if (!val) return null;
  // Handle pure 4-digit year e.g. "2020"
  if (/^(19|20)\d{2}$/.test(val)) {
    return new Date(Date.UTC(Number(val), 0, 1));
  }
  // Handle YYYY-MM
  if (/^(19|20)\d{2}[-/](0?[1-9]|1[0-2])$/.test(val)) {
    const [y, m] = val.split(/[-/]/).map(Number);
    return new Date(Date.UTC(y, m - 1, 1));
  }
  // Standard ISO or parseable date (must contain separator to avoid treating plain numbers as timestamps)
  if (!/[-/:T]/.test(val) && !/[a-zA-Z]{3}/.test(val)) {
    return null;
  }
  const ts = Date.parse(val);
  if (Number.isNaN(ts)) return null;
  return new Date(ts);
}

export function toPeriodIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^(19|20)\d{2}$/.test(trimmed)) {
    return `${trimmed}-01-01`;
  }
  const d = parseDateValue(trimmed);
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}

export function inferColumnMappings(headers: string[], rows: CsvRow[]): ColumnMappingInfo[] {
  const usedPrimaryRoles = new Set<ColumnRole>();

  return headers.map((col) => {
    const values = rows.map((r) => (r[col] ?? '').trim());
    const nonEmpty = values.filter((v) => v !== '' && v.toLowerCase() !== 'null' && v.toLowerCase() !== 'na' && v.toLowerCase() !== 'nan');
    const nullCount = values.length - nonEmpty.length;
    const uniqueCount = new Set(nonEmpty).size;
    const sampleValues = nonEmpty.slice(0, 4);

    let numCount = 0;
    let dateCount = 0;
    for (const v of nonEmpty.slice(0, 100)) {
      const n = Number(v);
      if (v !== '' && !Number.isNaN(n) && Number.isFinite(n)) {
        numCount++;
      }
      if (parseDateValue(v) !== null) {
        dateCount++;
      }
    }
    const sampleLen = Math.min(nonEmpty.length, 100) || 1;
    const isDateLike = dateCount / sampleLen >= 0.8;
    const isNumeric = !isDateLike && numCount / sampleLen >= 0.8;
    const isPureYear = /^(year|yr)$/i.test(col) || (nonEmpty.length > 0 && nonEmpty.every((v) => /^(19|20)\d{2}$/.test(v)));

    const dataType: 'date' | 'number' | 'string' = isDateLike || isPureYear ? 'date' : isNumeric ? 'number' : 'string';
    const lower = col.toLowerCase();

    const norm = lower.replace(/[_-]+/g, ' ');
    let inferred: ColumnRole = dataType === 'number' ? 'numeric_other' : 'categorical_other';

    if (
      (isPureYear || isDateLike || /\b(date|timestamp|time|period|month|year)\b/.test(norm)) &&
      !usedPrimaryRoles.has('timestamp') &&
      (dataType === 'date' || isPureYear)
    ) {
      inferred = 'timestamp';
      usedPrimaryRoles.add('timestamp');
    } else if (/\b(lat|latitude)\b/.test(norm) && dataType === 'number') {
      inferred = 'latitude';
    } else if (/\b(lon|lng|longitude)\b/.test(norm) && dataType === 'number') {
      inferred = 'longitude';
    } else if (
      /\b(supply|available supply|water supply|allocation)\b/.test(norm) &&
      dataType === 'number' &&
      !usedPrimaryRoles.has('supply')
    ) {
      inferred = 'supply';
      usedPrimaryRoles.add('supply');
    } else if (
      /(total.*consumption|water.*consumption|consumption|water use|usage|mld)/.test(norm) &&
      !/per\s*capita|%|pct|percent|agricultural|industrial|household/.test(norm) &&
      dataType === 'number' &&
      !usedPrimaryRoles.has('consumption')
    ) {
      inferred = 'consumption';
      usedPrimaryRoles.add('consumption');
    } else if (/\b(demand|water demand)\b/.test(norm) && dataType === 'number' && !usedPrimaryRoles.has('demand')) {
      inferred = 'demand';
      usedPrimaryRoles.add('demand');
    } else if (
      /\b(locality|ward|ward name|zone|district|country|region|city|area|sector|municipality)\b/.test(norm) &&
      dataType === 'string' &&
      !usedPrimaryRoles.has('locality')
    ) {
      inferred = 'locality';
      usedPrimaryRoles.add('locality');
    } else if (/(rain|precip)/.test(norm) && dataType === 'number') {
      inferred = 'rainfall';
    } else if (/(temp|temperature)/.test(norm) && dataType === 'number') {
      inferred = 'temperature';
    } else if (/(humid)/.test(norm) && dataType === 'number') {
      inferred = 'humidity';
    } else if (/\b(pop|population|residents)\b/.test(norm) && dataType === 'number') {
      inferred = 'population';
    } else if (/(connection|meters|households connected)/.test(norm) && dataType === 'number') {
      inferred = 'connections';
    } else if (/(reservoir|storage|dam level)/.test(norm) && dataType === 'number') {
      inferred = 'reservoir_level';
    } else if (/(scarcity|stress|risk level)/.test(norm) && dataType === 'string') {
      inferred = 'scarcity_label';
    }

    // Fallback: if no primary consumption was found, pick per-capita or first consumption-like numeric
    if (inferred === 'numeric_other' && !usedPrimaryRoles.has('consumption') && /water/.test(norm) && !/%|pct/.test(norm)) {
      inferred = 'consumption';
      usedPrimaryRoles.add('consumption');
    }

    return {
      column_name: col,
      inferred_role: inferred,
      selected_role: inferred,
      data_type: dataType,
      null_count: nullCount,
      unique_count: uniqueCount,
      sample_values: sampleValues,
    };
  });
}

function medianSorted(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function detectFrequency(datesIso: string[]): {
  frequency: DatasetSuitabilityReport['frequency'];
  period_unit_label: string;
} {
  const uniqueDates = Array.from(new Set(datesIso)).sort();
  if (uniqueDates.length < 2) {
    return { frequency: 'snapshot', period_unit_label: 'snapshot' };
  }
  const diffsDays: number[] = [];
  for (let i = 1; i < uniqueDates.length; i++) {
    const t1 = Date.parse(uniqueDates[i - 1]);
    const t2 = Date.parse(uniqueDates[i]);
    const d = (t2 - t1) / (1000 * 60 * 60 * 24);
    if (d > 0) diffsDays.push(d);
  }
  if (diffsDays.length === 0) {
    return { frequency: 'snapshot', period_unit_label: 'snapshot' };
  }
  diffsDays.sort((a, b) => a - b);
  const med = medianSorted(diffsDays);
  if (med <= 2) return { frequency: 'daily', period_unit_label: 'day' };
  if (med <= 10) return { frequency: 'weekly', period_unit_label: 'week' };
  if (med <= 45) return { frequency: 'monthly', period_unit_label: 'month' };
  if (med >= 300 && med <= 400) return { frequency: 'yearly', period_unit_label: 'year' };
  return { frequency: 'irregular', period_unit_label: 'period' };
}

export function analyzeDataset(
  headers: string[],
  rows: CsvRow[],
  mappings: ColumnMappingInfo[],
): {
  quality: DataQualityReport;
  capabilities: DatasetCapabilities;
  suitability: DatasetSuitabilityReport;
  summaryStats: Record<string, unknown>;
} {
  const roleMap = new Map<string, ColumnRole>();
  for (const m of mappings) {
    roleMap.set(m.column_name, m.selected_role);
  }

  const findCol = (role: ColumnRole) => mappings.find((m) => m.selected_role === role)?.column_name ?? null;
  const tsCol = findCol('timestamp');
  const consCol = findCol('consumption') ?? findCol('demand');
  const supplyCol = findCol('supply');
  const locCol = findCol('locality');
  const latCol = findCol('latitude');
  const lonCol = findCol('longitude');
  const rainCol = findCol('rainfall');
  const tempCol = findCol('temperature');
  const humCol = findCol('humidity');
  const popCol = findCol('population');
  const connCol = findCol('connections');
  const resCol = findCol('reservoir_level');

  // Exact row duplicates
  const seenRows = new Set<string>();
  let duplicateRows = 0;
  for (const r of rows) {
    const key = headers.map((h) => r[h] ?? '').join('\u0001');
    if (seenRows.has(key)) duplicateRows++;
    else seenRows.add(key);
  }

  // Entity-timestamp collisions
  let entityTsCollisions = 0;
  if (tsCol) {
    const seenKeys = new Set<string>();
    for (const r of rows) {
      const ts = toPeriodIso(r[tsCol] ?? '') ?? (r[tsCol] ?? '');
      const loc = locCol ? (r[locCol] ?? '') : '__ALL__';
      const k = `${loc}\u0001${ts}`;
      if (seenKeys.has(k)) entityTsCollisions++;
      else seenKeys.add(k);
    }
  }

  let totalMissing = 0;
  let totalOutliersIqr = 0;
  let totalNegativeInvalid = 0;
  const qualityCols: QualityIssueColumn[] = [];

  for (const m of mappings) {
    const col = m.column_name;
    let missing = 0;
    const nums: number[] = [];
    for (const r of rows) {
      const raw = (r[col] ?? '').trim();
      if (raw === '' || raw.toLowerCase() === 'null' || raw.toLowerCase() === 'na' || raw.toLowerCase() === 'nan') {
        missing++;
      } else if (m.data_type === 'number') {
        const n = Number(raw);
        if (Number.isNaN(n) || !Number.isFinite(n)) {
          missing++;
        } else {
          nums.push(n);
        }
      }
    }
    totalMissing += missing;

    const sorted = [...nums].sort((a, b) => a - b);
    const mean = nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    const median = sorted.length > 0 ? medianSorted(sorted) : null;
    const min = sorted.length > 0 ? sorted[0] : null;
    const max = sorted.length > 0 ? sorted[sorted.length - 1] : null;

    let iqrOutliers = 0;
    let zOutliers = 0;
    let negCount = 0;

    if (nums.length >= 4) {
      const q1 = quantileSorted(sorted, 0.25);
      const q3 = quantileSorted(sorted, 0.75);
      const iqr = q3 - q1;
      const lo = q1 - 1.5 * iqr;
      const hi = q3 + 1.5 * iqr;
      const std = Math.sqrt(nums.reduce((acc, v) => acc + (v - (mean ?? 0)) ** 2, 0) / nums.length);

      for (const v of nums) {
        if (iqr > 0 && (v < lo || v > hi)) iqrOutliers++;
        if (std > 1e-9 && Math.abs((v - (mean ?? 0)) / std) > 3.0) zOutliers++;
      }
    }

    const nonNegRoles: ColumnRole[] = ['consumption', 'demand', 'supply', 'rainfall', 'population', 'connections', 'reservoir_level'];
    if (nonNegRoles.includes(m.selected_role)) {
      negCount = nums.filter((v) => v < 0).length;
    }

    totalOutliersIqr += iqrOutliers;
    totalNegativeInvalid += negCount;

    qualityCols.push({
      column: col,
      role: m.selected_role,
      missing_count: missing,
      missing_pct: rows.length > 0 ? Number(((missing / rows.length) * 100).toFixed(2)) : 0,
      negative_count: negCount,
      iqr_outlier_count: iqrOutliers,
      zscore_outlier_count: zOutliers,
      min: min !== null ? Number(min.toFixed(4)) : null,
      max: max !== null ? Number(max.toFixed(4)) : null,
      mean: mean !== null ? Number(mean.toFixed(4)) : null,
      median: median !== null ? Number(median.toFixed(4)) : null,
    });
  }

  const totalCells = Math.max(1, rows.length * headers.length);
  const missingPctOverall = Number(((totalMissing / totalCells) * 100).toFixed(2));
  const completeness = Number(Math.max(0, 100 - missingPctOverall).toFixed(2));

  const qualityRecs: string[] = [];
  if (totalMissing > 0) qualityRecs.push(`${totalMissing} missing cell(s) detected; chronological forward-fill or median imputation recommended before modeling.`);
  if (duplicateRows > 0) qualityRecs.push(`${duplicateRows} exact duplicate row(s) detected; deduplication recommended.`);
  if (entityTsCollisions > 0) qualityRecs.push(`${entityTsCollisions} duplicate locality-period record(s) found; aggregate or keep latest entry.`);
  if (totalOutliersIqr > 0) qualityRecs.push(`${totalOutliersIqr} statistical IQR outlier(s) detected; inspect or apply IQR capping if caused by sensor spikes.`);
  if (totalNegativeInvalid > 0) qualityRecs.push(`${totalNegativeInvalid} negative value(s) in non-negative water metrics; clamp to zero or nullify.`);
  if (qualityRecs.length === 0) qualityRecs.push('Dataset passed missingness, duplicate, and range checks.');

  const quality: DataQualityReport = {
    total_rows: rows.length,
    total_columns: headers.length,
    duplicate_rows: duplicateRows,
    entity_timestamp_collisions: entityTsCollisions,
    total_missing_cells: totalMissing,
    missing_pct_overall: missingPctOverall,
    total_outliers_iqr: totalOutliersIqr,
    total_negative_invalid: totalNegativeInvalid,
    completeness_score_pct: completeness,
    columns: qualityCols,
    recommendations: qualityRecs,
  };

  // Frequency & temporal span
  const parsedDates = tsCol
    ? rows.map((r) => toPeriodIso(r[tsCol] ?? '')).filter((d): d is string => d !== null)
    : [];
  const sortedUniqueDates = Array.from(new Set(parsedDates)).sort();
  const freqInfo = tsCol && sortedUniqueDates.length >= 2
    ? detectFrequency(sortedUniqueDates)
    : { frequency: 'snapshot' as const, period_unit_label: 'snapshot' };

  const localities = locCol
    ? Array.from(new Set(rows.map((r) => (r[locCol] ?? '').trim()).filter((v) => v !== '')))
    : [];

  // Validate coordinates honestly
  let hasValidCoords = false;
  if (latCol && lonCol) {
    const validPairs = rows.filter((r) => {
      const la = Number(r[latCol]);
      const lo = Number(r[lonCol]);
      return !Number.isNaN(la) && !Number.isNaN(lo) && la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && (la !== 0 || lo !== 0);
    });
    hasValidCoords = validPairs.length >= Math.max(1, Math.floor(rows.length * 0.5));
  }

  const exogenousCols = [rainCol, tempCol, humCol, popCol, connCol, resCol].filter((c): c is string => Boolean(c));
  const hasWeather = Boolean(rainCol || tempCol || humCol);
  const hasSupply = Boolean(supplyCol);
  const hasTs = Boolean(tsCol) && sortedUniqueDates.length >= 8 && Boolean(consCol);
  const hasLocalityForecasting = hasTs && Boolean(locCol) && localities.length >= 2;

  const capabilities: DatasetCapabilities = {
    time_series_forecasting: {
      enabled: hasTs,
      reason: hasTs
        ? `Enabled (${sortedUniqueDates.length} ${freqInfo.frequency} periods detected on "${tsCol}").`
        : !tsCol
          ? 'Disabled: No date or timestamp column detected in this dataset.'
          : !consCol
            ? 'Disabled: No numeric water consumption or demand column mapped.'
            : `Disabled: Only ${sortedUniqueDates.length} unique periods found (minimum 8 required for chronological validation).`,
    },
    locality_forecasting: {
      enabled: hasLocalityForecasting,
      reason: hasLocalityForecasting
        ? `Enabled (${localities.length} distinct localities mapped on "${locCol}").`
        : !locCol
          ? 'Disabled: No locality, ward, zone, or country identifier column mapped.'
          : !hasTs
            ? 'Disabled: Time-series forecasting requires a valid timestamp column; cross-sectional locality comparison remains active.'
            : 'Disabled: Fewer than 2 localities present.',
    },
    actual_shortage_assessment: {
      enabled: hasSupply,
      reason: hasSupply
        ? `Enabled using observed supply column "${supplyCol}".`
        : 'Actual shortage disabled: No water supply volume column in dataset. Only explicitly labeled simulated supply scenarios are permitted.',
    },
    weather_multivariate: {
      enabled: hasWeather && hasTs,
      reason: hasWeather && hasTs
        ? `Enabled with ${[rainCol, tempCol, humCol].filter(Boolean).join(', ')}.`
        : !hasWeather
          ? 'Disabled: No rainfall, temperature, or humidity columns detected.'
          : 'Disabled: Requires time-series forecasting to be active.',
    },
    geospatial_map: {
      enabled: hasValidCoords,
      reason: hasValidCoords
        ? `Enabled using verified coordinates (${latCol}, ${lonCol}).`
        : 'Disabled: Dataset contains no valid latitude/longitude coordinates. Map view is hidden to avoid fabricating locations.',
    },
    per_connection_efficiency: {
      enabled: Boolean(connCol || popCol) && Boolean(consCol),
      reason: Boolean(connCol || popCol)
        ? `Enabled using ${[connCol, popCol].filter(Boolean).join(' & ')}.`
        : 'Disabled: No water connections or population column detected.',
    },
    distribution_optimization: {
      enabled: Boolean(locCol) && localities.length >= 2 && Boolean(consCol),
      reason: Boolean(locCol) && localities.length >= 2 && Boolean(consCol)
        ? `Enabled across ${localities.length} localities (uses simplified demand-priority LP unless supply constraints are provided).`
        : 'Disabled: Requires at least 2 localities and a consumption/demand column.',
    },
  };

  const suitNotes: string[] = [];
  if (!hasTs) suitNotes.push('Cross-sectional snapshot only: chronological forecasting and drift monitoring are disabled.');
  if (!hasSupply) suitNotes.push('No supply column found: confirmed shortage cannot be computed from raw data; use Simulation Lab or Supply Configuration for hypothetical stress testing.');
  if (!hasValidCoords) suitNotes.push('No geographic coordinates found: locality intelligence renders analytical charts & tables without fabricated maps.');
  if (exogenousCols.length > 0 && hasTs) suitNotes.push(`Multivariate covariates available for tree models: ${exogenousCols.join(', ')}.`);

  const suitability: DatasetSuitabilityReport = {
    overall_status: hasTs && hasSupply ? 'ready' : hasTs ? 'limited' : 'analytics_only',
    frequency: freqInfo.frequency,
    period_unit_label: freqInfo.period_unit_label,
    observation_periods: sortedUniqueDates.length,
    localities_count: localities.length,
    date_min: sortedUniqueDates[0] ?? null,
    date_max: sortedUniqueDates[sortedUniqueDates.length - 1] ?? null,
    target_column: consCol,
    supply_column: supplyCol,
    locality_column: locCol,
    timestamp_column: tsCol,
    exogenous_columns: exogenousCols,
    notes: suitNotes,
  };

  return {
    quality,
    capabilities,
    suitability,
    summaryStats: {
      localities: localities.slice(0, 100),
      total_rows: rows.length,
    },
  };
}

export interface CleaningOptions {
  remove_duplicates: boolean;
  resolve_collisions: boolean;
  imputation_method: 'chronological_ffill' | 'median' | 'mean' | 'drop' | 'none';
  outlier_method: 'iqr_cap' | 'zscore_cap' | 'remove' | 'none';
  clamp_negatives: boolean;
}

export interface CleaningStepResult {
  operation_type: string;
  rows_before: number;
  rows_after: number;
  cells_modified: number;
  summary: string;
}

export function cleanDataset(
  headers: string[],
  originalRows: CsvRow[],
  mappings: ColumnMappingInfo[],
  options: CleaningOptions,
): {
  cleanedRows: CsvRow[];
  cleanedCsv: string;
  operations: CleaningStepResult[];
} {
  let rows = originalRows.map((r) => ({ ...r }));
  const operations: CleaningStepResult[] = [];
  const tsCol = mappings.find((m) => m.selected_role === 'timestamp')?.column_name;
  const locCol = mappings.find((m) => m.selected_role === 'locality')?.column_name;
  const numericCols = mappings.filter((m) => m.data_type === 'number').map((m) => m.column_name);
  const nonNegCols = mappings
    .filter((m) => ['consumption', 'demand', 'supply', 'rainfall', 'population', 'connections', 'reservoir_level'].includes(m.selected_role))
    .map((m) => m.column_name);

  // Sort chronologically first if timestamp exists so chronological ffill works cleanly
  if (tsCol) {
    rows.sort((a, b) => {
      const da = toPeriodIso(a[tsCol] ?? '') ?? '';
      const db = toPeriodIso(b[tsCol] ?? '') ?? '';
      if (da !== db) return da.localeCompare(db);
      if (locCol) return (a[locCol] ?? '').localeCompare(b[locCol] ?? '');
      return 0;
    });
  }

  // 1. Exact deduplication
  if (options.remove_duplicates) {
    const before = rows.length;
    const seen = new Set<string>();
    rows = rows.filter((r) => {
      const k = headers.map((h) => r[h] ?? '').join('\u0001');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    operations.push({
      operation_type: 'deduplication',
      rows_before: before,
      rows_after: rows.length,
      cells_modified: 0,
      summary: `Removed ${before - rows.length} exact duplicate row(s).`,
    });
  }

  // 2. Entity-timestamp collision resolution (keep latest / merge mean for numeric)
  if (options.resolve_collisions && tsCol) {
    const before = rows.length;
    const grouped = new Map<string, CsvRow[]>();
    for (const r of rows) {
      const ts = toPeriodIso(r[tsCol] ?? '') ?? (r[tsCol] ?? '');
      const loc = locCol ? (r[locCol] ?? '') : '__ALL__';
      const k = `${loc}\u0001${ts}`;
      const list = grouped.get(k) ?? [];
      list.push(r);
      grouped.set(k, list);
    }
    const merged: CsvRow[] = [];
    let cellsMod = 0;
    for (const group of grouped.values()) {
      if (group.length === 1) {
        merged.push(group[0]);
      } else {
        const base = { ...group[group.length - 1] };
        for (const col of numericCols) {
          const vals = group.map((g) => Number(g[col])).filter((v) => !Number.isNaN(v));
          if (vals.length > 0) {
            base[col] = (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4);
            cellsMod++;
          }
        }
        merged.push(base);
      }
    }
    rows = merged;
    operations.push({
      operation_type: 'collision_resolution',
      rows_before: before,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary: `Consolidated ${before - rows.length} entity-period collision(s) via mean numeric aggregation.`,
    });
  }

  // 3. Clamp negative values on physical non-negative metrics
  if (options.clamp_negatives && nonNegCols.length > 0) {
    let cellsMod = 0;
    for (const r of rows) {
      for (const col of nonNegCols) {
        const raw = (r[col] ?? '').trim();
        if (raw !== '') {
          const v = Number(raw);
          if (!Number.isNaN(v) && v < 0) {
            r[col] = '0';
            cellsMod++;
          }
        }
      }
    }
    operations.push({
      operation_type: 'clamp_negatives',
      rows_before: rows.length,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary: `Clamped ${cellsMod} negative physical measurement(s) to 0.`,
    });
  }

  // 4. Missing value imputation
  if (options.imputation_method !== 'none') {
    const before = rows.length;
    let cellsMod = 0;
    if (options.imputation_method === 'drop') {
      rows = rows.filter((r) =>
        numericCols.every((col) => {
          const raw = (r[col] ?? '').trim();
          return raw !== '' && !Number.isNaN(Number(raw));
        }),
      );
    } else if (options.imputation_method === 'chronological_ffill') {
      // Per-locality forward-fill then backward-fill/median fallback
      const lastSeen = new Map<string, number>();
      const colMedians = new Map<string, number>();
      for (const col of numericCols) {
        const vals = rows.map((r) => Number(r[col])).filter((v) => (rHasValue(rValStr(v)) && !Number.isNaN(v)));
        vals.sort((a, b) => a - b);
        colMedians.set(col, vals.length > 0 ? medianSorted(vals) : 0);
      }
      for (const r of rows) {
        const loc = locCol ? (r[locCol] ?? '') : '__ALL__';
        for (const col of numericCols) {
          const raw = (r[col] ?? '').trim();
          const num = Number(raw);
          const key = `${loc}\u0001${col}`;
          if (raw === '' || Number.isNaN(num)) {
            const fill = lastSeen.get(key) ?? colMedians.get(col) ?? 0;
            r[col] = Number(fill.toFixed(4)).toString();
            cellsMod++;
          } else {
            lastSeen.set(key, num);
          }
        }
      }
    } else {
      for (const col of numericCols) {
        const vals = rows
          .map((r) => (r[col] ?? '').trim())
          .filter((v) => v !== '' && !Number.isNaN(Number(v)))
          .map(Number)
          .sort((a, b) => a - b);
        if (vals.length === 0) continue;
        const fill =
          options.imputation_method === 'median'
            ? medianSorted(vals)
            : vals.reduce((a, b) => a + b, 0) / vals.length;
        for (const r of rows) {
          const raw = (r[col] ?? '').trim();
          if (raw === '' || Number.isNaN(Number(raw))) {
            r[col] = Number(fill.toFixed(4)).toString();
            cellsMod++;
          }
        }
      }
    }
    operations.push({
      operation_type: `imputation_${options.imputation_method}`,
      rows_before: before,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary:
        options.imputation_method === 'drop'
          ? `Dropped ${before - rows.length} row(s) with missing numeric values.`
          : `Imputed ${cellsMod} missing numeric cell(s) using ${options.imputation_method}.`,
    });
  }

  // 5. Outlier handling (on consumption/demand & exogenous numeric cols, excluding coordinates)
  if (options.outlier_method !== 'none') {
    const before = rows.length;
    let cellsMod = 0;
    const targetCols = mappings
      .filter(
        (m) =>
          m.data_type === 'number' &&
          !['latitude', 'longitude', 'timestamp'].includes(m.selected_role),
      )
      .map((m) => m.column_name);

    const dropRowIdx = new Set<number>();
    for (const col of targetCols) {
      const nums = rows
        .map((r) => Number(r[col]))
        .filter((v) => !Number.isNaN(v) && Number.isFinite(v));
      if (nums.length < 6) continue;
      const sorted = [...nums].sort((a, b) => a - b);
      const q1 = quantileSorted(sorted, 0.25);
      const q3 = quantileSorted(sorted, 0.75);
      const iqr = q3 - q1;
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const std = Math.sqrt(nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / nums.length);

      let lo = -Infinity;
      let hi = Infinity;
      if (options.outlier_method === 'iqr_cap' || options.outlier_method === 'remove') {
        if (iqr > 0) {
          lo = q1 - 1.5 * iqr;
          hi = q3 + 1.5 * iqr;
        }
      } else if (options.outlier_method === 'zscore_cap' && std > 1e-9) {
        lo = mean - 3.0 * std;
        hi = mean + 3.0 * std;
      }

      rows.forEach((r, idx) => {
        const raw = (r[col] ?? '').trim();
        if (raw === '') return;
        const v = Number(raw);
        if (Number.isNaN(v)) return;
        if (v < lo || v > hi) {
          if (options.outlier_method === 'remove') {
            dropRowIdx.add(idx);
          } else {
            const clamped = Math.max(lo, Math.min(hi, v));
            r[col] = Number(clamped.toFixed(4)).toString();
            cellsMod++;
          }
        }
      });
    }
    if (options.outlier_method === 'remove' && dropRowIdx.size > 0) {
      rows = rows.filter((_, i) => !dropRowIdx.has(i));
    }
    operations.push({
      operation_type: `outliers_${options.outlier_method}`,
      rows_before: before,
      rows_after: rows.length,
      cells_modified: cellsMod,
      summary:
        options.outlier_method === 'remove'
          ? `Removed ${before - rows.length} row(s) containing statistical outliers.`
          : `Capped ${cellsMod} outlier cell(s) using ${options.outlier_method}.`,
    });
  }

  return {
    cleanedRows: rows,
    cleanedCsv: serializeCsvContent(headers, rows),
    operations,
  };
}

function rValStr(v: number): string {
  return Number.isFinite(v) ? String(v) : '';
}

function rHasValue(s: string): boolean {
  return s !== '';
}
