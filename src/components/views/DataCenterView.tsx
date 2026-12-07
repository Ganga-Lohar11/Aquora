import React, { useEffect, useState } from 'react';
import { Upload, CheckCircle2, Trash2, Download } from 'lucide-react';
import { apiRequest, downloadAuthorizedFile } from '../../api/client';
import type { ColumnMappingItem, DatasetItem, NavSection, SampleDatasetInfo } from '../../types/aquora';

const ROLE_OPTIONS = [
  'timestamp',
  'consumption',
  'demand',
  'supply',
  'locality',
  'rainfall',
  'temperature',
  'humidity',
  'population',
  'connections',
  'reservoir_level',
  'latitude',
  'longitude',
  'scarcity_label',
  'numeric_other',
  'categorical_other',
  'ignore',
];

export const DataCenterView: React.FC<{
  activeDatasetId: number | null;
  onDatasetChanged: (newActiveId: number | null) => void;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onDatasetChanged, onNavigate }) => {
  const [datasets, setDatasets] = useState<DatasetItem[]>([]);
  const [samples, setSamples] = useState<SampleDatasetInfo[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<{
    dataset: DatasetItem;
    mappings: ColumnMappingItem[];
    preview: { headers: string[]; rows: Array<Record<string, string>> };
  } | null>(null);
  const [editedRoles, setEditedRoles] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadList = async () => {
    const res = await apiRequest<{ datasets: DatasetItem[]; samples: SampleDatasetInfo[] }>('/datasets');
    setDatasets(res.datasets);
    setSamples(res.samples);
    const active = res.datasets.find((d) => d.is_active) ?? res.datasets[0] ?? null;
    if (active) {
      onDatasetChanged(active.id);
      await loadDetail(active.id);
    } else {
      onDatasetChanged(null);
      setSelectedDetail(null);
    }
  };

  const loadDetail = async (id: number) => {
    const detail = await apiRequest<{
      dataset: DatasetItem;
      mappings: ColumnMappingItem[];
      preview: { headers: string[]; rows: Array<Record<string, string>> };
    }>(`/datasets/${id}`);
    setSelectedDetail(detail);
    const roleMap: Record<string, string> = {};
    for (const m of detail.mappings) roleMap[m.column_name] = m.selected_role;
    setEditedRoles(roleMap);
  };

  useEffect(() => {
    loadList().catch((e) => setError(e instanceof Error ? e.message : 'Failed to load datasets'));
  }, []);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setMessage(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('name', file.name.replace(/\.csv$/i, ''));
      await apiRequest('/datasets/upload', { method: 'POST', body: fd, isFormData: true });
      setMessage(`Uploaded and profiled "${file.name}".`);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleImportSample = async (sampleKey: string) => {
    setError(null);
    setMessage(null);
    setUploading(true);
    try {
      await apiRequest('/datasets/import-sample', { method: 'POST', body: { sample_key: sampleKey } });
      setMessage('Sample dataset imported and activated.');
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sample import failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleActivate = async (id: number) => {
    setError(null);
    await apiRequest(`/datasets/${id}/activate`, { method: 'POST' });
    await loadList();
  };

  const handleDelete = async (id: number, name: string) => {
    setError(null);
    await apiRequest(`/datasets/${id}`, { method: 'DELETE' });
    setMessage(`Removed dataset "${name}".`);
    await loadList();
  };

  const handleSaveMappings = async () => {
    if (!selectedDetail) return;
    setError(null);
    setMessage(null);
    try {
      const payload = Object.entries(editedRoles).map(([column_name, selected_role]) => ({
        column_name,
        selected_role,
      }));
      await apiRequest(`/datasets/${selectedDetail.dataset.id}/mapping`, {
        method: 'PUT',
        body: { mappings: payload },
      });
      setMessage('Column mappings updated and dataset suitability re-evaluated.');
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update mappings.');
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800">{message}</div>
      )}

      {/* Upload + Sample Datasets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">Upload Water Consumption CSV</h2>
          <p className="text-xs text-slate-500 mt-1">
            Automatic semantic inference detects dates, consumption, supply, localities, rainfall, temperature, population, and coordinates.
          </p>
          <label className="mt-4 flex flex-col items-center justify-center border border-dashed border-slate-300 rounded-xl p-8 bg-slate-50 hover:bg-slate-100/70 cursor-pointer transition-colors">
            <Upload className="w-6 h-6 text-sky-600 mb-2" />
            <span className="text-sm font-semibold text-slate-800">
              {uploading ? 'Processing CSV...' : 'Choose CSV File to Upload'}
            </span>
            <span className="text-xs text-slate-500 mt-1">UTF-8 CSV up to 15 MB · Original file preserved untouched</span>
            <input type="file" accept=".csv,text/csv" onChange={handleUpload} disabled={uploading} className="sr-only" />
          </label>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">Workspace Reference Datasets</h2>
          <p className="text-xs text-slate-500 mt-1">
            Import structured reference datasets to evaluate multivariate forecasting, supply deficits, or snapshot gating.
          </p>
          <div className="mt-4 divide-y divide-slate-100">
            {samples.map((s) => (
              <div key={s.key} className="py-3 flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-slate-900">{s.label}</p>
                  <p className="text-xs text-slate-500 mt-0.5">{s.description}</p>
                </div>
                <button
                  type="button"
                  disabled={!s.available || uploading}
                  onClick={() => handleImportSample(s.key)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  Import
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Saved Datasets Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-slate-900 mb-4">Uploaded & Imported Datasets</h2>
        {datasets.length === 0 ? (
          <p className="text-sm text-slate-500">No datasets in your workspace yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2.5 pr-4">Dataset</th>
                  <th className="py-2.5 px-3">Frequency</th>
                  <th className="py-2.5 px-3 text-right">Rows</th>
                  <th className="py-2.5 px-3 text-right">Localities</th>
                  <th className="py-2.5 px-3">State</th>
                  <th className="py-2.5 pl-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {datasets.map((d) => (
                  <tr key={d.id} className={d.id === activeDatasetId ? 'bg-sky-50/40' : 'hover:bg-slate-50'}>
                    <td className="py-2.5 pr-4">
                      <p className="font-semibold text-slate-900">{d.name}</p>
                      <p className="text-[11px] text-slate-500">{d.original_filename}</p>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 capitalize">{d.frequency}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {(d.cleaned_row_count ?? d.row_count).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{d.localities_count}</td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {d.is_cleaned ? 'Cleaned' : 'Raw'} · {d.is_active ? 'Active' : 'Standby'}
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {!d.is_active && (
                          <button
                            type="button"
                            onClick={() => handleActivate(d.id)}
                            className="px-2.5 py-1 rounded border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium"
                          >
                            Activate
                          </button>
                        )}
                        {d.is_active && (
                          <span className="inline-flex items-center gap-1 text-teal-700 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Active
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(d.id, d.name)}
                          aria-label={`Delete ${d.name}`}
                          className="p-1 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Column Mapping Editor + Suitability */}
      {selectedDetail && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Schema Detection & Column Mapping — {selectedDetail.dataset.name}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Verify or override inferred semantic roles. Capabilities update automatically.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadAuthorizedFile(
                    `/datasets/${selectedDetail.dataset.id}/download/cleaned`,
                    `${selectedDetail.dataset.original_filename}`,
                  )
                }
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Export CSV
              </button>
              <button
                type="button"
                onClick={handleSaveMappings}
                className="px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700"
              >
                Save Column Mapping
              </button>
              <button
                type="button"
                onClick={() => onNavigate('data-quality')}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
              >
                Inspect Quality
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2 pr-3">Column Name</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3 text-right">Nulls</th>
                  <th className="py-2 px-3 text-right">Unique</th>
                  <th className="py-2 px-3">Sample Values</th>
                  <th className="py-2 pl-3">Assigned Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {selectedDetail.mappings.map((m) => (
                  <tr key={m.column_name}>
                    <td className="py-2 pr-3 font-medium text-slate-900">{m.column_name}</td>
                    <td className="py-2 px-3 text-slate-600">{m.data_type}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{m.null_count}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{m.unique_count}</td>
                    <td className="py-2 px-3 text-slate-500 truncate max-w-xs">{m.sample_values.join(', ')}</td>
                    <td className="py-2 pl-3">
                      <select
                        aria-label={`Role for ${m.column_name}`}
                        value={editedRoles[m.column_name] ?? m.selected_role}
                        onChange={(e) =>
                          setEditedRoles((prev) => ({ ...prev, [m.column_name]: e.target.value }))
                        }
                        className="px-2 py-1 rounded border border-slate-300 bg-white text-xs text-slate-800"
                      >
                        {ROLE_OPTIONS.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Data Preview */}
          <div>
            <h3 className="text-xs font-semibold text-slate-700 mb-2">Sample Records (First 8 Rows)</h3>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    {selectedDetail.preview.headers.map((h) => (
                      <th key={h} className="py-2 px-2.5 font-medium text-slate-600 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedDetail.preview.rows.slice(0, 8).map((row, idx) => (
                    <tr key={idx}>
                      {selectedDetail.preview.headers.map((h) => (
                        <td key={h} className="py-1.5 px-2.5 text-slate-700 whitespace-nowrap font-mono tabular-nums">
                          {row[h] || '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
