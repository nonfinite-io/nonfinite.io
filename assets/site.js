/* nonfinite.io site config. Edit this block, commit, and the site updates.
   PAY: one Square payment link per product, keyed by the data-pay value on its button.
   Leave a link empty ("") and that button becomes "Order by email" instead. */
const SITE = {
  email: "ryan@smartwareio.com",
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

  // Buy buttons: Square payment link if set, otherwise an order email.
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
