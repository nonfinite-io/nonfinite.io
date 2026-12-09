# nonfinite cart checkout (Cloudflare Worker)

The site keeps the cart in the visitor's browser. At checkout it sends the cart here, and this
Worker asks Square for a checkout page for the whole order and sends the visitor to it.
Prices, names, stock and sold-out state come from the Square catalog, not from the browser.
Runs on Cloudflare's free Workers plan (100,000 requests a day).

## What it sells

Only the keys in `PRODUCTS` at the top of `worker.js`. Each key maps to a Square item variation id.
Coming-soon and sold-out products aren't listed, so they can't be bought even if the page is edited.
Marking a variation sold out in Square, or running its tracked stock to 0, greys out its button on
the site within a minute.

To sell a new product: add its variation id to `PRODUCTS`, add a button in the site generator with
the same key (`add_btn("key", "Name", cents)`), and redeploy.

## Settings in `CONFIG`

- Shipping: flat $15 UPS Ground, free when the subtotal before tax is $100 or more (what the old Square Online store charged). No local pickup.
- Sales tax: the Square "Cobb" 6% tax, on Georgia orders only.
- After paying, Square sends the buyer to `https://nonfinite.io/cart/?paid=1`, which empties the cart.

## Deploy (dashboard, no tools)

1. Cloudflare dashboard > Workers & Pages > Create > Create Worker. Name it `nonfinite-cart`, Deploy.
2. Edit code, replace everything with the contents of `worker.js`, Deploy.
3. Settings > Variables and secrets > Add:
   - `SQUARE_TOKEN`, type **Secret**: the Square production access token.
4. Copy the Worker address (`https://nonfinite-cart.<subdomain>.workers.dev`) into `SITE.cart`
   in `assets/site.js`, commit, push.

Check it: open `https://nonfinite-cart.<subdomain>.workers.dev/products`. It should list every product with its price.

## Square token

Square Developer dashboard > your application > Credentials > Production > Access token.
It's a full-access token for the Square account, so it only ever goes into the Cloudflare secret.
Never paste it in a file, a commit or a chat. If it leaks, use Replace in the same Credentials page.
