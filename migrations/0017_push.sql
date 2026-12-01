-- Push notifications to the owner's devices (installed PWA or browser), starting with "payment received".

-- The instance's VAPID key pair, created on first use so there is nothing to configure.
CREATE TABLE push_keys (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  public_key TEXT NOT NULL,   -- uncompressed P-256 point, base64url (the browser's applicationServerKey)
  private_jwk TEXT NOT NULL
);

-- One row per device that turned notifications on. user_id is 'admin' when self-hosted, users.id when hosted.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT,
  events TEXT NOT NULL DEFAULT 'payment,renewal',  -- any of payment, renewal, refund
  muted_sites TEXT,                                -- JSON array of site ids this device doesn't hear about
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

-- Payments waiting to be announced, filled by the trigger below and emptied right after the webhook answers.
CREATE TABLE push_outbox (
  payment_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

-- Payments are upserted (provider retries, Stripe's invoice.paid then checkout.session.completed), and an upsert
-- that updates doesn't fire an INSERT trigger: each payment is announced once, whichever path recorded it.
-- Old rows (history imports, payments replayed later) and instances with no subscribed device are skipped.
CREATE TRIGGER payments_push AFTER INSERT ON payments
WHEN NEW.amount <> 0
  AND NEW.provider <> 'datafast'
  AND NEW.ts > CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000
  AND EXISTS (SELECT 1 FROM push_subscriptions)
BEGIN
  INSERT OR IGNORE INTO push_outbox (payment_id, site_id, created_at)
  VALUES (NEW.id, NEW.site_id, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;
