// Run: node --test billing/worker.test.mjs     (no packages needed; Stripe is a stand-in)
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import worker from "./worker.js";

const SITE = "https://nonfinite.io";
const OPEN = { SIGNUP: "on", STRIPE_KEY: "rk_test_x", PORTAL_URL: "https://billing.stripe.com/p/login/test_abc",
  STRIPE_WEBHOOK_SECRET: "whsec_x", NREMOTE_KEY: "k".repeat(32), NREMOTE_PRODUCT: "prod_1" };
const SECRET = "ab".repeat(32), CLAIM = createHash("sha256").update(SECRET).digest("hex");
const PRICE = { id: "price_1", active: true, unit_amount: 700, currency: "usd", recurring: { interval: "month", interval_count: 1 } };
let calls = [], answer, price, routes;
globalThis.fetch = async (url, init) => { calls.push({ url, ...init, form: new URLSearchParams(init.body) }); 
  if (url.includes("/v1/products/")) return Response.json({ active: true, default_price: price });
  const hit = routes.find(([part]) => url.includes(part));
  return hit ? Response.json(hit[1], { status: hit[2] || 200 }) : Response.json(answer.body, { status: answer.status || 200 }); };
test.beforeEach(() => { calls = []; price = PRICE; routes = []; answer = { body: { url: "https://checkout.stripe.com/c/pay/cs_test_1" } }; });

const get = (path, env = { ...OPEN }) => worker.fetch(new Request("https://b" + path, { headers: { Origin: SITE } }), env);
const post = (body, env = { ...OPEN }, origin = SITE) => worker.fetch(new Request("https://b/subscribe", { method: "POST", headers: { Origin: origin }, body: JSON.stringify(body) }), env);
const good = { plan: "nremote", seats: 3, cents: 700, agreed: "2026-12-27.6", name: "Pat Example", claim: CLAIM, attempt: "attempt-0001" };

test("a sign-up becomes a monthly subscription at Stripe's price, with who accepted what", async () => {
  const r = await post({ ...good, name: "  Pat \n Example " });
  assert.equal(r.status, 200);
  assert.match((await r.json()).url, /^https:\/\/checkout\.stripe\.com/);
  const f = calls.find(c => c.method === "POST").form;
  assert.equal(f.get("mode"), "subscription");
  assert.equal(f.get("line_items[0][quantity]"), "3");
  assert.equal(f.get("line_items[0][price]"), "price_1");
  for (const at of ["metadata", "subscription_data[metadata]"]) assert.deepEqual(["agreement", "accepted_by", "cents", "claim"].map(k => f.get(`${at}[${k}]`)), ["2026-12-27.6", "Pat Example", "700", CLAIM]);
  assert.match(f.get("custom_text[submit][message]"), /\$21\.00 .* every month until you cancel/);
});

test("the same click reuses one Stripe page, other seats don't", async () => {
  await post(good); await post(good); await post({ ...good, seats: 4 }); await post({ ...good, name: "Sam Example" });
  const keys = calls.filter(c => c.method === "POST").map(c => c.headers["Idempotency-Key"]);
  assert.equal(keys[0], keys[1]);
  assert.equal(new Set(keys).size, 3);
});

test("bad seat counts, plans and unaccepted agreements never reach Stripe", async () => {
  for (const seats of [0, -1, 1.5, 101, "x", null]) assert.equal((await post({ ...good, seats })).status, 400, String(seats));
  assert.equal((await post({ ...good, plan: "constructor" })).status, 400);
  assert.equal((await post({ ...good, agreed: undefined })).status, 400);
  assert.equal((await post({ ...good, agreed: "2020-01-01" })).status, 409);
  for (const name of [undefined, "", "Pat", "x ".repeat(80)]) assert.equal((await post({ ...good, name })).status, 400, String(name));
  assert.equal((await post({ ...good, claim: "x" })).status, 400);
  assert.equal((await post(null)).status, 400);
  assert.equal(calls.length, 0);
});

test("sign-up stays closed until every setting is in place", async () => {
  for (const missing of Object.keys(OPEN)) {
    const env = { ...OPEN, [missing]: "" };
    assert.equal((await post(good, env)).status, 503, missing);
    assert.equal((await (await get("/plans", env)).json()).open, false, missing);
  }
  assert.equal((await (await get("/plans")).json()).open, true);
  assert.ok(calls.every(c => c.method === "GET"));
});

test("other websites and too many tries are refused", async () => {
  assert.equal((await post(good, OPEN, "https://evil.example")).status, 403);
  assert.equal((await post(good, { ...OPEN, LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
  assert.equal(calls.length, 0);
});

test("only a paid subscription counts as subscribed", async () => {
  const paid = async body => { answer = { body }; return (await get("/subscription?session_id=cs_test_1")).json(); };
  assert.deepEqual(await paid({ mode: "subscription", status: "complete", payment_status: "paid" }), { status: "complete", paid: true });
  assert.deepEqual(await paid({ mode: "subscription", status: "open", payment_status: "unpaid" }), { status: "open", paid: false });
  assert.equal((await paid({ mode: "payment", status: "complete", payment_status: "paid" })).paid, undefined);
  assert.equal((await get("/subscription?session_id=../customers")).status, 404);
});

test("a Stripe error shows a plain message without details", async () => {
  answer = { status: 400, body: { error: { message: "secret detail" } } };
  const err = console.error; console.error = () => {};
  const r = await post(good); console.error = err;
  assert.equal(r.status, 502);
  assert.doesNotMatch(JSON.stringify(await r.json()), /secret detail/);
});

test("the price on the site is Stripe's, and one that changed since has to be accepted again", async () => {
  price = { ...PRICE, id: "price_2", unit_amount: 850 };
  assert.equal((await (await get("/plans")).json()).plans.nremote.cents, 850);
  const r = await post(good);
  assert.equal(r.status, 409); assert.equal((await r.json()).cents, 850);
  assert.ok(calls.every(c => c.method === "GET"));
  await post({ ...good, cents: 850 });
  const f = calls.at(-1).form;
  assert.deepEqual([f.get("line_items[0][price]"), f.get("metadata[cents]")], ["price_2", "850"]);
  assert.match(f.get("custom_text[submit][message]"), /\$25\.50 /);
});

test("without a usable price the site shows the usual one and nobody is charged", async () => {
  const err = console.error; console.error = () => {};
  for (const wrong of [{ active: false }, { unit_amount: null }, { currency: "eur" }, { recurring: { interval: "year", interval_count: 1 } }, { recurring: null }]) {
    price = { ...PRICE, ...wrong };
    assert.equal((await (await get("/plans")).json()).plans.nremote.cents, 700); assert.equal((await post(good)).status, 502);
  }
  console.error = err;
  assert.ok(calls.every(c => c.method === "GET"));
  assert.equal((await (await get("/plans", {})).json()).plans.nremote.cents, 700);
});

test("only the browser that paid gets the page to set a password", async () => {
  const claim = (body, env = { ...OPEN }, origin = SITE) => worker.fetch(new Request("https://b/claim", { method: "POST", headers: { Origin: origin }, body: JSON.stringify(body) }), env);
  const mine = { session_id: "cs_test_1", secret: SECRET }, session = { mode: "subscription", status: "complete", payment_status: "paid", subscription: "sub_1", metadata: { plan: "nremote", claim: CLAIM } };
  const has = (s, ...states) => { let n = 0; routes = [["/v1/checkout/sessions/cs_test_1", s], ["/api/nf/billing/claim", { toJSON: () => states[Math.min(n++, states.length - 1)] }], ["/v1/subscriptions/sub_1", sub()], ["/v1/checkout/sessions?", { data: [] }], ["rd.nonfinite.io", { ok: true }]]; };
  has(session, { state: "wait" }, { state: "ready", url: "https://rd.nonfinite.io/x", username: "pat" });
  assert.deepEqual(await (await claim(mine)).json(), { state: "ready", url: "https://rd.nonfinite.io/x", username: "pat" });
  const asked = calls.filter(c => c.url.endsWith("/billing/claim"));
  assert.equal(asked.length, 2); assert.deepEqual(JSON.parse(asked[0].body), { claim: true, sub_id: "sub_1" });
  assert.equal(asked[0].headers["X-NF-Sign"], sign(`${asked[0].headers["X-NF-Time"]}.${asked[0].body}`, OPEN.NREMOTE_KEY));
  assert.equal(reported().length, 1);
  calls = [];
  for (const [body, s] of [[{ ...mine, secret: "cd".repeat(32) }, session], [mine, { ...session, metadata: { plan: "nremote" } }], [{ ...mine, secret: "" }, session], [{ ...mine, session_id: "../x" }, session], [null, session]]) { has(s, { state: "ready" }); assert.equal((await claim(body)).status, 404); }
  has({ ...session, payment_status: "unpaid" }, { state: "ready" }); assert.deepEqual(await (await claim(mine)).json(), { state: "wait" });
  assert.equal((await claim(mine, OPEN, "https://evil.example")).status, 403);
  assert.ok(!calls.some(c => c.url.includes("rd.nonfinite.io")));
});

const sign = (text, key) => createHmac("sha256", key).update(text).digest("hex");
const hook = (event, { key = "whsec_x", t = Math.floor(Date.now() / 1000), env = OPEN } = {}) => {
  const body = JSON.stringify(event);
  return worker.fetch(new Request("https://b/stripe", { method: "POST", headers: { "Stripe-Signature": `t=${t},v1=${sign(`${t}.${body}`, key)},v0=x` }, body }), env);
};
const sub = (more = {}) => ({ id: "sub_1", customer: "cus_1", status: "active", livemode: false, metadata: { plan: "nremote", agreement: "2026-12-27.6", accepted_by: "Pat Example", cents: "700" }, cancel_at: null,
  items: { data: [{ quantity: 4, price: { id: "price_1" }, current_period_end: 1800000000 }] }, ...more });
const stripeHas = s => { routes = [["/v1/subscriptions/sub_1", s], ["/v1/checkout/sessions?", { data: [{ created: 1790000000, custom_fields: [{ key: "company", text: { value: "Example Fire Co" } }], payment_status: "paid", customer_details: { email: "pay@example.com" } }] }], ["rd.nonfinite.io", { ok: true }]]; };
const updated = { type: "customer.subscription.updated", data: { object: { id: "sub_1", items: { data: [{ quantity: 99 }] } } } };
const reported = () => calls.filter(c => c.url === "https://rd.nonfinite.io/api/nf/billing");

test("changed seats reach the server, read from Stripe and signed", async () => {
  stripeHas(sub());
  assert.equal((await hook(updated)).status, 200);
  const [c] = reported(), b = JSON.parse(c.body);
  assert.ok(Math.abs(b.read_at - Date.now()) < 5000); delete b.read_at;
  assert.deepEqual(b, { sub_id: "sub_1", customer_id: "cus_1", status: "active", test: true, seats: 4, confirmed: true, paid_until: 1800000000, cancel_at: 0, agreement: "2026-12-27.6", accepted_by: "Pat Example", accepted_at: 1790000000, cents: 700, name: "Example Fire Co", email: "pay@example.com" });
  assert.equal(c.headers["X-NF-Sign"], sign(`${c.headers["X-NF-Time"]}.${c.body}`, OPEN.NREMOTE_KEY));
});

test("cancelling, a paused subscription and a new one are reported; other products aren't", async () => {
  stripeHas(sub({ cancel_at_period_end: true })); await hook(updated);
  stripeHas(sub({ status: "canceled" })); await hook({ type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } });
  stripeHas(sub({ pause_collection: { behavior: "void" } })); await hook(updated);
  stripeHas(sub()); await hook({ type: "checkout.session.completed", data: { object: { subscription: "sub_1" } } });
  assert.deepEqual(reported().map(c => JSON.parse(c.body)).map(b => [b.status, b.cancel_at]), [["active", 1800000000], ["canceled", 0], ["paused", 0], ["active", 0]]);
  stripeHas(sub({ metadata: {} })); await hook(updated);
  await hook({ type: "checkout.session.completed", data: { object: { subscription: null } } });
  await hook({ type: "invoice.paid", data: { object: {} } });
  assert.equal(reported().length, 4);
});

test("an unsigned or old webhook does nothing, and a server that's down makes Stripe try again", async () => {
  stripeHas(sub());
  assert.equal((await hook(updated, { key: "whsec_y" })).status, 400);
  assert.equal((await hook(updated, { t: 1000 })).status, 400);
  assert.equal((await hook(updated, { env: { ...OPEN, STRIPE_WEBHOOK_SECRET: "" }, key: "undefined" })).status, 400);
  assert.equal(calls.length, 0);
  routes[2] = ["rd.nonfinite.io", {}, 500];
  const err = console.error; console.error = () => {};
  assert.equal((await hook(updated)).status, 502); console.error = err;
});

test("once a day every subscription is reported, and one that fails doesn't stop the rest", async () => {
  stripeHas(sub());
  routes.unshift(["starting_after=sub_0", { data: [{ id: "sub_1" }], has_more: false }], ["status=all", { data: [{ id: "sub_old", ended_at: 1700000000 }, { id: "sub_0" }], has_more: true }], ["/v1/subscriptions/sub_0", { error: {} }, 500]);
  await assert.rejects(worker.scheduled({}, OPEN), /sub_0/);
  assert.equal(reported().length, 1);
});
