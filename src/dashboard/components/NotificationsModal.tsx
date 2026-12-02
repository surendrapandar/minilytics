import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '../lib/i18n';
import { api, type Site } from '../lib/api';
import { currentEndpoint, disablePush, enablePush, pushSupport, type PushDevice, type PushEvent } from '../lib/push';
import { Favicon } from './Icons';
import { Modal } from './Modal';

const EVENTS: { key: PushEvent; label: string }[] = [
  { key: 'payment', label: 'notify.newPayments' },
  { key: 'renewal', label: 'notify.renewals' },
  { key: 'refund', label: 'notify.refunds' },
];

/**
 * Push notifications are per device and cover all of the owner's sites, so they live here (opened from
 * the websites page), not in a site's settings.
 */
export function NotificationsModal({ open, onClose, sites }: { open: boolean; onClose: () => void; sites: Site[] }) {
  const t = useT();
  return (
    <Modal open={open} onClose={onClose} title={t('notify.title')} width="max-w-lg">
      <Notifications sites={sites} />
    </Modal>
  );
}

function Notifications({ sites }: { sites: Site[] }) {
  const t = useT();
  const support = pushSupport();
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  async function load() {
    const [list, ep] = await Promise.all([api<PushDevice[]>('/api/push/subscriptions'), currentEndpoint()]);
    setDevices(list);
    setEndpoint(ep);
  }

  useEffect(() => {
    load().catch(() => setDevices([]));
  }, []);

  const here = devices?.find((d) => d.endpoint === endpoint);
  const others = devices?.filter((d) => d !== here) ?? [];

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setStatus(null);
    try {
      await action();
      await load();
      if (done) setStatus({ text: done });
    } catch (e) {
      const msg = (e as Error).message;
      setStatus({
        error: true,
        text:
          msg === 'denied' ? t('notify.blocked') : msg === 'dismissed' ? t('notify.notGranted') : msg,
      });
    } finally {
      setBusy(false);
    }
  }

  const update = (d: PushDevice, json: object) => run(() => api(`/api/push/subscriptions/${d.id}`, { method: 'PATCH', json }));

  return (
    <div className="space-y-5 text-sm">
      <p className="text-stone-500">{t('notify.desc')}</p>

      {support === 'ios-needs-install' && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">{t('notify.ios')}</p>
      )}
      {support === 'unsupported' && <p className="text-stone-500">{t('notify.unsupported')}</p>}

      {support === 'supported' && !here && (
        <button className="btn-dark" disabled={busy || !devices} onClick={() => run(enablePush, t('notify.on'))}>
          {t('notify.turnOn')}
        </button>
      )}

      {here && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium">
              {t('notify.thisDevice')} <span className="font-normal text-stone-500">· {here.label}</span>
            </div>
            <div className="flex gap-2">
              <button className="btn" disabled={busy} onClick={() => run(() => api(`/api/push/subscriptions/${here.id}/test`, { method: 'POST' }), t('notify.testSent'))}>
                {t('notify.sendTest')}
              </button>
              <button className="btn" disabled={busy} onClick={() => run(() => disablePush(here), t('notify.off'))}>
                {t('notify.turnOff')}
              </button>
            </div>
          </div>

          <fieldset>
            <legend className="label">{t('notify.notifyMe')}</legend>
            <div className="space-y-2">
              {EVENTS.map((e) => (
                <Check
                  key={e.key}
                  checked={here.events.includes(e.key)}
                  disabled={busy}
                  onChange={(on) => update(here, { events: on ? [...here.events, e.key] : here.events.filter((k) => k !== e.key) })}
                >
                  {t(e.label)}
                </Check>
              ))}
            </div>
          </fieldset>

          {sites.length > 0 && (
            <fieldset>
              <legend className="label">{t('notify.forSites')}</legend>
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {sites.map((s) => (
                  <Check key={s.id} checked={!here.mutedSites.includes(s.id)} disabled={busy} onChange={(on) => update(here, { site: s.id, muted: !on })}>
                    <Favicon domain={s.domain} size={15} /> <span className="truncate">{s.name}</span>
                  </Check>
                ))}
              </div>
            </fieldset>
          )}
        </>
      )}

      {others.length > 0 && (
        <div>
          <div className="label">{t('notify.otherDevices')}</div>
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {others.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate">
                  {d.label ?? t('notify.device')}
                  <span className="text-stone-500"> · {d.events.join(', ') || t('notify.nothing')}</span>
                </span>
                <button className="shrink-0 text-xs text-stone-500 hover:text-red-600" disabled={busy} onClick={() => run(() => api(`/api/push/subscriptions/${d.id}`, { method: 'DELETE' }))}>
                  {t('notify.remove')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {status && <p className={status.error ? 'text-red-600' : 'text-stone-500'}>{status.text}</p>}
    </div>
  );
}

function Check({ checked, disabled, onChange, children }: { checked: boolean; disabled: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2">
      <input type="checkbox" className="h-4 w-4 shrink-0 accent-stone-700" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}
