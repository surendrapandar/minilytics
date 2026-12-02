import { useEffect, useRef, useState, type ReactNode } from 'react';
import { navigate } from '../App';
import type { Overview, Query, Site } from '../lib/api';
import { ThemeToggle } from './ThemeToggle';
import { dayInTz } from '../lib/format';
import { BackButton } from './BackButton';
import { Favicon } from './Icons';

export const PERIODS: { value: string; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '48h', label: 'Last 2 days' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: '12m', label: 'Last 12 months' },
  { value: 'all', label: 'All time' },
];

const GRANULARITIES = [
  { value: 'hour', label: 'Hourly' },
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' },
];

type Granularity = (typeof GRANULARITIES)[number]['value'];

function granularitiesForSpan(span: number): Granularity[] {
  const hour = 3_600_000;
  const day = 24 * hour;
  if (span <= 2 * day + hour) return ['hour'];
  if (span <= 7 * day + hour) return ['hour', 'day'];
  if (span <= 31 * day + hour) return ['day', 'week'];
  if (span <= 120 * day + hour) return ['day', 'week', 'month'];
  if (span <= 400 * day + hour) return ['week', 'month'];
  return ['month'];
}

export function Dropdown({ button, children, align = 'left', className = '' }: { button: ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', on);
    return () => document.removeEventListener('mousedown', on);
  }, [open]);
  return (
    <div className={`relative flex ${className}`} ref={ref}>
      <div className="flex" onClick={() => setOpen((o) => !o)}>
        {button}
      </div>
      {open && (
        <div className={`card absolute top-full z-40 mt-2 min-w-[200px] overflow-hidden p-1 ${align === 'right' ? 'right-0' : 'left-0'}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const Chevron = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-stone-400">
    <path d="m6 9 6 6 6-6" />
  </svg>
);

function itemCls(active: boolean) {
  return `flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-zinc-100 ${active ? 'font-semibold text-zinc-900 bg-zinc-50' : 'text-zinc-600'}`;
}

export function Toolbar({
  site,
  sites,
  q,
  update,
  overview,
  onRefresh,
  onLive,
  loading,
  compact = false,
}: {
  site: Site;
  /** Omitted on a public link: no way back to the owner's websites, and the site name isn't a switcher. */
  sites?: Site[];
  q: Query;
  update: (p: Partial<Query>) => void;
  overview: Overview | null;
  onRefresh: () => void;
  onLive: () => void;
  loading: boolean;
  /** The toolbar is stuck to the top of the page. On phones it then hides the prev/next arrows, granularity, Live and refresh so the bar stays one row. */
  compact?: boolean;
}) {
  const [from, setFrom] = useState(q.from ?? '');
  const [to, setTo] = useState(q.to ?? '');

  const label =
    q.period === 'custom'
      ? q.from === q.to
        ? new Date(q.from + 'T00:00:00Z').toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
        : `${q.from} → ${q.to}`
      : PERIODS.find((p) => p.value === q.period)?.label ?? 'Last 30 days';

  function shift(dir: -1 | 1) {
    if (!overview) return;
    const { from, to } = overview.range;
    const span = Math.max(to - from, 86_400_000);
    const nf = from + dir * span;
    const nt = nf + span - 1;
    if (nf > Date.now()) return;
    update({ period: 'custom', from: dayInTz(nf, site.timezone), to: dayInTz(Math.min(nt, Date.now()), site.timezone) });
  }
  const canForward = overview ? overview.range.to < Date.now() - 60_000 : false;
  const allowedGranularities = granularitiesForSpan(overview ? overview.range.to - overview.range.from : 30 * 86_400_000);
  const requestedGranularity = q.granularity as Granularity | undefined;
  const currentGranularity = requestedGranularity && allowedGranularities.includes(requestedGranularity) ? requestedGranularity : overview?.range.granularity;

  const secondary = compact ? 'max-sm:hidden' : '';

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? 'max-sm:gap-1.5' : ''}`}>
      {!sites && (
        <div className="flex h-9 items-center gap-2 rounded-lg border border-zinc-200 bg-surface px-3 text-xs font-semibold text-zinc-900 shadow-sm">
          <Favicon domain={site.domain} size={18} />
          <span className={`truncate ${compact ? 'max-w-[180px] max-sm:max-w-[96px]' : 'max-w-[180px]'}`}>{site.name}</span>
        </div>
      )}
      {sites && <BackButton to="/" label="" className="btn h-9 w-9 justify-center px-0 text-zinc-600" />}
      {sites && <Dropdown
        button={
          <button className="btn h-9 px-3 text-xs font-semibold text-zinc-900 border-zinc-200">
            <Favicon domain={site.domain} size={18} />
            <span className={`truncate ${compact ? 'max-w-[180px] max-sm:max-w-[96px]' : 'max-w-[180px]'}`}>{site.name}</span>
            <Chevron />
          </button>
        }
      >
        {(close) => (
          <>
            {sites.map((s) => (
              <button
                key={s.id}
                className={itemCls(s.id === site.id)}
                onClick={() => {
                  close();
                  // Switching sites replaces the history entry, so the browser's back button returns to the
                  // all-websites page rather than stepping through every site viewed.
                  navigate(`/site/${s.id}${window.location.search}`, { replace: true });
                }}
              >
                <Favicon domain={s.domain} size={15} /> {s.name}
              </button>
            ))}
            <div className="my-1 border-t border-zinc-100" />
            <button className={itemCls(false)} onClick={() => navigate(`/site/${site.id}/settings`)}>
              ⚙️ Site settings & install
            </button>
            <button className={itemCls(false)} onClick={() => navigate('/')}>
              ＋ All websites
            </button>
          </>
        )}
      </Dropdown>}

      {/* On phones the date controls get their own full-width row, unless the bar is stuck (then it stays one row). */}
      <div className={`flex h-9 items-stretch justify-between rounded-lg border border-zinc-200 bg-surface shadow-sm ${compact ? '' : 'max-sm:order-last max-sm:flex-1'}`}>
        <button className={`rounded-l-lg px-2.5 text-base text-zinc-500 hover:bg-zinc-50 transition-colors ${secondary}`} onClick={() => shift(-1)} aria-label="Previous period">
          ‹
        </button>
        <Dropdown
          align={compact ? 'right' : 'left'}
          button={
            <button className={`flex h-full items-center gap-1.5 border-x border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 transition-colors ${compact ? 'max-sm:rounded-lg max-sm:border-x-0' : ''}`}>
              {label} <Chevron />
            </button>
          }
        >
          {(close) => (
            <>
              {PERIODS.map((p) => (
                <button
                  key={p.value}
                  className={itemCls(q.period === p.value)}
                  onClick={() => {
                    close();
                    update({ period: p.value, granularity: undefined });
                  }}
                >
                  {p.label}
                </button>
              ))}
              <div className="my-1 border-t border-stone-100" />
              <form
                className="space-y-2 p-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!from || !to) return;
                  close();
                  update({ period: 'custom', from, to: to < from ? from : to, granularity: undefined });
                }}
              >
                <div className="text-xs font-medium text-stone-500">Custom range</div>
                <input type="date" className="input py-1.5" value={from} onChange={(e) => setFrom(e.target.value)} />
                <input type="date" className="input py-1.5" value={to} onChange={(e) => setTo(e.target.value)} />
                <button className="btn-dark w-full py-1.5">Apply</button>
              </form>
            </>
          )}
        </Dropdown>
        <button
          className={`rounded-r-xl px-3 text-xl text-stone-500 hover:bg-stone-50 disabled:opacity-30 ${secondary}`}
          onClick={() => shift(1)}
          disabled={!canForward}
          aria-label="Next period"
        >
          ›
        </button>
      </div>

      <div className={`flex ${secondary}`}>
      <Dropdown
        align="right"
        button={
          <button className="btn h-9 px-3 text-xs font-medium text-zinc-700">
            {GRANULARITIES.find((g) => g.value === currentGranularity)?.label ?? 'Daily'} <Chevron />
          </button>
        }
      >
        {(close) =>
          GRANULARITIES.filter((g) => allowedGranularities.includes(g.value)).map((g) => (
            <button
              key={g.value}
              className={itemCls(currentGranularity === g.value)}
              onClick={() => {
                close();
                update({ granularity: g.value });
              }}
            >
              {g.label}
            </button>
          ))
        }
      </Dropdown>
      </div>

      <button className={`btn h-9 px-3 text-xs font-medium text-zinc-700 ${secondary}`} onClick={onLive} title="Live map (M)">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
      </button>

      <button className={`btn h-9 w-9 px-0 text-zinc-600 ${secondary}`} onClick={onRefresh} aria-label="Refresh">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={loading ? 'animate-spin' : ''}>
          <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      </button>

      <ThemeToggle className={`btn h-9 w-9 px-0 text-zinc-600 ${secondary}`} />
    </div>
  );
}
