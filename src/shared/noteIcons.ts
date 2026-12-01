/** Icons a chart note can carry. `domain` picks the favicon; `emoji` is used when there is none. */
export const NOTE_ICONS: Readonly<Record<string, { label: string; domain?: string; emoji?: string; hosts?: string[] }>> = {
  note: { label: 'Note', emoji: '📝' },
  launch: { label: 'Launch', emoji: '🚀' },
  release: { label: 'Release', emoji: '📦' },
  email: { label: 'Email', emoji: '✉️' },
  x: { label: 'X', domain: 'x.com', hosts: ['x.com', 'twitter.com'] },
  threads: { label: 'Threads', domain: 'threads.net', hosts: ['threads.net', 'threads.com'] },
  reddit: { label: 'Reddit', domain: 'reddit.com', hosts: ['reddit.com'] },
  hn: { label: 'Hacker News', domain: 'news.ycombinator.com', hosts: ['news.ycombinator.com'] },
  producthunt: { label: 'Product Hunt', domain: 'producthunt.com', hosts: ['producthunt.com'] },
  linkedin: { label: 'LinkedIn', domain: 'linkedin.com', hosts: ['linkedin.com'] },
  youtube: { label: 'YouTube', domain: 'youtube.com', hosts: ['youtube.com', 'youtu.be'] },
  instagram: { label: 'Instagram', domain: 'instagram.com', hosts: ['instagram.com'] },
  tiktok: { label: 'TikTok', domain: 'tiktok.com', hosts: ['tiktok.com'] },
  bluesky: { label: 'Bluesky', domain: 'bsky.app', hosts: ['bsky.app'] },
  indiehackers: { label: 'Indie Hackers', domain: 'indiehackers.com', hosts: ['indiehackers.com'] },
};

/** The icon a pasted link implies (x.com → x), if any. */
export function iconForUrl(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    for (const [key, i] of Object.entries(NOTE_ICONS)) if (i.hosts?.some((h) => host === h || host.endsWith('.' + h))) return key;
  } catch {}
  return null;
}
