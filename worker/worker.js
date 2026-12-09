/* nonfinite cart checkout: a Cloudflare Worker between nonfinite.io and Square.

   GET  /products   live price and stock for every product the site sells
   POST /checkout   { items: [{ key, qty }], state: "GA" }
                    -> { url } of a Square-hosted checkout page for the whole cart

   Prices, names and stock always come from the Square catalog, never from the browser.
   Only the products listed in PRODUCTS below can be bought, so coming-soon and sold-out
   catalog items can never reach checkout even if someone edits the page.

   Settings (Cloudflare dashboard > Worker > Settings > Variables and secrets):
     SQUARE_TOKEN    secret, a Square production access token (required)
     SQUARE_ENV      "production" (default) or "sandbox"
     ALLOWED_ORIGINS comma list, default "https://nonfinite.io,https://www.nonfinite.io"
*/

// Site key -> Square item variation id. Add a product here and in the site to sell it.
const PRODUCTS = {
  "m1g2g":         "JHRUWQ52RZR3VNO2G2IDCWBD", // M1G-2G
  "m675-a":        "FENEJZETV7ZJMBNVXCL6OQUG", // M675-6 A, outdoor rated
  "m675-b":        "BLBCBMEXTVQHTGT3LYTCINNK", // M675-6 B, indoor rated
  "kt-lk-14":      "FMHWVJ6JUFK7HYT4T2P7JMET", // KT-LK-1/4
  "db9f":          "PLKFEZINELPDMYDJKKXAOYPX", // DB9F
  "telecor-red":   "BBURH6MFTUI63BECA3B7OXN3", // Telecor e-Series drill template, red
  "telecor-black": "OAHZZLAHXBXVIUFMV2ZOUW6I", // black
  "telecor-white": "KFKIWAIRRFSH6DTMAOL5UQBN", // white
  "telecor-pink":  "HCPVKCXG6VWNDTQXFDU4CLT2", // pink
};

const CONFIG = {
  location: "L7C7BMVJ8ZWYM",
  tax: "SXAFVTU5KNY3TS6J3QNDUEMG",          // the Square "Cobb" 6% sales tax
  taxStates: ["GA"],                         // charge sales tax when shipping here
  shipping: { name: "Shipping (UPS Ground, insured, tracking)", cents: 1500, freeFromCents: 10000 }, // free at $100+ before tax
  returnUrl: "https://nonfinite.io/cart/?paid=1",
  supportEmail: "sales@nonfinite.io",
  maxQty: 99,
  maxLines: 20,
  squareVersion: "2026-11-18",
};

const TAX_KEY = "_tax_percent";
const API = { production: "https://connect.squareup.com", sandbox: "https://connect.squareupsandbox.com" };
const STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR".split(" "));

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "https://nonfinite.io,https://www.nonfinite.io").split(",").map(s => s.trim());
    const cors = allowed.includes(origin) ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {};
    const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json", ...cors, ...extra } });

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors,
        "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
    }
    if (!env.SQUARE_TOKEN) return json({ error: "Checkout isn't set up yet." }, 503);

    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    try {
      if (path === "/products" && request.method === "GET") {
        const { [TAX_KEY]: taxPercent, ...products } = await catalog(env);
        return json({ products, shipping_cents: CONFIG.shipping.cents, free_shipping_from_cents: CONFIG.shipping.freeFromCents, tax_states: CONFIG.taxStates, tax_percent: taxPercent }, 200,
                    { "Cache-Control": "public, max-age=60" });
      }
      if (path === "/checkout" && request.method === "POST") {
        if (!allowed.includes(origin)) return json({ error: "Not allowed." }, 403);
        return await checkout(request, env, json);
      }
      return json({ error: "Not found." }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ error: "Checkout is having trouble right now. Please try again, or email " + CONFIG.supportEmail + "." }, 502);
    }
  },
};

async function square(env, method, path, body) {
  const base = env.SQUARE_BASE || API[env.SQUARE_ENV === "sandbox" ? "sandbox" : "production"];
  const r = await fetch(base + path, {
    method,
    headers: { "Authorization": "Bearer " + env.SQUARE_TOKEN, "Square-Version": CONFIG.squareVersion, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Square ${method} ${path} ${r.status}: ${JSON.stringify(data.errors || data)}`);
  return data;
}

// Live name, price and stock for each product in PRODUCTS, read from Square.
async function catalog(env) {
  const ids = Object.values(PRODUCTS);
  const [objs, counts] = await Promise.all([
    square(env, "POST", "/v2/catalog/batch-retrieve", { object_ids: [...ids, CONFIG.tax], include_related_objects: true }),
    square(env, "POST", "/v2/inventory/counts/batch-retrieve", { catalog_object_ids: ids, location_ids: [CONFIG.location], states: ["IN_STOCK"] }),
  ]);
  const items = new Map((objs.related_objects || []).filter(o => o.type === "ITEM").map(o => [o.id, o]));
  const vars = new Map((objs.objects || []).filter(o => o.type === "ITEM_VARIATION" && !o.is_deleted).map(o => [o.id, o]));
  const stock = new Map((counts.counts || []).map(c => [c.catalog_object_id, Number(c.quantity)]));

  const tax = (objs.objects || []).find(o => o.id === CONFIG.tax && o.type === "TAX" && !o.is_deleted);
  const out = { [TAX_KEY]: tax && tax.tax_data.enabled !== false ? Number(tax.tax_data.percentage) : 0 };
  for (const [key, id] of Object.entries(PRODUCTS)) {
    const v = vars.get(id);
    if (!v) { out[key] = { available: false }; continue; }
    const d = v.item_variation_data;
    const item = items.get(d.item_id);
    const here = (d.location_overrides || []).find(o => o.location_id === CONFIG.location) || {};
    const tracked = here.track_inventory ?? d.track_inventory ?? false;
    const soldOut = here.sold_out === true;
    const atLocation = v.present_at_all_locations ? !(v.absent_at_location_ids || []).includes(CONFIG.location)
                                                  : (v.present_at_location_ids || []).includes(CONFIG.location);
    const left = tracked ? Math.max(0, Math.floor(stock.get(id) || 0)) : null;
    const archived = item && item.item_data && item.item_data.is_archived;
    const fixed = d.pricing_type === "FIXED_PRICING" && d.price_money && d.price_money.currency === "USD";
    out[key] = {
      name: item ? item.item_data.name : d.name,
      variation: d.name,
      cents: fixed ? d.price_money.amount : null,
      available: !!(fixed && d.sellable !== false && atLocation && !archived && !soldOut && (left === null || left > 0)),
      max: left === null ? CONFIG.maxQty : Math.min(left, CONFIG.maxQty),
    };
  }
  return out;
}

async function checkout(request, env, json) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const lines = new Map();
  for (const it of Array.isArray(body && body.items) ? body.items : []) {
    const key = String(it && it.key || ""), qty = Math.floor(Number(it && it.qty));
    if (!PRODUCTS[key] || !(qty >= 1)) return json({ error: "Your cart has an item we can't sell. Please remove it and try again." }, 400);
    lines.set(key, (lines.get(key) || 0) + qty);
  }
  if (!lines.size) return json({ error: "Your cart is empty." }, 400);
  if (lines.size > CONFIG.maxLines) return json({ error: "That's a big order. Please email " + CONFIG.supportEmail + " for a quote." }, 400);

  const state = String(body.state || "").toUpperCase();
  if (!STATES.has(state)) return json({ error: "Choose the state you're shipping to." }, 400);

  const live = await catalog(env);
  const problems = [];
  for (const [key, qty] of lines) {
    const p = live[key];
    if (!p.available) problems.push({ key, max: 0, message: `${label(p, key)} is sold out.` });
    else if (qty > p.max) problems.push({ key, max: p.max, message: `Only ${p.max} of ${label(p, key)} available.` });
  }
  if (problems.length) return json({ error: problems.map(p => p.message).join(" "), problems }, 409);

  const subtotal = [...lines].reduce((t, [key, qty]) => t + live[key].cents * qty, 0);
  const freeShip = subtotal >= CONFIG.shipping.freeFromCents;
  const taxed = live[TAX_KEY] > 0 && CONFIG.taxStates.includes(state);
  const order = {
    location_id: CONFIG.location,
    line_items: [...lines].map(([key, qty]) => ({ catalog_object_id: PRODUCTS[key], quantity: String(qty) })),
    ...(taxed ? { taxes: [{ uid: "sales-tax", catalog_object_id: CONFIG.tax, scope: "ORDER" }] } : {}),
  };
  const link = await square(env, "POST", "/v2/online-checkout/payment-links", {
    idempotency_key: crypto.randomUUID(),
    order,
    payment_note: `Ship to ${state}` + (freeShip ? ", free shipping" : ""),
    checkout_options: {
      redirect_url: CONFIG.returnUrl,
      merchant_support_email: CONFIG.supportEmail,
      ask_for_shipping_address: true,
      allow_tipping: false,
      accepted_payment_methods: { apple_pay: true, google_pay: true },
      ...(freeShip ? {} : { shipping_fee: { name: CONFIG.shipping.name, charge: { amount: CONFIG.shipping.cents, currency: "USD" } } }),
    },
    description: "nonfinite.io cart, ship to " + state,
  });
  const url = link.payment_link && (link.payment_link.long_url || link.payment_link.url);
  if (!url) throw new Error("Square returned no checkout url: " + JSON.stringify(link));
  return json({ url });
}

function label(p, key) {
  if (!p || !p.name) return key;
  return p.variation && p.variation !== "Regular" ? `${p.name} (${p.variation})` : p.name;
}
