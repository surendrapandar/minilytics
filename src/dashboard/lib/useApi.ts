import { useEffect, useRef, useState } from 'react';
import { isFresh, load, peek, type FetchOptions } from './cache';

/**
 * Fetch `url` whenever it changes (or `reloadKey` bumps). `null` skips fetching.
 *
 * What was seen before is returned at once and refreshed in the background. For a URL never seen, the previous one's
 * data stays (`stale` is true) until the answer arrives, so changing a filter doesn't empty the page.
 */
export function useApi<T>(url: string | null, reloadKey = 0, options: FetchOptions<T> = {}) {
  const key = options.key ?? url;
  const [answer, setAnswer] = useState<{ key: string; data: T } | null>(null);
  const [failed, setFailed] = useState<{ url: string; message: string } | null>(null);
  const [loading, setLoading] = useState(!!url && !isFresh(key!));
  const opts = useRef(options);
  opts.current = options;
  const lastReload = useRef(reloadKey);

  useEffect(() => {
    const forced = lastReload.current !== reloadKey;
    lastReload.current = reloadKey;
    if (!url || !key) return setLoading(false);
    const kept = peek(key);
    if (kept) setAnswer({ key, data: kept.data as T });
    setFailed(null);
    if (!forced && isFresh(key)) return setLoading(false);
    let alive = true;
    setLoading(true);
    load<T>(url, opts.current)
      .then((data) => alive && setAnswer({ key, data }))
      .catch((e) => alive && setFailed({ url, message: e.message }))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [url, key, reloadKey]);

  // Read during render, not only in the effect, so the first paint already has the numbers.
  const current = answer && answer.key === key ? answer.data : key ? (peek(key)?.data as T | undefined) : undefined;
  return {
    data: current ?? answer?.data ?? null,
    error: failed && failed.url === url ? failed.message : null,
    loading,
    /** `data` still belongs to the previous URL. */
    stale: current === undefined && !!answer,
  };
}
