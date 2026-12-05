import { usePref } from '../lib/prefs';
import { ChartSkeleton, KpiSkeleton } from './Skeleton';
import { useEffect, useMemo, useState } from 'react';
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { persona } from '../../shared/names';
import type { ChartNote, Kpis, Overview, SeriesPoint } from '../lib/api';
import { NoteIcon, NotesModal } from './ChartNotes';
import { Avatar } from './Icons';
import { useDash } from '../lib/context';
import { bucketLabel, fmtDuration, fmtNumber, fmtPct } from '../lib/format';
import { useChartAnim, useCountUp } from '../lib/motion';

type Metric = 'visitors' | 'revenue';

/** True below Tailwind's sm breakpoint, kept in sync as the window resizes. */
function useNarrow() {
  const query = '(max-width: 639px)';
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** The smallest 1/2/2.5/5 × 10ⁿ at or above v (at least 1). */
function niceStep(v: number) {
  if (!(v > 1)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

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
  loading = false,
  onLive,
  compare,
  setCompare,
  onChanged,
}: {
  data: Overview | null;
  /** A new period/filter is loading: the old figures stay, dimmed. */
  loading?: boolean;
  onLive: () => void;
  compare: boolean;
  setCompare: (on: boolean) => void;
  /** Notes were added or removed; reload the overview. */
  onChanged: () => void;
}) {
  const { money, openVisitor, shared } = useDash();
  const anim = useChartAnim();
  const [noteFor, setNoteFor] = useState<{ bucket: string | null } | null>(null);
  const points = data?.series.length ?? 0;
  const narrow = useNarrow();
  // Smaller avatars on a phone, where 30 days share ~330px.
  const customerDot = useMemo(() => makeCustomerDot(narrow ? 16 : points > 45 ? 18 : 24, openVisitor), [narrow, points, openVisitor]);
  const hasNotes = !!data?.series.some((p) => p.notes.length);
  const [hidden, setHidden] = usePref<Record<Metric, boolean>>('ml_chart_hidden', { visitors: false, revenue: false });
  const c = data?.current;
  const p = data?.previous;

  const convDigits = c && c.conversionRate >= 0.1 ? 0 : 2;
  const kpis: { key: keyof Kpis; label: string; fmt: (n: number) => string; invert?: boolean; metric?: Metric; dot?: string }[] = c
    ? [
        { key: 'visitors', label: 'Visitors', fmt: fmtNumber, metric: 'visitors', dot: 'bg-visitors' },
        { key: 'revenue', label: 'Revenue', fmt: (n) => money(n, true), metric: 'revenue', dot: 'bg-revenue' },
        { key: 'conversionRate', label: 'Conversion rate', fmt: (n) => fmtPct(n, convDigits) },
        { key: 'revenuePerVisitor', label: 'Revenue/visitor', fmt: (n) => money(n) },
        { key: 'bounceRate', label: 'Bounce rate', fmt: (n) => fmtPct(n), invert: true },
        { key: 'avgDuration', label: 'Session time', fmt: fmtDuration },
      ]
    : [];

  const g = data?.range.granularity ?? 'day';

  return (
    <div className="card overflow-hidden shadow-none">
      <div className="grid grid-cols-2 divide-y divide-zinc-100 border-b border-zinc-100 sm:grid-cols-4 sm:divide-y-0 lg:grid-cols-7 lg:divide-x lg:divide-zinc-100">
        {kpis.map((k) => (
          <button
            key={k.key}
            className={`group/kpi px-4 py-4 text-left sm:px-5 sm:py-5 transition-colors ${k.metric ? 'hover:bg-zinc-50/80 active:bg-zinc-100/80' : 'cursor-default'}`}
            onClick={() => k.metric && setHidden((h) => ({ ...h, [k.metric!]: !h[k.metric!] }))}
            title={k.metric ? (hidden[k.metric] ? 'Show on chart' : 'Hide from chart') : undefined}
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
              <CountUp value={c![k.key]} fmt={k.fmt} />
            </div>
            <div className="mt-2">
              <Change cur={c![k.key]} prev={p![k.key]} invert={k.invert} />
            </div>
          </button>
        ))}
        {data && (
          <button className="col-span-2 px-4 py-4 text-left transition-colors hover:bg-zinc-50/80 sm:px-5 sm:py-5 lg:col-span-1" onClick={onLive} title="Open the live map (M)">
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

      <div className={`h-[23.75rem] px-2 pb-4 pt-2 transition-opacity duration-300 sm:px-5 ${loading && data ? 'opacity-50' : ''}`}>
        {!data && <ChartSkeleton />}
        {data && (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data.series} margin={{ top: hasNotes ? 36 : 14, right: 5, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="vis" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#6366f1" stopOpacity={0.25} />
                  <stop offset="100%" stopColor="#6366f1" stopOpacity={0.0} />
                </linearGradient>
                <clipPath id="ml-avatar-clip" clipPathUnits="objectBoundingBox">
                  <circle cx="0.5" cy="0.5" r="0.5" />
                </clipPath>
              </defs>
              <CartesianGrid vertical={false} stroke="rgb(var(--zinc-100))" strokeDasharray="3 3" />
              <XAxis
                dataKey="bucket"
                tickFormatter={(b) => bucketLabel(b, g)}
                tick={{ fill: 'rgb(var(--zinc-500))', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                minTickGap={28}
              />
              <YAxis
                yAxisId="v"
                tick={{ fill: 'rgb(var(--zinc-500))', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={40}
                allowDecimals={false}
                tickFormatter={(v) => fmtNumber(v)}
              />
              <YAxis
                yAxisId="r"
                orientation="right"
                tick={{ fill: 'rgb(var(--zinc-500))', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={50}
                tickFormatter={(v) => money(v, true)}
                hide={hidden.revenue}
                // Headroom keeps revenue bars in the lower part of the chart, under the visitors line.
                // Four even steps up to a round number, so the ticks read 0 / 500 / 1,000… rather than ending on 1,227.
                domain={[0, (max: number) => niceStep((max * 1.6) / 4) * 4]}
                tickCount={5}
              />
              <Tooltip
                cursor={{ fill: 'rgba(99, 102, 241, 0.04)' }}
                // Glides from point to point, quicker than recharts' default 400ms.
                animationDuration={220}
                animationEasing="ease-out"
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const d = payload[0].payload as SeriesPoint;
                  return (
                    <div className="card min-w-[200px] max-w-[280px] rounded-xl border-zinc-200 bg-surface/95 px-3.5 py-2.5 text-xs shadow-lg backdrop-blur">
                      <div className="mb-2 font-semibold text-zinc-900">{bucketLabel(d.bucket, g, true)}</div>
                      <Row color="bg-indigo-500" label="Visitors" value={fmtNumber(d.visitors)} />
                      {compare && d.prevVisitors != null && (
                        <Row
                          color="bg-zinc-400"
                          label={d.prevBucket ? `Visitors (${bucketLabel(d.prevBucket, g, true)})` : 'Previous'}
                          value={fmtNumber(d.prevVisitors)}
                        />
                      )}
                      <Row color="bg-zinc-300" label="Pageviews" value={fmtNumber(d.pageviews)} />
                      <Row color="bg-emerald-500" label="Revenue" value={money(d.revenue)} />
                      {d.payments > 0 && <Row color="bg-emerald-200" label="Payments" value={String(d.payments)} />}
                      {d.customers.length > 0 && (
                        <div className="mt-2 space-y-1 border-t border-zinc-100 pt-2">
                          {d.customers.map((cu) => (
                            <div key={cu.id} className="flex items-center gap-2">
                              <Avatar id={cu.id} size={18} />
                              <span className="min-w-0 flex-1 truncate text-zinc-700">{cu.name ?? persona(cu.id).name}</span>
                              <span className="font-medium text-emerald-600">{money(cu.amount)}</span>
                            </div>
                          ))}
                          {d.customerCount > d.customers.length && (
                            <div className="text-zinc-400">+{d.customerCount - d.customers.length} more</div>
                          )}
                        </div>
                      )}
                      {d.notes.length > 0 && (
                        <div className="mt-2 space-y-1 border-t border-zinc-100 pt-2">
                          {d.notes.map((n) => (
                            <div key={n.id} className="flex items-start gap-2">
                              <NoteIcon icon={n.icon} size={14} />
                              <span className="min-w-0 flex-1 break-words text-zinc-700">{n.text}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }}
              />
              {!hidden.revenue && (
                <Bar yAxisId="r" dataKey="revenue" fill="#10b981" radius={[3, 3, 0, 0]} maxBarSize={32} {...anim.bar} />
              )}
              {compare && (
                <Line
                  yAxisId="v"
                  type="monotone"
                  dataKey="prevVisitors"
                  stroke="rgb(var(--zinc-400))"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  dot={false}
                  activeDot={false}
                  {...anim.line}
                />
              )}
              {!hidden.visitors && (
                <Area
                  yAxisId="v"
                  type="monotone"
                  dataKey="visitors"
                  stroke="#6366f1"
                  strokeWidth={2}
                  fill="url(#vis)"
                  dot={customerDot}
                  activeDot={{ r: 4, fill: '#6366f1', stroke: 'rgb(var(--surface))', strokeWidth: 2 }}
                  {...anim.line}
                />
              )}
              {hidden.visitors && !hidden.revenue && (
                // With the visitors line hidden, the avatars sit on top of the revenue bars instead.
                <Line yAxisId="r" dataKey="revenue" stroke="none" dot={customerDot} activeDot={false} {...anim.bar} legendType="none" />
              )}
              {data.series
                .filter((p) => p.notes.length)
                .map((p) => (
                  <ReferenceLine
                    key={p.bucket}
                    x={p.bucket}
                    yAxisId="v"
                    stroke="rgb(var(--zinc-300))"
                    strokeDasharray="3 3"
                    label={<NoteMarker notes={p.notes} onOpen={() => setNoteFor({ bucket: p.bucket })} />}
                  />
                ))}
            </ComposedChart>
          </ResponsiveContainer>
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

/** Icon(s) at the top of a note's dashed line. Recharts passes the line's position as `viewBox`. */
function NoteMarker({ notes, onOpen, viewBox }: { notes: ChartNote[]; onOpen: () => void; viewBox?: { x: number; y: number } }) {
  if (!viewBox) return null;
  const size = 26;
  return (
    <foreignObject x={viewBox.x - size / 2} y={viewBox.y - size - 6} width={size + 12} height={size + 4} style={{ overflow: 'visible' }}>
      <button
        onClick={onOpen}
        title={notes.map((n) => n.text).join('\n')}
        aria-label={`Notes: ${notes.map((n) => n.text).join(', ')}`}
        className="relative flex items-center justify-center rounded-md border border-zinc-200 bg-surface shadow-sm transition hover:border-zinc-400"
        style={{ width: size, height: size }}
      >
        <NoteIcon icon={notes[0].icon} size={16} />
        {notes.length > 1 && (
          <span className="absolute -right-2 -top-2 rounded-full bg-zinc-900 px-1 text-[0.5625rem] font-semibold leading-[14px] text-paper">
            {notes.length}
          </span>
        )}
      </button>
    </foreignObject>
  );
}

/** Builds the dot renderer that puts the paying customers' avatars on the chart line. */
function makeCustomerDot(size: number, onOpen: (visitorId: string) => void) {
  return function CustomerDot(props: { cx?: number; cy?: number; payload?: SeriesPoint; index?: number }) {
    const { cx, cy, payload, index } = props;
    if (cx == null || cy == null || !payload?.customerCount) return <g key={`cd-${index}`} />;
    const first = payload.customers[0];
    const p = persona(first.id);
    const r = size / 2;
    const extra = payload.customerCount - 1;
    return (
      <g
        key={`cd-${index}`}
        transform={`translate(${cx}, ${cy})`}
        style={{ cursor: first.visitor ? 'pointer' : 'default' }}
        onClick={() => first.visitor && onOpen(first.visitor)}
      >
        <circle r={r + 2} fill="rgb(var(--surface))" />
        <circle r={r} fill={p.color} />
        <image href={p.avatar} x={-r} y={-r} width={size} height={size} clipPath="url(#ml-avatar-clip)" />
        {extra > 0 && (
          <g transform={`translate(${r * 0.85}, ${-r * 0.85})`}>
            <circle r={size < 18 ? 6.5 : 8} fill="rgb(var(--zinc-900))" stroke="rgb(var(--surface))" strokeWidth={1.5} />
            <text textAnchor="middle" dy="0.35em" fontSize={size < 18 ? (extra > 9 ? 6 : 7) : extra > 9 ? 7 : 8} fontWeight={700} fill="rgb(var(--paper))">
              +{extra > 99 ? '99' : extra}
            </text>
          </g>
        )}
      </g>
    );
  };
}

function Row({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-6 py-0.5">
      <span className="flex items-center gap-2 text-stone-500">
        <span className={`h-2.5 w-2.5 rounded-sm ${color}`} />
        {label}
      </span>
      <span className="font-medium">{value}</span>
    </div>
  );
}
