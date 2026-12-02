-- Dashboard password changed from inside the panel (self-hosted mode).
-- ADMIN_PASSWORD is a Worker Secret, and a Worker cannot rewrite its own Secrets, so a
-- password set in the panel is stored here as a SESSION_SECRET-peppered HMAC-SHA256 hash and takes precedence
-- over the Secret. The Secret stays as the fallback while no panel-set password exists,
-- so a fresh install can never lock itself out. The version is baked into session
-- cookies, so changing the password invalidates every existing session at once.
CREATE TABLE IF NOT EXISTS auth_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
