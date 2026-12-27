# nonfinite subscriptions (Cloudflare Worker + Stripe Billing)

Sells monthly seats, starting with nRemote at $5 per seat. The page at `/nremote/` sends the seat count
here, and this Worker asks Stripe for a sign-up page. Stripe charges the card every month, retries failed
cards and sends the customer to its own portal to change seats, change the card or cancel.
It is separate from the parts cart, so neither can break the other.

Prices and seat limits come from `PLANS` in `worker.js`, never from the browser.

Test: `node --test billing/worker.test.mjs`

## Open sign-up

Until all of this is done the page shows a request form instead, and `/subscribe` refuses. Do it all in a Stripe
sandbox first, with card 4242 4242 4242 4242, and the same again for the live account.

1. Stripe: activate the account. Under Settings > Tax, set the head office and registrations.
2. Stripe > Product catalog: add "nRemote seat", $5.00 a month, recurring, tax not included, tax category
   "Software as a service (SaaS) - business use". Put the price's id (`price_...`) in `NREMOTE_PRICE`.
3. Stripe > Settings > Billing > Customer portal:
   - Subscriptions: allow **changing quantities**, and add the seat product to the list (1 to 100). Not switching plans.
   - Prorate changes, and put the difference on the next bill, as the agreement says.
   - Cancelling: at the end of the period. Pausing: off.
   - Changing the card: on. Then **Activate link** and put it in `PORTAL_URL`.
4. Stripe > Settings > Billing > Subscriptions: retry failed cards for 2 weeks, then mark the subscription unpaid.
5. nRemote: its license (AGPL-3.0) gives users the source code, so the download in the app's About page has to work
   for the versions customers use (`source-zip/README.md` in nonfinite-remote-ops).
6. Stripe > Developers > API keys > restricted key with Checkout Sessions: Write, Subscriptions: Read, Prices: Read.
   In this folder: `npx wrangler deploy`, then `npx wrangler secret put STRIPE_KEY`.
7. Stripe > Developers > Webhooks: add `<the Worker's address>/stripe` with the events `checkout.session.completed` and
   `customer.subscription.created`, `.updated`, `.deleted`, `.paused` and `.resumed`.
   `npx wrangler secret put STRIPE_WEBHOOK_SECRET` takes its signing secret.
8. nRemote's server: `NF_BILLING_KEY` (32 characters or more; the same as `npx wrangler secret put NREMOTE_KEY`) and
   `NF_BILLING_PORTAL` (the same as `PORTAL_URL`). It ignores test subscriptions unless `NF_BILLING_TEST=1`, which is
   for a test copy, never the live server. `REPORT_URL` here points a test Worker at that copy.
9. Put the Worker's address in `SITE.billing` in `assets/site.js`.
10. Set `SIGNUP = "on"` and deploy again. `/plans` then says `"open": true`.

Turn on in Stripe > Settings > Emails: receipts, failed payments and upcoming renewals.

## After someone subscribes

The subscription shows up in the CRM, under nRemote > Companies, as waiting for a company. The owner makes the company and
its first admin, and picks it there. From then on it runs by itself: the customer's admin sees the seats in use and a
Manage billing link on the Users page, changes the number on Stripe's page, and the company's limit follows in seconds.

- A number or "no limit" set by hand in the CRM wins over Stripe until "Follow Stripe" is picked.
- Paying for fewer seats than are in use turns nobody off. Nobody can be added until there's room.
- A cancelled subscription gives 0 seats when its last paid month ends. People stay switched on until the owner turns them off.
- Stripe sends a report again for days if the server doesn't answer, and every subscription is reported again once a day.

The accepted agreement's version is saved on each subscription in Stripe (metadata `agreement`). When the
text of `/nremote/agreement/` changes, change its date there and `agreement` in `PLANS` together.
