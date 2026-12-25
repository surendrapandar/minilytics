import { qs, type Query } from './api';
import { prefetch } from './cache';
import { loadPref } from './prefs';
import { readQuery } from './useQueryState';

export interface TabDef {
  label: string;
  dim: string;
  /** Session filter applied when a row is clicked (omit for non-filterable tabs). */
  filter?: string;
}

/** The breakdown cards of a site's dashboard. */
export const PANELS: TabDef[][] = [
  [
    { label: 'Channel', dim: 'channel', filter: 'channel' },
    { label: 'Referrer', dim: 'source', filter: 'source' },
    { label: 'Campaign', dim: 'campaign', filter: 'utm_campaign' },
    { label: 'Keyword', dim: 'keyword', filter: 'utm_term' },
  ],
  [
    { label: 'Country', dim: 'country', filter: 'country' },
    { label: 'Region', dim: 'region', filter: 'region' },
    { label: 'City', dim: 'city', filter: 'city' },
  ],
  [
    { label: 'Page', dim: 'page', filter: 'page' },
    { label: 'Entry page', dim: 'entry_page', filter: 'entry_page' },
    { label: 'Exit link', dim: 'exit_link' },
    { label: 'Hostname', dim: 'hostname', filter: 'hostname' },
  ],
  [
    { label: 'Browser', dim: 'browser', filter: 'browser' },
    { label: 'OS', dim: 'os', filter: 'os' },
    { label: 'Device', dim: 'device', filter: 'device' },
  ],
];

/** Where each card remembers its open tab, and the chart whether it compares. */
export const tabPref = (tabs: TabDef[]) => `ml_tab_${tabs[0].dim}`;
export const COMPARE_PREF = 'ml_chart_compare';

export const overviewUrl = (base: string, q: Query, compare: boolean) => `${base}/overview?${qs(q, compare ? { compare: 1 } : {})}`;
export const breakdownUrl = (base: string, q: Query, dim: string) => `${base}/breakdown?${qs(q, { dim })}`;

/**
 * Asks for everything at the top of a site's dashboard at once, before the page itself has loaded: the list of
 * websites, the chart and the cards, as they were last left. The page then finds these requests already on their way.
 */
export function preloadDashboard(siteId: string) {
  const base = `/api/sites/${siteId}`;
  const q = readQuery(siteId);
  prefetch('/api/sites');
  prefetch(overviewUrl(base, q, loadPref(COMPARE_PREF, false)));
  for (const tabs of PANELS) {
    const saved = loadPref(tabPref(tabs), tabs[0].dim);
    prefetch(breakdownUrl(base, q, tabs.some((t) => t.dim === saved) ? saved : tabs[0].dim));
  }
}
