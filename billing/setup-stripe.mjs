/* Sets up Stripe for nRemote seats, and in a sandbox tries out the whole path with a made-up customer.

     node billing/setup-stripe.mjs           asks for a sandbox secret key (sk_test_...), sets up, then tries it
     node billing/setup-stripe.mjs --live    asks for a live one (sk_live_...) and only sets up

   Whoever runs it pastes the key. It isn't shown, saved or sent anywhere but to Stripe. Running it again finds what's
   there instead of making it twice. Needs Node 22. */
import { createHmac, randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { PLANS, form } from "./plans.js";
import worker from "./worker.js";

const live = process.argv.includes("--live"), plan = PLANS.nremote, SITE = "https://nonfinite.io";
const mute = { on: false }, screen = new Writable({ write: (chunk, enc, done) => { if (!mute.on) process.stdout.write(chunk); done(); } });
const lines = createInterface({ input: process.stdin, output: screen, terminal: !!process.stdin.isTTY });
const ask = lines.question(`Paste Stripe's ${live ? "LIVE" : "sandbox"} secret key and press Enter (it isn't shown): `); mute.on = true;
const key = (await ask).trim(); mute.on = false; console.log("");
if (!key.startsWith(live ? "sk_live_" : "sk_test_")) { console.log(`That isn't a ${live ? "live" : "sandbox"} secret key. Nothing was done.`); process.exit(1); }

const base = process.env.STRIPE_BASE || "https://api.stripe.com";
const stripe = async (method, path, body) => {
  const query = method === "GET" && body ? "?" + form(body) : "";
  const r = await fetch(`${base}/v1/${path}${query}`, { method, headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded" }, body: method === "POST" ? form(body || {}).toString() : undefined });
  const data = await r.json();
  if (!r.ok) throw new Error(`Stripe, ${path}: ${data.error?.message || r.status}`);
  return data;
};

// The seat, found again by its first price's lookup key. Its default price is what new customers pay, and may have been
// changed in Stripe since, so another amount only replaces it after a yes. Subscriptions from before keep theirs.
const dollars = cents => "$" + (cents / 100).toFixed(2);
let price = (await stripe("GET", "prices", { lookup_keys: ["nremote_seat"], limit: 1 })).data[0];
const was = price && (await stripe("GET", "products/" + price.product, { expand: ["default_price"] })).default_price;
if (was) price = was;
if (price && price.unit_amount !== plan.cents) {
  const yes = await lines.question(`A seat costs ${dollars(price.unit_amount)} a month in Stripe. Make it ${dollars(plan.cents)}? Type yes or no: `);
  if (yes.trim().toLowerCase() !== "yes") console.log(`Left at ${dollars(price.unit_amount)}.`); else price = { product: price.product };
}
if (!price?.id) price = await stripe("POST", "prices", { lookup_key: "nremote_seat", transfer_lookup_key: true, currency: "usd", unit_amount: plan.cents, tax_behavior: "exclusive", recurring: { interval: "month" },
  ...(price ? { product: price.product } : { product_data: { name: plan.name, tax_code: "txcd_10103001", metadata: { plan: "nremote" } } }) });
if (was?.id !== price.id) await stripe("POST", "products/" + price.product, { default_price: price.id });

// The customer portal: the number of seats, the card, bills, and cancelling at the end of the month.
const settings = {
  business_profile: { headline: "Your nRemote seats", terms_of_service_url: SITE + "/nremote/agreement/" }, default_return_url: SITE + "/nremote/", login_page: { enabled: true }, metadata: { plan: "nremote" },
  features: {
    customer_update: { enabled: true, allowed_updates: ["address", "email", "name", "tax_id"] }, invoice_history: { enabled: true }, payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
    subscription_update: { enabled: true, default_allowed_updates: ["quantity"], proration_behavior: "create_prorations",
      products: [{ product: price.product, prices: [price.id], adjustable_quantity: { enabled: true, minimum: plan.minSeats, maximum: plan.maxSeats } }] },
  },
};
const had = (await stripe("GET", "billing_portal/configurations", { active: true, limit: 100 })).data.find(c => c.metadata.plan === "nremote");
const portal = await stripe("POST", "billing_portal/configurations" + (had ? "/" + had.id : ""), settings);
console.log(`Ready in Stripe.\n  NREMOTE_PRODUCT = "${price.product}"\n  PORTAL_URL = "${portal.login_page.url}"`);
if (live) process.exit(0);

// From here on: a made-up customer in the sandbox. The Worker reads the real sandbox; its report to nRemote is caught here.
const env = { STRIPE_KEY: key, STRIPE_BASE: process.env.STRIPE_BASE, STRIPE_WEBHOOK_SECRET: randomBytes(16).toString("hex"), NREMOTE_KEY: randomBytes(32).toString("hex"), NREMOTE_PRODUCT: price.product, PORTAL_URL: "https://billing.stripe.com/p/login/x", SIGNUP: "on", REPORT_URL: "https://report.invalid/" };
let last; const real = globalThis.fetch;
globalThis.fetch = (url, init) => { if (url !== env.REPORT_URL) return real(url, init); last = JSON.parse(init.body); return Promise.resolve(new Response("{}")); };
const told = async sub => {
  const body = JSON.stringify({ type: "customer.subscription.updated", data: { object: { id: sub } } }), t = Math.floor(Date.now() / 1000);
  last = undefined;
  const r = await worker.fetch(new Request("https://b/stripe", { method: "POST", body, headers: { "Stripe-Signature": `t=${t},v1=${createHmac("sha256", env.STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest("hex")}` } }), env);
  if (r.status !== 200) throw new Error(`the Worker answered ${r.status}`);
  return last;
};
let failed = 0;
const check = (what, ok, got) => { console.log(`${ok ? "ok     " : "FAILED "} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); if (!ok) failed++; };

const r = await worker.fetch(new Request("https://b/subscribe", { method: "POST", headers: { Origin: SITE }, body: JSON.stringify({ plan: "nremote", seats: 3, agreed: plan.agreement, cents: price.unit_amount, name: "Seat Test", claim: "0".repeat(64) }) }), env), page = await r.json();
check("sign-up opens Stripe's payment page", r.status === 200 && page.url?.startsWith("https://checkout.stripe.com/"), page);

const customer = await stripe("POST", "customers", { name: "nRemote seat test", email: "seat-test@example.com", payment_method: "pm_card_visa", invoice_settings: { default_payment_method: "pm_card_visa" } });
try {
  const sub = await stripe("POST", "subscriptions", { customer: customer.id, items: [{ price: price.id, quantity: 3 }], metadata: { plan: "nremote" } });
  let got = await told(sub.id);
  check("a paid subscription reports 3 seats", got?.status === "active" && got.seats === 3 && got.test === true, got);
  const session = await stripe("POST", "billing_portal/sessions", { customer: customer.id, configuration: portal.id, return_url: SITE + "/nremote/" });
  console.log(`\nNow be the customer. Open this page and change the number of seats from 3 to another number:\n\n  ${session.url}\n\nWaiting up to 10 minutes. Press Ctrl+C to skip it.`);
  let skip = false; lines.on("SIGINT", () => { skip = true; });
  for (let i = 0; i < 200 && !skip && got.seats === 3; i++) { await new Promise(done => setTimeout(done, 3000)); got = await told(sub.id); }
  if (got.seats === 3) console.log("skipped the seat change on Stripe's page"); else check(`the change on Stripe's page reports ${got.seats} seats`, got.status === "active" && got.seats > 0, got);
  await stripe("POST", "subscriptions/" + sub.id, { cancel_at_period_end: true }); got = await told(sub.id);
  check("cancelling keeps the seats until the month ends", got.status === "active" && got.cancel_at > Date.now() / 1000, got);
  await stripe("DELETE", "subscriptions/" + sub.id); got = await told(sub.id);
  check("an ended subscription is reported as ended", got.status === "canceled", got);
} finally { await stripe("DELETE", "customers/" + customer.id); console.log("The made-up customer is deleted."); }
console.log(failed ? `\n${failed} FAILED` : "\nEverything passed."); process.exit(failed ? 1 : 0);
