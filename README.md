# nonfinite.io

Static site for nonfinite (formerly SmartwareIO), served by GitHub Pages at https://nonfinite.io.

- Plain HTML, no build step. Each page is `<page>/index.html`; styles in `assets/site.css`.
- **Checkout:** Square payment links, one per product. Paste each link into `SITE.pay` in `assets/site.js`.
  An empty link turns that product's button into "Order by email".
- **Contact email** is `SITE.email` in `assets/site.js`. Waitlist and project forms open the visitor's email app; no server.
- `CNAME` holds the custom domain. Don't delete it.
