-- Notes pinned to a moment on the overview chart ("launched v2", "posted on X").
-- `icon` is a short key (x, threads, reddit, hn...) or NULL for a plain note.
CREATE TABLE chart_notes (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  text TEXT NOT NULL,
  icon TEXT,
  url TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX chart_notes_site_time ON chart_notes (site_id, ts);
