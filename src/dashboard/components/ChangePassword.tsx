import { useState } from 'react';
import { api } from '../lib/api';

/**
 * Change the dashboard password from inside the panel (self-hosted only).
 * The new password is stored as a SESSION_SECRET-peppered HMAC-SHA256 hash in D1 and takes over from the
 * ADMIN_PASSWORD Worker Secret; changing it bumps the password version, so
 * every existing session stops working and the user signs in again.
 *
 * Shared by the Settings page section and the "Change password" item in the
 * Sites page user menu (shown in a modal there, next to "Log out").
 */
export function ChangePasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  // Map API errors to user-facing messages.
  const translateError = (msg: string) => {
    if (msg.includes('Current password is incorrect')) return 'Current password is incorrect.';
    if (msg.includes('at least 12 characters')) return 'New password must be at least 12 characters.';
    if (msg.includes('do not match')) return 'New passwords do not match.';
    if (msg.includes('different from the current')) return 'New password must be different from the current password.';
    if (msg.includes('are required')) return 'Current and new passwords are required.';
    return msg;
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!current || !next) return setError('Current and new passwords are required.');
    if (next.length < 12) return setError('New password must be at least 12 characters.');
    if (next !== confirm) return setError('New passwords do not match.');
    setBusy(true);
    try {
      await api('/api/auth/change-password', { method: 'POST', json: { currentPassword: current, newPassword: next, confirmPassword: confirm } });
      setDone(true);
      // The password change already invalidated this session server-side; log out
      // locally too so the login page shows right away.
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      window.dispatchEvent(new Event('ml:logout'));
    } catch (err) {
      setError(translateError((err as Error).message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-md space-y-3">
      <div>
        <label className="label" htmlFor="pw-current">
          {'Current password'}
        </label>
        <input id="pw-current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="pw-new">
          {'New password'}
        </label>
        <input id="pw-new" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <p className="mt-1 text-xs text-stone-500">{'At least 12 characters'}</p>
      </div>
      <div>
        <label className="label" htmlFor="pw-confirm">
          {'Confirm new password'}
        </label>
        <input id="pw-confirm" className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {done && <p className="text-sm text-emerald-600">{'Password changed. Please sign in again.'}</p>}
      <button className="btn-dark" disabled={busy || !current || !next || !confirm}>
        {busy ? 'Changing…' : 'Change password'}
      </button>
      <p className="text-xs text-stone-500">{'Note: the password saved in your local password file is only the initial password — after changing it here, that saved password no longer works.'}</p>
    </form>
  );
}
