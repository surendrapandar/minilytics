import { useEffect, useState, type ReactNode } from 'react';
import { BackButton } from '../components/BackButton';
import { Code, CopyButton, CopyField } from '../components/Copy';
import { LanguageSelect } from '../components/LanguageSelect';
import { navigate } from '../App';
import { tf, useT } from '../lib/i18n';
import { Favicon } from '../components/Icons';
import { CurrencySelect, TimezoneSelect } from '../components/SiteFields';
import { BOT_SNIPPET, buildAiPrompt } from '../lib/aiPrompt';
import { api, type Site } from '../lib/api';
import { fmtMoney } from '../lib/format';
import { DatafastImport } from '../components/DatafastImport';
import { POLAR_API_VERSION } from '../../shared/polar';

const DOCS = 'https://github.com/surendrapandar/minilytics#';

function Section({ title, desc, docs, children }: { title: string; desc?: ReactNode; docs?: string; children: ReactNode }) {
  return (
    <section className="card p-6">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {docs && <DocsLink anchor={docs} />}
      </div>
      {desc && <p className="mt-1 text-sm text-stone-500">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function DocsLink({ anchor, children }: { anchor: string; children?: ReactNode }) {
  const t = useT();
  children ??= t('set.docs');
  return (
    <a className="shrink-0 text-sm font-medium text-stone-500 hover:text-ink" href={DOCS + anchor} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function SecretField({ value, configured, onChange, onSave }: { value: string; configured: boolean; onChange: (v: string) => void; onSave: () => void }) {
  const t = useT();
  return (
    <div>
      <div className="flex gap-2">
        <input className="input font-mono" type="password" placeholder="whsec_..." value={value} onChange={(e) => onChange(e.target.value)} />
        <button className="btn-dark" onClick={onSave}>
          {t('common.save')}
        </button>
      </div>
      {configured && <p className="mt-1 text-xs text-emerald-600">{t('set.connected')}</p>}
    </div>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="space-y-5 text-sm">{children}</ol>;
}

function Step({ n, title, children }: { n: number; title: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-stone-100 text-xs font-semibold text-stone-600">{n}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <p>{title}</p>
        {children}
      </div>
    </li>
  );
}

export function Settings({ siteId }: { siteId: string }) {
  const t = useT();
  const [site, setSite] = useState<Site | null>(null);
  const [form, setForm] = useState<Partial<Site>>({});
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const origin = window.location.origin;

  useEffect(() => {
    api<Site>(`/api/sites/${siteId}`).then((s) => {
      setSite(s);
      setForm({
        name: s.name,
        domain: s.domain,
        timezone: s.timezone,
        currency: s.currency,
        dodo_webhook_secret: s.dodo_webhook_secret ?? '',
        dodo_product_ids: s.dodo_product_ids ?? '',
        stripe_webhook_secret: s.stripe_webhook_secret ?? '',
        polar_webhook_secret: s.polar_webhook_secret ?? '',
        polar_product_ids: s.polar_product_ids ?? '',
      });
    });
  }, [siteId]);

  async function save(patch: Partial<Site>, msg = 'Saved') {
    setError('');
    try {
      const s = await api<Site>(`/api/sites/${siteId}`, { method: 'PATCH', json: patch });
      setSite(s);
      if ('polar_webhook_secret' in patch) {
        setForm((current) => ({ ...current, polar_webhook_secret: s.polar_webhook_secret ?? '' }));
      }
      setSaved(msg);
      setTimeout(() => setSaved(''), 2000);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!site) return null;
  const set = (patch: Partial<Site>) => setForm({ ...form, ...patch });

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:py-12">
      <div className="flex items-center justify-between">
        <BackButton fallback={`/site/${site.id}`} />
        <div className="flex items-center gap-2">
          <LanguageSelect />
          <div className="flex items-center gap-2 font-semibold">
            <Favicon domain={site.domain} size={22} /> {site.name}
          </div>
        </div>
      </div>

      <AiSetup site={site} origin={origin} />

      <Section title={t('set.install')} desc={<>{t('set.installDescA')} <code>&lt;head&gt;</code> {t('set.installDescB').replace('{domain}', site.domain)}</>} docs="install-on-a-website">
        <Code label="HTML">{`<script defer data-website-id="${site.id}" src="${origin}/js/script.js"></script>`}</Code>
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer font-medium text-stone-600">{t('set.nextjs')}</summary>
          <div className="mt-3 space-y-3">
            <Code label="app/layout.tsx">{`import Script from 'next/script';

<Script defer data-website-id="${site.id}" src="${origin}/js/script.js" />`}</Code>
            <p className="text-stone-500">{t('set.adBlockers')}</p>
            <Code label="next.config.js">{`async rewrites() {
  return [
    { source: '/stats/script.js', destination: '${origin}/js/script.js' },
    { source: '/stats/event', destination: '${origin}/api/event' },
  ];
}
// then: <script defer data-website-id="${site.id}" data-api="/stats/event" src="/stats/script.js"></script>`}</Code>
          </div>
        </details>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-stone-500">
          <a
            href={`https://${site.domain}/?ml_ignore=true`}
            target="_blank"
            rel="noopener"
            className="rounded-lg border border-stone-300 bg-surface px-3 py-1.5 font-medium text-stone-700 hover:bg-stone-50"
          >
            {tf('set.stopTracking', { domain: site.domain })}
          </a>
          <span>
            {t('set.stopTrackingA')}{' '}
            <code>?ml_ignore=false</code>
            {t('set.stopTrackingB')}
          </span>
        </div>
      </Section>

      <Section title={t('set.goals')} desc={t('set.goalsDesc')} docs="install-on-a-website">
        <Code label="HTML / JS">{`<button data-ml-goal="signup">Get started</button>

window.minilytics('goal', 'signup', { plan: 'pro' });
window.minilytics('identify', { email: user.email, name: user.name });`}</Code>
      </Section>

      <Revenue site={site} origin={origin} form={form} set={set} save={save} onKeyRotated={(api_key) => setSite({ ...site, api_key })} />

      <Section title={t('set.botTitle')} desc={t('set.botDesc')}>
        <p className="mb-2 text-sm text-stone-500">
          1. {t('set.botStep1a')} <code>MINILYTICS_API_KEY</code>{t('set.botStep1b')}
        </p>
        <div className="mb-4">
          <CopyField value={site.api_key} />
        </div>
        <p className="mb-3 text-sm text-stone-500">
          2. {t('set.botStep2')}
        </p>
        <Code label="server middleware">{BOT_SNIPPET(origin)}</Code>
        <p className="mt-3 text-sm text-stone-500">{t('set.botStep3')}</p>
      </Section>

      <LinkBuilder domain={site.domain} />

      <Section
        title={t('set.importTitle')}
        desc={t('set.importDesc')}
      >
        <DatafastImport site={site} onSuccess={() => setSaved('Data imported!')} />
      </Section>

      <Section title={t('set.general')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">{t('sites.name')}</label>
            <input className="input" value={form.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div>
            <label className="label">{t('sites.domain')}</label>
            <input className="input" value={form.domain ?? ''} onChange={(e) => set({ domain: e.target.value })} />
          </div>
          <div>
            <label className="label">{t('sites.timezone')}</label>
            <TimezoneSelect value={form.timezone ?? 'UTC'} onChange={(timezone) => set({ timezone })} />
          </div>
          <div>
            <label className="label">{t('sites.currency')}</label>
            <CurrencySelect value={form.currency ?? 'USD'} onChange={(currency) => set({ currency })} />
          </div>
        </div>
        <button className="btn-dark mt-4" onClick={() => save({ name: form.name, domain: form.domain, timezone: form.timezone, currency: form.currency })}>
          {t('set.saveChanges')}
        </button>
      </Section>

      {(saved || error) && (
        <div className={`fixed bottom-6 left-1/2 -translate-x-1/2 rounded-xl px-4 py-2 text-sm shadow-lg ${error ? 'bg-red-600 text-white' : 'bg-ink text-paper'}`}>
          {error || saved}
        </div>
      )}

      <Section title={t('set.danger')}>
        <button
          className="btn border-red-200 text-red-600"
          onClick={async () => {
            if (prompt(tf('set.deleteSiteQ', { domain: site.domain })) !== site.domain) return;
            await api(`/api/sites/${siteId}`, { method: 'DELETE' });
            navigate('/');
          }}
        >
          {t('set.deleteSite')}
        </button>
      </Section>
    </div>
  );
}

type Provider = 'dodo' | 'stripe' | 'polar' | 'api';

interface RevenueProps {
  site: Site;
  origin: string;
  form: Partial<Site>;
  set: (patch: Partial<Site>) => void;
  save: (patch: Partial<Site>, msg?: string) => Promise<void>;
  onKeyRotated: (key: string) => void;
}

/** Revenue attribution: pick the payment provider, see only its setup. */
function Revenue(props: RevenueProps) {
  const t = useT();
  const { site } = props;
  const [provider, setProvider] = useState<Provider>(() => {
    if (site.dodo_webhook_secret) return 'dodo';
    if (site.stripe_webhook_secret) return 'stripe';
    return site.polar_webhook_secret ? 'polar' : 'dodo';
  });
  const tabs: { id: Provider; label: string; icon: ReactNode; connected?: boolean }[] = [
    { id: 'dodo', label: 'Dodo Payments', icon: <Favicon domain="dodopayments.com" size={18} />, connected: !!site.dodo_webhook_secret },
    { id: 'stripe', label: 'Stripe', icon: <Favicon domain="stripe.com" size={18} />, connected: !!site.stripe_webhook_secret },
    { id: 'polar', label: 'Polar', icon: <Favicon domain="polar.sh" size={18} />, connected: !!site.polar_webhook_secret },
    { id: 'api', label: t('set.otherApi'), icon: <span className="font-mono text-xs text-stone-500">{'{ }'}</span> },
  ];
  return (
    <Section title={t('set.payments')} desc={t('set.paymentsDesc')}>
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tabs.map((tb) => (
          <button
            key={tb.id}
            onClick={() => setProvider(tb.id)}
            className={`relative flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition ${
              provider === tb.id ? 'border-ink bg-stone-50 ring-1 ring-ink' : 'border-stone-200 text-stone-600 hover:bg-stone-50'
            }`}
          >
            {tb.icon}
            <span className="truncate">{tb.label}</span>
            {tb.connected && <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-emerald-500" title={t('set.connectedDot')} />}
          </button>
        ))}
      </div>
      {provider === 'dodo' && <DodoSetup {...props} />}
      {provider === 'stripe' && <StripeSetup {...props} />}
      {provider === 'polar' && <PolarSetup key={site.id} {...props} />}
      {provider === 'api' && <ApiSetup {...props} />}
    </Section>
  );
}

function DodoSetup({ site, origin, form, set, save }: RevenueProps) {
  const t = useT();
  return (
    <>
      <Steps>
        <Step
          n={1}
          title={tf('set.dodoStep1', { a: 'Developer → Webhooks', b: 'payment.succeeded', c: 'refund.succeeded' })}
        >
          <CopyField value={`${origin}/api/webhooks/dodo/${site.id}`} />
        </Step>
        <Step n={2} title={t('set.dodoStep2')}>
          <SecretField
            value={form.dodo_webhook_secret ?? ''}
            configured={!!site.dodo_webhook_secret}
            onChange={(v) => set({ dodo_webhook_secret: v })}
            onSave={() => save({ dodo_webhook_secret: form.dodo_webhook_secret ?? '' }, t('set.dodoConnected'))}
          />
        </Step>
        <Step n={3} title={t('set.dodoStep3')}>
          <Code label="checkout.ts">{`const jar = await cookies(); // next/headers

await dodo.checkoutSessions.create({
  // ...your existing options
  return_url: 'https://${site.domain}/thanks',
  metadata: {
    ml_visitor_id: jar.get('ml_vid')?.value ?? '',
    ml_session_id: jar.get('ml_sid')?.value ?? '',
  },
});`}</Code>
        </Step>
      </Steps>
      <details className="mt-5 text-sm">
        <summary className="cursor-pointer font-medium text-stone-600">{t('set.otherProducts')}</summary>
        <p className="mt-2 text-stone-500">{t('set.otherProductsDesc')}</p>
        <div className="mt-2 flex gap-2">
          <input
            className="input font-mono"
            placeholder="pdt_abc123, pdt_def456"
            value={form.dodo_product_ids ?? ''}
            onChange={(e) => set({ dodo_product_ids: e.target.value })}
          />
          <button className="btn-dark" onClick={() => save({ dodo_product_ids: form.dodo_product_ids ?? '' }, t('set.saved'))}>
            {t('common.save')}
          </button>
        </div>
      </details>
      <PendingDodoPayments site={site} />
      <ProviderFooter anchor="dodo-payments" />
    </>
  );
}

const currencyDecimals = (c: string) => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: c }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
};

interface PendingProduct {
  product_id: string | null;
  count: number;
  amount: number;
  currency: string | null;
}

/** Payments from a product Minilytics couldn't link to any site yet. Rare: most are placed automatically. */
function PendingDodoPayments({ site }: { site: Site }) {
  const t = useT();
  const [rows, setRows] = useState<PendingProduct[]>([]);
  const load = () => api<PendingProduct[]>(`/api/sites/${site.id}/pending-payments`).then(setRows);
  useEffect(() => {
    load();
  }, [site.id]);
  if (!rows.length) return null;
  return (
    <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
      <p className="font-medium text-amber-900">{t('set.pendingTitle')}</p>
      <p className="mt-1 text-amber-800">
        {tf('set.pendingDesc', { name: site.name })}
      </p>
      <ul className="mt-3 space-y-2">
        {rows.map((r) => (
          <li key={r.product_id ?? ''} className="flex items-center justify-between gap-3">
            <span>
              <code>{r.product_id ?? 'unknown product'}</code> · {r.count} payment{r.count === 1 ? '' : 's'},{' '}
              {fmtMoney(r.amount, r.currency ?? site.currency, currencyDecimals(r.currency ?? site.currency))}
            </span>
            {r.product_id && (
              <button
                className="btn shrink-0"
                onClick={() => api(`/api/sites/${site.id}/pending-payments`, { method: 'POST', json: { product_id: r.product_id } }).then(load)}
              >
                {tf('set.countFor', { name: site.name })}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StripeSetup({ site, origin, form, set, save }: RevenueProps) {
  const t = useT();
  return (
    <>
      <Steps>
        <Step
          n={1}
          title={tf('set.stripeStep1', { a: 'Developers → Webhooks', b: 'checkout.session.completed', c: 'invoice.paid', d: 'charge.refunded' })}
        >
          <CopyField value={`${origin}/api/webhooks/stripe/${site.id}`} />
        </Step>
        <Step n={2} title={t('set.dodoStep2')}>
          <SecretField
            value={form.stripe_webhook_secret ?? ''}
            configured={!!site.stripe_webhook_secret}
            onChange={(v) => set({ stripe_webhook_secret: v })}
            onSave={() => save({ stripe_webhook_secret: form.stripe_webhook_secret ?? '' }, 'Stripe connected')}
          />
        </Step>
        <Step n={3} title={t('set.stripeStep3')}>
          <Code label="checkout.ts">{`const jar = await cookies(); // next/headers

await stripe.checkout.sessions.create({
  // ...your existing options
  success_url: 'https://${site.domain}/thanks?session_id={CHECKOUT_SESSION_ID}',
  metadata: {
    ml_visitor_id: jar.get('ml_vid')?.value ?? '',
    ml_session_id: jar.get('ml_sid')?.value ?? '',
    ml_site_id: '${site.id}', // only needed if one Stripe account sells for several sites
  },
});`}</Code>
          <p className="text-stone-500">
            {t('set.stripeLinksA')}{' '}
            <code>https://{site.domain}/thanks?session_id={'{CHECKOUT_SESSION_ID}'}</code>.
          </p>
        </Step>
      </Steps>
      <ProviderFooter anchor="stripe" />
    </>
  );
}

function PolarSetup({ site, origin, form, set, save }: RevenueProps) {
  const t = useT();
  const [token, setToken] = useState('');
  const [sandbox, setSandbox] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState('');
  const [importError, setImportError] = useState('');
  const successUrl = `https://${site.domain}/thanks?checkout_id={CHECKOUT_ID}`;

  async function importOrders() {
    setImporting(true);
    setImportError('');
    let page: number | null = 1;
    let processed = 0;
    try {
      while (page !== null) {
        setProgress(tf('set.importPage', { n: page, m: processed }));
        const result: { processed: number; nextPage: number | null } = await api(`/api/sites/${site.id}/import/polar`, {
          method: 'POST', json: { token: token.trim(), page, sandbox },
        });
        processed += result.processed;
        page = result.nextPage;
      }
      setProgress(tf('set.importDone', { n: processed }));
      setToken('');
    } catch (e) {
      setProgress(tf('set.importDone', { n: processed }));
      setImportError((e as Error).message);
    } finally {
      setImporting(false);
    }
  }

  return (
    <>
      <Steps>
        <Step n={1} title={tf('set.polarStep1', { a: 'Settings → Webhooks', v: POLAR_API_VERSION, b: 'order.paid', c: 'order.refunded' })}>
          <CopyField value={`${origin}/api/webhooks/polar/${site.id}`} />
        </Step>
        <Step n={2} title={t('set.polarStep2')}>
          <label className="block text-sm font-medium" htmlFor="polar-products">{t('set.productIds')}</label>
          <p className="text-stone-500">{tf('set.polarProductsDesc', { name: site.name })}</p>
          <input id="polar-products" className="input font-mono" value={form.polar_product_ids ?? ''}
            onChange={(e) => set({ polar_product_ids: e.target.value })} />
          <p>{t('set.polarPaste')}</p>
          <SecretField
            value={form.polar_webhook_secret ?? ''}
            configured={!!site.polar_webhook_secret}
            onChange={(v) => set({ polar_webhook_secret: v })}
            onSave={() => save({ polar_webhook_secret: form.polar_webhook_secret ?? '', polar_product_ids: form.polar_product_ids ?? '' }, t('set.polarSaved'))}
          />
        </Step>
        <Step n={3} title={t('set.polarStep3')}>
          <p>{t('set.polarStep3Desc')}</p>
          <Code label="checkout.ts">{`const jar = await cookies(); // next/headers

await polar.checkouts.create({
  products: ['YOUR_POLAR_PRODUCT_ID'],
  metadata: {
    ml_visitor_id: jar.get('ml_vid')?.value ?? '',
    ml_session_id: jar.get('ml_sid')?.value ?? '',
  },
  successUrl: '${successUrl}',
});`}</Code>
          <p className="text-stone-500">{t('set.polarFallback')}</p>
          <CopyField value={successUrl} />
        </Step>
      </Steps>
      <details className="mt-5 border-t border-stone-100 pt-4 text-sm">
        <summary className="cursor-pointer font-medium text-stone-600">{t('set.polarImport')}</summary>
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); void importOrders(); }}>
          <p className="text-stone-500">{t('set.polarImportDesc')}</p>
          <label className="block" htmlFor="polar-import-token">{t('set.polarToken')}</label>
          <input id="polar-import-token" className="input font-mono" type="password" autoComplete="off" value={token}
            onChange={(e) => setToken(e.target.value)} disabled={importing} required />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} disabled={importing} />
            {t('set.polarSandbox')}
          </label>
          <button className="btn-dark" disabled={importing || !token.trim()}>{importing ? t('set.importing') : t('set.importOrders')}</button>
          {progress && <p role="status" className="text-stone-500">{progress}</p>}
          {importError && <p role="alert" className="text-red-600">{importError}</p>}
        </form>
      </details>
      <ProviderFooter anchor="polar" note={t('set.ordersNoMatch')} />
    </>
  );
}

function ApiSetup({ site, origin, onKeyRotated }: RevenueProps) {
  const t = useT();
  return (
    <>
      <p className="mb-3 text-sm text-stone-500">{t('set.apiDesc')}</p>
      <div className="mb-4 flex gap-2">
        <input className="input font-mono" readOnly value={site.api_key} />
        <button
          className="btn"
          onClick={async () => {
            if (!confirm(t('set.rotateQ'))) return;
            const r = await api<{ api_key: string }>(`/api/sites/${site.id}/rotate-key`, { method: 'POST' });
            onKeyRotated(r.api_key);
          }}
        >
          {t('set.rotate')}
        </button>
      </div>
      <Code label="POST /api/v1/payments">{`curl -X POST ${origin}/api/v1/payments \\
  -H "Authorization: Bearer ${site.api_key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "transaction_id": "txn_123",
    "amount": 29.99,
    "currency": "${site.currency}",
    "visitor_id": "<ml_vid cookie>",
    "email": "jane@acme.com"
  }'`}</Code>
      <ProviderFooter anchor="other-providers-api" />
    </>
  );
}

function ProviderFooter({ anchor, note }: { anchor: string; note?: string }) {
  const t = useT();
  return (
    <p className="mt-5 border-t border-stone-100 pt-4 text-sm text-stone-500">
      {note ?? t('set.noMeta')} <DocsLink anchor={anchor}>{t('set.fullGuide')}</DocsLink>
    </p>
  );
}

/** One-click prompt for the owner's coding AI, so it can install everything in their codebase. */
function AiSetup({ site, origin }: { site: Site; origin: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const prompt = buildAiPrompt(site, origin);
  return (
    <section className="card border-violet-200 bg-gradient-to-br from-violet-50 to-surface p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('set.aiTitle')}</h2>
          <p className="mt-1 text-sm text-stone-600">{t('set.aiDesc')}</p>
        </div>
        <CopyButton text={prompt} label={t('set.copyPrompt')} className="btn-dark shrink-0" />
      </div>
      <button className="mt-3 text-sm font-medium text-violet-700 hover:underline" onClick={() => setOpen((o) => !o)}>
        {open ? t('set.hide') : t('set.preview')}
      </button>
      {open && <pre className="code mt-3 max-h-96 whitespace-pre-wrap">{prompt}</pre>}
    </section>
  );
}

const PRESETS = [
  { label: 'X / Twitter', source: 'x', medium: 'social' },
  { label: 'LinkedIn', source: 'linkedin', medium: 'social' },
  { label: 'Reddit', source: 'reddit', medium: 'social' },
  { label: 'YouTube', source: 'youtube', medium: 'video' },
  { label: 'Medium', source: 'medium', medium: 'article' },
  { label: 'Newsletter', source: 'newsletter', medium: 'email' },
  { label: 'Product Hunt', source: 'producthunt', medium: 'referral' },
];

/** Build a tagged link per tweet / article, so each one shows up separately in Campaign. */
function LinkBuilder({ domain }: { domain: string }) {
  const t = useT();
  const [url, setUrl] = useState(`https://${domain}/`);
  const [preset, setPreset] = useState(PRESETS[0]);
  const [campaign, setCampaign] = useState('');
  let built = '';
  try {
    const u = new URL(url);
    u.searchParams.set('utm_source', preset.source);
    u.searchParams.set('utm_medium', preset.medium);
    if (campaign) u.searchParams.set('utm_campaign', campaign.trim().toLowerCase().replace(/\s+/g, '-'));
    built = u.toString();
  } catch {}
  return (
    <Section title={t('set.linkTitle')} desc={t('set.linkDesc')} docs="tracking-a-specific-tweet--article">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <label className="label">{t('set.linkPage')}</label>
          <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div>
          <label className="label">{t('set.linkWhere')}</label>
          <select className="input" value={preset.label} onChange={(e) => setPreset(PRESETS.find((p) => p.label === e.target.value)!)}>
            {PRESETS.map((p) => (
              <option key={p.label}>{p.label}</option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label">{t('set.linkName')}</label>
          <input className="input" placeholder={t('set.linkNamePh')} value={campaign} onChange={(e) => setCampaign(e.target.value)} />
        </div>
      </div>
      {built && (
        <div className="mt-4">
          <CopyField value={built} />
        </div>
      )}
    </Section>
  );
}
