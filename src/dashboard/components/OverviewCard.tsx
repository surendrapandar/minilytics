import { Suspense, useState } from 'react';
import type { Kpis, Overview } from '../lib/api';
import { useDash } from '../lib/context';
import { fmtDuration, fmtNumber, fmtPct } from '../lib/format';
import { lazyPart } from '../lib/lazyPart';
import { useCountUp } from '../lib/motion';
import { usePref } from '../lib/prefs';
import { NotesModal } from './ChartNotes';
import { ChartSkeleton, KpiSkeleton } from './Skeleton';

// The chart library is most of the dashboard's code: the figures and the cards don't wait for it.
const OverviewChart = lazyPart(() => import('./OverviewChart').then((m) => m.OverviewChart));
OverviewChart.preload();

type Metric = 'visitors' | 'revenue';

function Change({ cur, prev, invert = false }: { cur: number; prev: number; invert?: boolean }) {
  if (!prev) return <span className="text-xs text-stone-400">—</span>;
  const pct = (cur - prev) / prev;
  if (!Number.isFinite(pct)) return null;
  const up = pct >= 0;
  const good = invert ? !up : up;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs ${good ? 'text-emerald-600' : 'text-red-500'}`}>
      {Math.abs(Math.round(pct * 100))}% {up ? '↑' : '↓'}
    </span>
  );
}

/** A KPI value that counts up to its new value. */
function CountUp({ value, fmt }: { value: number; fmt: (n: number) => string }) {
  return <>{fmt(useCountUp(value))}</>;
}

export function OverviewCard({
  data,
  stale = false,
  onLive,
  compare,
  setCompare,
  onChanged,
}: {
  data: Overview | null;
  /** A new period/filter is loading: the old figures stay, dimmed. */
  stale?: boolean;
  onLive: () => void;
  compare: boolean;
  setCompare: (on: boolean) => void;
  /** Notes were added or removed; reload the overview. */
  onChanged: () => void;
}) {
  const { money, shared } = useDash();
  const [noteFor, setNoteFor] = useState<{ bucket: string | null } | null>(null);
  const [hidden, setHidden] = usePref<Record<Metric, boolean>>('ml_chart_hidden', { visitors: false, revenue: false });
  const c = data?.current;
  const p = data?.previous;

  const convDigits = c && c.conversionRate >= 0.1 ? 0 : 2;
  // Only for sites with subscriptions.
  const mrr = data?.mrr && (data.mrr.current > 0 || data.mrr.previous > 0) ? data.mrr : null;
  const kpis: { key: keyof Kpis | 'mrr'; label: string; fmt: (n: number) => string; invert?: boolean; metric?: Metric; dot?: string; title?: string }[] = c
    ? [
        { key: 'visitors', label: 'Visitors', fmt: fmtNumber, metric: 'visitors', dot: 'bg-visitors' },
        { key: 'revenue', label: 'Revenue', fmt: (n) => money(n, true), metric: 'revenue', dot: 'bg-revenue' },
        ...(mrr ? [{ key: 'mrr' as const, label: 'MRR', fmt: (n: number) => money(n, true), title: 'Monthly recurring revenue right now, compared with the start of the period' }] : []),
        { key: 'conversionRate', label: 'Conversion rate', fmt: (n) => fmtPct(n, convDigits) },
        { key: 'revenuePerVisitor', label: 'Revenue/visitor', fmt: (n) => money(n) },
        { key: 'bounceRate', label: 'Bounce rate', fmt: (n) => fmtPct(n), invert: true },
        { key: 'avgDuration', label: 'Session time', fmt: fmtDuration },
      ]
    : [];

  const values = (k: keyof Kpis | 'mrr') => (k === 'mrr' ? [mrr!.current, mrr!.previous] : [c![k], p![k]]);

  const g = data?.range.granularity ?? 'day';

  return (
    <div className="card overflow-hidden shadow-none">
      <div className={`grid grid-cols-2 divide-y divide-zinc-100 border-b border-zinc-100 sm:grid-cols-4 sm:divide-y-0 ${mrr ? 'xl:grid-cols-8 xl:divide-x' : 'lg:grid-cols-7 lg:divide-x'}`}>
        {kpis.map((k) => (
          <button
            key={k.key}
            className={`group/kpi px-4 py-4 text-left sm:px-5 sm:py-5 transition-colors ${k.metric ? 'hover:bg-zinc-50/80 active:bg-zinc-100/80' : 'cursor-default'}`}
            onClick={() => k.metric && setHidden((h) => ({ ...h, [k.metric!]: !h[k.metric!] }))}
            title={k.metric ? (hidden[k.metric] ? 'Show on chart' : 'Hide from chart') : k.title}
            aria-pressed={k.metric ? !hidden[k.metric] : undefined}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              {k.dot && (
                // Filled dot = on the chart, hollow ring = hidden; it swells on hover to say it's a toggle.
                <span
                  className={`h-2 w-2 rounded-full transition-all duration-200 group-hover/kpi:scale-125 ${
                    hidden[k.metric!] ? 'bg-transparent ring-[1.5px] ring-inset ring-zinc-400' : k.dot
                  }`}
                />
              )}
              {k.label}
            </div>
            <div className={`mt-1.5 text-2xl font-semibold sm:mt-2 sm:text-[1.75rem] leading-none tracking-tight tabular-nums transition-colors duration-200 ${k.metric && hidden[k.metric] ? 'text-zinc-400' : 'text-zinc-900'}`}>
              <CountUp value={values(k.key)[0]} fmt={k.fmt} />
            </div>
            <div className="mt-2">
              <Change cur={values(k.key)[0]} prev={values(k.key)[1]} invert={k.invert} />
            </div>
          </button>
        ))}
        {data && (
          <button className={`px-4 py-4 text-left transition-colors hover:bg-zinc-50/80 sm:px-5 sm:py-5 ${mrr ? '' : 'col-span-2 lg:col-span-1'}`} onClick={onLive} title="Open the live map (M)">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              Online <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
            </div>
            <div className="mt-1.5 text-2xl font-semibold leading-none sm:mt-2 sm:text-[1.75rem] tracking-tight tabular-nums text-zinc-900">{data.online}</div>
            <div className="mt-2 text-xs font-medium text-indigo-600">View map →</div>
          </button>
        )}
        {!data && Array.from({ length: 7 }, (_, i) => <KpiSkeleton key={i} className={i === 6 ? 'col-span-2 lg:col-span-1' : ''} />)}
      </div>

      <div className="flex items-center justify-end gap-2 px-5 pt-5">
        {!shared && (
          <button className="btn" onClick={() => setNoteFor({ bucket: null })} disabled={!data} title="Pin a note to a date on the chart">
            + Note
          </button>
        )}
        <button
          className={`btn ${compare ? 'border-zinc-400 text-zinc-900' : ''}`}
          onClick={() => setCompare(!compare)}
          aria-pressed={compare}
          title="Show the previous period as a dashed line"
        >
          <svg width="16" height="2" aria-hidden>
            <line x1="0" y1="1" x2="16" y2="1" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2" />
          </svg>
          Previous period
        </button>
      </div>

      <div className={`h-[23.75rem] px-2 pb-4 pt-2 transition-opacity duration-150 sm:px-5 ${stale ? 'opacity-50' : ''}`}>
        {!data && <ChartSkeleton />}
        {data && (
          <Suspense fallback={<ChartSkeleton />}>
            <OverviewChart data={data} hidden={hidden} compare={compare} onNote={(bucket) => setNoteFor({ bucket })} />
          </Suspense>
        )}
      </div>
      {data && noteFor && (
        <NotesModal
          open
          onClose={() => setNoteFor(null)}
          notes={noteFor.bucket ? (data.series.find((p) => p.bucket === noteFor.bucket)?.notes ?? []) : []}
          defaultDate={noteFor.bucket ? bucketDay(noteFor.bucket) : null}
          withTime={g === 'hour'}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

/** First day of a bucket label (YYYY-MM-DD, YYYY-MM-DDTHH:00 or YYYY-MM). */
function bucketDay(b: string) {
  return b.length === 7 ? `${b}-01` : b.slice(0, 10);
}
