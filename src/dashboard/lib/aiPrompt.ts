import type { Site } from './api';

/** Server-side crawler reporting. Only bot-looking user agents are sent, so human traffic costs no requests. */
export const BOT_SNIPPET = (origin: string) => `const ua = request.headers.get('user-agent') || '';
if (process.env.MINILYTICS_API_KEY && /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|chatgpt-user|claude-user|perplexity|bytespider/i.test(ua)) {
  fetch('${origin}/api/v1/bots', {
    method: 'POST',
    headers: {
      'Authorization': \`Bearer \${process.env.MINILYTICS_API_KEY}\`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url: request.url, user_agent: ua }),
  }).catch(() => {});
}`;

/**
 * A copy-paste prompt for the site owner's coding AI (Claude Code, Cursor, Copilot…),
 * filled with this site's real values so the AI can install tracking and revenue attribution itself.
 * The API key and webhook secret are deliberately left out: the integration doesn't need them in code.
 */
export function buildAiPrompt(site: Site, origin: string): string {
  const script = `<script defer data-website-id="${site.id}" src="${origin}/js/script.js"></script>`;
  return `You are setting up Minilytics analytics + revenue attribution in this codebase. Minilytics is my self-hosted analytics (like DataFast / Plausible). Do the work directly in the code. Only ask me questions about things you cannot find out by reading the codebase, and ask them all together, up front, before making changes.

## My Minilytics values (already correct — use them as-is)
- Dashboard / API host: ${origin}
- Website ID: ${site.id}
- Tracked domain: ${site.domain} (all subdomains such as app.${site.domain} count as the same site)
- Revenue currency: ${site.currency}
- Script tag:
  ${script}

## Task 1 — Install the tracking script on every page
- Find how this project renders the HTML <head> (e.g. Next.js app/layout.tsx or pages/_document.tsx, Vite/CRA index.html, Astro/Nuxt/SvelteKit/Remix root layout, plain HTML files, WordPress header.php…) and add the script tag so it loads on EVERY page, including the logged-in app and any subdomains that live in this repo.
- Next.js: use next/script: <Script defer data-website-id="${site.id}" src="${origin}/js/script.js" strategy="afterInteractive" />
- Keep the exact attributes. Load it once only. Single-page-app navigation is tracked automatically; do not add manual pageview calls.
- If the project has a Content-Security-Policy, allow ${origin} in script-src and connect-src.

## Task 2 — Revenue attribution with Dodo Payments, Stripe or Polar
The script stores two first-party cookies: \`ml_vid\` (visitor id) and \`ml_sid\` (session id). Pass them to checkout so Minilytics can credit the visit that led to a payment.
- Search the codebase for payment code. Dodo: "dodopayments", "DodoPayments", "checkoutSessions.create", "payments.create", "subscriptions.create", "checkout.dodopayments.com", "/buy/". Stripe: "stripe", "checkout.sessions.create", "buy.stripe.com". Polar: "@polar-sh/sdk", "polar.checkouts.create", "buy.polar.sh". Razorpay: "razorpay", "orders.create", "paymentLink.create", "subscriptions.create", "rzp.io".
- Where a checkout/payment/subscription is created on the SERVER, read the cookies from the incoming request and MERGE them into the existing metadata (never drop existing metadata keys):
    metadata: { ...existingMetadata, ml_visitor_id: <cookie ml_vid> ?? '', ml_session_id: <cookie ml_sid> ?? '' }
  Next.js App Router example: const jar = await cookies(); jar.get('ml_vid')?.value
- If the checkout request is made from the BROWSER to the server (fetch/axios), it normally already sends cookies on the same domain. If the API is on a different domain, read the ids in the browser with window.minilytics.attribution() (returns { ml_visitor_id, ml_session_id }) and send them in the request body, then put them in metadata on the server.
- Static Dodo payment links (<a href="https://checkout.dodopayments.com/buy/...">) need no change — the script adds metadata to them automatically on click. But if code redirects to a payment link with JavaScript (window.location = ...), append the params yourself: ?metadata_ml_visitor_id=<id>&metadata_ml_session_id=<id> using window.minilytics.attribution().
- Make sure every checkout has a return/redirect URL on this site (e.g. return_url: 'https://${site.domain}/thanks' for checkout sessions, or ?redirect_url=... on payment links), and that page loads the Minilytics script. Dodo appends ?payment_id=... (or ?subscription_id=...) to it, and Minilytics uses that to link the payment to the visitor even if metadata is lost. Keep those query params on the URL (don't strip them before the page loads).
- Stripe Checkout: put the same two keys in the session's metadata, and make success_url a page on this site ending in ?session_id={CHECKOUT_SESSION_ID} (Stripe fills it in; Minilytics uses it to match the payment). Stripe Payment Links (buy.stripe.com) need no change — the script sets client_reference_id on click, unless the code already sets its own.
- Polar Checkout Sessions: include the two metadata keys and set the success URL to https://${site.domain}/thanks?checkout_id={CHECKOUT_ID}. The tracker sets reference_id for Polar Checkout Links unless a merchant reference is present.
- I connect the webhook in the provider's dashboard (Dodo: ${origin}/api/webhooks/dodo/${site.id}, Stripe: ${origin}/api/webhooks/stripe/${site.id}, Polar: ${origin}/api/webhooks/polar/${site.id}, Razorpay: ${origin}/api/webhooks/razorpay/${site.id}).

## Task 3 — Identify logged-in users
Right after a successful login/signup (and on app load when a user session exists), call:
  window.minilytics?.('identify', { user_id: user.id, email: user.email, name: user.name })
This links anonymous visits to the person, and is a fallback for attributing payments by email.

## Task 4 — Track key buttons as goals
Add data attributes to the most important calls-to-action (no JS needed), using short snake_case names:
  <button data-ml-goal="signup_click">  ·  data-ml-goal="start_trial"  ·  data-ml-goal="pricing_cta"  ·  data-ml-goal="checkout_click"
Optional details: data-ml-goal-plan="pro". From code: window.minilytics?.('goal', 'signup_completed', { plan: 'pro' }).
Track at least: the main signup/get-started button(s), pricing-page plan buttons, and the checkout/buy button. Also fire window.minilytics?.('goal', 'signup_completed') after a successful signup.

## Task 5 — Report crawler visits (bot analytics)
Most crawlers (Googlebot, GPTBot, ClaudeBot, ChatGPT-User, Perplexity…) don't run JavaScript, so the script above can't see them. The backend must report them.
- Find where every incoming page request passes through the server: Next.js middleware.ts, Express/Fastify/Hono middleware, a Cloudflare Worker fetch handler, SvelteKit hooks.server, Nuxt/Remix/Astro server middleware, etc. Add the snippet below there, adapted to the framework (use the real request URL and user-agent header).
- It must not delay the response: don't await it. On edge/serverless runtimes wrap it in the platform's waitUntil (Next.js middleware: event.waitUntil(...) or after(); Cloudflare: ctx.waitUntil(...)).
- Read the key from the environment variable MINILYTICS_API_KEY. Never hardcode it and never send it to the browser. Add MINILYTICS_API_KEY= to .env.example (empty) if the project has one. Do nothing when the variable is missing.
- Keep the user-agent check: it skips human visitors so they cost no extra requests.
- If this site is fully static with no server or middleware of its own, skip this task and tell me.

\`\`\`
${BOT_SNIPPET(origin)}
\`\`\`

## TypeScript
If the project uses TypeScript, add a global declaration so calls type-check:
  declare global { interface Window { minilytics?: ((cmd: 'goal' | 'identify' | 'pageview', a?: any, b?: any) => void) & { attribution?: () => { ml_visitor_id?: string; ml_session_id?: string } } } }
Always call it with optional chaining (window.minilytics?.(...)) so pages never break if the script is blocked.

## Rules
- Make minimal, focused changes that match the existing code style. Don't refactor unrelated code.
- Don't hardcode secrets. None are needed for this setup.
- The script ignores localhost by default. To test locally add data-allow-localhost to the script tag temporarily (remove it before committing), or test on the deployed site.

## When you are done, reply with
1. A list of every file you changed and why.
2. Which checkout/payment code paths now send ml_visitor_id / ml_session_id (and any you could not find or were unsure about).
3. Which goals you added and where.
4. Where you added crawler reporting (Task 5), or why you couldn't. Remind me to copy the API key from Minilytics → Settings & install → Bot analytics and set it as MINILYTICS_API_KEY in my server environment (local .env and production), then redeploy.
5. How I can verify: open the site, in DevTools → Network a POST to ${origin}/api/event returns 202, and the visit appears in my Minilytics dashboard within seconds.`;
}
