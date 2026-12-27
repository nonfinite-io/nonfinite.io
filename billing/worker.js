/* nonfinite subscriptions: a Cloudflare Worker between nonfinite.io and Stripe Billing.

   GET  /plans       price, seat limits, agreement version, and whether sign-up is open
   POST /subscribe   { plan, seats, agreed: "<agreement version>", attempt: "<random id per click>" }
                     -> { url } of a Stripe-hosted page that starts the monthly subscription
   GET  /subscription?session_id=cs_...   -> { status, paid, source } so the site only says
                     thanks, and hands over the source code, once Stripe confirms the payment

   Prices live in PLANS below, never in the browser. Card details only ever go to Stripe.
   Customers change seats, update their card and cancel on Stripe's customer portal (PORTAL_URL).

   Settings (wrangler.toml, or Cloudflare dashboard > Worker > Settings > Variables and secrets):
     STRIPE_KEY   secret, a Stripe restricted key with Checkout Sessions: Write
     SIGNUP       "on" opens sign-up. Anything else keeps it closed.
     PORTAL_URL   Stripe's customer portal link. Sign-up stays closed without it,
                  because customers must be able to cancel online.
     SOURCE_URL   the zip with nRemote's source code. Paying customers get it on the thank-you
                  page. Sign-up stays closed without it: nRemote's license (AGPL-3.0) requires it.
     LIMITER      rate limit binding: tries per visitor and minute
     ALLOWED_ORIGINS   comma list, default "https://nonfinite.io,https://www.nonfinite.io"
*/

// To sell another subscription, add it here and give it a page with a data-plan form.
//   cents: price per seat per month   taxCode: Stripe Tax category (this one: SaaS, business use)
const PLANS = {
  nremote: {
    name: "nRemote seat",
    description: "Hosted nRemote for one technician, billed monthly",
    cents: 500, minSeats: 1, maxSeats: 100,
    taxCode: "txcd_10103001",
    agreement: "2026-12-27",   // the date shown on /nremote/agreement/; change both together
    page: "https://nonfinite.io/nremote/",
  },
};
const SUPPORT = "sales@nonfinite.io";

const portalOk = u => /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/.test(u || "");
const sourceOk = u => /^https:\/\/\S+$/.test(u || "");

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "https://nonfinite.io,https://www.nonfinite.io").split(",").map(s => s.trim());
    const cors = { Vary: "Origin", ...(allowed.includes(origin) ? { "Access-Control-Allow-Origin": origin } : {}) };
    const json = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...cors, ...extra } });

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors,
        "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
    }
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    const open = env.SIGNUP === "on" && !!env.STRIPE_KEY && portalOk(env.PORTAL_URL) && sourceOk(env.SOURCE_URL);
    const tooMany = async () => env.LIMITER && !(await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "none" })).success;
    try {
      if (path === "/plans" && request.method === "GET") {
        const plans = Object.fromEntries(Object.entries(PLANS).map(([key, p]) =>
          [key, { name: p.name, cents: p.cents, min: p.minSeats, max: p.maxSeats, agreement: p.agreement }]));
        return json({ open, plans, portal: portalOk(env.PORTAL_URL) ? env.PORTAL_URL : null },
          200, { "Cache-Control": "public, max-age=60" });
      }
      if (path === "/subscription" && request.method === "GET") {
        const id = url.searchParams.get("session_id") || "";
        if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id) || !env.STRIPE_KEY) return json({ error: "Not found." }, 404);
        if (await tooMany()) return json({ error: "Please wait a minute and try again." }, 429);
        const s = await stripe(env, "GET", "/v1/checkout/sessions/" + id);
        if (s.mode !== "subscription") return json({ error: "Not found." }, 404);
        const paid = s.status === "complete" && s.payment_status === "paid";
        return json({ status: s.status, paid, ...(paid && sourceOk(env.SOURCE_URL) ? { source: env.SOURCE_URL } : {}) });
      }
      if (path === "/subscribe" && request.method === "POST") {
        if (!allowed.includes(origin)) return json({ error: "Not allowed." }, 403);
        if (!open) return json({ error: `Sign-up isn't open yet. Email ${SUPPORT} and I'll help you.` }, 503);
        if (await tooMany()) return json({ error: "Please wait a minute and try again." }, 429);
        return await subscribe(request, env, json);
      }
      return json({ error: "Not found." }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ error: `Sign-up is having trouble right now. Please try again, or email ${SUPPORT}.` }, 502);
    }
  },
};

async function subscribe(request, env, json) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const key = String(body?.plan || "");
  if (!Object.hasOwn(PLANS, key)) return json({ error: "That plan isn't for sale." }, 400);
  const plan = PLANS[key], seats = Number(body.seats);
  if (!Number.isInteger(seats) || seats < plan.minSeats) return json({ error: "Enter how many seats you need." }, 400);
  if (seats > plan.maxSeats) return json({ error: `For more than ${plan.maxSeats} seats, email ${SUPPORT}.` }, 400);
  // The page sends the version the customer ticked. An old tab with an older agreement has to reload.
  if (!body.agreed) return json({ error: "Tick the box to accept the agreement." }, 400);
  if (body.agreed !== plan.agreement) return json({ error: "The agreement has changed. Reload the page and read it again." }, 409);

  const terms = { plan: key, agreement: plan.agreement, source: "nonfinite.io" };
  const monthly = "$" + (plan.cents * seats / 100).toFixed(2);
  // A repeated click (same attempt, same seats) gets the same Stripe page back instead of a second one.
  const attempt = /^[A-Za-z0-9-]{8,64}$/.test(String(body.attempt || "")) ? body.attempt : crypto.randomUUID();
  const session = await stripe(env, "POST", "/v1/checkout/sessions", {
    mode: "subscription",
    success_url: plan.page + "?subscribed={CHECKOUT_SESSION_ID}#subscribe",
    cancel_url: plan.page + "#subscribe",
    line_items: [{
      quantity: seats,
      price_data: { currency: "usd", unit_amount: plan.cents, tax_behavior: "exclusive", recurring: { interval: "month" },
                    product_data: { name: plan.name, description: plan.description, tax_code: plan.taxCode, metadata: { plan: key } } },
    }],
    custom_fields: [{ key: "company", type: "text", label: { type: "custom", custom: "Company name" }, text: { maximum_length: 100 } }],
    custom_text: { submit: { message: `${monthly} plus any sales tax is charged today and every month until you cancel. Cancel any time from the Manage billing link on nonfinite.io/nremote.` } },
    billing_address_collection: "required",
    automatic_tax: { enabled: true },
    metadata: terms,
    subscription_data: { description: "nRemote seats, hosted by nonfinite", metadata: terms },
  }, `nf-sub-${attempt}-${key}-${seats}-${plan.agreement}`);
  if (!session.url) throw new Error("Stripe returned no checkout url");
  return json({ url: session.url });
}

// Stripe takes form-encoded bodies with bracketed keys, like line_items[0][price_data][currency]=usd
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out); else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, body, idempotencyKey) {
  const r = await fetch((env.STRIPE_BASE || "https://api.stripe.com") + path, {
    method,
    headers: { "Authorization": "Bearer " + env.STRIPE_KEY, "Content-Type": "application/x-www-form-urlencoded",
               ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body: body ? form(body).toString() : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Stripe ${method} ${path} ${r.status}: ${JSON.stringify(data.error || data)}`);
  return data;
}
