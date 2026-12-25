import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DashboardSkeleton } from '../components/Skeleton';
import { Glyph } from '../components/Glyph';
import { navigate } from '../App';
import { GoalsPanel } from '../components/GoalsPanel';
import { OverviewCard } from '../components/OverviewCard';
import { Panel, renderLabel } from '../components/Panel';
import { Toolbar } from '../components/Toolbar';
import { VisitorModal } from '../components/VisitorModal';
import { WhenNear } from '../components/WhenNear';
import type { Overview, Site } from '../lib/api';
import { DashContext, type Dash } from '../lib/context';
import { fmtMoney } from '../lib/format';
import { lazyPart } from '../lib/lazyPart';
import { COMPARE_PREF, overviewUrl, PANELS } from '../lib/panels';
import { usePref } from '../lib/prefs';
import { useApi } from '../lib/useApi';
import { useQueryState } from '../lib/useQueryState';

// The globe pulls in a map library, so it's only downloaded when opened.
const LiveView = lazyPart(() => import('../components/LiveView').then((m) => m.default));
const BotAnalytics = lazyPart(() => import('../components/BotAnalytics').then((m) => m.BotAnalytics));

const FILTER_LABELS: Record<string, { label: string; dim: string }> = {
  channel: { label: 'Channel', dim: 'channel' },
  source: { label: 'Referrer', dim: 'source' },
  utm_campaign: { label: 'Campaign', dim: 'campaign' },
  utm_term: { label: 'Keyword', dim: 'keyword' },
  utm_source: { label: 'UTM source', dim: 'utm_source' },
  utm_medium: { label: 'UTM medium', dim: 'utm_medium' },
  ref: { label: 'Ref', dim: 'ref' },
  country: { label: 'Country', dim: 'country' },
  region: { label: 'Region', dim: 'region' },
  city: { label: 'City', dim: 'city' },
  browser: { label: 'Browser', dim: 'browser' },
  os: { label: 'OS', dim: 'os' },
  device: { label: 'Device', dim: 'device' },
  page: { label: 'Visited page', dim: 'page' },
  entry_page: { label: 'Entry page', dim: 'entry_page' },
  hostname: { label: 'Hostname', dim: 'hostname' },
  goal: { label: 'Completed goal', dim: 'goal' },
};

export function Dashboard({ siteId }: { siteId: string }) {
  const { data: sites, loading } = useApi<Site[]>('/api/sites');
  const site = sites?.find((s) => s.id === siteId);
  // A site added elsewhere isn't in the remembered list yet: wait for the fresh one before saying it doesn't exist.
  if (!sites || (!site && loading)) return <DashboardSkeleton />;
  if (!site) {
    return (
      <div className="p-10 text-center">
        Site not found.{' '}
        <button className="underline" onClick={() => navigate('/')}>
          Back to websites
        </button>
      </div>
    );
  }
  return <DashboardView key={site.id} site={site} sites={sites!} base={`/api/sites/${site.id}`} />;
}

/** The public, read-only dashboard behind a shared link (/share/<token>). No sign-in. */
export function SharedDashboard({ token }: { token: string }) {
  const base = `/api/share/${token}`;
  const { data, error } = useApi<Pick<Site, 'id' | 'name' | 'domain' | 'timezone' | 'currency' | 'created_at'>>(`${base}/site`);
  const site = useMemo<Site | null>(() => (data ? { ...data, api_key: '', dodo_webhook_secret: null } : null), [data]);
  useEffect(() => {
    if (data) document.title = `${data.name} analytics | Minilytics`;
  }, [data]);
  if (error) {
    return (
      <div className="mx-auto max-w-md px-4 py-24 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">This dashboard isn't shared</h1>
        <p className="mt-3 text-stone-600">The link is wrong, or its owner turned sharing off.</p>
      </div>
    );
  }
  if (!site) return <DashboardSkeleton />;
  return <DashboardView site={site} base={base} shared />;
}

function DashboardView({ site, sites, base, shared = false }: { site: Site; sites?: Site[]; base: string; shared?: boolean }) {
  const siteId = site.id;
  const [q, update] = useQueryState(shared ? `share_${siteId}` : siteId);
  const [reloadKey, setReloadKey] = useState(0);
  const [visitor, setVisitor] = useState<string | null>(null);
  const [live, setLive] = useState(() => new URLSearchParams(window.location.search).get('live') === '1');
  // The toolbar sticks to the top; a 1px sentinel above it tells us when the page has scrolled under it.
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  // "M" opens the live map, like DataFast.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key.toLowerCase() === 'm' && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(t.tagName)) setLive(true);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting));
    io.observe(el);
    // The bar shrinks once stuck. Scroll anchoring would compensate for that by scrolling back up,
    // un-sticking the bar and snapping short scrolls back to the top, so it's off on this page.
    const root = document.documentElement;
    root.style.overflowAnchor = 'none';
    return () => {
      io.disconnect();
      root.style.overflowAnchor = '';
    };
  }, []);
  // The previous-period line costs an extra query, so it's only asked for while it's shown.
  const [compare, setCompare] = usePref(COMPARE_PREF, false);
  const [chartKey, setChartKey] = useState(0);
  const { data: overview, loading, stale } = useApi<Overview>(overviewUrl(base, q, compare), reloadKey + chartKey);

  const addFilter = useCallback((key: string, value: string) => update({ filters: { ...q.filters, [key]: value } }), [q.filters, update]);
  const removeFilter = (key: string) => {
    const { [key]: _, ...rest } = q.filters;
    update({ filters: rest });
  };

  // A public link never opens visitor profiles: they're personal data.
  const openVisitor = useCallback(
    (id: string) => {
      if (!shared) setVisitor(id);
    },
    [shared],
  );

  const dash: Dash = useMemo(() => {
    const decimals = overview?.decimals ?? 2;
    return {
      site,
      base,
      shared,
      q,
      reloadKey,
      decimals,
      money: (minor, compact) => fmtMoney(minor, site.currency, decimals, compact),
      addFilter,
      openVisitor,
    };
  }, [site, base, shared, q, reloadKey, overview?.decimals, addFilter, openVisitor]);

  return (
    <DashContext.Provider value={dash}>
      <div className="mx-auto max-w-[1480px] px-3 pb-6 sm:px-6 lg:pb-10">
        <div ref={sentinel} className="h-px" aria-hidden />
        <div
          className={`sticky top-0 z-40 -mx-3 border-b bg-paper/90 px-3 backdrop-blur transition-[padding,border-color] duration-200 motion-reduce:transition-none sm:-mx-6 sm:px-6 ${
            stuck ? 'border-stone-200 py-2' : 'border-transparent pb-0 pt-6 lg:pt-10'
          }`}
        >
          <Toolbar
            compact={stuck}
            site={site}
            sites={sites}
            q={q}
            update={update}
            overview={overview}
            onRefresh={() => setReloadKey((k) => k + 1)}
            onLive={() => setLive(true)}
            loading={loading}
          />

          {Object.keys(q.filters).length > 0 && (
            <div className={`${stuck ? 'mt-2' : 'mt-4'} flex flex-wrap items-center gap-2`}>
              {Object.entries(q.filters).map(([k, v]) => (
                <span key={k} className="flex items-center gap-2 rounded-xl border border-stone-200 bg-surface py-1 pl-3 pr-1 text-sm shadow-card">
                  <span className="text-stone-500">{FILTER_LABELS[k]?.label ?? k} is</span>
                  <span className="flex items-center gap-1.5 font-medium">{renderLabel(FILTER_LABELS[k]?.dim ?? k, { label: v || null })}</span>
                  <button className="flex h-6 w-6 items-center justify-center rounded-lg text-stone-400 transition-colors hover:bg-stone-100 hover:text-ink" onClick={() => removeFilter(k)} aria-label="Remove filter">
                    <Glyph name="x" size={14} />
                  </button>
                </span>
              ))}
              <button className="text-sm text-stone-500 underline-offset-2 hover:underline" onClick={() => update({ filters: {} })}>
                Clear all
              </button>
            </div>
          )}
        </div>

        <div className="mt-6">
          <OverviewCard
            data={overview}
            stale={stale}
            onLive={() => setLive(true)}
            compare={compare}
            setCompare={setCompare}
            onChanged={() => setChartKey((k) => k + 1)}
          />
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          {PANELS.map((tabs) => (
            <Panel key={tabs[0].dim} tabs={tabs} />
          ))}
        </div>

        <div className="mt-6">
          <GoalsPanel totalVisitors={overview?.current.visitors ?? 0} />
        </div>

        {/* At the bottom of the page and heavy to read, so it's only asked for once someone scrolls near it. */}
        <WhenNear className="min-h-[5.5rem]">
          <Suspense fallback={<div className="min-h-[5.5rem]" />}>
            <BotAnalytics key={site.id} />
          </Suspense>
        </WhenNear>

        <p className="mt-8 text-center text-xs text-stone-400">
          Times in {site.timezone} · Revenue in {site.currency} ·{' '}
          {shared ? (
            <a className="underline-offset-2 hover:underline" href="https://minilytics.app" target="_blank" rel="noopener">
              Powered by Minilytics
            </a>
          ) : (
            <button className="underline-offset-2 hover:underline" onClick={() => navigate(`/site/${site.id}/settings`)}>
              Settings & install
            </button>
          )}
        </p>
      </div>
      {live && (
        <Suspense fallback={<div className="fixed inset-0 z-50 bg-[#070b1a]" />}>
          <LiveView onClose={() => setLive(false)} />
        </Suspense>
      )}
      {!shared && <VisitorModal key={visitor ?? 'none'} visitorId={visitor} onClose={() => setVisitor(null)} />}
    </DashContext.Provider>
  );
}
