import type { CSSProperties } from 'react';

// Loading placeholders shaped like the content they stand for. The sheen moving across them only runs with
// the dashboard's animations on (styles.css, .ml-motion .ml-skel).

export function Skel({ className = '', style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden className={`ml-skel block rounded-md bg-zinc-100 ${className}`} style={style} />;
}

/** The KPI tiles: label, value, change. */
export function KpiSkeleton({ className = '' }: { className?: string }) {
  return (
    <div className={`px-4 py-4 sm:px-5 sm:py-5 ${className}`}>
      <Skel className="h-3 w-16" />
      <Skel className="mt-3 h-6 w-24 sm:h-7" />
      <Skel className="mt-3 h-3 w-10" />
    </div>
  );
}

// Fixed heights, so the placeholder chart doesn't change shape between renders.
const BARS = [38, 52, 44, 61, 47, 70, 58, 66, 49, 74, 63, 81, 68, 57, 72, 64, 85, 76, 69, 88, 79, 72, 90, 83];

/** A chart's worth of soft bars over the axis line. */
export function ChartSkeleton() {
  return (
    <div className="flex h-full flex-col justify-end gap-3 px-2 pb-6 sm:px-10" role="status" aria-label="Loading chart">
      <div className="flex h-3/4 items-end gap-[1.5%]">
        {BARS.map((h, i) => (
          <Skel key={i} className="flex-1 rounded-t-md rounded-b-none opacity-70" style={{ height: `${h}%` }} />
        ))}
      </div>
      <Skel className="h-px w-full rounded-none" />
    </div>
  );
}

/** Breakdown rows: a label and a value, bars getting shorter like a real ranking. */
export function RowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="space-y-1.5" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-10 items-center gap-3 rounded-xl px-3">
          <Skel className="h-4 w-4 shrink-0 rounded" />
          <Skel className="h-3" style={{ width: `${Math.max(22, 62 - i * 8)}%` }} />
          <Skel className="ml-auto h-3 w-10" />
        </div>
      ))}
    </div>
  );
}

/** The sparkline area of a website card. */
export function SparkSkeleton() {
  return (
    <div className="mt-3 flex h-20 items-end gap-1">
      {BARS.map((h, i) => (
        <Skel key={i} className="flex-1 rounded-sm opacity-70" style={{ height: `${h * 0.9}%` }} />
      ))}
    </div>
  );
}

/** A whole website card, for before the list of sites has loaded. */
export function SiteCardSkeleton() {
  return (
    <div className="card p-4 shadow-none" role="status" aria-label="Loading website">
      <div className="flex items-center gap-3">
        <Skel className="h-5 w-5 rounded-full" />
        <Skel className="h-4 w-28" />
      </div>
      <SparkSkeleton />
      <Skel className="mt-4 h-3 w-40" />
    </div>
  );
}

/** The whole site dashboard, for the moment before the site itself is known. */
export function DashboardSkeleton() {
  return (
    <div className="mx-auto max-w-[1480px] px-3 pb-6 pt-6 sm:px-6 lg:pt-10" role="status" aria-label="Loading dashboard">
      <div className="flex flex-wrap gap-2">
        {[36, 120, 170, 90, 70, 36].map((w, i) => (
          <Skel key={i} className="h-9 rounded-lg" style={{ width: w }} />
        ))}
      </div>
      <div className="card mt-6 overflow-hidden shadow-none">
        <div className="grid grid-cols-2 border-b border-zinc-100 sm:grid-cols-4 lg:grid-cols-7">
          {Array.from({ length: 7 }, (_, i) => (
            <KpiSkeleton key={i} className={i === 6 ? 'col-span-2 lg:col-span-1' : ''} />
          ))}
        </div>
        <div className="h-[23.75rem] pt-8">
          <ChartSkeleton />
        </div>
      </div>
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {Array.from({ length: 2 }, (_, i) => (
          <div key={i} className="card p-4 shadow-none sm:p-5">
            <div className="flex items-center justify-between pb-4">
              <Skel className="h-8 w-56 rounded-xl" />
              <Skel className="h-3 w-14" />
            </div>
            <RowsSkeleton rows={7} />
          </div>
        ))}
      </div>
    </div>
  );
}
