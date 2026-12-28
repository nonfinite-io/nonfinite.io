/* nonfinite subscriptions: a Cloudflare Worker between nonfinite.io and Stripe Billing.

   GET  /plans       price, seat limits, agreement version, and whether sign-up is open
   POST /subscribe   { plan, seats, cents: <price shown>, agreed: "<agreement version>", name: "<who accepts>",
                       claim: "<SHA-256 of a secret the page keeps>", attempt: "<random id per click>" }
                     -> { url } of a Stripe-hosted page that starts the monthly subscription
   POST /claim       { session_id, secret } from the browser that paid -> { state, url, username }: the page where
                     the buyer sets their password, once nRemote's server has made their company
   GET  /subscription?session_id=cs_...   -> { status, paid } so the site only says thanks once
                     Stripe confirms the payment
   POST /stripe      Stripe's webhook. Reports the subscription's seats to the product's server, so a
                     customer's seat limit follows what they pay for.

   The price is the product's default price in Stripe, so changing it there changes it on the site. Whoever
   subscribed before keeps the price they accepted. Card details only ever go to Stripe.
   Customers change seats, update their card and cancel on Stripe's customer portal (PORTAL_URL).
   Every day each subscription is reported again, in case a webhook never arrived, until a week
   after it ended.

   Settings (wrangler.toml, or Cloudflare dashboard > Worker > Settings > Variables and secrets):
     STRIPE_KEY   secret, a Stripe restricted key: Checkout Sessions: Write, Subscriptions: Read,
                  Products: Read, Prices: Read
     STRIPE_WEBHOOK_SECRET   secret, the webhook endpoint's signing secret (whsec_...)
     NREMOTE_KEY  secret shared with nRemote's server (NF_BILLING_KEY there), 32 characters or more
     NREMOTE_PRODUCT   id of the seat in Stripe's product catalog (prod_...)
     SIGNUP       "on" opens sign-up. Anything else keeps it closed.
     PORTAL_URL   Stripe's customer portal link. Sign-up stays closed without it,
                  because customers must be able to cancel online.
     LIMITER      rate limit binding: tries per visitor and minute
     ALLOWED_ORIGINS   comma list, default "https://nonfinite.io,https://www.nonfinite.io"
*/

import { PLANS, form } from "./plans.js";

const SUPPORT = "sales@nonfinite.io";

const portalOk = u => /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/.test(u || "");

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
    // Money is only taken when the seats can also be changed, cancelled and handed over.
    const open = env.SIGNUP === "on" && !!env.STRIPE_KEY && portalOk(env.PORTAL_URL) && !!env.STRIPE_WEBHOOK_SECRET
      && Object.values(PLANS).every(p => /^prod_\w+$/.test(env[p.product] || "") && (env[p.report.key] || "").length >= 32);
    const tooMany = async () => env.LIMITER && !(await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "none" })).success;
    try {
      if (path === "/plans" && request.method === "GET") {
        const cents = p => seatPrice(env, p).then(x => x.cents, e => { if (open) console.error(e); return p.cents; });
        const plans = Object.fromEntries(await Promise.all(Object.entries(PLANS).map(async ([key, p]) =>
          [key, { name: p.name, cents: await cents(p), min: p.minSeats, max: p.maxSeats, agreement: p.agreement }])));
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
        return json({ status: s.status, paid });
      }
      if (path === "/subscribe" && request.method === "POST") {
        if (!allowed.includes(origin)) return json({ error: "Not allowed." }, 403);
        if (!open) return json({ error: `Sign-up isn't open yet. Email ${SUPPORT} and I'll help you.` }, 503);
        if (await tooMany()) return json({ error: "Please wait a minute and try again." }, 429);
        return await subscribe(request, env, json);
      }
      if (path === "/claim" && request.method === "POST") {
        if (!allowed.includes(origin)) return json({ error: "Not allowed." }, 403);
        if (await tooMany()) return json({ error: "Please wait a minute and try again." }, 429);
        return await claim(request, env, json);
      }
      if (path === "/stripe" && request.method === "POST") return await webhook(request, env);
      return json({ error: "Not found." }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ error: `Sign-up is having trouble right now. Please try again, or email ${SUPPORT}.` }, 502);
    }
  },

  async scheduled(event, env) {
    if (!env.STRIPE_KEY) return;
    const failed = [];
    for (let after = "", more = true; more;) {
      const page = await stripe(env, "GET", "/v1/subscriptions?status=all&limit=100" + (after && `&starting_after=${after}`));
      for (const s of page.data) if (!(s.ended_at < Date.now() / 1000 - 7 * 86400 && s.ended_at)) await report(env, s.id).catch(e => failed.push(`${s.id}: ${e.message}`));
      after = page.data.at(-1)?.id; more = page.has_more && !!after;
    }
    if (failed.length) throw new Error(`Not reported: ${failed.join("; ")}`);
  },
};

const hmac = async (key, text) => {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
};
const sha256 = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

// Stripe sends an event again for up to three days unless it gets a 2xx, so a failure here is only a delay.
async function webhook(request, env) {
  const body = await request.text(), parts = (request.headers.get("Stripe-Signature") || "").split(",").map(p => p.split("="));
  const t = parts.find(p => p[0] === "t")?.[1], want = env.STRIPE_WEBHOOK_SECRET && /^\d+$/.test(t || "") && await hmac(env.STRIPE_WEBHOOK_SECRET, `${t}.${body}`);
  if (!want || Math.abs(Date.now() / 1000 - t) > 300 || !parts.some(([k, v]) => k === "v1" && same(want, v || ""))) return new Response("Not signed.", { status: 400 });
  const { type, data } = JSON.parse(body);
  const id = type.startsWith("customer.subscription.") ? data.object.id : type === "checkout.session.completed" ? data.object.subscription : null;
  if (id) await report(env, id);
  return new Response("ok");
}

// Events can come late or out of order, so what they say isn't used: the subscription is read from Stripe again.
// readAt is from before that, so the server can tell which of two reports is newer.
async function report(env, id) {
  const readAt = Date.now();
  const s = await stripe(env, "GET", "/v1/subscriptions/" + id);
  const plan = Object.hasOwn(PLANS, s.metadata?.plan || "") && PLANS[s.metadata.plan];
  if (!plan) return;
  const session = (await stripe(env, "GET", `/v1/checkout/sessions?limit=1&subscription=${id}`)).data[0];
  const body = JSON.stringify({
    sub_id: s.id, customer_id: s.customer, status: s.pause_collection ? "paused" : s.status, test: !s.livemode, read_at: readAt,
    // Whatever the price: customers from before a price change keep their old one.
    seats: s.items.data.reduce((n, i) => n + i.quantity, 0),
    // Paid, not only signed up: some ways to pay take days. A new customer is only set up then.
    confirmed: session?.payment_status === "paid",
    // The month last billed for. After a cancellation the seats work until then.
    paid_until: Math.max(0, ...s.items.data.map(i => i.current_period_end || 0)),
    cancel_at: s.cancel_at || (s.cancel_at_period_end ? s.items.data[0]?.current_period_end : 0) || 0,
    // What the buyer accepted, when and who: it was saved with the subscription when they did.
    agreement: s.metadata.agreement || "", accepted_by: s.metadata.accepted_by || "", accepted_at: session?.created || 0, cents: Number(s.metadata.cents) || 0,
    name: session?.custom_fields?.find(f => f.key === "company")?.text?.value || "", email: session?.customer_details?.email || "",
  });
  await tell(env, plan, "", body);
}

async function tell(env, plan, path, body) {
  const at = String(Math.floor(Date.now() / 1000));
  const r = await fetch((env.REPORT_URL || plan.report.url) + path, { method: "POST", body, headers: {
    "Content-Type": "application/json", "X-NF-Time": at, "X-NF-Sign": await hmac(env[plan.report.key] || "-", `${at}.${body}`) } });
  if (!r.ok) throw new Error(`the server answered ${r.status}`);
  return r;
}

// The buyer goes on to set a password without waiting for an email. Only the browser that paid can: it made a secret
// before going to Stripe, and Stripe keeps its fingerprint. A session id alone, which is in the address, isn't enough.
async function claim(request, env, json) {
  const body = await request.json().catch(() => null), id = String(body?.session_id || ""), secret = String(body?.secret || "");
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id) || !/^[a-f0-9]{64}$/.test(secret) || !env.STRIPE_KEY) return json({ error: "Not found." }, 404);
  const s = await stripe(env, "GET", "/v1/checkout/sessions/" + id), plan = Object.hasOwn(PLANS, s.metadata?.plan || "") && PLANS[s.metadata.plan];
  if (!plan || s.mode !== "subscription" || !same(await sha256(secret), s.metadata.claim || "")) return json({ error: "Not found." }, 404);
  if (s.status !== "complete" || s.payment_status !== "paid") return json({ state: "wait" });
  const ask = async () => (await tell(env, plan, "/claim", JSON.stringify({ claim: true, sub_id: s.subscription }))).json();
  let r = await ask();
  if (r.state === "wait") { await report(env, s.subscription); r = await ask(); } // sooner than Stripe's webhook
  return json(r);
}

// The product's default price in Stripe, asked at most once a minute.
const prices = new WeakMap();
async function seatPrice(env, plan) {
  const id = env[plan.product] || "", kept = prices.get(env)?.[id];
  if (kept && Date.now() - kept.at < 60000) return kept;
  if (!/^prod_\w+$/.test(id) || !env.STRIPE_KEY) throw new Error("No product is set");
  const { active, default_price: p } = await stripe(env, "GET", `/v1/products/${id}?expand[]=default_price`);
  if (!active || !p?.active || !Number.isInteger(p.unit_amount) || p.unit_amount < 1 || p.currency !== "usd" || p.recurring?.interval !== "month" || p.recurring.interval_count !== 1)
    throw new Error("The seat's default price in Stripe isn't a monthly price in dollars");
  const now = { id: p.id, cents: p.unit_amount, at: Date.now() };
  prices.set(env, { ...prices.get(env), [id]: now });
  return now;
}

async function subscribe(request, env, json) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const key = String(body?.plan || "");
  if (!Object.hasOwn(PLANS, key)) return json({ error: "That plan isn't for sale." }, 400);
  const plan = PLANS[key], seats = Number(body.seats);
  if (!Number.isInteger(seats) || seats < plan.minSeats) return json({ error: "Enter how many seats you need." }, 400);
  if (seats > plan.maxSeats) return json({ error: `For more than ${plan.maxSeats} seats, email ${SUPPORT}.` }, 400);
  // The page sends the version the customer accepted. An old tab with an older agreement has to reload.
  if (!body.agreed) return json({ error: "Accept the agreement first." }, 400);
  if (body.agreed !== plan.agreement) return json({ error: "The agreement has changed. Reload the page and read it again." }, 409);

  const name = String(body.name || "").replace(/\s+/g, " ").trim();
  if (!/^\S+ .*\S$/.test(name) || name.length > 100) return json({ error: "Type your first and last name." }, 400);
  if (!/^[a-f0-9]{64}$/.test(String(body.claim || ""))) return json({ error: "Bad request." }, 400);
  const price = await seatPrice(env, plan);
  if (body.cents !== price.cents) return json({ error: "The price has changed. Check the new total, then accept again.", cents: price.cents }, 409);

  const terms = { plan: key, agreement: plan.agreement, accepted_by: name, cents: price.cents, claim: body.claim, source: "nonfinite.io" };
  const monthly = "$" + (price.cents * seats / 100).toFixed(2);
  // A repeated click (same attempt, same seats) gets the same Stripe page back instead of a second one.
  const attempt = /^[A-Za-z0-9-]{8,64}$/.test(String(body.attempt || "")) ? body.attempt : crypto.randomUUID();
  const session = await stripe(env, "POST", "/v1/checkout/sessions", {
    mode: "subscription",
    success_url: plan.page + "?subscribed={CHECKOUT_SESSION_ID}#subscribe",
    cancel_url: `${plan.accept}?seats=${seats}#accept`,
    line_items: [{ quantity: seats, price: price.id }],
    custom_fields: [{ key: "company", type: "text", label: { type: "custom", custom: "Company name" }, text: { maximum_length: 100 } }],
    custom_text: { submit: { message: `${monthly} plus any sales tax is charged today and every month until you cancel. Cancel any time from the Manage billing link on nonfinite.io/nremote.` } },
    billing_address_collection: "required",
    automatic_tax: { enabled: true },
    metadata: terms,
    subscription_data: { description: "nRemote seats, hosted by nonfinite", metadata: terms },
  }, `nf-sub-${attempt}-${(await sha256(JSON.stringify([terms, seats, price.id]))).slice(0, 24)}`);
  if (!session.url) throw new Error("Stripe returned no checkout url");
  return json({ url: session.url });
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
