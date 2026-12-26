/* nonfinite cart checkout: a Cloudflare Worker between nonfinite.io and Stripe.

   GET  /products   price and availability for every product the site sells
   POST /checkout   { items: [{ key, qty }], attempt: "<random id per click>" }
                    -> { url } of a Stripe-hosted checkout page for the whole cart
   GET  /order?session_id=cs_...   -> { status, paid } so the thank-you page only says
                    thanks once Stripe confirms the payment

   Prices, names and stock live in PRODUCTS below, never in the browser. Only the products
   listed here can be bought, so coming-soon items can't reach checkout even if someone
   edits the page.

   Settings (Cloudflare dashboard > Worker > Settings > Variables and secrets):
     STRIPE_KEY      secret, a Stripe restricted key (rk_live_... or rk_test_...) with
                     Checkout Sessions: Write. Required for checkout.
   Sales tax: Stripe Tax works it out from the shipping address. It only charges tax in
   states added under Stripe > Tax > Registrations (Georgia).
     CHECKOUT        "on" opens checkout. Anything else, or missing, keeps it closed, key or no key.
     LIMITER         rate limit binding (wrangler.toml): tries per visitor and minute
     ALLOWED_ORIGINS comma list, default "https://nonfinite.io,https://www.nonfinite.io"
*/

// The store. To change a price, mark something sold out or add a product, edit this and redeploy.
//   cents: price in cents   stock: how many can be bought (null = made to order, no limit)
//   soldOut: true greys out the Add button on the site and blocks checkout
const PRODUCTS = {
  "m1g2g":         { name: "M1G-2G single to double gang adapter", cents: 750, stock: null },
  "m675-a":        { name: "M675-6 A universal top mount, outdoor rated", cents: 500, stock: null },
  "m675-b":        { name: "M675-6 B universal top mount, indoor rated", cents: 500, stock: null },
  "kt-lk-14":      { name: "KT-LK-1/4 12 VDC to dry contact board", cents: 1500, stock: 5 },
  "db9f":          { name: "DB9F female breakout, tool-free", cents: 700, stock: 5 },
  "telecor-black": { name: "Telecor e-Series drill template, black", cents: 600, stock: null },
  "telecor-red":   { name: "Telecor e-Series drill template, red", cents: 600, stock: null },
  "telecor-white": { name: "Telecor e-Series drill template, white", cents: 650, stock: null },
  "telecor-pink":  { name: "Telecor e-Series drill template, pink", cents: 600, stock: null },
  "ghostline":     { name: "Ghostline passive RS-232 sniffer", cents: 4900, stock: null },  // in stock; set a count here to cap it
  // Kobra Max kits: sold out (carried over from the old store so they can be switched back on)
  "kobra-max-mainboard":  { name: "Kobra Max Mainboard and Print Head Kit", cents: 3500, stock: 0, soldOut: true },
  "kobra-max-conversion": { name: "Kobra Max Conversion Board Kit", cents: 3500, stock: 0, soldOut: true },
};

const CONFIG = {
  shipping: { name: "UPS Ground, insured, with tracking", cents: 1500, freeFromCents: 10000 }, // free at $100+ before tax
  taxCodes: { product: "txcd_99999999", shipping: "txcd_92010001" },  // general tangible goods; shipping
  successUrl: "https://nonfinite.io/cart/?paid=1&session_id={CHECKOUT_SESSION_ID}",
  cancelUrl: "https://nonfinite.io/cart/",
  supportEmail: "sales@nonfinite.io",
  maxQty: 99,
  maxLines: 20,
};


export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "https://nonfinite.io,https://www.nonfinite.io").split(",").map(s => s.trim());
    const cors = allowed.includes(origin) ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {};
    const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json", ...cors, ...extra } });

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors,
        "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
    }
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    const open = env.CHECKOUT === "on" && !!env.STRIPE_KEY;
    const tooMany = async () => env.LIMITER && !(await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "none" })).success;
    try {
      if (path === "/products" && request.method === "GET") {
        return json({ products: catalog(), checkout: open, shipping_cents: CONFIG.shipping.cents,
                      free_shipping_from_cents: CONFIG.shipping.freeFromCents },
                    200, { "Cache-Control": "public, max-age=60" });
      }
      if (path === "/order" && request.method === "GET") {
        const id = new URL(request.url).searchParams.get("session_id") || "";
        if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id) || !open) return json({ error: "Not found." }, 404);
        if (await tooMany()) return json({ error: "Please wait a minute and try again." }, 429);
        const s = await stripe(env, "GET", "/v1/checkout/sessions/" + id);
        return json({ status: s.status, paid: s.payment_status === "paid" || s.payment_status === "no_payment_required" });
      }
      if (path === "/checkout" && request.method === "POST") {
        if (!allowed.includes(origin)) return json({ error: "Not allowed." }, 403);
        if (!open) return json({ error: "Checkout isn't open yet. Please email " + CONFIG.supportEmail + " to order." }, 503);
        if (await tooMany()) return json({ error: "Please wait a minute and try again." }, 429);
        return await checkout(request, env, json);
      }
      return json({ error: "Not found." }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ error: "Checkout is having trouble right now. Please try again, or email " + CONFIG.supportEmail + "." }, 502);
    }
  },
};

function catalog() {
  const out = {};
  for (const [key, p] of Object.entries(PRODUCTS)) {
    const max = p.stock == null ? CONFIG.maxQty : Math.min(Math.max(0, p.stock), CONFIG.maxQty);
    out[key] = { name: p.name, cents: p.cents, available: !p.soldOut && max > 0, max };
  }
  return out;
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

async function checkout(request, env, json) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const lines = new Map();
  for (const it of Array.isArray(body && body.items) ? body.items : []) {
    const key = String(it && it.key || ""), qty = Math.floor(Number(it && it.qty));
    if (!Object.hasOwn(PRODUCTS, key) || !(qty >= 1)) return json({ error: "Your cart has an item we can't sell. Please remove it and try again." }, 400);
    lines.set(key, (lines.get(key) || 0) + qty);
  }
  if (!lines.size) return json({ error: "Your cart is empty." }, 400);
  if (lines.size > CONFIG.maxLines) return json({ error: "That's a big order. Please email " + CONFIG.supportEmail + " for a quote." }, 400);

  const live = catalog();
  const problems = [];
  for (const [key, qty] of lines) {
    const p = live[key];
    if (!p.available) problems.push({ key, max: 0, message: `${p.name} is sold out.` });
    else if (qty > p.max) problems.push({ key, max: p.max, message: `Only ${p.max} of ${p.name} available.` });
  }
  if (problems.length) return json({ error: problems.map(p => p.message).join(" "), problems }, 409);

  const subtotal = [...lines].reduce((t, [key, qty]) => t + PRODUCTS[key].cents * qty, 0);
  const freeShip = subtotal >= CONFIG.shipping.freeFromCents;

  // A retried click (same attempt id and same cart) gets the same session back instead of a new one.
  const attempt = /^[A-Za-z0-9-]{8,64}$/.test(String(body.attempt || "")) ? body.attempt : crypto.randomUUID();
  const cartKey = [...lines].map(([k, q]) => k + "x" + q).join(".");
  const session = await stripe(env, "POST", "/v1/checkout/sessions", {
    mode: "payment",
    success_url: CONFIG.successUrl,
    cancel_url: CONFIG.cancelUrl,
    line_items: [...lines].map(([key, qty]) => ({
      quantity: qty,
      price_data: { currency: "usd", unit_amount: PRODUCTS[key].cents, tax_behavior: "exclusive",
                    product_data: { name: PRODUCTS[key].name, tax_code: CONFIG.taxCodes.product, metadata: { key } } },
    })),
    shipping_address_collection: { allowed_countries: ["US"] },
    shipping_options: [{ shipping_rate_data: {
      type: "fixed_amount", display_name: (freeShip ? "Free shipping, " : "") + CONFIG.shipping.name,
      fixed_amount: { amount: freeShip ? 0 : CONFIG.shipping.cents, currency: "usd" },
      tax_behavior: "exclusive", tax_code: CONFIG.taxCodes.shipping,
    } }],
    automatic_tax: { enabled: true },
    phone_number_collection: { enabled: true },
    metadata: { source: "nonfinite.io cart" },
    payment_intent_data: { description: "nonfinite.io order" },
  }, "nf-checkout-" + attempt + "-" + cartKey.slice(0, 100));
  if (!session.url) throw new Error("Stripe returned no checkout url");
  return json({ url: session.url });
}
