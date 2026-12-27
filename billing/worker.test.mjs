// Run: node --test billing/worker.test.mjs     (no packages needed; Stripe is a stand-in)
import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const SITE = "https://nonfinite.io";
const OPEN = { SIGNUP: "on", STRIPE_KEY: "rk_test_x", PORTAL_URL: "https://billing.stripe.com/p/login/test_abc", SOURCE_URL: "https://example.com/source" };
let calls = [], answer;
globalThis.fetch = async (url, init) => { calls.push({ url, ...init, form: new URLSearchParams(init.body) }); return Response.json(answer.body, { status: answer.status || 200 }); };
test.beforeEach(() => { calls = []; answer = { body: { url: "https://checkout.stripe.com/c/pay/cs_test_1" } }; });

const get = (path, env = OPEN) => worker.fetch(new Request("https://b" + path, { headers: { Origin: SITE } }), env);
const post = (body, env = OPEN, origin = SITE) => worker.fetch(new Request("https://b/subscribe", { method: "POST", headers: { Origin: origin }, body: JSON.stringify(body) }), env);
const good = { plan: "nremote", seats: 3, agreed: "2026-12-27", attempt: "attempt-0001" };

test("a sign-up becomes a monthly subscription at the Worker's price", async () => {
  const r = await post({ ...good, cents: 1 });
  assert.equal(r.status, 200);
  assert.match((await r.json()).url, /^https:\/\/checkout\.stripe\.com/);
  const f = calls[0].form;
  assert.equal(f.get("mode"), "subscription");
  assert.equal(f.get("line_items[0][quantity]"), "3");
  assert.equal(f.get("line_items[0][price_data][unit_amount]"), "500");
  assert.equal(f.get("line_items[0][price_data][recurring][interval]"), "month");
  assert.equal(f.get("subscription_data[metadata][agreement]"), "2026-12-27");
  assert.match(f.get("custom_text[submit][message]"), /\$15\.00 .* every month until you cancel/);
});

test("the same click reuses one Stripe page, other seats don't", async () => {
  await post(good); await post(good); await post({ ...good, seats: 4 });
  const keys = calls.map(c => c.headers["Idempotency-Key"]);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});

test("bad seat counts, plans and unaccepted agreements never reach Stripe", async () => {
  for (const seats of [0, -1, 1.5, 101, "x", null]) assert.equal((await post({ ...good, seats })).status, 400, String(seats));
  assert.equal((await post({ ...good, plan: "constructor" })).status, 400);
  assert.equal((await post({ ...good, agreed: undefined })).status, 400);
  assert.equal((await post({ ...good, agreed: "2020-01-01" })).status, 409);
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
  assert.equal(calls.length, 0);
});

test("other websites and too many tries are refused", async () => {
  assert.equal((await post(good, OPEN, "https://evil.example")).status, 403);
  assert.equal((await post(good, { ...OPEN, LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
  assert.equal(calls.length, 0);
});

test("only a paid subscription counts as subscribed and gets the source code", async () => {
  const paid = async body => { answer = { body }; return (await get("/subscription?session_id=cs_test_1")).json(); };
  assert.deepEqual(await paid({ mode: "subscription", status: "complete", payment_status: "paid" }), { status: "complete", paid: true, source: OPEN.SOURCE_URL });
  assert.deepEqual(await paid({ mode: "subscription", status: "open", payment_status: "unpaid" }), { status: "open", paid: false });
  assert.equal(JSON.stringify(await (await get("/plans")).json()).includes(OPEN.SOURCE_URL), false);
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
