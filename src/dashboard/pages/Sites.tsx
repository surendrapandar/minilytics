import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshButton } from '../components/RefreshButton';
import { Skel, SiteCardSkeleton, SparkSkeleton } from '../components/Skeleton';
import { navigate, useMe } from '../App';
import { ConnectAI } from '../components/ConnectAI';
import { Favicon } from '../components/Icons';
import { Glyph } from '../components/Glyph';
import { Logo } from '../components/Logo';
import { Modal } from '../components/Modal';
import { Dropdown } from '../components/Toolbar';
import { CurrencySelect, TimezoneSelect } from '../components/SiteFields';
import { Area, Bar, ComposedChart, ResponsiveContainer, YAxis } from 'recharts';
import { currencyDecimals } from '../../shared/currency';
import { api, greetName, type Site, type SiteSpark } from '../lib/api';
import { fmtMoney, fmtNumber } from '../lib/format';
import { useChartAnim, useCountUp } from '../lib/motion';
import { preloadDashboard } from '../lib/panels';
import { usePref } from '../lib/prefs';
import { ThemeSegmented } from '../components/ThemeToggle';
import { useApi } from '../lib/useApi';

const PERIODS = [
  { value: '24h', label: 'last 24 hours' },
  { value: '7d', label: 'last 7 days' },
  { value: '30d', label: 'last 30 days' },
  { value: '90d', label: 'last 90 days' },
];
const AUTO_REFRESH_MS = 60_000;
const MENU_ITEM = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.8125rem] text-zinc-700 transition-colors hover:bg-zinc-100';

/** Good morning / afternoon / evening, by the browser's clock. */
function greeting() {
  const h = new Date().getHours();
  return h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 18 ? 'Good afternoon' : 'Good evening';
}

export function Sites() {
  const { me } = useMe();
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [period, setPeriod] = usePref('ml_sites_period', '30d');
  const [reloadKey, setReloadKey] = useState(0);
  // The minute-by-minute refresh skips the previous period (it barely moves, and reading it again costs as much as
  // the current one): the change shown keeps the figures from the last full load. A click on refresh or a new
  // period loads everything again.
  const [auto, setAuto] = useState(false);
  const { data: sites, loading: loadingSites, error: sitesError } = useApi<Site[]>('/api/sites', reloadKey);
  const { data: raw, loading: loadingSparks, stale, error: sparksError } = useApi<RawSpark[]>(
    `/api/sites-overview?period=${period}${auto ? '&prev=0' : ''}`,
    reloadKey,
    { key: `/api/sites-overview?period=${period}`, merge: keepPrevious },
  );
  const sparks = useMemo(() => raw?.map((s): SiteSpark => ({ ...s, prevVisitors: s.prevVisitors ?? 0, prevRevenue: s.prevRevenue ?? 0 })) ?? null, [raw]);
  const reload = () => (setAuto(false), setReloadKey((k) => k + 1));
  const pickPeriod = (p: string) => (setAuto(false), setPeriod(p));
  const loading = loadingSites || loadingSparks;
  // Arranging: the websites are dragged (or moved with the arrows) into the order wanted, saved on Done.
  const [arranging, setArranging] = useState(false);
  const [order, setOrder] = useState<string[] | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const savedOrder = useRef<string[] | null>(null);
  const shown = useMemo(() => {
    if (!sites || !order) return sites;
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...sites].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  }, [sites, order]);
  const startArranging = () => {
    savedOrder.current = order;
    setOrder(shown?.map((s) => s.id) ?? null);
    setOrderError(null);
    setArranging(true);
  };
  const cancelArranging = () => (setOrder(savedOrder.current), setArranging(false));
  async function saveOrder() {
    if (!order) return setArranging(false);
    setSavingOrder(true);
    setOrderError(null);
    try {
      await api('/api/sites-order', { method: 'PUT', json: { ids: order } });
      setArranging(false);
    } catch (e) {
      setOrderError(`Couldn't save the order: ${(e as Error).message}`);
    } finally {
      setSavingOrder(false);
    }
  }
  const move = (id: string, to: number) => setOrder((o) => o && moveId(o, id, to));
  // Dragging follows the pointer (mouse anywhere on a card, touch on its handle so the page still scrolls)
  // and moves the card into the slot of whichever card is under it.
  const [dragging, setDragging] = useState<string | null>(null);
  const onDragStart = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    if (e.pointerType !== 'mouse' && !(e.target as HTMLElement).closest('[data-drag-handle]')) return;
    if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
    e.preventDefault();
    setDragging(id);
  };
  // Followed on the window: React moves the dragged card's node as the order changes, which would drop a pointer capture.
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-site-id]')?.dataset.siteId;
      if (over && over !== dragging) setOrder((o) => o && moveId(o, dragging, o.indexOf(over)));
    };
    const onEnd = () => setDragging(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  }, [dragging]);
  const loadError = sitesError ? `Couldn't load your websites: ${sitesError}` : sparksError ? `Couldn't load the latest numbers: ${sparksError}` : null;

  useEffect(() => {
    if (sites && !sites.length) setAdding(true);
  }, [sites]);

  // Keep the numbers fresh while the page sits open.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      setAuto(true);
      setReloadKey((k) => k + 1);
    }, AUTO_REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    window.dispatchEvent(new Event('ml:logout'));
  }

  const bySite = new Map(sparks?.map((s) => [s.id, s]));
  // The name set on the account page (or the Google first name); without one, the greeting just says hello.
  const name = greetName(me.user);
  const toMain = useMainCurrency(sites, sparks);
  const totalVisitors = sparks?.reduce((n, s) => n + s.visitors, 0) ?? 0;
  const allRevenue = sparks && sites ? sparks.map((s) => ({ currency: sites.find((x) => x.id === s.id)?.currency ?? 'USD', amount: s.revenue })) : undefined;
  const prevRevenue = sparks && sites ? sparks.map((s) => ({ currency: sites.find((x) => x.id === s.id)?.currency ?? 'USD', amount: s.prevRevenue })) : undefined;
  const prevVisitors = sparks?.reduce((n, s) => n + s.prevVisitors, 0) ?? 0;
  const prevLabel = (PERIODS.find((p) => p.value === period)?.label ?? 'last 30 days').replace(/^last/, 'previous');

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:py-12">
      <div className="flex items-center justify-between">
        <Logo />
        {/* One account menu holds every action, so the header stays one row; adding a website is also the last tile of the grid. */}
        <Dropdown
          align="right"
          button={
            <button className="flex items-center gap-2 rounded-full py-1 pl-1 pr-2.5 text-sm text-zinc-700 transition-colors hover:bg-zinc-100" aria-label="Account menu" title="Account">
              {me.hosted && me.user?.avatar ? (
                <img src={me.user.avatar} alt="" className="h-7 w-7 rounded-full" referrerPolicy="no-referrer" />
              ) : (
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-700" aria-hidden>
                  {name ? name.charAt(0).toUpperCase() : <Glyph name="user" size={14} />}
                </span>
              )}
              <span className="max-w-[140px] truncate font-medium max-sm:hidden">{name || 'Account'}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-zinc-400" aria-hidden>
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          }
        >
          {(close) => (
            <div className="min-w-[220px]">
              {me.hosted && me.user && (
                <>
                  <button className={MENU_ITEM} onClick={() => (close(), navigate('/billing'))}>
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-zinc-900">{me.user.email}</span>
                      <span className="block text-zinc-500">Plan & billing</span>
                    </span>
                  </button>
                  <div className="my-1 border-t border-zinc-100" />
                </>
              )}
              <button className={MENU_ITEM} onClick={() => (close(), navigate('/account'))}>
                <Glyph name="sliders" size={15} className="text-zinc-400" /> Account settings
              </button>
              <div className="my-1 border-t border-zinc-100" />
              <button className={MENU_ITEM} onClick={() => (close(), setAdding(true))}>
                <Glyph name="plus" size={15} className="text-zinc-400" /> Add a website
              </button>
              <button className={MENU_ITEM} onClick={() => (close(), setConnecting(true))} title="Ask Claude, ChatGPT or Cursor about your analytics">
                <Glyph name="sparkles" size={15} className="text-zinc-400" /> Connect AI
              </button>
              <ThemeSegmented />
              <div className="my-1 border-t border-zinc-100" />
              <button className={MENU_ITEM} onClick={logout}>
                <Glyph name="logOut" size={15} className="text-zinc-400" /> Log out
              </button>
            </div>
          )}
        </Dropdown>
      </div>

      {/* The refresh button stays beside the sentence, at the top on a phone (where the sentence wraps), at the bottom otherwise. */}
      <div className="mt-8 flex items-start justify-between gap-3 sm:mt-12 sm:items-end">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
            {greeting()}
            {name && `, ${name}`}
          </h1>
          {/* The period is picked inside the sentence. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-1 text-[0.9375rem] text-zinc-500">
            <span>
              <b className="font-semibold tabular-nums text-zinc-900">{sparks ? <CountUp value={totalVisitors} fmt={fmtNumber} /> : <Skel className="inline-block h-3.5 w-12 align-middle" />}</b>{' '}
              {totalVisitors === 1 ? 'visitor' : 'visitors'} and{' '}
              <b className="font-semibold tabular-nums text-zinc-900">
                <Revenue parts={allRevenue} toMain={toMain} />
              </b>{' '}
              in revenue
            </span>
            {/* "over the" stays on the same line as the period it introduces. */}
            <span className="flex items-center gap-x-1 whitespace-nowrap">
            over the
            <Dropdown
              button={
                <button className="flex items-center gap-0.5 border-b border-dashed border-zinc-400 font-medium text-zinc-900 transition-colors hover:border-zinc-900">
                  {PERIODS.find((p) => p.value === period)?.label ?? period}
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-zinc-400" aria-hidden>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              }
            >
              {(close) =>
                PERIODS.map((p) => (
                  <button key={p.value} className={`${MENU_ITEM} ${period === p.value ? 'font-semibold text-zinc-900' : ''}`} onClick={() => (close(), pickPeriod(p.value))}>
                    {p.label.replace(/^last/, 'Last')}
                    {period === p.value && <Glyph name="check" size={14} className="ml-auto text-zinc-500" />}
                  </button>
                ))
              }
            </Dropdown>
            </span>
          </div>
          {sparks && <PeriodChange visitors={[totalVisitors, prevVisitors]} revenue={[allRevenue, prevRevenue]} toMain={toMain} label={prevLabel} />}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {sites && sites.length > 1 && !arranging && (
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
              onClick={startArranging}
              aria-label="Arrange websites"
              title="Arrange websites"
            >
              <Glyph name="arrowUpDown" size={15} />
            </button>
          )}
          <RefreshButton
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 shrink-0"
            onClick={reload}
            loading={loading}
            title="Refresh (also every minute)"
          />
        </div>
      </div>

      {arranging && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-surface px-4 py-3">
          <p className="text-sm text-zinc-600">
            Drag the websites into the order you want{' '}
            <span className="max-sm:hidden">(or use the arrows)</span>
            <span className="sm:hidden">by their handle, or use the arrows</span>.
          </p>
          <div className="flex items-center gap-2">
            <button className="btn" onClick={cancelArranging} disabled={savingOrder}>
              Cancel
            </button>
            <button className="btn-dark" onClick={saveOrder} disabled={savingOrder}>
              {savingOrder ? 'Saving…' : 'Done'}
            </button>
          </div>
          {orderError && (
            <p role="alert" className="w-full text-sm text-red-600">
              {orderError}
            </p>
          )}
        </div>
      )}

      {loadError && (
        <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {loadError}
        </p>
      )}

      {/* Cards rise in one after the other; the numbers dim while a new period loads. */}
      <div className={`mt-8 grid grid-cols-1 gap-6 transition-opacity duration-150 sm:grid-cols-2 lg:grid-cols-3 ${stale ? 'opacity-50' : ''}`}>
        {!sites && !loadError && Array.from({ length: 3 }, (_, i) => <SiteCardSkeleton key={i} />)}
        {sites && sites.length > 1 && <AllSitesCard sites={sites} sparks={sparks} toMain={toMain} prevLabel={prevLabel} />}
        {shown?.map((s, i) => {
          const spark = bySite.get(s.id);
          const delay = { animationDelay: `${(i + (shown.length > 1 ? 1 : 0)) * 60}ms` };
          const body = (
            <>
              <div className="flex items-center gap-3">
                <Favicon domain={s.domain} size={20} />
                <div className="min-w-0 flex-1 truncate text-base font-semibold text-zinc-900">{s.name}</div>
                {!!spark?.online && <Online n={spark.online} />}
                {arranging ? (
                  <span className="flex shrink-0 items-center gap-0.5 text-zinc-400" data-no-drag>
                    <ArrangeArrow dir="left" label={`Move ${s.name} earlier`} disabled={i === 0} onClick={() => move(s.id, i - 1)} />
                    <ArrangeArrow dir="right" label={`Move ${s.name} later`} disabled={i === shown.length - 1} onClick={() => move(s.id, i + 1)} />
                  </span>
                ) : (
                  /* Slides in on hover: the card opens the site's dashboard. */
                  <span className="-ml-3 flex w-0 shrink-0 justify-end overflow-hidden text-zinc-400 opacity-0 transition-all duration-200 group-hover:ml-0 group-hover:w-4 group-hover:opacity-100" aria-hidden>
                    <Glyph name="arrowRight" size={16} className="shrink-0" />
                  </span>
                )}
                {arranging && (
                  <span data-drag-handle className="-mr-1 flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center text-zinc-400" aria-hidden>
                    <GripIcon />
                  </span>
                )}
              </div>
              <Sparkline series={spark?.series} />
              <Totals
                visitors={spark?.visitors}
                revenue={spark ? [{ currency: s.currency, amount: spark.revenue }] : undefined}
                prev={spark && { visitors: spark.prevVisitors, revenue: [{ currency: s.currency, amount: spark.prevRevenue }], label: prevLabel }}
                toMain={toMain}
              />
            </>
          );
          return arranging ? (
            <div
              key={s.id}
              data-site-id={s.id}
              onPointerDown={(e) => onDragStart(e, s.id)}
              className={`card select-none p-4 text-left shadow-none transition-[box-shadow,transform,border-color] duration-150 sm:cursor-grab ${
                dragging === s.id ? 'z-10 scale-[1.02] border-zinc-400 shadow-xl sm:cursor-grabbing' : 'border-dashed'
              }`}
            >
              {body}
            </div>
          ) : (
            <button
              key={s.id}
              // Pressing the button already says where this is going: ask for the numbers before the click completes.
              onPointerDown={(e) => e.button === 0 && e.pointerType === 'mouse' && preloadDashboard(s.id)}
              onClick={() => navigate(`/site/${s.id}`)}
              className="ml-rise group card p-4 text-left shadow-none transition duration-200 hover:-translate-y-0.5 hover:border-zinc-300 hover:shadow-lg"
              style={delay}
            >
              {body}
            </button>
          );
        })}
        {sites && !arranging && (
          <button
            onClick={() => setAdding(true)}
            className="ml-rise flex min-h-[11rem] flex-col items-center justify-center gap-2.5 rounded-[20px] border border-dashed border-zinc-300 text-sm font-medium text-zinc-500 transition-colors hover:border-zinc-400 hover:bg-zinc-50/60 hover:text-zinc-900"
            style={{ animationDelay: `${(sites.length + (sites.length > 1 ? 1 : 0)) * 60}ms` }}
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-100">
              <Glyph name="plus" />
            </span>
            {sites.length ? 'Add a website' : 'Add your first website'}
          </button>
        )}
      </div>
      <AddSite open={adding} onClose={() => setAdding(false)} />
      <ConnectAI open={connecting} onClose={() => setConnecting(false)} />
    </div>
  );
}

/** What /api/sites-overview returns: without the previous period when the page refreshes itself. */
type RawSpark = Omit<SiteSpark, 'prevVisitors' | 'prevRevenue'> & Partial<Pick<SiteSpark, 'prevVisitors' | 'prevRevenue'>>;

/** An answer without the previous period keeps the one from the last full load. */
function keepPrevious(kept: RawSpark[] | undefined, next: RawSpark[]): RawSpark[] {
  const before = new Map(kept?.map((s) => [s.id, s]));
  return next.map((s) => ({ ...s, prevVisitors: s.prevVisitors ?? before.get(s.id)?.prevVisitors, prevRevenue: s.prevRevenue ?? before.get(s.id)?.prevRevenue }));
}

/**
 * Revenue from sites in different currencies is shown as one total in the main currency (the one most of
 * the money is in), at today's rate. `convert` returns null for a currency whose rate isn't known (yet);
 * `ready` turns true once the rates are in (at once with a single currency), so charts draw once, converted.
 */
type ToMain = { main: string; ready: boolean; convert: (amount: number, currency: string) => number | null };

function useMainCurrency(sites: Site[] | null, sparks: SiteSpark[] | null): ToMain {
  const byCurrency = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sparks ?? []) {
      const c = sites?.find((x) => x.id === s.id)?.currency ?? 'USD';
      m.set(c, (m.get(c) ?? 0) + s.revenue / 10 ** currencyDecimals(c));
    }
    return m;
  }, [sites, sparks]);
  // Ranked by major units, which is close enough to pick the main currency without a rate.
  const main = [...byCurrency].sort((a, b) => b[1] - a[1])[0]?.[0] ?? sites?.[0]?.currency ?? 'USD';
  const others = [...byCurrency.keys()].filter((c) => c !== main).sort().join(',');
  const [rates, setRates] = useState<Record<string, number>>({});
  // The currencies the rates were last fetched for: until they match, conversions are pending.
  const [ratesFor, setRatesFor] = useState('');
  useEffect(() => {
    if (!others) return;
    let alive = true;
    Promise.all(
      others.split(',').map((c) =>
        api<{ rate: number | null }>(`/api/fx?from=${c}&to=${main}`)
          .then((r) => [c, r.rate] as const)
          .catch(() => [c, null] as const),
      ),
    ).then((list) => {
      if (!alive) return;
      setRates(Object.fromEntries(list.filter(([, r]) => r)) as Record<string, number>);
      setRatesFor(`${main}:${others}`);
    });
    return () => {
      alive = false;
    };
  }, [main, others]);
  return useMemo(
    () => ({
      main,
      ready: !others || ratesFor === `${main}:${others}`,
      convert: (amount, currency) => {
        if (currency === main) return amount;
        const rate = rates[currency];
        return rate ? Math.round((amount / 10 ** currencyDecimals(currency)) * rate * 10 ** currencyDecimals(main)) : null;
      },
    }),
    [main, rates, others, ratesFor],
  );
}

/** One total in the main currency; the per-currency amounts are in the tooltip. Falls back to listing them while a rate is missing. */
function Revenue({ parts, toMain }: { parts?: { currency: string; amount: number }[]; toMain: ToMain }) {
  if (!parts) return <Skel className="inline-block h-3.5 w-12 align-middle" />;
  const byCurrency = new Map<string, number>();
  for (const p of parts) byCurrency.set(p.currency, (byCurrency.get(p.currency) ?? 0) + p.amount);
  const paid = [...byCurrency].filter(([, a]) => a !== 0);
  const fmt = (n: number, c: string) => fmtMoney(n, c, currencyDecimals(c), true);
  if (paid.length <= 1) {
    const [c, a] = paid[0] ?? [parts[0]?.currency ?? toMain.main, 0];
    return <CountUp value={a} fmt={(n) => fmt(n, c)} />;
  }
  const converted = paid.map(([c, a]) => toMain.convert(a, c));
  if (converted.some((v) => v === null)) return <>{paid.map(([c, a]) => fmt(a, c)).join(' + ')}</>;
  const total = converted.reduce<number>((n, v) => n + (v ?? 0), 0);
  return (
    <span className="cursor-help" title={`${paid.map(([c, a]) => fmtMoney(a, c, currencyDecimals(c))).join(' + ')}, converted at today's rate`}>
      <CountUp value={total} fmt={(n) => fmt(n, toMain.main)} />
    </span>
  );
}

/** Every site added together, revenue in the main currency. */
function AllSitesCard({ sites, sparks, toMain, prevLabel }: { sites: Site[]; sparks: SiteSpark[] | null; toMain: ToMain; prevLabel: string }) {
  const currency = useMemo(() => new Map(sites.map((s) => [s.id, s.currency])), [sites]);
  // Computed once per data change: a new array on every render would restart the chart's animation, and
  // waiting for the rates keeps it from drawing unconverted and then jumping to the converted amounts.
  const series = useMemo(
    () =>
      toMain.ready
        ? sparks?.[0]?.series.map((_, i) => ({
            visitors: sparks.reduce((n, s) => n + s.series[i].visitors, 0),
            revenue: sparks.reduce((n, s) => n + (toMain.convert(s.series[i].revenue, currency.get(s.id) ?? 'USD') ?? 0), 0),
          }))
        : undefined,
    [sparks, toMain, currency],
  );
  const online = sparks?.reduce((n, s) => n + s.online, 0) ?? 0;
  return (
    <div className="ml-rise card p-4 shadow-none">
      <div className="flex items-center gap-3">
        <div className="flex -space-x-2">
          {sites.slice(0, 3).map((s) => (
            <span key={s.id} className="rounded-md ring-2 ring-surface">
              <Favicon domain={s.domain} size={20} />
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1 truncate text-base font-semibold">{sites.length} websites</div>
        {!!online && <Online n={online} />}
      </div>
      <Sparkline series={series} />
      <Totals
        visitors={sparks?.reduce((n, s) => n + s.visitors, 0)}
        revenue={sparks?.map((s) => ({ currency: currency.get(s.id) ?? 'USD', amount: s.revenue }))}
        prev={
          sparks && {
            visitors: sparks.reduce((n, s) => n + s.prevVisitors, 0),
            revenue: sparks.map((s) => ({ currency: currency.get(s.id) ?? 'USD', amount: s.prevRevenue })),
            label: prevLabel,
          }
        }
        toMain={toMain}
      />
    </div>
  );
}

/** The ids with `id` moved to index `to` (unchanged when either is out of range). */
function moveId(ids: string[], id: string, to: number) {
  const from = ids.indexOf(id);
  if (from < 0 || to < 0 || to >= ids.length || from === to) return ids;
  const next = ids.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

function ArrangeArrow({ dir, label, disabled, onClick }: { dir: 'left' | 'right'; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      <Glyph name="arrowRight" size={15} className={dir === 'left' ? 'rotate-180' : ''} />
    </button>
  );
}

function GripIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      {[5, 12, 19].flatMap((y) => [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
    </svg>
  );
}

function Online({ n }: { n: number }) {
  return (
    <span className="flex items-center gap-1.5 text-sm text-emerald-600" title={`${n} online now`}>
      <span className="h-2 w-2 animate-pulse rounded-full bg-green-500" />
      {n}
    </span>
  );
}

function Sparkline({ series }: { series?: { visitors: number; revenue: number }[] }) {
  const anim = useChartAnim();
  if (!series) return <SparkSkeleton />;
  return (
    <div className="mt-3 h-20">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6366f1" stopOpacity={0.25} />
              <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis yAxisId="v" hide domain={[0, 'dataMax']} />
          <YAxis yAxisId="r" hide domain={[0, 'dataMax']} />
          <Bar yAxisId="r" dataKey="revenue" fill="#10b981" radius={[2, 2, 0, 0]} maxBarSize={6} {...anim.bar} />
          <Area yAxisId="v" type="monotone" dataKey="visitors" stroke="#6366f1" strokeWidth={2} fill="url(#spark-fill)" {...anim.line} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function CountUp({ value, fmt }: { value: number; fmt: (n: number) => string }) {
  return <>{fmt(useCountUp(value))}</>;
}

type Parts = { currency: string; amount: number }[];

function Totals({ visitors, revenue, prev, toMain }: { visitors?: number; revenue?: Parts; prev?: { visitors: number; revenue: Parts; label: string } | null; toMain: ToMain }) {
  const cur = revenue && moneyTotal(revenue, toMain);
  const before = prev && moneyTotal(prev.revenue, toMain);
  return (
    <div className="mt-3 text-sm tabular-nums text-stone-500">
      {/* Each figure stays with its label and change, so a narrow card wraps at the dot. */}
      <span className="whitespace-nowrap">
        <span className="font-semibold text-ink">{visitors === undefined ? <Skel className="inline-block h-3.5 w-10 align-middle" /> : <CountUp value={visitors} fmt={fmtNumber} />}</span> {visitors === 1 ? 'visitor' : 'visitors'}
        {prev && visitors !== undefined && <Change cur={visitors} prev={prev.visitors} title={`${cap(prev.label)}: ${fmtNumber(prev.visitors)} visitors`} className="ml-1.5" />}
      </span>
      {' · '}
      <span className="whitespace-nowrap">
        <span className="font-semibold text-ink">
          <Revenue parts={revenue} toMain={toMain} />
        </span>{' '}
        revenue
        {cur && before && <Change cur={cur.amount} prev={before.amount} title={`${cap(prev!.label)}: ${fmtMoney(before.amount, cur.currency, currencyDecimals(cur.currency))}`} className="ml-1.5" />}
      </span>
    </div>
  );
}

/** Everything in one currency: as is when there's a single one, converted to the main one otherwise (null while a rate is missing). */
function moneyTotal(parts: Parts, toMain: ToMain): { amount: number; currency: string } | null {
  const currencies = new Set(parts.map((p) => p.currency));
  if (currencies.size <= 1) return { amount: parts.reduce((n, p) => n + p.amount, 0), currency: parts[0]?.currency ?? toMain.main };
  let amount = 0;
  for (const p of parts) {
    const v = toMain.convert(p.amount, p.currency);
    if (v === null) return null;
    amount += v;
  }
  return { amount, currency: toMain.main };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The change against the previous equal span, as on the site dashboard's KPI tiles. Nothing when there's nothing to compare with. */
function Change({ cur, prev, title, className = '' }: { cur: number; prev: number; title: string; className?: string }) {
  if (!(prev > 0)) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const tone = pct > 0 ? 'text-emerald-600' : pct < 0 ? 'text-red-500' : 'text-zinc-400';
  return (
    <span className={`cursor-help whitespace-nowrap text-xs font-medium ${tone} ${className}`} title={title}>
      {Math.abs(pct) > 999 ? '>999' : Math.abs(pct)}% {pct > 0 ? '↑' : pct < 0 ? '↓' : ''}
    </span>
  );
}

/** Under the greeting: how visitors and revenue moved against the previous equal span, all websites together. */
function PeriodChange({ visitors, revenue, toMain, label }: { visitors: [number, number]; revenue: [Parts | undefined, Parts | undefined]; toMain: ToMain; label: string }) {
  const cur = revenue[0] && moneyTotal(revenue[0], toMain);
  const before = revenue[1] && moneyTotal(revenue[1], toMain);
  const showVisitors = visitors[1] > 0;
  const showRevenue = !!cur && !!before && before.amount > 0;
  if (!showVisitors && !showRevenue) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.8125rem] text-zinc-400">
      {showVisitors && (
        <span>
          <Change cur={visitors[0]} prev={visitors[1]} title={`${cap(label)}: ${fmtNumber(visitors[1])} visitors`} /> visitors
        </span>
      )}
      {showVisitors && showRevenue && <span aria-hidden>·</span>}
      {showRevenue && (
        <span>
          <Change cur={cur!.amount} prev={before!.amount} title={`${cap(label)}: ${fmtMoney(before!.amount, cur!.currency, currencyDecimals(cur!.currency))}`} /> revenue
        </span>
      )}
      <span>vs the {label}</span>
    </div>
  );
}

function AddSite({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [domain, setDomain] = useState('');
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [currency, setCurrency] = useState('USD');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const site = await api<Site>('/api/sites', { method: 'POST', json: { domain, name, timezone, currency } });
      navigate(`/site/${site.id}/settings`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add a website" width="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label">Domain</label>
          <input className="input" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} autoFocus />
          <p className="mt-1 text-xs text-stone-500">Subdomains (app.example.com) are tracked under the same site.</p>
        </div>
        <div>
          <label className="label">Name</label>
          <input className="input" placeholder="My SaaS" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Timezone</label>
            <TimezoneSelect value={timezone} onChange={setTimezone} />
          </div>
          <div>
            <label className="label">Revenue currency</label>
            <CurrencySelect value={currency} onChange={setCurrency} />
          </div>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button className="btn-dark w-full" disabled={!domain}>
          Add website
        </button>
      </form>
    </Modal>
  );
}
