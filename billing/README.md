# nonfinite subscriptions (Cloudflare Worker + Stripe Billing)

Sells monthly seats, starting with nRemote at $5 per seat. The page at `/nremote/` sends the seat count
here, and this Worker asks Stripe for a sign-up page. Stripe charges the card every month, retries failed
cards and sends the customer to its own portal to change seats, change the card or cancel.
It is separate from the parts cart, so neither can break the other.

Prices and seat limits come from `PLANS` in `worker.js`, never from the browser.

Test: `node --test billing/worker.test.mjs`

## Open sign-up

Until all of this is done the page shows a request form instead, and `/subscribe` refuses.

1. Stripe: activate the account. Under Settings > Tax, set the head office and registrations.
2. Stripe > Settings > Billing > Customer portal: allow cancelling at the end of the period, changing
   quantities and changing the card, then **Activate link**. Put the link in `PORTAL_URL`.
3. Make the zip with the source code of the nRemote apps and server that customers use, and put its address in
   `SOURCE_URL`. Paying customers get the link on the thank-you page. The zip has to match the versions in use, so
   replace it with every release, and the same link belongs on nRemote's download pages and in the apps.
4. Stripe > Developers > API keys > Create restricted key with Checkout Sessions: Write.
   In this folder: `npx wrangler deploy`, then `npx wrangler secret put STRIPE_KEY`.
5. Put the Worker's address in `SITE.billing` in `assets/site.js`.
6. Try it with a test key (`rk_test_...`) and card 4242 4242 4242 4242 before using the live key.
7. Set `SIGNUP = "on"` and deploy again. `/plans` then says `"open": true`.

Turn on in Stripe > Settings > Emails: receipts, failed payments and upcoming renewals.

## After someone subscribes

Nothing is set up by itself yet. Stripe emails the owner about the payment (turn it on under your Stripe
profile's notifications), and the owner makes the customer's company, its first admin and the seats in the
CRM. When seats change or a subscription ends, Stripe's dashboard shows it and the CRM is updated by hand.

The accepted agreement's version is saved on each subscription in Stripe (metadata `agreement`). When the
text of `/nremote/agreement/` changes, change its date there and `agreement` in `PLANS` together.
