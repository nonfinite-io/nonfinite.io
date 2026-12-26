# nonfinite cart checkout (Cloudflare Worker + Stripe)

The site keeps the cart in the visitor's browser. At checkout it sends the cart here, and this
Worker asks Stripe for a checkout page for the whole order and sends the visitor to it.
Prices, names and stock come from `PRODUCTS` in `worker.js`, never from the browser.
Runs on Cloudflare's free Workers plan (100,000 requests a day). Stripe charges 2.9% + 30¢ per card payment.

## The store lives in `PRODUCTS`

Each key matches an Add to cart button on the site. To change a price, set `stock` (null means made
to order), or set `soldOut: true`, edit `worker.js` and redeploy. The site greys out sold-out
buttons within a minute. Anything not listed (Nightkeep, Kobra kits) can't be bought.

To sell a new product: add it to `PRODUCTS`, add a button in the site generator with the same key
(`add_btn("key", "Name", cents)`), and redeploy.

## Settings in `CONFIG`

- Shipping: flat $15 UPS Ground, free when the subtotal before tax is $100 or more. No local pickup.
- Sales tax: Stripe Tax, worked out from the buyer's shipping address. It charges tax only in states listed under
  Stripe > Tax > Registrations (add Georgia). Stripe Tax costs about 0.5% per order. Needs the head office address in Stripe > Settings > Tax.
- After paying, Stripe sends the buyer to `https://nonfinite.io/cart/?paid=1`, which empties the cart.

## Deploy (dashboard, no tools)

1. Cloudflare dashboard > Workers & Pages > Create > Create Worker. Name it `nonfinite-cart`, Deploy.
2. Edit code, replace everything with the contents of `worker.js`, Deploy.
3. Settings > Variables and secrets > Add `STRIPE_KEY`, type **Secret** (see below).
4. Settings > Domains & Routes > Add > Custom domain: `cart.nonfinite.io`. Then put `https://cart.nonfinite.io` in `SITE.cart`
   in `assets/site.js`, commit, push.

Check it: `https://cart.nonfinite.io/products` lists every product and `"checkout": false`.

## Open the store

Checkout stays closed until `CHECKOUT` is `"on"`, whatever key is set. Change it in `wrangler.toml` and run
`npx wrangler deploy` in this folder (or change the variable in the dashboard). `/products` then says `"checkout": true`.
Each visitor gets 10 tries a minute (`ratelimits` in `wrangler.toml`; only a wrangler deploy sets it).

## Stripe key

Stripe dashboard > Developers > API keys > Create restricted key, with only these permissions:
**Checkout Sessions: Write**. Start with a test-mode key (`rk_test_...`) to try
checkout with Stripe's test card 4242 4242 4242 4242, then replace it with the live key (`rk_live_...`).
The key only ever goes into the Cloudflare secret: never in a file, a commit or a chat.

Turn on emailed receipts: Stripe dashboard > Settings > Customer emails > Successful payments.
Orders show up in Stripe under Payments, with the shipping address and phone number.
