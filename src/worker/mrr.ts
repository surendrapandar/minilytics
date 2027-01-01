/**
 * Monthly recurring revenue, worked out from the payments themselves: every subscription payment is stored with how
 * long it pays for (mrr_until) and the share of its amount that is one month's worth (mrr_share). MRR at a moment is
 * then the latest payment of each subscription still running, so past values can be read too.
 */
export interface Recurring {
  until: number;
  share: number;
}

const DAY = 86_400_000;
const MONTH_DAYS = 30.4375;
/** A renewal is charged a little after the period ends (about an hour for Stripe, days when a card is retried). */
export const MRR_GRACE_MS = 3 * DAY;

const INTERVAL_MONTHS: Record<string, number> = { day: 1 / MONTH_DAYS, week: 7 / MONTH_DAYS, month: 1, year: 12 };

const monthsBetween = (start: number, end: number) => {
  const months = (end - start) / DAY / MONTH_DAYS;
  // Calendar months are 28 to 31 days: a monthly plan is one month in February too.
  return months > 0.88 ? Math.max(1, Math.round(months)) : months;
};

/** A payment for one billing period given by its dates (ms). */
export function recurringPeriod(start: number | null, end: number | null): Recurring | null {
  if (!start || !end || !(end - start >= DAY * 0.9)) return null;
  return { until: end + MRR_GRACE_MS, share: 1 / monthsBetween(start, end) };
}

/** A payment made at `ts` for `count` days, weeks, months or years. */
export function recurringInterval(ts: number, interval: unknown, count: unknown = 1): Recurring | null {
  const unit = typeof interval === 'string' ? INTERVAL_MONTHS[interval.toLowerCase()] : undefined;
  const n = count ?? 1;
  if (!unit || typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 1000) return null;
  const months = unit * n;
  return { until: ts + Math.round(months * MONTH_DAYS * DAY) + MRR_GRACE_MS, share: 1 / months };
}

/**
 * A Stripe invoice can also hold prorations, one-off items and metered usage of the period before: only the lines
 * paying for a subscription period that is still ahead count, as a share of the whole invoice.
 */
export function stripeRecurring(invoice: Record<string, any>, paidAt: number): Recurring | null {
  const lines: Record<string, any>[] = Array.isArray(invoice.lines?.data) ? invoice.lines.data : [];
  let total = 0;
  let monthly = 0;
  let end = 0;
  for (const l of lines) {
    const discounts = Array.isArray(l.discount_amounts) ? l.discount_amounts.reduce((n: number, d: any) => n + (Number(d?.amount) || 0), 0) : 0;
    const net = (Number(l.amount) || 0) - discounts;
    total += net;
    // Newer API versions describe the line under `parent`, older ones on the line itself.
    const item = l.parent?.subscription_item_details;
    if (!(item || l.type === 'subscription') || (item?.proration ?? l.proration)) continue;
    const period = recurringPeriod(Number(l.period?.start) * 1000, Number(l.period?.end) * 1000);
    if (!period || Number(l.period.end) * 1000 <= paidAt) continue;
    monthly += net * period.share;
    end = Math.max(end, period.until);
  }
  return total > 0 && monthly > 0 ? { until: end, share: monthly / total } : null;
}

/** Dodo lists what a payment pays for in service_periods; a part-period charge after a plan change says nothing about a full one. */
export function dodoRecurring(periods: unknown): Recurring | null {
  const p = Array.isArray(periods) ? periods[0] : null;
  if (!p || (p.proration_factor != null && Number(p.proration_factor) !== 1)) return null;
  return recurringPeriod(Date.parse(p.starts_at), Date.parse(p.ends_at));
}

/** A payment refunded in full stops counting from the refund on. */
export function endRecurring(db: D1Database, siteId: string, paymentId: string, ts: number) {
  return db.prepare('UPDATE payments SET mrr_until = MIN(mrr_until, ?) WHERE id = ? AND site_id = ? AND mrr_until IS NOT NULL').bind(ts, paymentId, siteId);
}

/** MRR per site at a moment, in minor units (`mrr`). Sites without any have no row. */
export function mrrStatement(db: D1Database, siteIds: string[], at: number) {
  return db
    .prepare(
      // MAX(ts) makes SQLite take the other columns from the subscription's latest payment.
      `SELECT site_id, CAST(ROUND(SUM(monthly)) AS INTEGER) AS mrr FROM (
         SELECT site_id, amount * mrr_share AS monthly, MAX(ts) FROM payments
         WHERE site_id IN (${siteIds.map(() => '?').join(', ')}) AND mrr_until > ? AND ts <= ?
         GROUP BY site_id, COALESCE(subscription_id, customer_id, email, id)
       ) GROUP BY site_id`,
    )
    .bind(...siteIds, at, at);
}
