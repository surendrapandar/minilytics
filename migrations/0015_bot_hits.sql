-- Server-reported crawler requests, kept apart from human sessions and events. One row counts the requests a
-- bot made to one page in a 15-minute slot, so storage and dashboard reads grow with pages crawled, not requests.
CREATE TABLE bot_hits (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL,
  bot TEXT NOT NULL,
  hostname TEXT NOT NULL,
  path TEXT NOT NULL,
  category TEXT NOT NULL,
  requests INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (site_id, slot, bot, hostname, path)
) WITHOUT ROWID;

-- The bot reporting endpoint (and the payments/goals API) look a site up by its API key on every call.
CREATE INDEX sites_api_key ON sites (api_key);
