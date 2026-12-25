-- Goals and exit-link clicks are a small share of events, but listing them read every event of the period.
-- A partial index holds only those rows, so pageviews (by far the most common event) write nothing extra to it.
CREATE INDEX events_actions ON events (site_id, type, ts) WHERE type IN ('goal', 'outbound');
