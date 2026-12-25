import type { Me } from './api';
import { loadPref, savePref } from './prefs';

// Who was signed in last time, so the dashboard opens at once instead of waiting to hear it from the server again.
// Only what to draw first: every request is still checked by its session cookie, and the answer to /api/auth/me
// replaces this a moment later. Forgotten on logout.
const KEY = 'ml_me';

/** The remembered account, if it can go straight to the dashboard (signed in, and paid when hosted). */
export function rememberedMe(): Me | null {
  const me = loadPref<Me | null>(KEY, null);
  return me?.loggedIn && me.user && (!me.hosted || me.user.paid) ? me : null;
}

export const rememberMe = (me: Me) => savePref(KEY, me);

export function forgetMe() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
