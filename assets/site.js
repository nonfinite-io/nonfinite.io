/* nonfinite.io site config. Edit this block, commit, and the site updates.
   CART: the address of the checkout Worker (see worker/README.md), for example
   "https://nonfinite-cart.<your-subdomain>.workers.dev". Leave it empty ("") and every
   Add to cart button becomes "Order by email" instead. */
const SITE = {
  email: "sales@nonfinite.io",
  cart: ""
};

(() => {
  const mail = (subject, body = "") =>
    `mailto:${SITE.email}?subject=${encodeURIComponent(subject)}${body ? "&body=" + encodeURIComponent(body) : ""}`;

  // Variant pickers (Telecor color): point the Add button at the chosen variation.
  document.querySelectorAll("select[data-variant]").forEach(sel => {
    const btn = sel.parentElement.querySelector("[data-add]");
    const sync = () => {
      const o = sel.selectedOptions[0];
      btn.dataset.add = o.value; btn.dataset.name = o.dataset.name; btn.dataset.cents = o.dataset.cents;
      if (btn.dataset.soldOut !== undefined) Cart.mark(btn);
    };
    sel.addEventListener("change", sync);
    sync();
  });

  const Cart = window.nfCart = makeCart();
  if (!SITE.cart) {
    // No checkout yet: each Add button opens an order email instead.
    document.querySelectorAll("[data-add]").forEach(b => {
      const a = document.createElement("a");
      a.className = b.className.replace("primary", "").trim();
      a.href = mail(`Order: ${b.dataset.name}`, "Quantity:\nShip to:\n");
      a.textContent = b.textContent === "Add to cart" ? "Order by email" : b.textContent.replace(/^Add/, "Email for");
      b.replaceWith(a);
    });
    document.querySelectorAll("select[data-variant]").forEach(sel => {
      const l = document.querySelector(`label[for="${sel.id}"]`); if (l) l.remove();
      sel.remove();
    });
    const off = document.querySelector("[data-cart-off]");
    if (off) off.hidden = false;
  } else {
    Cart.init();
  }

  // Plain email links.
  document.querySelectorAll("[data-email]").forEach(a => {
    a.href = mail(a.dataset.email || "Hello from nonfinite.io");
    if (!a.textContent.trim()) a.textContent = SITE.email;
  });

  // Forms that turn into an email (waitlist, start a project). No server, no tracking.
  document.querySelectorAll("form[data-mailto]").forEach(f => {
    f.addEventListener("submit", e => {
      e.preventDefault();
      const data = new FormData(f);
      const lines = [];
      for (const [k, v] of data) if (String(v).trim()) lines.push(`${k}: ${v}`);
      location.href = mail(f.dataset.mailto, lines.join("\n"));
      const note = f.parentElement.querySelector(".note");
      if (note) note.textContent = "Your email app should open with the message ready to send.";
    });
  });

  // Sensor pod configurator: base price plus each ticked option.
  const pod = document.getElementById("pod");
  if (pod) {
    const total = document.getElementById("pod-total");
    const update = () => {
      let sum = 0;
      pod.querySelectorAll("input[data-price]").forEach(i => { if (i.checked) sum += Number(i.dataset.price); });
      total.textContent = "$" + sum;
    };
    pod.addEventListener("change", update);
    pod.addEventListener("submit", e => e.preventDefault());
    update();
  }

  // Featured product cards: arrows, dots and swipe (native scroll-snap).
  document.querySelectorAll(".carousel").forEach(c => {
    const track = c.querySelector(".track");
    const slides = [...track.children];
    const dots = c.querySelector(".pager");
    const prev = c.querySelector(".prev"), next = c.querySelector(".next");
    const go = i => track.scrollTo({ left: slides[Math.max(0, Math.min(i, slides.length - 1))].offsetLeft - slides[0].offsetLeft });
    const current = () => Math.round(track.scrollLeft / (slides[1] ? slides[1].offsetLeft - slides[0].offsetLeft : 1));
    slides.forEach((s, i) => {
      const d = document.createElement("button");
      d.type = "button"; d.setAttribute("role", "tab"); d.setAttribute("aria-label", s.querySelector("h3").textContent);
      d.addEventListener("click", () => go(i));
      dots.appendChild(d);
    });
    const sync = () => {
      const i = current();
      [...dots.children].forEach((d, j) => d.setAttribute("aria-selected", String(i === j)));
      prev.disabled = i <= 0; next.disabled = i >= slides.length - 1;
    };
    prev.addEventListener("click", () => go(current() - 1));
    next.addEventListener("click", () => go(current() + 1));
    track.addEventListener("scroll", () => requestAnimationFrame(sync), { passive: true });
    track.addEventListener("keydown", e => {
      if (e.key === "ArrowRight") { e.preventDefault(); go(current() + 1); }
      if (e.key === "ArrowLeft") { e.preventDefault(); go(current() - 1); }
    });
    sync();
  });

  const y = document.getElementById("year");
  if (y) y.textContent = new Date().getFullYear();
})();

/* ---------- cart ---------- */
function makeCart() {
  const KEY = "nf-cart";
  const $ = (sel, root = document) => root.querySelector(sel);
  const money = c => "$" + (c / 100).toFixed(2);
  let live = null;          // { products, shipping_cents, tax_states, tax_percent } from the Worker
  let toastTimer;

  const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch { return []; } };
  const save = lines => { localStorage.setItem(KEY, JSON.stringify(lines)); count(); };
  const count = () => {
    const n = read().reduce((t, l) => t + l.qty, 0);
    document.querySelectorAll("[data-cart-count]").forEach(el => el.textContent = n);
    document.querySelectorAll("[data-cart-link]").forEach(el => { el.hidden = false; el.setAttribute("aria-label", `Cart, ${n} item${n === 1 ? "" : "s"}`); });
  };
  const info = key => live && live.products[key];
  const maxFor = key => { const p = info(key); return p ? (p.available ? p.max : 0) : 99; };

  function add(key, name, cents) {
    const lines = read();
    const line = lines.find(l => l.key === key);
    const have = line ? line.qty : 0;
    if (have + 1 > maxFor(key)) return toast(maxFor(key) ? `Only ${maxFor(key)} available.` : "Sold out.");
    if (line) line.qty++; else lines.push({ key, name, cents: Number(cents), qty: 1 });
    save(lines);
    toast(`Added ${name}.`, true);
  }

  function toast(text, link) {
    let t = $(".toast");
    if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.innerHTML = "";
    t.append(text);
    if (link) { const a = document.createElement("a"); a.href = "/cart/"; a.textContent = "View cart"; t.append(" ", a); }
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 4000);
  }

  // Grey out an Add button whose product is sold out right now (worker/worker.js).
  function mark(btn) {
    const p = info(btn.dataset.add);
    const out = p && !p.available;
    btn.disabled = !!out;
    if (out) { btn.dataset.soldOut = ""; btn.dataset.label ??= btn.textContent; btn.textContent = "Sold out"; }
    else if (btn.dataset.label) { btn.textContent = btn.dataset.label; delete btn.dataset.soldOut; }
  }

  async function load() {
    try {
      const r = await fetch(SITE.cart.replace(/\/$/, "") + "/products");
      if (r.ok) live = await r.json();
    } catch { /* offline or Worker down: keep the static prices */ }
    document.querySelectorAll("[data-add]").forEach(mark);
    if (live) {  // keep cart lines in step with the store's current names and prices
      const lines = read().map(l => { const p = info(l.key); return p && p.cents != null ? { ...l, cents: p.cents } : l; });
      save(lines);
    }
    render();
  }

  /* cart page */
  function render() {
    const root = $("[data-cart]");
    if (!root) return;
    root.hidden = false;
    const lines = read();
    $("[data-cart-empty]").hidden = lines.length > 0;
    $("[data-cart-full]").hidden = lines.length === 0;
    const ul = $("[data-cart-lines]");
    ul.innerHTML = "";
    for (const l of lines) {
      const p = info(l.key), max = maxFor(l.key);
      const li = document.createElement("li");
      li.className = "cart-line";
      li.innerHTML = `<div><b></b><span class="sku"></span><p class="warn" hidden></p></div>
        <label class="qty"><span class="vh">Quantity</span><button type="button" class="step" data-d="-1" aria-label="One fewer">&minus;</button><input type="number" inputmode="numeric" min="1"><button type="button" class="step" data-d="1" aria-label="One more">+</button></label>
        <span class="price"></span><button type="button" class="remove">Remove</button>`;
      $("b", li).textContent = l.name;
      $(".sku", li).textContent = money(l.cents) + " each";
      const input = $("input", li);
      input.value = l.qty; input.max = Math.max(1, max);
      input.setAttribute("aria-label", `Quantity of ${l.name}`);
      $(".price", li).textContent = money(l.cents * l.qty);
      const warn = $(".warn", li);
      if (p && !p.available) { warn.hidden = false; warn.textContent = "Sold out. Remove it to check out."; }
      else if (l.qty > max) { warn.hidden = false; warn.textContent = `Only ${max} available.`; }
      const set = q => { const all = read(); const x = all.find(y => y.key === l.key); if (!x) return; x.qty = Math.max(1, Math.min(q, Math.max(1, max))); save(all); render(); };
      li.querySelectorAll(".step").forEach(b => b.addEventListener("click", () => set(l.qty + Number(b.dataset.d))));
      input.addEventListener("change", () => set(Math.floor(Number(input.value)) || 1));
      $(".remove", li).addEventListener("click", () => { save(read().filter(y => y.key !== l.key)); render(); });
      ul.appendChild(li);
    }
    totals();
  }

  function totals() {
    const form = $("[data-cart-form]");
    if (!form) return;
    const lines = read();
    const shipC = live ? live.shipping_cents : 1500;
    const taxStates = live ? live.tax_states : ["GA"];
    const taxPct = live ? live.tax_percent : 6;
    const sub = lines.reduce((t, l) => t + l.cents * l.qty, 0);
    const freeFrom = live ? live.free_shipping_from_cents : 10000;
    const ship = sub >= freeFrom ? 0 : shipC;
    const hint = $("[data-free-ship]");
    if (hint) hint.textContent = ship ? `Add ${money(freeFrom - sub)} more for free shipping.` : "You get free shipping.";
    const taxed = taxStates.includes(form.state.value);
    const tax = taxed ? Math.round(sub * taxPct / 100) : 0;
    $("[data-sum-sub]").textContent = money(sub);
    $("[data-sum-ship]").textContent = ship ? money(ship) : "Free";
    $("[data-sum-tax]").textContent = !form.state.value ? "Choose a state" : money(tax);
    $("[data-sum-total]").textContent = money(sub + ship + tax);
  }

  async function checkout(e) {
    e.preventDefault();
    const form = e.currentTarget, msg = $("[data-cart-msg]"), btn = $("[data-checkout]");
    if (!form.state.value) { msg.textContent = "Choose the state you're shipping to."; form.state.focus(); return; }
    const attempt = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2);
    btn.disabled = true; btn.textContent = "Opening secure checkout...";
    msg.textContent = "";
    try {
      const r = await fetch(SITE.cart.replace(/\/$/, "") + "/checkout", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: read().map(l => ({ key: l.key, qty: l.qty })), state: form.state.value, attempt }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.url) { location.href = data.url; return; }
      if (data.problems) {  // stock changed since the item was added: clamp and show it
        const all = read();
        for (const p of data.problems) { const x = all.find(y => y.key === p.key); if (x && p.max > 0) x.qty = p.max; }
        save(all); await load();
      }
      msg.textContent = data.error || "Checkout didn't open. Please try again.";
    } catch {
      msg.textContent = `Checkout didn't open. Check your connection, or email ${SITE.email}.`;
    }
    btn.disabled = false; btn.textContent = "Check out";
  }

  function init() {
    count();
    document.addEventListener("click", e => {
      const b = e.target.closest("[data-add]");
      if (b && !b.disabled) add(b.dataset.add, b.dataset.name, b.dataset.cents);
    });
    const q = new URLSearchParams(location.search);
    const done = q.has("paid") && $("[data-cart-done]");
    if (done) { confirmPaid(done, q.get("session_id")); return; }
    setup();
  }

  function setup() {
    const form = $("[data-cart-form]");
    if (form) {
      form.addEventListener("change", e => { if (e.target.name === "state") totals(); });
      form.addEventListener("submit", checkout);
      render();
    }
    load();
  }

  // Thank-you page: ask the Worker whether Stripe has the payment before clearing the cart.
  async function confirmPaid(done, id) {
    let paid = false;
    try {
      const r = await fetch(SITE.cart.replace(/\/$/, "") + "/order?session_id=" + encodeURIComponent(id || ""));
      paid = r.ok && (await r.json()).paid;
    } catch { /* fall through */ }
    if (paid) { localStorage.removeItem(KEY); count(); done.hidden = false; return; }
    history.replaceState(null, "", location.pathname);
    setup();
    const msg = $("[data-cart-msg]");
    if (msg) msg.textContent = `We couldn't confirm your payment yet. If you were charged, you'll get a receipt by email; otherwise try again or email ${SITE.email}.`;
  }

  return { init, mark, add };
}
