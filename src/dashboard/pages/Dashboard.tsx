import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BotAnalytics } from '../components/BotAnalytics';
import { navigate } from '../App';
import { GoalsPanel } from '../components/GoalsPanel';
import { OverviewCard } from '../components/OverviewCard';
import { Panel, renderLabel } from '../components/Panel';
import { Toolbar } from '../components/Toolbar';
import { VisitorModal } from '../components/VisitorModal';
import { qs, type Overview, type Site } from '../lib/api';
import { DashContext, type Dash } from '../lib/context';
import { fmtMoney } from '../lib/format';
import { usePref } from '../lib/prefs';
import { tf, useT } from '../lib/i18n';
import { useApi } from '../lib/useApi';
import { useQueryState } from '../lib/useQueryState';

// The globe pulls in a map library, so it's only downloaded when opened.
const LiveView = lazy(() => import('../components/LiveView'));

const FILTER_LABELS: Record<string, { label: string; dim: string }> = {
  channel: { label: 'dash.channel', dim: 'channel' },
  source: { label: 'dash.referrer', dim: 'source' },
  utm_campaign: { label: 'dash.campaign', dim: 'campaign' },
  utm_term: { label: 'dash.keyword', dim: 'keyword' },
  utm_source: { label: 'dash.utmSource', dim: 'utm_source' },
  utm_medium: { label: 'dash.utmMedium', dim: 'utm_medium' },
  ref: { label: 'dash.ref', dim: 'ref' },
  country: { label: 'dash.country', dim: 'country' },
  region: { label: 'dash.region', dim: 'region' },
  city: { label: 'dash.city', dim: 'city' },
  browser: { label: 'dash.browser', dim: 'browser' },
  os: { label: 'dash.os', dim: 'os' },
  device: { label: 'dash.device', dim: 'device' },
  page: { label: 'dash.page', dim: 'page' },
  entry_page: { label: 'dash.entryPage', dim: 'entry_page' },
  hostname: { label: 'dash.hostname', dim: 'hostname' },
  goal: { label: 'dash.goal', dim: 'goal' },
};

export function Dashboard({ siteId }: { siteId: string }) {
  const t = useT();
  const [q, update] = useQueryState(siteId);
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
  const { data: sites } = useApi<Site[]>('/api/sites');
  const site = sites?.find((s) => s.id === siteId);
  const hasSite = !!site;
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
  }, [hasSite]);
  // The previous-period line costs an extra query, so it's only asked for while it's shown.
  const [compare, setCompare] = usePref('ml_chart_compare', false);
  const [chartKey, setChartKey] = useState(0);
  const { data: overview, loading } = useApi<Overview>(
    site ? `/api/sites/${siteId}/overview?${qs(q, compare ? { compare: 1 } : {})}` : null,
    reloadKey + chartKey,
  );

  const addFilter = useCallback((key: string, value: string) => update({ filters: { ...q.filters, [key]: value } }), [q.filters, update]);
  const removeFilter = (key: string) => {
    const { [key]: _, ...rest } = q.filters;
    update({ filters: rest });
  };

  const dash: Dash | null = useMemo(() => {
    if (!site) return null;
    const decimals = overview?.decimals ?? 2;
    return {
      site,
      q,
      reloadKey,
      decimals,
      money: (minor, compact) => fmtMoney(minor, site.currency, decimals, compact),
      addFilter,
      openVisitor: setVisitor,
    };
  }, [site, q, reloadKey, overview?.decimals, addFilter]);

  if (sites && !site) {
    return (
      <div className="p-10 text-center">
        {t('dash.siteNotFound')}{' '}
        <button className="underline" onClick={() => navigate('/')}>
          {t('dash.backToWebsites')}
        </button>
      </div>
    );
  }
  if (!dash || !site) return null;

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
            sites={sites!}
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
                  <span className="text-stone-500">{t(FILTER_LABELS[k]?.label ?? k)} {t('dash.is')}</span>
                  <span className="flex items-center gap-1.5 font-medium">{renderLabel(FILTER_LABELS[k]?.dim ?? k, { label: v || null })}</span>
                  <button className="rounded-lg px-1.5 text-stone-400 hover:bg-stone-100 hover:text-ink" onClick={() => removeFilter(k)} aria-label={t('dash.removeFilter')}>
                    ✕
                  </button>
                </span>
              ))}
              <button className="text-sm text-stone-500 underline-offset-2 hover:underline" onClick={() => update({ filters: {} })}>
                {t('common.clearAll')}
              </button>
            </div>
          )}
        </div>

        <div className="mt-5">
          <OverviewCard
            data={overview}
            onLive={() => setLive(true)}
            compare={compare}
            setCompare={setCompare}
            onChanged={() => setChartKey((k) => k + 1)}
          />
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <Panel
            tabs={[
              { label: 'dash.channel', dim: 'channel', filter: 'channel' },
              { label: 'dash.referrer', dim: 'source', filter: 'source' },
              { label: 'dash.campaign', dim: 'campaign', filter: 'utm_campaign' },
              { label: 'dash.keyword', dim: 'keyword', filter: 'utm_term' },
            ]}
          />
          <Panel
            tabs={[
              { label: 'dash.country', dim: 'country', filter: 'country' },
              { label: 'dash.region', dim: 'region', filter: 'region' },
              { label: 'dash.city', dim: 'city', filter: 'city' },
            ]}
          />
          <Panel
            tabs={[
              { label: 'dash.page', dim: 'page', filter: 'page' },
              { label: 'dash.entryPage', dim: 'entry_page', filter: 'entry_page' },
              { label: 'dash.exitLink', dim: 'exit_link' },
              { label: 'dash.hostname', dim: 'hostname', filter: 'hostname' },
            ]}
          />
          <Panel
            tabs={[
              { label: 'dash.browser', dim: 'browser', filter: 'browser' },
              { label: 'dash.os', dim: 'os', filter: 'os' },
              { label: 'dash.device', dim: 'device', filter: 'device' },
            ]}
          />
        </div>

        <div className="mt-5">
          <GoalsPanel totalVisitors={overview?.current.visitors ?? 0} />
        </div>

        <BotAnalytics key={site.id} />

        <p className="mt-8 text-center text-xs text-stone-400">
          {tf('dash.timesIn', { tz: site.timezone, currency: site.currency })}{' '}
          <button className="underline-offset-2 hover:underline" onClick={() => navigate(`/site/${site.id}/settings`)}>
            {t('dash.settingsInstall')}
          </button>
        </p>
      </div>
      {live && (
        <Suspense fallback={<div className="fixed inset-0 z-50 bg-[#070b1a]" />}>
          <LiveView onClose={() => setLive(false)} />
        </Suspense>
      )}
      <VisitorModal key={visitor ?? 'none'} visitorId={visitor} onClose={() => setVisitor(null)} />
    </DashContext.Provider>
  );
}
