// What's for sale, shared by the Worker and setup-stripe.mjs.

// To sell another subscription, add it here and give it a page with a data-plan form.
//   product: the setting that names the product in Stripe's catalog. Its default price is what new customers pay.
//   cents: price per seat per month to show while Stripe can't be asked. Nobody is charged by it.
//   report: where the seats go, and the setting that holds the key
export const PLANS = {
  nremote: {
    name: "nRemote seat",
    description: "Hosted nRemote for one technician, billed monthly",
    product: "NREMOTE_PRODUCT", report: { url: "https://rd.nonfinite.io/api/nf/billing", key: "NREMOTE_KEY" },
    cents: 700, minSeats: 1, maxSeats: 100,
    agreement: "2026-12-27.6", // the version shown on /nremote/agreement/; change both together
    page: "https://nonfinite.io/nremote/", accept: "https://nonfinite.io/nremote/agreement/",
  },
};
// Stripe takes form-encoded bodies with bracketed keys, like line_items[0][price_data][currency]=usd
export function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out); else out.append(key, String(v));
  }
  return out;
}
