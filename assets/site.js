/* nonfinite.io site config. Edit this block, commit, and the site updates.
   PAY: one payment link per product, keyed by the data-pay value on its button.
   Leave a link empty ("") and that button becomes "Order by email" instead. */
const SITE = {
  email: "sales@nonfinite.io",
  // Address that receives the waitlist and project forms.
  // Leave it empty ("") and the forms open an email instead.
  forms: "https://nonfinite-forms.nonfinite.workers.dev/submit",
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
