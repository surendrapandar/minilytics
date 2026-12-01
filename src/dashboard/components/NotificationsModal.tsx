import { useEffect, useState, type ReactNode } from 'react';
import { api, type Site } from '../lib/api';
import { currentEndpoint, disablePush, enablePush, pushSupport, type PushDevice, type PushEvent } from '../lib/push';
import { Favicon } from './Icons';
import { Modal } from './Modal';

const EVENTS: { key: PushEvent; label: string }[] = [
  { key: 'payment', label: 'New payments' },
  { key: 'renewal', label: 'Subscription renewals' },
  { key: 'refund', label: 'Refunds' },
];

/**
 * Push notifications are per device and cover all of the owner's sites, so they live here (opened from
 * the websites page), not in a site's settings.
 */
export function NotificationsModal({ open, onClose, sites }: { open: boolean; onClose: () => void; sites: Site[] }) {
  return (
    <Modal open={open} onClose={onClose} title="Notifications" width="max-w-lg">
      <Notifications sites={sites} />
    </Modal>
  );
}

function Notifications({ sites }: { sites: Site[] }) {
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
          msg === 'denied'
            ? 'Notifications are blocked for this site. Allow them in your browser or system settings, then try again.'
            : msg === 'dismissed'
              ? 'Permission was not granted.'
              : msg,
      });
    } finally {
      setBusy(false);
    }
  }

  const update = (d: PushDevice, json: object) => run(() => api(`/api/push/subscriptions/${d.id}`, { method: 'PATCH', json }));

  return (
    <div className="space-y-5 text-sm">
      <p className="text-stone-500">Get a push notification on this phone or computer when someone pays, with who paid and where they came from.</p>

      {support === 'ios-needs-install' && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
          On iPhone and iPad, notifications only work in the installed app: tap Share → <b>Add to Home Screen</b>, then open Minilytics from
          there.
        </p>
      )}
      {support === 'unsupported' && <p className="text-stone-500">This browser can’t receive push notifications.</p>}

      {support === 'supported' && !here && (
        <button className="btn-dark" disabled={busy || !devices} onClick={() => run(enablePush, 'Notifications are on for this device.')}>
          Turn on for this device
        </button>
      )}

      {here && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium">
              This device <span className="font-normal text-stone-500">· {here.label}</span>
            </div>
            <div className="flex gap-2">
              <button className="btn" disabled={busy} onClick={() => run(() => api(`/api/push/subscriptions/${here.id}/test`, { method: 'POST' }), 'Test sent.')}>
                Send a test
              </button>
              <button className="btn" disabled={busy} onClick={() => run(() => disablePush(here), 'Notifications are off for this device.')}>
                Turn off
              </button>
            </div>
          </div>

          <fieldset>
            <legend className="label">Notify me about</legend>
            <div className="space-y-2">
              {EVENTS.map((e) => (
                <Check
                  key={e.key}
                  checked={here.events.includes(e.key)}
                  disabled={busy}
                  onChange={(on) => update(here, { events: on ? [...here.events, e.key] : here.events.filter((k) => k !== e.key) })}
                >
                  {e.label}
                </Check>
              ))}
            </div>
          </fieldset>

          {sites.length > 0 && (
            <fieldset>
              <legend className="label">For these websites</legend>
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
          <div className="label">Your other devices</div>
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {others.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate">
                  {d.label ?? 'Device'}
                  <span className="text-stone-500"> · {d.events.join(', ') || 'nothing selected'}</span>
                </span>
                <button className="shrink-0 text-xs text-stone-500 hover:text-red-600" disabled={busy} onClick={() => run(() => api(`/api/push/subscriptions/${d.id}`, { method: 'DELETE' }))}>
                  Remove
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
