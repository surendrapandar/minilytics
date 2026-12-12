import { useEffect, useState, type ReactNode } from 'react';
import { Glyph, type GlyphName } from './Glyph';
import { persona } from '../../shared/names';
import { domainForSource } from '../../shared/sources';
import { flag } from '../lib/format';

const duckDuckGoFavicon = (domain: string) => `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`;
/**
 * Google's favicon service, at the address google.com/s2/favicons redirects to. Skipping that redirect saves a
 * round trip per icon, and it is only cached for 30 minutes (the icon itself for a week): reopening the app after
 * a break redid it for every favicon. google.com/s2 stays as a fallback should this address ever change.
 */
// The site's address goes in as Google's redirect writes it, `http://` and slashes unescaped: escaped, it is not found.
const googleFavicon = (domain: string) =>
  `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=http://${encodeURIComponent(domain).replace(/%2F/gi, '/')}&size=64`;
const googleRedirectFavicon = (domain: string) => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;

/**
 * Neither service says when it doesn't know a site: both send a placeholder image the browser shows like any
 * other (and allow no script to read the status). Their sizes give it away: DuckDuckGo's is always 48×48,
 * Google's 16×16.
 */
const DUCKDUCKGO_PLACEHOLDER = 48;
const GOOGLE_PLACEHOLDER = 16;

/**
 * Whether DuckDuckGo's 48×48 answer is a real favicon (many .ico files hold a 48px frame) or its placeholder.
 * An <object> fires `error` on the placeholder's 404 where an <img> doesn't, in Safari as in Chrome; the icon
 * is already in the browser cache, so it answers in a few milliseconds. Asked once per domain.
 */
const duckDuckGoChecks = new Map<string, Promise<boolean>>();
function duckDuckGoKnows(domain: string): Promise<boolean> {
  let check = duckDuckGoChecks.get(domain);
  if (!check) {
    check = new Promise<boolean>((resolve) => {
      const probe = document.createElement('object');
      const done = (known: boolean) => {
        clearTimeout(timeout);
        probe.remove();
        resolve(known);
      };
      const timeout = setTimeout(() => done(false), 3000);
      probe.type = 'image/x-icon';
      probe.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none';
      probe.setAttribute('aria-hidden', 'true');
      probe.onload = () => done(true);
      probe.onerror = () => done(false);
      probe.data = duckDuckGoFavicon(domain);
      document.body.appendChild(probe);
    });
    duckDuckGoChecks.set(domain, check);
  }
  return check;
}

type FaviconSource = 'duckduckgo' | 'google' | 'google-redirect' | 'none';
const FAVICON_URL: Record<Exclude<FaviconSource, 'none'>, (domain: string) => string> = {
  duckduckgo: duckDuckGoFavicon,
  google: googleFavicon,
  'google-redirect': googleRedirectFavicon,
};

/**
 * A domain's favicon. DuckDuckGo first: its cache picks up a changed favicon sooner than Google's. A 48×48
 * answer may be its placeholder or a real 48px icon: if duckDuckGoKnows says placeholder, Google's is shown
 * instead; a 16×16 one from Google as well means neither knows the site. A page (google.com/chrome, for the Chrome logo) goes to Google only.
 * Google's icon is fetched alongside DuckDuckGo's, so switching costs no extra wait. Not lazy: the icons weigh
 * about 1 KB and lazy loading held back even those on screen. The image stays hidden until it passes, so a
 * placeholder never flashes.
 */
export function Favicon({ domain, size = 18, fallback }: { domain?: string | null; size?: number; fallback?: ReactNode }) {
  const first: FaviconSource = domain?.includes('/') ? 'google' : 'duckduckgo';
  const [state, setState] = useState<{ domain: string; source: FaviconSource; shown: boolean } | null>(null);
  const current = domain && state?.domain === domain ? state : domain ? { domain, source: first, shown: false } : null;
  // Google's icon in the browser cache while DuckDuckGo answers, in case it's needed.
  useEffect(() => {
    if (domain && first === 'duckduckgo') new Image().src = googleFavicon(domain);
  }, [domain, first]);
  if (!current || current.source === 'none') {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded text-stone-400"
        style={{ width: size, height: size, fontSize: size * 0.8 }}
      >
        {fallback ?? <LinkIcon size={size} />}
      </span>
    );
  }
  const { source } = current;
  const next = (to: FaviconSource) => setState({ domain: current.domain, source: to, shown: false });
  return (
    <img
      key={source}
      src={FAVICON_URL[source](current.domain)}
      width={size}
      height={size}
      className="shrink-0 rounded"
      style={current.shown ? undefined : { visibility: 'hidden' }}
      alt=""
      decoding="async"
      onLoad={(e) => {
        const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
        if (source === 'duckduckgo' && w === DUCKDUCKGO_PLACEHOLDER && h === DUCKDUCKGO_PLACEHOLDER) {
          void duckDuckGoKnows(current.domain).then((known) => (known ? setState({ ...current, shown: true }) : next('google')));
        }
        else if (source !== 'duckduckgo' && first === 'duckduckgo' && w === GOOGLE_PLACEHOLDER && h === GOOGLE_PLACEHOLDER) next('none');
        else setState({ ...current, shown: true });
      }}
      onError={() => next(source === 'duckduckgo' ? 'google' : source === 'google' ? 'google-redirect' : 'none')}
    />
  );
}

export function LinkIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}

export function SourceIcon({ source, domain, size }: { source: string | null; domain?: string | null; size?: number }) {
  if (!source || source === 'Direct/None') return <Favicon size={size} />;
  return <Favicon domain={domainForSource(source) ?? domain ?? (source.includes('.') ? source : null)} size={size} />;
}

// Names match the grouped providers in BotAnalytics; unknown/aggregate bots keep initials.
const CRAWLER_LOGOS: Readonly<Record<string, string>> = {
  ChatGPT: 'openai.svg',
  Claude: 'claude-color.svg',
  Perplexity: 'perplexity-color.svg',
  Google: 'google-color.svg',
  Bing: 'bing-color.svg',
  DuckDuckGo: 'duckduckgo.svg',
  Bytespider: 'bytedance-color.svg',
  Baiduspider: 'baidu-color.svg',
  YandexBot: 'yandex.svg',
  Meta: 'meta-color.svg',
  Mistral: 'mistral-color.svg',
  Apple: 'apple.svg',
};

export function CrawlerIcon({ name, size = 22 }: { name: string; size?: number }) {
  const logo = Object.hasOwn(CRAWLER_LOGOS, name) ? CRAWLER_LOGOS[name] : undefined;
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  if (!logo || failedLogo === logo) {
    return <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center text-stone-400"
      style={{ width: size, height: size, fontSize: size * 0.7 }}>{name.slice(0, 2)}</span>;
  }
  return <img src={`/crawlers/${logo}`} width={size} height={size} alt=""
    className="shrink-0 object-contain" onError={() => setFailedLogo(logo)} />;
}

const CHANNEL_GLYPH: Record<string, GlyphName> = {
  Direct: 'link',
  'Organic Search': 'search',
  'Organic Social': 'message',
  AI: 'sparkles',
  Referral: 'arrowUpRight',
  Email: 'mail',
  Paid: 'megaphone',
};
export function ChannelIcon({ channel }: { channel: string | null }) {
  const g = CHANNEL_GLYPH[channel ?? ''];
  return <Favicon fallback={g ? <Glyph name={g} size={15} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />} />;
}

const BROWSER_DOMAINS: Record<string, string> = {
  Chrome: 'google.com/chrome',
  'Chrome WebView': 'android.com',
  Safari: 'apple.com/safari',
  'Mobile Safari': 'apple.com/safari',
  Firefox: 'firefox.com',
  Edge: 'microsoft.com/edge',
  Opera: 'opera.com',
  'Samsung Internet': 'samsung.com',
  Brave: 'brave.com',
  Arc: 'arc.net',
  Vivaldi: 'vivaldi.com',
  Yandex: 'browser.yandex.com',
  DuckDuckGo: 'duckduckgo.com',
  Instagram: 'instagram.com',
  Facebook: 'facebook.com',
  Twitter: 'x.com',
  LinkedIn: 'linkedin.com',
  Threads: 'threads.net',
  TikTok: 'tiktok.com',
  WebKit: 'webkit.org',
};
const OS_DOMAINS: Record<string, string> = {
  'Mac OS': 'apple.com',
  iOS: 'apple.com',
  iPadOS: 'apple.com',
  Windows: 'microsoft.com',
  Android: 'android.com',
  Linux: 'kernel.org',
  'Chrome OS': 'chromeos.google',
};

export function BrowserIcon({ name, size }: { name: string | null; size?: number }) {
  return <Favicon domain={name ? BROWSER_DOMAINS[name] : null} size={size} fallback={<Glyph name="globe" size={Math.round((size ?? 18) * 0.85)} />} />;
}
export function OSIcon({ name, size }: { name: string | null; size?: number }) {
  return <Favicon domain={name ? OS_DOMAINS[name] : null} size={size} fallback={<Glyph name="monitor" size={Math.round((size ?? 18) * 0.85)} />} />;
}
export function DeviceIcon({ name, size = 18 }: { name: string | null; size?: number }) {
  return <Favicon size={size} fallback={<Glyph name={name === 'Mobile' ? 'phone' : name === 'Tablet' ? 'tablet' : 'monitor'} size={Math.round(size * 0.85)} />} />;
}
export function Flag({ cc, size = 18 }: { cc: string | null; size?: number }) {
  return (
    <span className="inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size, fontSize: size * 0.9 }}>
      {flag(cc)}
    </span>
  );
}

/** A friendly, stable avatar per visitor (same visitor id = same face and animal name). */
export function Avatar({ id, size = 40 }: { id: string; size?: number }) {
  const p = persona(id);
  return (
    <img
      src={p.avatar}
      alt=""
      title={p.name}
      width={size}
      height={size}
      className="inline-block shrink-0 rounded-full ring-2 ring-surface"
      style={{ width: size, height: size, background: p.color }}
    />
  );
}
