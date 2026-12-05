-- Public, read-only dashboard links. NULL = not shared. Turning sharing off and on again issues a new token,
-- so an old link stops working for good.
ALTER TABLE sites ADD COLUMN share_token TEXT;
CREATE UNIQUE INDEX sites_share_token ON sites (share_token);
