-- Razorpay webhook (POST /api/webhooks/razorpay/:siteId), verified with the secret typed in Razorpay → Webhooks.
ALTER TABLE sites ADD COLUMN razorpay_webhook_secret TEXT;
-- Optional: only count payments from these payment links (plink_…) or subscription plans (plan_…), comma-separated.
-- For a Razorpay account that sells for several sites: every webhook receives every payment.
ALTER TABLE sites ADD COLUMN razorpay_filter_ids TEXT;
