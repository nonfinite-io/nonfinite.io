# nonfinite subscriptions (Cloudflare Worker + Stripe Billing)

Sells monthly seats, starting with nRemote at $7 per seat. The page at `/nremote/` sends the seat count
here, and this Worker asks Stripe for a sign-up page. Stripe charges the card every month, retries failed
cards and sends the customer to its own portal to change seats, change the card or cancel.
It is separate from the parts cart, so neither can break the other.

The price is the default price of the seat's product in Stripe. To change it, add a price to the product there and make it
the default; the site shows it within a minute or two, and only new customers pay it. Everyone else keeps the price they
accepted. Run `setup-stripe.mjs` again afterward (answer "no" to its question about the price), so that new customers can
change their seats on Stripe's page. `cents` in `plans.js` is only shown while Stripe can't be asked. The seat limits are
in `PLANS` in `plans.js`.

The buyer reads the agreement, types their name and presses "I accept" on `/nremote/agreement/` before Stripe's page
opens. Their name, the version and the price are saved with the subscription, and nRemote's server keeps them.

Test: `node --test billing/worker.test.mjs`

## Open sign-up

Until all of this is done the page shows a request form instead, and `/subscribe` refuses. Do it all in a Stripe
sandbox first, with card 4242 4242 4242 4242, and the same again for the live account.

1. Stripe: activate the account. Under Settings > Tax, set the head office and registrations.
2. `node billing/setup-stripe.mjs`, with the sandbox's secret key pasted by the owner. It makes the seat and its price,
   and the customer portal (number of seats, card, bills, cancelling at the end of the month; a change goes on the next
   bill). Then it plays a customer against the real sandbox, and asks for one change on Stripe's own page.
3. It prints `NREMOTE_PRODUCT` and `PORTAL_URL` for `wrangler.toml`. For the live account add `--live`: it only sets up.
4. Stripe > Settings > Billing > Subscriptions: retry failed cards for 2 weeks, then mark the subscription unpaid.
5. nRemote: its license (AGPL-3.0) gives users the source code, so the download in the app's About page has to work
   for the versions customers use (`source-zip/README.md` in nonfinite-remote-ops).
6. Stripe > Developers > API keys > restricted key with Checkout Sessions: Write, Subscriptions: Read, Products: Read,
   Prices: Read.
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

Once Stripe has the payment, nRemote's server makes the company, one address book and the buyer as its admin. The buyer
goes straight from paying to a page that sets a password and an authenticator, which only the browser that paid can open.
If they haven't after 15 minutes, an email with a link waits in the CRM under nRemote > To send, for the owner to send; the
link works once, for 7 days. New customers show there too. Nothing is emailed by itself, apart from Stripe's own emails.
From then on it runs by itself: the customer's admin sees the seats in use and a Manage billing link on the Users page,
changes the number on Stripe's page, and the company's limit follows in seconds.

- If the buyer's address already has an account or a subscription, or a company of about that name exists, nothing is
  made. The subscription waits in the CRM, under nRemote > Companies, with the reason, and the owner picks its company.
- If the link has run out, send a welcome email from the user's page in the CRM.
- A number or "no limit" set by hand in the CRM wins over Stripe until "Follow Stripe" is picked.
- Paying for fewer seats than are in use turns nobody off. Nobody can be added until there's room.
- Once the last paid month is over, or a bill is still unpaid after 14 days, the company has 0 seats and its people can't
  sign in; open sign-ins stop within a couple of minutes. Nobody is turned off and nothing is deleted, so it's as before
  as soon as they pay again: a new subscription by the same customer or email address is linked by itself.
- Only a report from Stripe can do that. Silence never does, and a number or "no limit" set by hand always wins.
- 30 days after the end the CRM says so under nRemote > To send: the data was kept as long as the agreement says. Deleting is always by hand.
- Stripe sends a report again for days if the server doesn't answer, and every subscription is reported again once a day.

The accepted agreement's version is saved on each subscription in Stripe (metadata `agreement`). When the
text of `/nremote/agreement/` changes, change its date there and `agreement` in `PLANS` together.
