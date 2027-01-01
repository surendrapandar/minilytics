-- Monthly recurring revenue. A subscription payment says until when it pays for the subscription (with a few days of
-- grace for the renewal to arrive), and which share of its amount is one month's worth: 1 for a monthly plan, 1/12 for
-- a yearly one. A share rather than an amount, so currency conversion only ever has to touch `amount`.
ALTER TABLE payments ADD COLUMN mrr_until INTEGER;
ALTER TABLE payments ADD COLUMN mrr_share REAL;

-- One-time payments write nothing to it.
CREATE INDEX payments_mrr ON payments (site_id, mrr_until) WHERE mrr_until IS NOT NULL;

-- Payments recorded before this didn't keep their billing period: read it from the time between two payments of the
-- same subscription, when that is close to a usual one. The others count from their next renewal.
WITH gaps AS (
  SELECT id, ts, COALESCE(
      LEAD(ts) OVER (PARTITION BY site_id, subscription_id ORDER BY ts) - ts,
      ts - LAG(ts) OVER (PARTITION BY site_id, subscription_id ORDER BY ts)
    ) / 86400000.0 AS days
  FROM payments WHERE subscription_id IS NOT NULL AND kind = 'payment' AND amount > 0
), periods AS (
  SELECT id, ts, CASE
      WHEN days BETWEEN 6 AND 8 THEN 7 / 30.4375
      WHEN days BETWEEN 26 AND 33 THEN 1
      WHEN days BETWEEN 86 AND 96 THEN 3
      WHEN days BETWEEN 176 AND 190 THEN 6
      WHEN days BETWEEN 358 AND 373 THEN 12
    END AS months
  FROM gaps
)
UPDATE payments SET mrr_share = 1.0 / p.months, mrr_until = p.ts + CAST((p.months * 30.4375 + 3) * 86400000 AS INTEGER)
FROM periods p WHERE p.id = payments.id AND p.months IS NOT NULL;
