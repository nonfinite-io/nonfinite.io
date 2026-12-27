// What's for sale, shared by the Worker and setup-stripe.mjs.

// To sell another subscription, add it here and give it a page with a data-plan form.
//   cents: price per seat per month, checked against the catalog price named by the setting in price
//   report: where the seats go, and the setting that holds the key
export const PLANS = {
  nremote: {
    name: "nRemote seat",
    description: "Hosted nRemote for one technician, billed monthly",
    price: "NREMOTE_PRICE", report: { url: "https://rd.nonfinite.io/api/nf/billing", key: "NREMOTE_KEY" },
    cents: 500, minSeats: 1, maxSeats: 100,
    agreement: "2026-12-27.2", // the date shown on /nremote/agreement/; change both together
    page: "https://nonfinite.io/nremote/",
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
