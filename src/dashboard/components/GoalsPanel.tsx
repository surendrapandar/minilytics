import { useState } from 'react';
import { usePref } from '../lib/prefs';
import { api, qs, type BreakdownRow } from '../lib/api';
import { displayName } from '../../shared/names';
import { useDash } from '../lib/context';
import { tf, useT } from '../lib/i18n';
import { countryName, fmtAgo, fmtDateTime, fmtDuration, fmtNumber, fmtPaidIn, fmtPct } from '../lib/format';
import { useApi } from '../lib/useApi';
import { Avatar, BrowserIcon, DeviceIcon, Flag, OSIcon, SourceIcon } from './Icons';

type Tab = 'goal' | 'funnel' | 'user' | 'journey';

export function GoalsPanel({ totalVisitors }: { totalVisitors: number }) {
  const t = useT();
  const [tab, setTab] = usePref<Tab>('ml_tab_goals', 'journey');
  const [search, setSearch] = useState('');
  return (
    <div className="card p-4 border border-zinc-200/80 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="tabs">
          {(['goal', 'funnel', 'user', 'journey'] as const).map((tb) => (
            <button key={tb} className={`tab capitalize ${tab === tb ? 'tab-active' : ''}`} onClick={() => setTab(tb)}>
              {tb === 'journey' ? t('goals.journey') : tb === 'user' ? t('goals.users') : tb === 'goal' ? t('goals.goals') : t('goals.funnel')}
            </button>
          ))}
        </div>
        {(tab === 'user' || tab === 'journey') && (
          <input className="input max-w-[220px]" placeholder={t('common.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
        )}
      </div>
      {tab === 'goal' && <Goals totalVisitors={totalVisitors} />}
      {tab === 'funnel' && <Funnels />}
      {tab === 'user' && <Users search={search} />}
      {tab === 'journey' && <Journey search={search} />}
    </div>
  );
}

function Goals({ totalVisitors }: { totalVisitors: number }) {
  const t = useT();
  const { site, q, reloadKey, money, addFilter } = useDash();
  const { data } = useApi<BreakdownRow[]>(`/api/sites/${site.id}/breakdown?${qs(q, { dim: 'goal' })}`, reloadKey);
  if (!data) return <div className="h-40 animate-pulse" />;
  if (!data.length)
    return (
      <div className="p-8 text-center text-sm text-stone-500">
        {t('goals.noGoals1')} <code className="rounded bg-stone-100 px-1">data-ml-goal="signup_click"</code> {t('goals.noGoals2')}{' '}
        <code className="rounded bg-stone-100 px-1">window.minilytics('goal', 'signup')</code>.
      </div>
    );
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-stone-500">
          <th className="px-3 pb-2 font-medium">{t('goals.goals')}</th>
          <th className="pb-2 text-right font-medium">{t('common.visitors')}</th>
          <th className="pb-2 text-right font-medium">{t('goals.completions')}</th>
          <th className="pb-2 text-right font-medium">{t('panel.conversion')}</th>
          <th className="px-3 pb-2 text-right font-medium">{t('common.revenue')}</th>
        </tr>
      </thead>
      <tbody>
        {data.map((g) => (
          <tr key={g.label} className="cursor-pointer border-t border-stone-100 hover:bg-stone-50" onClick={() => addFilter('goal', g.label ?? '')} title={t('goals.filterByGoal')}>
            <td className="px-3 py-2.5 font-medium">🎯 {g.label}</td>
            <td className="py-2.5 text-right">{fmtNumber(g.visitors)}</td>
            <td className="py-2.5 text-right">{fmtNumber(g.pageviews ?? 0)}</td>
            <td className="py-2.5 text-right">{totalVisitors ? fmtPct(g.visitors / totalVisitors, 1) : '—'}</td>
            <td className="px-3 py-2.5 text-right">{money(g.revenue)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface FunnelDef {
  id: string;
  name: string;
  steps: { type: 'page' | 'goal'; value: string }[];
}

function Funnels() {
  const t = useT();
  const { site, q, reloadKey } = useDash();
  const [version, setVersion] = useState(0);
  const { data: funnels } = useApi<FunnelDef[]>(`/api/sites/${site.id}/funnels`, version);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const current = funnels?.find((f) => f.id === selected) ?? funnels?.[0];
  const { data: stats } = useApi<(FunnelDef['steps'][0] & { visitors: number })[]>(
    current ? `/api/sites/${site.id}/funnels/${current.id}/stats?${qs(q)}` : null,
    reloadKey + version,
  );

  if (!funnels) return <div className="h-40 animate-pulse" />;
  if (creating || !funnels.length)
    return (
      <FunnelForm
        onDone={(id) => {
          setCreating(false);
          if (id) setSelected(id);
          setVersion((v) => v + 1);
        }}
        canCancel={funnels.length > 0}
      />
    );

  const top = stats?.[0]?.visitors || 0;
  return (
    <div className="px-3 pb-3">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select className="input w-auto py-1.5" value={current?.id} onChange={(e) => setSelected(e.target.value)}>
          {funnels.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <button className="btn py-1.5" onClick={() => setCreating(true)}>
          + New funnel
        </button>
        {current && (
          <button
            className="btn py-1.5 text-red-600"
            onClick={async () => {
              if (!confirm(tf('goals.deleteFunnelQ', { name: current.name }))) return;
              await api(`/api/sites/${site.id}/funnels/${current.id}`, { method: 'DELETE' });
              setSelected(null);
              setVersion((v) => v + 1);
            }}
          >
            {t('common.delete')}
          </button>
        )}
      </div>
      <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${Math.max(1, stats?.length ?? 1)}, minmax(0, 1fr))` }}>
        {stats?.map((s, i) => {
          const pct = top ? s.visitors / top : 0;
          const prev = i ? stats[i - 1].visitors : s.visitors;
          return (
            <div key={i} className="min-w-0">
              <div className="flex h-48 items-end rounded-xl bg-stone-50">
                <div className="w-full rounded-xl bg-visitors/70 transition-all" style={{ height: `${Math.max(pct * 100, 2)}%` }} />
              </div>
              <div className="mt-2 truncate text-sm font-medium" title={s.value}>
                {i + 1}. {s.type === 'goal' ? '🎯 ' : ''}
                {s.value}
              </div>
              <div className="text-sm text-stone-600">
                {tf('goals.funnelVisitors', { n: fmtNumber(s.visitors), pct: fmtPct(pct) })}
              </div>
              {i > 0 && <div className="text-xs text-red-500">{tf('goals.dropOff', { pct: prev ? fmtPct(1 - s.visitors / prev) : '0%' })}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FunnelForm({ onDone, canCancel }: { onDone: (id?: string) => void; canCancel: boolean }) {
  const t = useT();
  const { site } = useDash();
  const [name, setName] = useState(t('goals.funnelNameDefault'));
  const [steps, setSteps] = useState<FunnelDef['steps']>([
    { type: 'page', value: '/' },
    { type: 'page', value: '/pricing' },
    { type: 'goal', value: 'checkout' },
  ]);
  const [error, setError] = useState('');
  const set = (i: number, patch: Partial<FunnelDef['steps'][0]>) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <form
      className="max-w-xl space-y-3 px-3 pb-3"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const f = await api<FunnelDef>(`/api/sites/${site.id}/funnels`, { method: 'POST', json: { name, steps } });
          onDone(f.id);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <p className="text-sm text-stone-500">{t('goals.stepsNote')}</p>
      <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('goals.funnelName')} />
      {steps.map((s, i) => (
        <div key={i} className="flex gap-2">
          <select className="input w-28" value={s.type} onChange={(e) => set(i, { type: e.target.value as 'page' | 'goal' })}>
            <option value="page">{t('goals.stepPage')}</option>
            <option value="goal">{t('goals.stepGoal')}</option>
          </select>
          <input className="input" value={s.value} onChange={(e) => set(i, { value: e.target.value })} placeholder={s.type === 'page' ? '/pricing' : 'signup'} />
          <button type="button" className="btn px-3" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} disabled={steps.length <= 2}>
            ✕
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <button type="button" className="btn" onClick={() => setSteps((s) => [...s, { type: 'page', value: '' }])} disabled={steps.length >= 10}>
          {t('goals.addStep')}
        </button>
        <button className="btn-dark">{t('goals.saveFunnel')}</button>
        {canCancel && (
          <button type="button" className="btn" onClick={() => onDone()}>
            {t('common.cancel')}
          </button>
        )}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </form>
  );
}

function VisitorCell({ id, name, email, country, city, device, os, browser, badge }: Record<string, any>) {
  return (
    <div className="flex items-center gap-3">
      <Avatar id={id} size={44} />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{displayName(id, name, email)}</span>
          {badge}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-stone-500">
          <span className="flex items-center gap-1">
            <Flag cc={country} size={15} /> {city ? `${city}, ` : ''}
            {countryName(country)}
          </span>
          <span className="flex items-center gap-1">
            <DeviceIcon name={device} size={15} /> {device}
          </span>
          <span className="flex items-center gap-1">
            <OSIcon name={os} size={15} /> {os}
          </span>
          <span className="flex items-center gap-1">
            <BrowserIcon name={browser} size={15} /> {browser}
          </span>
        </div>
      </div>
    </div>
  );
}

function matches(r: Record<string, any>, search: string) {
  if (!search) return true;
  const s = search.toLowerCase();
  return ['name', 'email', 'pay_email', 'pay_name', 'source', 'country', 'city', 'visitor_id', 'utm_campaign', 'ref'].some((k) =>
    String(r[k] ?? '').toLowerCase().includes(s),
  );
}

function ShowAll({ total, shown, onClick }: { total: number; shown: number; onClick: () => void }) {
  const t = useT();
  if (total <= shown) return null;
  return (
    <button className="mx-auto mt-3 block text-xs font-semibold uppercase tracking-wider text-stone-500 hover:text-ink" onClick={onClick}>
      {tf('goals.showAll', { n: total })}
    </button>
  );
}

const MATCH_LABELS: Record<string, string> = {
  return_page: 'goals.byReturn',
  customer: 'goals.byPayment',
  email: 'goals.byEmail',
  timing: 'goals.byTiming',
};

function Journey({ search }: { search: string }) {
  const t = useT();
  const { site, q, reloadKey, money, openVisitor } = useDash();
  const [all, setAll] = useState(false);
  const [version, setVersion] = useState(0);
  const [rematch, setRematch] = useState<string | null>(null);
  const [reasons, setReasons] = useState<{ id: string; name: string | null; matched: boolean; reason: string | null }[]>([]);
  const { data } = useApi<any[]>(`/api/sites/${site.id}/customers?${qs(q)}`, reloadKey + version);
  if (!data) return <div className="h-40 animate-pulse" />;
  if (!data.length)
    return <div className="p-8 text-center text-sm text-stone-500">{t('goals.noPayments')}</div>;
  const unmatched = data.filter((r) => !r.visitor_id).length;
  return (
    <div className="overflow-x-auto">
      {unmatched > 0 && (
        <div className="mx-3 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>
            {tf('goals.notLinked', { n: unmatched })}{' '}
            <a className="underline" href={`/site/${site.id}/settings`}>
              {t('goals.why')}
            </a>
          </span>
          <button
            className="btn py-1.5"
            disabled={rematch === 'working'}
            onClick={async () => {
              setRematch('working');
              const r = await api<{ matched: number; checked: number; details: typeof reasons }>(`/api/sites/${site.id}/rematch`, {
                method: 'POST',
              });
              setRematch(tf('goals.matchedOf', { n: r.matched, m: r.checked }));
              setReasons(r.details ?? []);
              setVersion((v) => v + 1);
            }}
          >
            {rematch === 'working' ? t('goals.matching') : rematch ?? t('goals.tryMatching')}
          </button>
          {reasons.length > 0 && (
            <ul className="w-full space-y-1 border-t border-amber-200 pt-2 text-xs">
              {reasons.map((r) => (
                <li key={r.id}>
                  <b>{r.name ?? r.id}</b>: {r.matched ? t('goals.matched') : t('goals.notMatched')}
                  {r.reason ? ` · ${r.reason}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <table className="w-full min-w-[760px] text-[15px]">
        <thead>
          <tr className="text-left text-sm text-stone-500">
            <th className="px-3 pb-3 font-medium">{t('goals.visitor')}</th>
            <th className="pb-3 font-medium">{t('goals.source')}</th>
            <th className="pb-3 font-medium">{t('goals.spent')}</th>
            <th className="pb-3 font-medium">{t('goals.timeToComplete')}</th>
            <th className="pb-3 font-medium">{t('goals.completedAt')}</th>
          </tr>
        </thead>
        <tbody>
          {data
            .filter((r) => matches(r, search))
            .slice(0, all || search ? undefined : 10)
            .map((r) => (
              <tr
                key={r.id}
                className={`border-t border-stone-100 ${r.visitor_id ? 'cursor-pointer hover:bg-stone-50' : ''}`}
                onClick={() => r.visitor_id && openVisitor(r.visitor_id)}
              >
                <td className="px-3 py-4">
                  <VisitorCell
                    id={r.visitor_id ?? r.id}
                    name={r.name ?? r.pay_name}
                    email={r.email ?? r.pay_email}
                    country={r.country}
                    city={null}
                    device={r.device}
                    os={r.os}
                    browser={r.browser}
                    badge={
                      <span className="rounded-md border border-revenue/30 bg-revenueSoft/50 px-1.5 py-0.5 text-xs text-revenue">
                        {r.renewal ? t('goals.returning') : t('goals.customer')}
                      </span>
                    }
                  />
                </td>
                <td className="py-4">
                  {r.session_id ? (
                    <div className="flex items-center gap-2">
                      <SourceIcon source={r.source} domain={r.referrer_domain} />
                      <div>
                        <div>{r.source}</div>
                        {(r.utm_campaign || r.ref) && <div className="text-xs text-stone-500">{r.utm_campaign || r.ref}</div>}
                        {r.matched_by && r.matched_by !== 'metadata' && (
                          <div className="text-xs text-stone-400" title={t('goals.matchedByTitle')}>
                            {tf('goals.matchedBy', { label: MATCH_LABELS[r.matched_by] ? t(MATCH_LABELS[r.matched_by]) : r.matched_by })}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <span className="text-stone-400" title={t('goals.notAttributedTitle')}>
                      {t('goals.notAttributed')}
                    </span>
                  )}
                </td>
                <td className="py-4 font-medium">
                  {money(r.amount)}
                  {fmtPaidIn(r) && (
                    <div className="text-xs font-normal text-stone-500" title={tf('goals.paidInTitle', { currency: r.original_currency })}>
                      {tf('goals.paidIn', { amount: fmtPaidIn(r) ?? '' })}
                    </div>
                  )}
                </td>
                <td className="py-4">
                  {r.first_seen ? fmtAgo(r.ts - r.first_seen) : '—'}
                  {r.visits > 0 && <div className="text-xs text-stone-500">{r.visits} {r.visits === 1 ? t('goals.visit') : t('goals.visits')}</div>}
                </td>
                <td className="py-4">{fmtDateTime(r.ts, site.timezone)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      {!search && <ShowAll total={data.length} shown={all ? data.length : 10} onClick={() => setAll(true)} />}
    </div>
  );
}

function Users({ search }: { search: string }) {
  const t = useT();
  const { site, q, reloadKey, money, openVisitor } = useDash();
  const [all, setAll] = useState(false);
  const { data } = useApi<any[]>(`/api/sites/${site.id}/visitors?${qs(q)}`, reloadKey);
  if (!data) return <div className="h-40 animate-pulse" />;
  if (!data.length) return <div className="p-8 text-center text-sm text-stone-500">{t('goals.noVisitors')}</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-[15px]">
        <thead>
          <tr className="text-left text-sm text-stone-500">
            <th className="px-3 pb-3 font-medium">{t('goals.visitor')}</th>
            <th className="pb-3 font-medium">{t('goals.source')}</th>
            <th className="pb-3 text-right font-medium">{t('goals.visitsCol')}</th>
            <th className="pb-3 text-right font-medium">{t('goals.pages')}</th>
            <th className="pb-3 text-right font-medium">{t('goals.time')}</th>
            <th className="pb-3 text-right font-medium">{t('goals.spent')}</th>
            <th className="px-3 pb-3 text-right font-medium">{t('goals.lastSeen')}</th>
          </tr>
        </thead>
        <tbody>
          {data
            .filter((r) => matches(r, search))
            .slice(0, all || search ? undefined : 10)
            .map((r) => (
              <tr key={r.visitor_id} className="cursor-pointer border-t border-stone-100 hover:bg-stone-50" onClick={() => openVisitor(r.visitor_id)}>
                <td className="px-3 py-3">
                  <VisitorCell
                    id={r.visitor_id}
                    name={r.name}
                    email={r.email}
                    country={r.country}
                    city={r.city}
                    device={r.device}
                    os={r.os}
                    browser={r.browser}
                    badge={r.spent > 0 ? <span className="rounded-md border border-revenue/30 bg-revenueSoft/50 px-1.5 py-0.5 text-xs text-revenue">{t('goals.customer')}</span> : null}
                  />
                </td>
                <td className="py-3">
                  <div className="flex items-center gap-2">
                    <SourceIcon source={r.source} domain={r.referrer_domain} /> {r.source}
                  </div>
                </td>
                <td className="py-3 text-right">{r.sessions}</td>
                <td className="py-3 text-right">{r.pageviews}</td>
                <td className="py-3 text-right">{fmtDuration(r.duration)}</td>
                <td className="py-3 text-right">{r.spent ? money(r.spent) : '—'}</td>
                <td className="px-3 py-3 text-right text-stone-500">{fmtAgo(Date.now() - r.last_seen)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      {!search && <ShowAll total={data.length} shown={all ? data.length : 10} onClick={() => setAll(true)} />}
    </div>
  );
}
