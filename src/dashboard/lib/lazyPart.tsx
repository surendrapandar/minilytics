import { lazy, useState, type ComponentType } from 'react';

/**
 * A part of the app in its own file, downloaded when first shown or when `preload()` is called. Once it's here it
 * renders straight away: React.lazy alone would show the loading state for a frame even then.
 */
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | undefined;
  let loading: Promise<ComponentType<P>> | undefined;
  const get = () =>
    (loading ??= load().then(
      (C) => (ready = C),
      (e) => {
        loading = undefined; // offline for a moment: the next attempt downloads it again
        throw e;
      },
    ));
  const Waiting = lazy(() => get().catch(reloadOnce).then((C) => ({ default: C }))) as unknown as ComponentType<P>;
  function Part(props: P) {
    // Picked once per mount: swapping one for the other later would throw the part's state away.
    const [C] = useState(() => ready ?? Waiting);
    return <C {...props} />;
  }
  return Object.assign(Part, { preload: () => void get().catch(() => {}) });
}

/** A deploy replaces every file, so a tab left open asks for ones that are gone. Reloading gets the new app. */
function reloadOnce(e: unknown): Promise<never> {
  const KEY = 'ml_reloaded';
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) < 30_000) throw e; // it wasn't that: don't loop
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return Promise.reject(e);
  }
  window.location.reload();
  return new Promise(() => {});
}
