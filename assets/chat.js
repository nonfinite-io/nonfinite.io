/* The chat box. site.js loads this when SITE.chat is set. It asks whether anyone is online only when it's opened.
   Online: a live chat, answered by a person. Offline: a message and an email address, sent like the other forms.
   The visitor's side of the CRM's src/chat-public.js. What it shows is always set as text, never as HTML. */
(() => {
  const KEY = "nonfinite-chat", FAST = 3000, SLOW = 10000, GIVE_UP = 30 * 60e3, NO_ANSWER = 2 * 60e3;
  const store = { get: () => { try { return sessionStorage.getItem(KEY); } catch { return null; } }, set: v => { try { v ? sessionStorage.setItem(KEY, v) : sessionStorage.removeItem(KEY); } catch {} } };
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
:host{all:initial}
*{box-sizing:border-box;font-family:"Familjen Grotesk","Helvetica Neue",Arial,sans-serif}
[hidden]{display:none!important}
.box,.open{position:fixed;right:max(16px,env(safe-area-inset-right));bottom:max(16px,env(safe-area-inset-bottom));z-index:20;color:#eef1ee;color-scheme:dark}
button{min-height:44px;padding:10px 18px;border-radius:4px;font-size:16px;font-weight:600;cursor:pointer;border:1px solid #6b7782;background:#0c0f12;color:#eef1ee}
button.main{background:#d4f53c;border-color:#d4f53c;color:#0c0f12}
button:disabled{opacity:.6;cursor:default}
:focus-visible{outline:2px solid #d4f53c;outline-offset:2px}
.open{border-color:#d4f53c;box-shadow:0 4px 20px #0008}
.open.new{background:#d4f53c;color:#0c0f12}
.box{width:min(360px,calc(100vw - 32px));max-height:min(560px,calc(100dvh - 32px));display:flex;flex-direction:column;background:#151a1f;border:1px solid #2a323a;border-radius:8px;box-shadow:0 8px 32px #000a}
.top{display:flex;align-items:center;gap:8px;padding:8px 8px 8px 16px;border-bottom:1px solid #2a323a}
.top b{flex:1;font-size:17px}
.top button{border:0;background:none;padding:8px 12px;font-size:22px;line-height:1}
.body{padding:16px;overflow-y:auto;font-size:16px;line-height:1.45}
p{margin:0 0 12px}.note{color:#9aa5ad;font-size:14px}.note:empty{display:none}
.lines{display:flex;flex-direction:column;gap:8px;margin:0 0 12px;padding:0;list-style:none}
.lines li{max-width:85%;padding:8px 12px;border-radius:8px;background:#0c0f12;border:1px solid #2a323a;white-space:pre-wrap;overflow-wrap:anywhere}
.lines li.me{align-self:flex-end;border-color:#6b7782}
.lines:empty{display:none}
form{display:grid;gap:10px;margin:0 0 12px}
label{display:grid;gap:4px;color:#9aa5ad;font-size:14px}
input,textarea{width:100%;padding:10px 12px;font-size:16px;color:#eef1ee;background:#0c0f12;border:1px solid #6b7782;border-radius:4px}
textarea{resize:vertical;min-height:72px}
.trap{position:absolute;left:-9999px}
</style>
<button class="open" type="button" aria-expanded="false">Chat</button>
<section class="box" role="dialog" aria-label="Chat with nonfinite" hidden>
<div class="top"><b>nonfinite</b><button type="button" class="close" aria-label="Close the chat">\u00d7</button></div>
<div class="body"><p class="say" role="status">One moment\u2026</p><ul class="lines" aria-live="polite" aria-label="Messages"></ul>
<form class="talk" hidden><label>Message<textarea name="text" maxlength="1000" required></textarea></label><button class="main">Send</button></form>
<form class="leave" hidden><p class="why note"></p><label>Your name (optional)<input name="name" maxlength="100" autocomplete="name"></label><label>Your email<input name="email" type="email" maxlength="254" autocomplete="email" required></label>
<label class="what">Message<textarea name="text" maxlength="1000" required></textarea></label><input class="trap" name="fax_ext" tabindex="-1" autocomplete="off" aria-hidden="true"><button class="main">Send</button></form>
<p class="note problem" role="alert"></p><button type="button" class="again" hidden>Start a new chat</button></div></section>`;
  const $ = s => root.querySelector(s), opener = $(".open"), box = $(".box"), list = $(".lines"), talk = $(".talk"), leave = $(".leave"), problem = $(".problem"), say = t => { $(".say").textContent = t; };
  let code = store.get(), last = 0, timer, heard = Date.now(), asked = 0, answered = false, known = false, busy = false, left = false, caughtUp = !code;

  const call = async (name, data = {}) => {
    // Sent as plain text, so the browser doesn't ask for permission before each message.
    const r = await fetch(`${SITE.chat}/${name}`, { method: "POST", body: JSON.stringify({ code, after: last, ...data }), signal: AbortSignal.timeout(15000) });
    const body = await r.json();
    if (!r.ok) throw Object.assign(new Error(body.error), { status: r.status });
    return body;
  };

  const show = news => {
    for (const l of news.lines) {
      if (l.id <= last) continue;
      last = l.id; heard = Date.now();
      const li = document.createElement("li");
      li.textContent = l.body;
      li.className = l.who === "them" ? "me" : "";
      if (l.who === "us") { answered = true; asked = 0; if (box.hidden && caughtUp) { opener.classList.add("new"); opener.textContent = "New answer"; } } else asked ||= Date.now();
      list.append(li);
      li.scrollIntoView?.({ block: "nearest" });
    }
    known = news.known; caughtUp = true;
    talk.hidden = !news.open;
    const slow = news.open && !known && (!news.online || (asked && Date.now() - asked > NO_ANSWER));
    if (left) { leave.hidden = true; }
    else if (slow || (!news.open && !known && !answered)) {
      if (leave.hidden) ask(news.online || answered ? "No answer yet. Leave your email and you'll get a reply there." : "Nobody is online any more. Leave your email and you'll get a reply there.", false);
    } else leave.hidden = true;
    $(".again").hidden = news.open;
    say(!news.open ? "This chat has ended." : answered ? "You're chatting with a person at nonfinite." : left ? "You'll get a reply by email. You can stay here too." : "Sent. You'll get an answer here.");
    if (!news.open) stop();
  };
  const ask = (why, withMessage) => {
    $(".why").textContent = why;
    leave.hidden = false;
    $(".what").hidden = !withMessage;
    leave.elements.text.required = withMessage;
  };

  const stop = () => { clearTimeout(timer); timer = 0; };
  const poll = () => {
    stop();
    const quiet = Date.now() - heard;
    if (quiet > GIVE_UP) { say("This chat paused. Write a message to go on."); return; }
    timer = setTimeout(async () => {
      if (document.hidden) return poll();
      try { const news = await call("read"); show(news); if (news.open) poll(); }
      catch (e) { if (e.status === 404) fresh(); else poll(); }
    }, quiet > 3 * 60e3 || box.hidden ? SLOW : FAST);
  };

  const offline = () => { talk.hidden = true; say("Nobody is online right now."); ask("Leave a message and your email, and you'll get a reply there.", true); };
  const fresh = async () => {
    stop(); store.set(null);
    code = null; last = 0; asked = 0; answered = known = left = false; list.replaceChildren(); leave.hidden = talk.hidden = $(".again").hidden = true; problem.textContent = "";
    say("One moment\u2026");
    try { if ((await call("status")).online) { say("Online now. How can I help?"); talk.hidden = false; } else offline(); } catch { offline(); }
  };

  const run = async (form, work) => {
    if (busy) return;
    busy = true;
    const b = form.querySelector("button"); b.disabled = true; problem.textContent = "";
    try { await work(); } catch (e) {
      if (e.message === "offline") { const t = talk.elements.text.value; offline(); leave.elements.text.value = t; }
      else problem.textContent = e.status && e.status < 500 ? e.message : `That didn't go through. Try again, or email ${SITE.email}.`;
    } finally { busy = false; b.disabled = false; }
  };
  talk.addEventListener("submit", e => {
    e.preventDefault();
    run(talk, async () => {
      const box = talk.elements.text, text = box.value.trim();
      if (!text) return;
      const news = await call(code ? "say" : "start", { text, page: location.pathname });
      if (news.code) { code = news.code; store.set(code); }
      box.value = ""; heard = Date.now();
      show(news); poll(); box.focus();
    });
  });
  talk.elements.text.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer:fine)").matches) { e.preventDefault(); talk.requestSubmit(); } });
  leave.addEventListener("submit", e => {
    e.preventDefault();
    run(leave, async () => {
      const f = Object.fromEntries(new FormData(leave));
      if (code) { left = true; try { show(await call("email", { email: f.email, name: f.name, fax_ext: f.fax_ext })); } catch (x) { left = false; throw x; } return; }
      const r = await fetch(SITE.forms, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15000), body: JSON.stringify({ form: "chat-message", fields: { Name: f.name, Email: f.email, Details: f.text, fax_ext: f.fax_ext } }) });
      if (!r.ok) throw Object.assign(new Error((await r.json()).error), { status: r.status });
      leave.reset(); leave.hidden = true; say("Sent. You'll get a reply by email.");
    });
  });

  const toggle = open => {
    box.hidden = !open; opener.hidden = open; opener.setAttribute("aria-expanded", String(open));
    opener.classList.remove("new"); opener.textContent = "Chat";
    if (!open) return opener.focus();
    if (code) { if (!last) call("read").then(n => { show(n); if (n.open) poll(); }).catch(e => (e.status === 404 ? fresh() : (problem.textContent = "The chat can't be reached. Try again in a minute."))); else { list.lastChild?.scrollIntoView({ block: "nearest" }); poll(); } }
    else if (!leave.hidden || !talk.hidden) { /* as it was left */ } else fresh();
    $(".close").focus();
  };
  opener.addEventListener("click", () => toggle(true));
  $(".close").addEventListener("click", () => toggle(false));
  $(".again").addEventListener("click", fresh);
  box.addEventListener("keydown", e => { if (e.key === "Escape") toggle(false); });
  document.body.append(host);
  // Someone who goes to another page in the middle of a chat keeps it.
  if (code) call("read").then(n => { show(n); if (n.open) poll(); }).catch(e => { if (e.status === 404) { code = null; store.set(null); } });
})();
