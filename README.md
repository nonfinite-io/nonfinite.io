# nonfinite.io

Static site for nonfinite (formerly SmartwareIO), served by GitHub Pages at https://nonfinite.io.

- Plain HTML, no build step. Each page is `<page>/index.html`; styles in `assets/site.css`.
- **Checkout:** a shopping cart (`assets/site.js`) that checks out once through Stripe. The cart lives in the
  visitor's browser; `worker/` is a free Cloudflare Worker that turns it into a Stripe checkout page.
  Set `SITE.cart` in `assets/site.js` to the Worker's address. Empty means every button is "Order by email".
  See `worker/README.md`.
- **Pages are generated** by `nonfinite-site-gen.py` (kept outside this repo). Change the generator, not the HTML.
- **Contact email** is `SITE.email` in `assets/site.js`. Waitlist and project forms open the visitor's email app; no server.
- `CNAME` holds the custom domain. Don't delete it.
