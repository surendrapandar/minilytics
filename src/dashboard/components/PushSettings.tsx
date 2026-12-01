import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { currentEndpoint, disablePush, enablePush, pushSupport, type PushDevice, type PushEvent } from '../lib/push';

const EVENTS: { key: PushEvent; label: string }[] = [
  { key: 'payment', label: 'New payments' },
  { key: 'renewal', label: 'Subscription renewals' },
  { key: 'refund', label: 'Refunds' },
];

/** Push notifications for this browser: on/off, what to hear about, and the owner's other devices. */
export function PushSettings({ siteId, domain }: { siteId: string; domain: string }) {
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
    <div className="space-y-4 text-sm">
      {support === 'ios-needs-install' && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
          On iPhone and iPad, notifications only work in the installed app: tap Share → <b>Add to Home Screen</b>, open Minilytics from
          there, then come back to this page.
        </p>
      )}
      {support === 'unsupported' && <p className="text-stone-500">This browser can’t receive push notifications.</p>}

      {support === 'supported' && !here && (
        <button className="btn-dark" disabled={busy || !devices} onClick={() => run(enablePush, 'Notifications are on for this device.')}>
          Turn on for this device
        </button>
      )}

      {here && (
        <div className="space-y-3 rounded-lg border border-zinc-200 p-4">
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
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {EVENTS.map((e) => (
              <label key={e.key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-stone-700"
                  checked={here.events.includes(e.key)}
                  disabled={busy}
                  onChange={(ev) => update(here, { events: ev.target.checked ? [...here.events, e.key] : here.events.filter((k) => k !== e.key) })}
                />
                {e.label}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="h-4 w-4 accent-stone-700"
              checked={!here.mutedSites.includes(siteId)}
              disabled={busy}
              onChange={(ev) => update(here, { site: siteId, muted: !ev.target.checked })}
            />
            Notify me about {domain}
          </label>
        </div>
      )}

      {others.length > 0 && (
        <div>
          <div className="label">Other devices</div>
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {others.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span>
                  {d.label ?? 'Device'}
                  <span className="text-stone-500">
                    {' '}
                    · {d.mutedSites.includes(siteId) ? `muted for ${domain}` : d.events.join(', ') || 'nothing selected'}
                  </span>
                </span>
                <button className="text-xs text-stone-500 hover:text-red-600" disabled={busy} onClick={() => run(() => api(`/api/push/subscriptions/${d.id}`, { method: 'DELETE' }))}>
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
