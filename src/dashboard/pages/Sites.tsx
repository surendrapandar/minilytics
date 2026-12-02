import { useEffect, useMemo, useState } from 'react';
import { Skel, SiteCardSkeleton, SparkSkeleton } from '../components/Skeleton';
import { Glyph } from '../components/Glyph';
import { navigate, useMe } from '../App';
import { ConnectAI } from '../components/ConnectAI';
import { Favicon } from '../components/Icons';
import { Logo } from '../components/Logo';
import { Modal } from '../components/Modal';
import { RefreshButton } from '../components/RefreshButton';
import { NotificationsModal } from '../components/NotificationsModal';
import { Dropdown } from '../components/Toolbar';
import { CurrencySelect, TimezoneSelect } from '../components/SiteFields';
import { Area, Bar, ComposedChart, ResponsiveContainer, YAxis } from 'recharts';
import { currencyDecimals } from '../../shared/currency';
import { api, type Site, type SiteSpark } from '../lib/api';
import { fmtMoney, fmtNumber } from '../lib/format';
import { useChartAnim, useCountUp } from '../lib/motion';
import { usePref } from '../lib/prefs';
import { setTheme, useTheme } from '../lib/theme';
import { useApi } from '../lib/useApi';

const PERIODS = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: '90d', label: '90d' },
];
const AUTO_REFRESH_MS = 60_000;
const MENU_ITEM = 'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-zinc-700 transition-colors hover:bg-zinc-100';

export function Sites() {
  const { me } = useMe();
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [notifying, setNotifying] = useState(false);
  const dark = useTheme() === 'dark';
  const [period, setPeriod] = usePref('ml_sites_period', '30d');
  const [reloadKey, setReloadKey] = useState(0);
  const { data: sites, loading: loadingSites, error: sitesError } = useApi<Site[]>('/api/sites', reloadKey);
  const { data: sparks, loading: loadingSparks, error: sparksError } = useApi<SiteSpark[]>(`/api/sites-overview?period=${period}`, reloadKey);
  const loading = loadingSites || loadingSparks;
  const loadError = sitesError ? `Couldn't load your websites: ${sitesError}` : sparksError ? `Couldn't load the latest numbers: ${sparksError}` : null;

  useEffect(() => {
    if (sites && !sites.length) setAdding(true);
  }, [sites]);

  // Keep the numbers fresh while the page sits open.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && setReloadKey((k) => k + 1), AUTO_REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    window.dispatchEvent(new Event('ml:logout'));
  }

  const bySite = new Map(sparks?.map((s) => [s.id, s]));
  const toMain = useMainCurrency(sites, sparks);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:py-12">
      <div className="flex items-center justify-between">
        <Logo />
        <div className="flex items-center gap-2">
          <button className="btn max-sm:hidden" onClick={() => setConnecting(true)} title="Ask Claude, ChatGPT or Cursor about your analytics">
            <Glyph name="sparkles" size={15} /> Connect AI
          </button>
          <button className="btn-dark" onClick={() => setAdding(true)}>
            <Glyph name="plus" size={15} /> Add<span className="max-sm:hidden"> website</span>
          </button>
          {/* Everything else in one menu, so the header stays one row on a phone. */}
          <Dropdown
            align="right"
            className="self-stretch"
            button={
              <button className="btn h-full w-9 px-0 text-zinc-600" aria-label="Menu" title="Menu">
                {me.hosted && me.user?.avatar ? (
                  <img src={me.user.avatar} alt="" className="h-6 w-6 rounded-full" referrerPolicy="no-referrer" />
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M4 7h16M4 12h16M4 17h16" />
                  </svg>
                )}
              </button>
            }
          >
            {(close) => (
              <>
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
                <button className={MENU_ITEM} onClick={() => (close(), setNotifying(true))}>
                  <Glyph name="bell" size={15} className="text-zinc-400" /> Notifications
                </button>
                <button className={`${MENU_ITEM} sm:hidden`} onClick={() => (close(), setConnecting(true))}>
                  <Glyph name="sparkles" size={15} className="text-zinc-400" /> Connect AI
                </button>
                <button className={MENU_ITEM} onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
                  <Glyph name={dark ? 'sun' : 'moon'} size={15} className="text-zinc-400" /> {dark ? 'Light mode' : 'Dark mode'}
                </button>
                <div className="my-1 border-t border-zinc-100" />
                <button className={MENU_ITEM} onClick={logout}>
                  <Glyph name="logOut" size={15} className="text-zinc-400" /> Log out
                </button>
              </>
            )}
          </Dropdown>
        </div>
      </div>

      <div className="mt-10 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Your websites</h1>
        <div className="flex items-center gap-2">
          <div className="tabs">
            {PERIODS.map((p) => (
              <button key={p.value} className={`tab ${period === p.value ? 'tab-active' : ''}`} onClick={() => setPeriod(p.value)}>
                {p.label}
              </button>
            ))}
          </div>
          <RefreshButton className="btn h-9 w-9 px-0 text-zinc-600" onClick={() => setReloadKey((k) => k + 1)} loading={loading} title="Refresh (also every minute)" />
        </div>
      </div>

      {loadError && (
        <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {loadError}
        </p>
      )}

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {sites && sites.length > 1 && <AllSitesCard sites={sites} sparks={sparks} toMain={toMain} />}
        {!sites && !loadError && Array.from({ length: 3 }, (_, i) => <SiteCardSkeleton key={i} />)}
        {sites?.map((s, i) => {
          const spark = bySite.get(s.id);
          return (
            <button
              key={s.id}
              onClick={() => navigate(`/site/${s.id}`)}
              // Cards rise into place one after the other.
              style={{ animationDelay: `${(i + (sites.length > 1 ? 1 : 0)) * 60}ms` }}
              className="ml-rise card p-5 text-left border border-zinc-200/80 shadow-sm transition hover:border-zinc-300 hover:shadow-md">
              <div className="flex items-center gap-3">
                <Favicon domain={s.domain} size={22} />
                <div className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-900">{s.name}</div>
                {!!spark?.online && <Online n={spark.online} />}
              </div>
              <Sparkline series={spark?.series} />
              <Totals visitors={spark?.visitors} revenue={spark ? [{ currency: s.currency, amount: spark.revenue }] : undefined} toMain={toMain} />
            </button>
          );
        })}
        {sites && !sites.length && (
          <div className="card col-span-full p-10 text-center text-zinc-400">No websites yet. Add your first one to get a tracking snippet.</div>
        )}
      </div>
      <AddSite open={adding} onClose={() => setAdding(false)} />
      <ConnectAI open={connecting} onClose={() => setConnecting(false)} />
      <NotificationsModal open={notifying} onClose={() => setNotifying(false)} sites={sites ?? []} />
    </div>
  );
}

/**
 * Revenue from sites in different currencies is shown as one total in the main currency (the one most of
 * the money is in), at today's rate. convert() returns null for a currency whose rate isn't known (yet).
 */
/** `ready` turns true once the rates are in (at once with a single currency), so charts draw once, converted. */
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

/** Every site added together, revenue in the main currency (bars included, so they don't add euros to dollars). */
function AllSitesCard({ sites, sparks, toMain }: { sites: Site[]; sparks: SiteSpark[] | null; toMain: ToMain }) {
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
    <div className="ml-rise card p-5">
      <div className="flex items-center gap-3">
        <div className="flex -space-x-2">
          {sites.slice(0, 3).map((s) => (
            <span key={s.id} className="rounded-md ring-2 ring-surface">
              <Favicon domain={s.domain} size={20} />
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1 truncate font-semibold">{sites.length} websites</div>
        {!!online && <Online n={online} />}
      </div>
      <Sparkline series={series} />
      <Totals visitors={sparks?.reduce((n, s) => n + s.visitors, 0)} revenue={sparks?.map((s) => ({ currency: currency.get(s.id) ?? 'USD', amount: s.revenue }))} toMain={toMain} />
    </div>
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
    <div className="mt-4 h-20">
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

function Totals({ visitors, revenue, toMain }: { visitors?: number; revenue?: { currency: string; amount: number }[]; toMain: ToMain }) {
  return (
    <div className="mt-3 text-sm tabular-nums text-stone-500">
      <span className="font-semibold text-ink">{visitors === undefined ? <Skel className="inline-block h-3.5 w-10 align-middle" /> : <CountUp value={visitors} fmt={fmtNumber} />}</span> {visitors === 1 ? 'visitor' : 'visitors'}
      {' · '}
      <span className="font-semibold text-ink">
        <Revenue parts={revenue} toMain={toMain} />
      </span>{' '}
      revenue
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
