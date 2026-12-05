// The owner's display name, set on the account page. Kept apart from users.name, which each Google sign-in rewrites.

export const NAME_MAX = 40;

/** A name to store: trimmed, inner whitespace collapsed, null when blank. undefined when it isn't usable text. */
export function cleanName(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (name.length > NAME_MAX) return undefined;
  return name || null;
}

/** The chosen name, or null when none is set (or the table doesn't exist yet on an unmigrated database). */
export async function displayName(db: D1Database, userId: string): Promise<string | null> {
  try {
    const row = await db.prepare('SELECT name FROM profiles WHERE user_id = ?').bind(userId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch {
    return null;
  }
}

export async function setDisplayName(db: D1Database, userId: string, name: string | null) {
  await db
    .prepare('INSERT INTO profiles (user_id, name) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET name = excluded.name')
    .bind(userId, name)
    .run();
}
