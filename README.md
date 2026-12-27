# nonfinite.io

Static site for nonfinite (formerly SmartwareIO), served by GitHub Pages at https://nonfinite.io.

- Plain HTML, no build step. Each page is `<page>/index.html`; styles in `assets/site.css`.
- **Checkout:** for now each part has an Order by email button. A payment link pasted into `SITE.pay` in `assets/site.js` turns that button into a Buy button.
  An empty link turns that product's button into "Order by email".
- **Subscriptions:** `/nremote/` sells monthly seats through `billing/`, a Cloudflare Worker in front of Stripe Billing.
  Until `SITE.billing` is set and sign-up is on, the page shows a request form. See `billing/README.md`.
- **Contact email** is `SITE.email` in `assets/site.js`. Waitlist and project forms open the visitor's email app; no server.
- **Not served:** GitHub Pages publishes every file in this repository unless `_config.yml` lists it. Add new server code or notes there,
  and don't add a `.nojekyll` file, which turns the list off.
- `CNAME` holds the custom domain. Don't delete it.
