import { useState, type FormEvent, type ReactNode } from 'react';
import { navigate, useMe } from '../App';
import { BackButton } from '../components/BackButton';
import { ChangePasswordForm } from '../components/ChangePassword';
import { ConnectAI } from '../components/ConnectAI';
import { Glyph, type GlyphName } from '../components/Glyph';
import { Notifications } from '../components/NotificationsModal';
import { api, greetName, type Site } from '../lib/api';
import { setMotion, useMotion } from '../lib/motion';
import { usePref } from '../lib/prefs';
import { setTheme, useThemePref } from '../lib/theme';
import { useApi } from '../lib/useApi';

// The account page: what concerns the owner rather than one website. The profile is stored on the server
// (the same on every device); the preferences stay in this browser.

const SECTIONS: { id: string; label: string; glyph: GlyphName }[] = [
  { id: 'profile', label: 'Profile', glyph: 'pencil' },
  { id: 'notifications', label: 'Notifications', glyph: 'bell' },
  { id: 'ai', label: 'AI assistants', glyph: 'sparkles' },
  { id: 'preferences', label: 'Preferences', glyph: 'sliders' },
  // Self-hosted only: hosted accounts sign in with Google.
  { id: 'password', label: 'Password', glyph: 'lock' },
];

const PERIODS = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
];

export function Account() {
  const { me, refresh } = useMe();
  const { data: sites } = useApi<Site[]>('/api/sites');
  const saved = me.user?.displayName ?? '';
  const [name, setName] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const changed = name.trim().replace(/\s+/g, ' ') !== saved;
  const [connecting, setConnecting] = useState(false);
  const [period, setPeriod] = usePref('ml_sites_period', '30d');
  const motion = useMotion();
  const themePref = useThemePref();

  async function saveName(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const r = await api<{ name: string | null }>('/api/account/profile', { method: 'PUT', json: { name } });
      await refresh();
      setName(r.name ?? '');
      setStatus({ text: 'Saved' });
      setTimeout(() => setStatus(null), 2000);
    } catch (err) {
      setStatus({ text: (err as Error).message, error: true });
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    window.dispatchEvent(new Event('ml:logout'));
    navigate('/');
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:py-12">
      <div className="flex items-center justify-between">
        <BackButton fallback="/" label="Websites" />
      </div>

      <h1 className="mt-8 text-2xl font-semibold tracking-tight text-zinc-900">Account</h1>
      <p className="mt-1 text-sm text-zinc-500">Your profile and how the dashboard behaves.</p>

      <div className="mt-8 lg:grid lg:grid-cols-[13rem_1fr] lg:gap-10">
        {/* Section links: a sticky column on wide screens, a scrolling row on phones. */}
        <nav className="-mx-4 mb-6 flex gap-1 overflow-x-auto px-4 lg:sticky lg:top-8 lg:mx-0 lg:mb-0 lg:flex-col lg:self-start lg:px-0">
          {SECTIONS.filter((s) => s.id !== 'password' || !me.hosted).map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              className="flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
            >
              <Glyph name={s.glyph} size={15} className="text-zinc-400" />
              {s.label}
            </a>
          ))}
        </nav>

        <div className="min-w-0 space-y-6">
          <Section id="profile" title="Profile" desc="How the dashboard greets you. The same on every device.">
            <form className="flex items-center gap-4" onSubmit={saveName}>
              {me.hosted && me.user?.avatar ? (
                <img src={me.user.avatar} alt="" className="h-14 w-14 shrink-0 rounded-full" referrerPolicy="no-referrer" />
              ) : (
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xl font-semibold text-zinc-700" aria-hidden>
                  {name.trim() ? name.trim().charAt(0).toUpperCase() : <Glyph name="user" size={22} />}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <label className="label" htmlFor="account-name">
                  Display name
                </label>
                <div className="flex gap-2">
                  <input id="account-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={greetName({ ...me.user!, displayName: null }) || 'Your name'} maxLength={40} />
                  <button type="submit" className="btn-dark shrink-0" disabled={saving || !changed}>
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </form>
            <p className="mt-3 text-xs text-zinc-500" aria-live="polite">
              {status && <span className={`mr-1 font-medium ${status.error ? 'text-red-700' : 'text-revenue'}`}>{status.text}.</span>}
              Shown as “{greetingPreview(name, greetName({ ...me.user!, displayName: null }))}” on the websites page and in the account menu. Shown exactly as typed; leave it empty for {me.user?.name ? 'your Google first name' : 'a plain hello'}.
              {me.hosted && me.user?.email && <> Signed in as {me.user.email}.</>}
            </p>
          </Section>

          <Section id="notifications" title="Notifications" desc="Payments, renewals and refunds, pushed to this device.">
            <Notifications sites={sites ?? []} />
          </Section>

          <Section id="ai" title="AI assistants" desc="Ask Claude, ChatGPT or Cursor about your analytics.">
            <button className="btn" onClick={() => setConnecting(true)}>
              <Glyph name="sparkles" size={15} /> Connect an AI
            </button>
          </Section>

          <Section id="preferences" title="Preferences" desc="Kept in this browser only." badge="This device">
            <Row label="Animations" hint="Charts drawing in, numbers counting up, cards easing in.">
              <Switch on={motion} onChange={setMotion} label="Animations" />
            </Row>
            <Row label="Theme">
              <div className="tabs">
                {(['light', 'dark', 'system'] as const).map((t) => (
                  <button key={t} className={`tab capitalize ${t === themePref ? 'tab-active' : ''}`} onClick={() => setTheme(t)}>
                    {t}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Default period" hint="What the websites page opens on.">
              <select className="input w-44" value={period} onChange={(e) => setPeriod(e.target.value)}>
                {PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Row>
          </Section>

          {!me.hosted && (
            <Section id="password" title="Password" desc="Change the dashboard sign-in password. Every device is signed out, this one too.">
              <ChangePasswordForm />
            </Section>
          )}

          <div className="flex items-center justify-between rounded-[20px] border border-zinc-200 px-5 py-4">
            <div>
              <div className="text-sm font-medium text-zinc-900">Log out</div>
              <div className="text-xs text-zinc-500">On this browser.</div>
            </div>
            <button className="btn" onClick={logout}>
              <Glyph name="logOut" size={15} /> Log out
            </button>
          </div>
        </div>
      </div>

      <ConnectAI open={connecting} onClose={() => setConnecting(false)} />
    </div>
  );
}

function greetingPreview(name: string, fallback: string) {
  const shown = name.trim().replace(/\s+/g, ' ') || fallback;
  return shown ? `Good morning, ${shown}` : 'Good morning';
}

function Section({ id, title, desc, badge, children }: { id: string; title: string; desc: string; badge?: string; children: ReactNode }) {
  return (
    <section id={id} className="card scroll-mt-8 p-5 shadow-none sm:p-6">
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-zinc-900">{title}</h2>
          <p className="mt-0.5 text-sm text-zinc-500">{desc}</p>
        </div>
        {badge && <span className="shrink-0 rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600">{badge}</span>}
      </div>
      {children}
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 py-4 first:border-t-0 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="text-sm font-medium text-zinc-900">{label}</div>
        {hint && <div className="mt-0.5 text-xs text-zinc-500">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${on ? 'bg-revenue' : 'bg-zinc-300'}`}
    >
      {/* Pinned to the left edge (a button centres its content otherwise), then slid across. A fixed white: the
          theme's "white" follows the card colour, which is dark in dark mode. */}
      <span
        className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-[#fff] shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${on ? 'translate-x-5' : 'translate-x-0'}`}
      />
    </button>
  );
}
