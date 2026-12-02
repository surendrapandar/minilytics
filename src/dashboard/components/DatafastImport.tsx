import { useState, useRef, type DragEvent, type ChangeEvent } from 'react';
import { unzip } from 'fflate';
import { api, type Site } from '../lib/api';
import { tf, useT } from '../lib/i18n';
import {
  parseCsv,
  aggregateDatafastFiles,
  generateMinilyticsImport,
  type ImportPreviewSummary,
  type DayData,
} from '../../shared/importDatafast';

interface Props {
  site: Site;
  onSuccess?: () => void;
}

export function DatafastImport({ site, onSuccess }: Props) {
  const t = useT();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<{
    summary: ImportPreviewSummary;
    days: Map<string, DayData>;
  } | null>(null);
  const [completed, setCompleted] = useState<{
    visitors: number;
    pageviews: number;
    revenue: number;
    payments: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  async function processFiles(files: FileList | File[]) {
    setError('');
    setCompleted(null);
    setLoading(true);
    setStatusMessage(t('imp.reading'));

    try {
      const parsedFiles: { filename: string; headers: string[]; rows: Record<string, string>[] }[] = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.name.endsWith('.zip')) {
          setStatusMessage(tf('imp.unzipping', { name: file.name }));
          const buf = await file.arrayBuffer();
          const unzipped = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
            unzip(new Uint8Array(buf), (err, res) => {
              if (err) reject(err);
              else resolve(res);
            });
          });

          const decoder = new TextDecoder();
          for (const [filename, data] of Object.entries(unzipped)) {
            if (filename.toLowerCase().endsWith('.csv') && !filename.includes('__MACOSX')) {
              const text = decoder.decode(data);
              const { headers, rows } = parseCsv(text);
              if (rows.length > 0) {
                const baseName = filename.split('/').pop() || filename;
                parsedFiles.push({ filename: baseName, headers, rows });
              }
            }
          }
        } else if (file.name.toLowerCase().endsWith('.csv')) {
          const text = await file.text();
          const { headers, rows } = parseCsv(text);
          if (rows.length > 0) {
            parsedFiles.push({ filename: file.name, headers, rows });
          }
        }
      }

      if (parsedFiles.length === 0) {
        throw new Error(t('imp.noCsv'));
      }

      setStatusMessage(t('imp.analyzing'));
      const { days, summary } = aggregateDatafastFiles(parsedFiles, site.currency);

      if (summary.totalDays === 0 || summary.totalVisitors === 0) {
        throw new Error(t('imp.noRows'));
      }

      setPreview({ summary, days });
      setStatusMessage('');
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }

  async function startImport() {
    if (!preview) return;
    setError('');
    setLoading(true);
    setProgress(0);

    try {
      setStatusMessage(t('imp.preparing'));
      // 100 sessions per batch to stay comfortably within D1 and Worker time limits
      const batches = generateMinilyticsImport(preview.days, site.id, site.domain, site.currency, 100);

      let totalSessions = 0;
      for (let i = 0; i < batches.length; i++) {
        setStatusMessage(tf('imp.importingBatch', { i: i + 1, n: batches.length }));
        await api(`/api/sites/${site.id}/import/datafast`, {
          method: 'POST',
          json: batches[i],
        });
        totalSessions += batches[i].sessions.length;
        setProgress(Math.round(((i + 1) / batches.length) * 100));
      }

      setCompleted({
        visitors: preview.summary.totalVisitors,
        pageviews: preview.summary.totalPageviews,
        revenue: preview.summary.totalRevenue,
        payments: preview.summary.totalPayments,
      });

      setPreview(null);
      setProgress(null);
      setStatusMessage('');
      onSuccess?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function clearImportedData() {
    if (!confirm(t('imp.confirmClear'))) {
      return;
    }
    setLoading(true);
    setError('');
    try {
      await api(`/api/sites/${site.id}/import/datafast`, { method: 'DELETE' });
      setCompleted(null);
      alert(t('imp.cleared'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFiles(e.dataTransfer.files);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      processFiles(e.target.files);
    }
  }

  return (
    <div className="space-y-4">
      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
          dragOver ? 'border-amber-500 bg-amber-50/50' : 'border-stone-200 hover:border-stone-400 bg-stone-50/50'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".csv,.zip"
          onChange={handleFileChange}
          className="hidden"
        />
        <svg
          className="h-10 w-10 text-stone-400 mb-2"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
            d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
          />
        </svg>
        <p className="text-sm font-medium text-stone-700">
          {t('imp.dropPre')} <code className="text-xs bg-stone-200 px-1 py-0.5 rounded">.zip</code> {t('imp.dropOr')} <code className="text-xs bg-stone-200 px-1 py-0.5 rounded">.csv</code> {t('imp.dropPost')}
        </p>
        <p className="mt-1 text-xs text-stone-500">
          {t('imp.dropSub')}
        </p>
      </div>

      {loading && (
        <div className="rounded-xl border border-stone-200 bg-surface p-4">
          <div className="flex items-center justify-between text-sm text-stone-600 mb-2">
            <span>{statusMessage || t('imp.processing')}</span>
            {progress !== null && <span>{progress}%</span>}
          </div>
          {progress !== null && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-stone-100">
              <div
                className="h-full bg-amber-500 transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Preview Card */}
      {preview && !loading && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold text-stone-800 text-sm">{t('imp.ready')}</h4>
            <span className="text-xs font-medium text-stone-500">
              {tf('imp.daysDetected', { n: preview.summary.totalDays, from: preview.summary.dateRange?.from ?? '', to: preview.summary.dateRange?.to ?? '' })}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
            <div className="rounded-lg bg-surface p-2.5 shadow-sm border border-stone-100">
              <div className="text-stone-500">{t('common.visitors')}</div>
              <div className="text-base font-semibold text-stone-900 mt-0.5">
                {preview.summary.totalVisitors.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg bg-surface p-2.5 shadow-sm border border-stone-100">
              <div className="text-stone-500">{t('imp.pageviews')}</div>
              <div className="text-base font-semibold text-stone-900 mt-0.5">
                {preview.summary.totalPageviews.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg bg-surface p-2.5 shadow-sm border border-stone-100">
              <div className="text-stone-500">{t('common.revenue')}</div>
              <div className="text-base font-semibold text-emerald-600 mt-0.5">
                {site.currency} {(preview.summary.totalRevenue / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </div>
            </div>
            <div className="rounded-lg bg-surface p-2.5 shadow-sm border border-stone-100">
              <div className="text-stone-500">{t('imp.payments')}</div>
              <div className="text-base font-semibold text-stone-900 mt-0.5">
                {preview.summary.totalPayments.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="text-xs text-stone-500">
            {tf('imp.filesAnalyzed', { files: preview.summary.detectedFiles.map((f) => tf('imp.fileRows', { name: f.name, rows: f.rowCount })).join(', ') })}
          </div>

          <div className="flex gap-2 pt-1">
            <button
              onClick={startImport}
              className="btn-dark text-xs py-1.5 px-3"
            >
              {t('imp.startImport')}
            </button>
            <button
              onClick={() => setPreview(null)}
              className="btn text-xs py-1.5 px-3"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {/* Completion Card */}
      {completed && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
          <div className="flex items-center gap-2 text-emerald-800 font-semibold text-sm">
            <svg className="w-5 h-5 text-emerald-600" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
            {t('imp.importComplete')}
          </div>
          <p className="text-xs text-emerald-700">
            {tf('imp.importDone', { v: completed.visitors.toLocaleString(), p: completed.pageviews.toLocaleString() })}
            {completed.revenue > 0 ? tf('imp.importDoneRevenue', { cur: site.currency, r: (completed.revenue / 100).toFixed(2) }) : '.'}
          </p>
          <div className="pt-2">
            <a
              href={`/site/${site.id}?period=all`}
              className="inline-block text-xs font-semibold bg-emerald-700 text-white px-3 py-1.5 rounded-lg hover:bg-emerald-600 transition-colors"
            >
              {t('imp.viewDashboard')}
            </a>
          </div>
        </div>
      )}

      {/* Clear imported data option */}
      <div className="pt-2">
        <details className="text-xs text-stone-500">
          <summary className="cursor-pointer hover:text-stone-700 font-medium">
            {t('imp.manage')}
          </summary>
          <div className="mt-2 p-3 bg-stone-100 rounded-lg space-y-2">
            <p>
              {t('imp.manageDesc')}
            </p>
            <button
              onClick={clearImportedData}
              disabled={loading}
              className="text-xs px-2.5 py-1 text-red-600 bg-surface border border-red-200 rounded hover:bg-red-50 font-medium transition-colors"
            >
              {t('imp.clearData')}
            </button>
          </div>
        </details>
      </div>
    </div>
  );
}
