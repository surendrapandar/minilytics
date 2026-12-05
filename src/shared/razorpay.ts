/** Razorpay's ids (pay_…, rfnd_…) overlap Dodo's, so they're stored under a provider prefix. */
export const razorpayPaymentId = (id: string) => `razorpay:${id}`;
