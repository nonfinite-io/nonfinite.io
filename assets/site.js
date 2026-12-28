/* nonfinite.io site config. Edit this block, commit, and the site updates.
   PAY: one payment link per product, keyed by the data-pay value on its button.
   Leave a link empty ("") and that button becomes "Order by email" instead. */
const SITE = {
  email: "sales@nonfinite.io",
  // Address that receives the waitlist and project forms.
  // Leave it empty ("") and the forms open an email instead.
  forms: "https://nonfinite-forms.nonfinite.workers.dev/submit",
  // Address of the subscription Worker (see billing/README.md).
  // Leave it empty ("") and the nRemote page shows a request form instead of sign-up.
  billing: "",
  // Address of the chat Worker (the CRM's wrangler.chat.jsonc).
  // Leave it empty ("") and no page has a chat box.
  chat: "",
  pay: {
    "m1g2g": "",
    "m675-a": "",
    "m675-b": "",
    "kt-lk-14": "",
    "db9f": "",
    "telecor": ""
  }
};

(() => {
  const mail = (subject, body = "") =>
    `mailto:${SITE.email}?subject=${encodeURIComponent(subject)}${body ? "&body=" + encodeURIComponent(body) : ""}`;

  // Buy buttons: payment link if set, otherwise an order email.
  document.querySelectorAll("[data-pay]").forEach(a => {
    const link = SITE.pay[a.dataset.pay];
    if (link) {
      a.href = link;
      a.rel = "noopener";
    } else {
      a.href = mail(`Order: ${a.dataset.name || a.dataset.pay}`, "Quantity:\nShip to:\n");
      a.textContent = "Order by email";
      a.classList.remove("primary");
    }
  });

  // Plain email links.
  document.querySelectorAll("[data-email]").forEach(a => {
    a.href = mail(a.dataset.email || "Hello from nonfinite.io");
    if (!a.textContent.trim()) a.textContent = SITE.email;
  });

  // Waitlist and project forms: sent to SITE.forms. With no address set, or if sending fails, they open an email instead.
  document.querySelectorAll("form[data-form]").forEach(f => {
    // A link can fill in fields after the #, which stays out of server logs. Then the address is tidied.
    if ("hash" in f.dataset && location.hash.length > 1) {
      const given = new URLSearchParams(location.hash.slice(1));
      f.querySelectorAll("[data-from]").forEach(i => { i.value = (given.get(i.dataset.from) || "").slice(0, i.maxLength); });
      history.replaceState(null, "", location.pathname);
    }
    const note = f.parentElement.querySelector(".note");
    const button = f.querySelector("[type=submit]");
    const say = t => { if (note) note.textContent = t; };
    const byEmail = (data, why = "") => {
      const lines = Object.entries(data).filter(([k, v]) => k !== "fax_ext" && v.trim()).map(([k, v]) => `${k}: ${v}`);
      say(why + "Your email app should open with the message ready to send.");
      location.href = mail(f.dataset.mailto, lines.join("\n"));
    };
    f.addEventListener("submit", async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(f));
      if (!SITE.forms) return byEmail(data);
      button.disabled = true;
      say("Sending\u2026");
      try {
        const r = await fetch(SITE.forms, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ form: f.dataset.form, fields: data }),
          signal: AbortSignal.timeout(15000)
        });
        if (r.ok) { f.reset(); say(f.dataset.done); }
        else if (r.status === 400 || r.status === 413 || r.status === 429) say((await r.json()).error);
        else throw new Error(r.status);
      } catch {
        byEmail(data, "That didn't go through. ");
      } finally {
        button.disabled = false;
      }
    });
  });

  // Subscription sign-up (nRemote seats). The request form stays until the Worker says sign-up is open.
  const planForm = document.querySelector("form[data-plan]");
  if (planForm && SITE.billing) {
    const $ = sel => document.querySelector(sel);
    const note = planForm.querySelector(".note"), button = planForm.querySelector("[type=submit]");
    const api = async (path, init) => {
      const r = await fetch(SITE.billing + path, { signal: AbortSignal.timeout(15000), ...init });
      const body = await r.json();
      if (!r.ok) throw Object.assign(new Error(body.error), { shown: true });
      return body;
    };
    let attempt = crypto.randomUUID();
    api("/plans").then(({ open, plans, portal }) => {
      const plan = plans[planForm.dataset.plan];
      const portalLink = $("[data-portal]");
      if (portal) { portalLink.href = portal; portalLink.hidden = false; }
      if (!open || !plan) return;
      const seats = planForm.elements.seats, agreed = planForm.elements.agreed;
      seats.min = plan.min; seats.max = plan.max;
      const update = () => {
        attempt = crypto.randomUUID();
        const total = seats.validity.valid ? "$" + (plan.cents * seats.valueAsNumber / 100).toFixed(2) : "";
        planForm.querySelector("[data-total]").textContent = total || "\u2013";
        planForm.querySelector("[data-renews]").textContent = `My card is charged ${total || "the monthly total"} plus tax today and every month until I cancel.`;
        agreed.checked = false;  // the tick is for this amount only
      };
      seats.addEventListener("input", update);
      update();
      planForm.addEventListener("submit", async e => {
        e.preventDefault();
        button.disabled = true;
        note.textContent = "Opening Stripe\u2026";
        try {
          const { url } = await api("/subscribe", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ plan: planForm.dataset.plan, seats: seats.valueAsNumber, agreed: agreed.value, attempt })
          });
          location.href = url;
        } catch (err) {
          note.textContent = err.shown ? err.message : `That didn't go through. Try again, or email ${SITE.email}.`;
          button.disabled = false;
        }
      });
      // Back from Stripe with the browser's Back button: let them try again.
      addEventListener("pageshow", e => { if (e.persisted) { button.disabled = false; note.textContent = ""; } });
      $("[data-request]").hidden = true;
      planForm.hidden = false;
    }).catch(() => {}).finally(async () => {
      const id = new URLSearchParams(location.search).get("subscribed");
      if (!id) return;
      try {
        const { paid } = await api("/subscription?session_id=" + encodeURIComponent(id));
        if (!paid) return;
        $("[data-subscribed]").hidden = false;
        planForm.hidden = $("[data-request]").hidden = true;
      } catch {
        note.textContent = `I couldn't check your payment just now. If Stripe emailed a receipt, you're subscribed. Questions: ${SITE.email}.`;
      }
    });
  }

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

  if (SITE.chat) {
    const chat = document.createElement("script");
    chat.src = "/assets/chat.js";
    document.body.append(chat);
  }

  const y = document.getElementById("year");
  if (y) y.textContent = new Date().getFullYear();
})();
