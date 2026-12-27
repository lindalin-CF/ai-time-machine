// Voice widget — "Talk to the library".
//
// Vanilla-JS front-end for the PortalVoiceAgent. Loads the bundled, same-origin
// VoiceClient (public/vendor/voice-client.js, produced by esbuild from
// @cloudflare/voice/client) and wires a floating call button + panel that match
// the KUMO theme. No framework, no React hook.
//
// The agent name is the kebab-case of the Durable Object class (PortalVoiceAgent
// -> "portal-voice-agent"); routeAgentRequest() serves it at
// /agents/portal-voice-agent/<name> on this same origin.

import { VoiceClient } from "/vendor/voice-client.js";

const AGENT = "portal-voice-agent";

// Each tab gets its own conversation: a random room name kept in sessionStorage, so a reload
// keeps the conversation and another tab or visitor never shares it. The Worker only accepts
// UUID room names (src/voice-room.ts).
const ROOM_KEY = "voice-room";
function roomName() {
  try {
    let room = sessionStorage.getItem(ROOM_KEY);
    if (!room) {
      room = crypto.randomUUID();
      sessionStorage.setItem(ROOM_KEY, room);
    }
    return room;
  } catch {
    return crypto.randomUUID(); // no sessionStorage: a new conversation per page
  }
}

const STATUS_LABEL = {
  idle: "Idle",
  listening: "Listening…",
  thinking: "Thinking…",
  speaking: "Speaking…",
};

let client = null;
let inCall = false;
// Messages shown by earlier connections of this panel (see reconnectForChoice).
let earlier = [];

// The analytics choice public/consent.js puts on <html data-analytics>, sent when the connection
// opens. The server logs the text of questions (never answers or audio) only when this, the region
// and Global Privacy Control allow analytics (src/consent.ts, analyticsAllowed). No attribute: "off".
function analyticsChoice() {
  const v = document.documentElement.dataset.analytics;
  return v === "accepted" || v === "declined" || v === "default" ? v : "off";
}

// ---- styles (self-contained, themed) -------------------------------------
const style = document.createElement("style");
style.textContent = `
.voice-fab{position:fixed;right:22px;bottom:22px;z-index:60;display:grid;place-items:center;
  width:52px;height:52px;padding:0;border:none;border-radius:50%;cursor:pointer;color:#fff;
  background:var(--brand);
  box-shadow:0 6px 22px -8px color-mix(in srgb,var(--brand) 70%,transparent),0 2px 6px color-mix(in srgb,var(--brand-text) 18%,transparent);
  transition:transform .15s ease-out,box-shadow .15s ease-out}
.voice-fab:hover{box-shadow:0 10px 26px -8px color-mix(in srgb,var(--brand) 80%,transparent)}
@media (hover:hover) and (pointer:fine){.voice-fab:hover{transform:translateY(-1px)}}
.voice-fab:active{transform:translateY(0)}
.voice-fab:focus-visible{outline:3px solid var(--brand);outline-offset:3px}
.voice-fab svg{display:block;width:24px;height:24px}
.voice-fab .vf-tip{position:absolute;right:calc(100% + 10px);top:50%;transform:translateY(-50%);
  padding:6px 10px;border-radius:8px;white-space:nowrap;pointer-events:none;
  font-family:var(--font-sans);font-weight:600;font-size:14px;line-height:1.2;
  background:var(--ink-fill,#29292a);color:var(--ink-fill-fg,#f5f1e9);
  opacity:0;visibility:hidden;transition:opacity .15s ease-out,visibility .15s}
.voice-fab:hover .vf-tip,.voice-fab:focus-visible .vf-tip{opacity:1;visibility:visible}
.voice-fab.tip-dismissed .vf-tip{opacity:0;visibility:hidden}

.voice-panel{position:fixed;right:22px;bottom:78px;z-index:61;width:340px;max-width:calc(100vw - 44px);
  background:var(--cf-bg-100,#fffdfa);border:1px solid var(--cf-border-strong,#e0c3a8);
  border-radius:var(--radius,14px);box-shadow:0 20px 50px -20px rgba(82,16,0,.4);
  font-family:var(--font-sans);color:var(--cf-text,#521000);overflow:hidden;
  opacity:0;transform:translateY(8px) scale(.98);pointer-events:none;transition:opacity .16s ease-out,transform .16s ease-out}
.voice-panel.open{opacity:1;transform:none;pointer-events:auto}

.vp-head{display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:13px 15px;border-bottom:1px solid var(--cf-border,#ebd5c1);background:var(--cf-bg-200,#faf5ee)}
.vp-title{display:flex;align-items:center;gap:9px;font-weight:600;font-size:14px}
.vp-orb{width:12px;height:12px;border-radius:50%;background:#b9a894;transition:background-color .2s ease-out,box-shadow .2s ease-out}
.vp-orb.listening{background:#2fae66;box-shadow:0 0 0 4px rgba(47,174,102,.18)}
.vp-orb.thinking{background:var(--accent-blue,#0055dc);box-shadow:0 0 0 4px rgba(0,85,220,.18)}
.vp-orb.speaking{background:var(--brand);box-shadow:0 0 0 4px color-mix(in srgb,var(--brand) 22%,transparent);animation:vpPulse 1s ease-in-out infinite}
@keyframes vpPulse{0%,100%{box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 18%,transparent)}50%{box-shadow:0 0 0 7px color-mix(in srgb,var(--brand) 28%,transparent)}}
.vp-status{font-size:12px;color:var(--cf-text-soft,#8a5a3c);font-family:var(--font-mono)}
.vp-x{border:none;background:transparent;cursor:pointer;font-size:18px;line-height:1;color:var(--cf-text-soft,#8a5a3c);padding:2px 4px;border-radius:6px}
.vp-x:hover{background:var(--cf-bg-300,#f0e7db)}

.vp-body{padding:13px 15px;max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:9px}
.vp-hint{font-size:13.5px;line-height:1.5;color:var(--cf-text-soft,#8a5a3c)}
.vp-hint b{color:var(--cf-text,#521000)}
.vp-msg{padding:9px 11px;border-radius:10px;font-size:14px;line-height:1.45;max-width:88%;white-space:pre-wrap;word-wrap:break-word}
.vp-msg.user{align-self:flex-end;background:var(--brand);color:#fff;border-bottom-right-radius:3px}
.vp-msg.assistant{align-self:flex-start;background:var(--cf-bg-300,#f0e7db);color:var(--cf-text,#521000);border-bottom-left-radius:3px}
.vp-interim{align-self:flex-end;font-style:italic;opacity:.6;font-size:13.5px}
.vp-err{margin:0 15px 12px;padding:9px 11px;border-radius:10px;background:#fdeae4;color:#a3320f;font-size:13.5px;border:1px solid #f3c4b3;display:none}
.vp-err.show{display:block}

.vp-foot{display:flex;gap:9px;padding:12px 15px;border-top:1px solid var(--cf-border,#ebd5c1);background:var(--cf-bg-200,#faf5ee)}
.vp-btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;
  padding:10px 12px;border-radius:10px;border:1px solid var(--cf-border-strong,#e0c3a8);
  background:var(--cf-bg-100,#fffdfa);color:var(--cf-text,#521000);font-family:var(--font-sans);
  font-weight:600;font-size:14px;cursor:pointer;transition:background-color .15s ease-out,border-color .15s ease-out}
.vp-btn:hover{background:var(--cf-bg-300,#f0e7db)}
.vp-btn.primary{background:var(--brand);border-color:var(--brand);color:#fff}
.vp-btn.primary:hover{background:var(--brand-hover)}
.vp-btn.danger{color:#a3320f;border-color:#f3c4b3;background:#fdeae4}
.vp-btn[disabled]{opacity:.5;cursor:not-allowed}
.vp-beta{font-family:var(--font-mono);font-size:12px;letter-spacing:.04em;text-transform:uppercase;
  color:var(--cf-text-soft,#8a5a3c);border:1px solid var(--cf-border,#ebd5c1);border-radius:6px;padding:2px 6px}
.vp-textrow{display:flex;gap:8px;padding:0 15px 12px}
.vp-textrow input{flex:1;min-width:0;padding:10px 12px;border-radius:10px;
  border:1px solid var(--cf-border-strong,#e0c3a8);background:var(--cf-bg-100,#fffdfa);
  color:var(--cf-text,#521000);font-family:var(--font-sans);font-size:14px}
.vp-textrow input:focus{outline:none;border-color:var(--brand);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 15%,transparent)}
.vp-textrow #vpSend{flex:0 0 auto;padding:10px 16px}
.vp-msg a{color:inherit;text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
.vp-heard{display:block;font-family:var(--font-mono);font-size:12px;letter-spacing:.04em;text-transform:uppercase;opacity:.8;margin-bottom:2px}

.vp-suggest{padding:0 15px 10px}
.vp-chips{display:flex;flex-wrap:wrap;gap:6px}
.vp-chip{flex:0 0 auto;padding:6px 10px;border-radius:999px;border:1px solid var(--cf-border-strong,#e0c3a8);
  background:var(--cf-bg-100,#fffdfa);color:var(--cf-text,#521000);font-family:var(--font-sans);font-size:13.5px;
  line-height:1.3;cursor:pointer;text-align:left}
.vp-chip:hover{background:var(--cf-bg-300,#f0e7db)}
.vp-chip:focus-visible,.vp-suggest-toggle:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.vp-suggest-toggle{display:none;margin:0 0 6px;padding:2px 0;border:0;background:none;cursor:pointer;
  font-family:var(--font-sans);font-size:13.5px;font-weight:600;color:var(--cf-text-soft,#8a5a3c);text-decoration:underline}
.vp-suggest.collapsible .vp-suggest-toggle{display:inline-block}
.vp-suggest.collapsible:not(.expanded) .vp-chips{display:none}
/* Phones: a 48px button 16px from the edges, and room below the page so it never covers the last content.
   scroll-padding keeps a focused field above it too. The consent bar (public/consent.js) adds its own height. */
@media (max-width:640px){
  .voice-fab{width:48px;height:48px;right:16px;bottom:16px}
  .voice-fab svg{width:22px;height:22px}
  .voice-panel{right:16px;bottom:72px;max-width:calc(100vw - 32px)}
  body:has(> .voice-fab){padding-bottom:80px}
  html:has(body > .voice-fab){scroll-padding-bottom:80px}
  html.consent-bar-open body:has(> .voice-fab){padding-bottom:calc(var(--consent-bar-h,0px) + 80px)}
}
@media (max-width:560px){
  .vp-chips{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:thin;padding-bottom:4px;-webkit-overflow-scrolling:touch}
  .vp-chip{white-space:nowrap}
}
`;
document.head.appendChild(style);

// ---- DOM ------------------------------------------------------------------
const fab = document.createElement("button");
fab.className = "voice-fab";
fab.type = "button";
fab.setAttribute("aria-label", "Talk to the library");
// Icon-only: the aria-label names it; the tooltip shows the same text on hover and keyboard focus.
fab.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 11.5c0 4.14-3.58 7.5-8 7.5-1.05 0-2.05-.19-2.97-.53L4 20l1.4-3.74A7.07 7.07 0 0 1 4 11.5C4 7.36 7.58 4 12 4s8 3.36 8 7.5Z"/></svg><span class="vf-tip" aria-hidden="true">Talk to the library</span>`;
// Escape hides the tooltip without moving focus (WCAG 1.4.13); it comes back on the next hover or focus.
fab.addEventListener("keydown", (e) => { if (e.key === "Escape") fab.classList.add("tip-dismissed"); });
for (const ev of ["blur", "mouseleave"]) fab.addEventListener(ev, () => fab.classList.remove("tip-dismissed"));

const panel = document.createElement("section");
panel.className = "voice-panel";
panel.setAttribute("role", "dialog");
panel.setAttribute("aria-label", "Voice assistant");
// Clarity (public/consent.js) never records what is asked or answered here.
panel.setAttribute("data-clarity-mask", "True");
panel.innerHTML = `
  <div class="vp-head">
    <div class="vp-title"><span class="vp-orb" id="vpOrb"></span> Library voice guide <span class="vp-beta">beta</span></div>
    <div style="display:flex;align-items:center;gap:8px">
      <span class="vp-status" id="vpStatus">Idle</span>
      <button class="vp-x" id="vpClose" aria-label="Close">×</button>
    </div>
  </div>
  <div class="vp-body" id="vpBody">
    <p class="vp-hint">Ask me about the library — <b>type below</b>, or <b>start a call</b> to talk.
      I can answer questions about layout, menu items, week-to-week changes, and comparisons between products.</p>
  </div>
  <div class="vp-err" id="vpErr"></div>
  <div class="vp-suggest" id="vpSuggest">
    <button type="button" class="vp-suggest-toggle" id="vpSuggestToggle" aria-expanded="false" aria-controls="vpChips">Suggested questions</button>
    <div class="vp-chips" id="vpChips" role="group" aria-label="Suggested questions"></div>
  </div>
  <form class="vp-textrow" id="vpTextForm">
    <input id="vpText" type="text" autocomplete="off" enterkeyhint="send" maxlength="500"
           placeholder="Type a question and press Enter…" />
    <button class="vp-btn primary" type="submit" id="vpSend">Send</button>
  </form>
  <div class="vp-foot">
    <button class="vp-btn" id="vpCall">🎙️ Start call</button>
    <button class="vp-btn" id="vpMute" disabled>Mute</button>
  </div>
`;

document.body.appendChild(fab);
document.body.appendChild(panel);

const $ = (id) => panel.querySelector(id);
const orb = $("#vpOrb");
const statusEl = $("#vpStatus");
const body = $("#vpBody");
const errEl = $("#vpErr");
const callBtn = $("#vpCall");
const muteBtn = $("#vpMute");
const textForm = $("#vpTextForm");
const textInput = $("#vpText");
const suggest = $("#vpSuggest");
const suggestToggle = $("#vpSuggestToggle");
const chips = $("#vpChips");
let interimEl = null;

// Suggested questions: sent as typed questions. Once there is an answer they fold into one toggle.
const SUGGESTED = ["What changed this week?", "Compare ChatGPT and Claude", "How has ChatGPT changed over the weeks?"];
for (const q of SUGGESTED) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "vp-chip";
  b.textContent = q;
  b.addEventListener("click", () => sendQuestion(q));
  chips.appendChild(b);
}
suggestToggle.addEventListener("click", () => {
  const open = !suggest.classList.contains("expanded");
  suggest.classList.toggle("expanded", open);
  suggestToggle.setAttribute("aria-expanded", String(open));
});
function updateSuggestions(messages) {
  const answered = messages.some((m) => m.role === "assistant");
  if (answered && !suggest.classList.contains("collapsible")) {
    suggest.classList.add("collapsible");
    suggest.classList.remove("expanded");
    suggestToggle.setAttribute("aria-expanded", "false");
  }
}

// Typed questions waiting to come back in the transcript. A user message that isn't one of them was
// heard from the microphone, and is labelled so a misheard question is easy to spot.
const pendingTyped = [];
const heard = new WeakSet();
const seen = new WeakSet();
function noteNewMessages(messages) {
  for (const m of messages) {
    if (seen.has(m)) continue;
    seen.add(m);
    if (m.role !== "user") continue;
    const i = pendingTyped.indexOf(m.text);
    if (i >= 0) pendingTyped.splice(i, 1);
    else if (inCall) heard.add(m);
  }
}

// Answers are plain text: Markdown characters, and list markers at the start of a line, are dropped
// (the server does the same before speaking; stripMarkdownText in src/voice-context.ts).
function cleanAnswer(text) {
  return text.replace(/[*#`_]/g, "").split("\n").map((line) => line.replace(/^([ \t]*)(?:[-\u2022]|\d{1,3}\.)[ \t]+/, "$1")).join("\n");
}

// Links to this site's pages in an answer ("/portals/chatgpt/2026-10-05", "/changes", or the same
// with the site address) become clickable; everything else stays plain text.
const SITE_LINK = /(?:https:\/\/ai-portal-library\.dev)?\/(?:portals\/[a-z0-9-]+(?:\/\d{4}-\d{2}-\d{2})?|changes)(?![\w/-])/g;
function fillWithLinks(el, text) {
  let last = 0;
  for (const m of text.matchAll(SITE_LINK)) {
    if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
    const a = document.createElement("a");
    a.href = m[0].replace(/^https:\/\/ai-portal-library\.dev/, "");
    a.textContent = m[0];
    el.appendChild(a);
    last = m.index + m[0].length;
  }
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}

// ---- UI helpers -----------------------------------------------------------
function openPanel(open) {
  panel.classList.toggle("open", open);
  fab.style.display = open ? "none" : "";
}
function setStatus(s) {
  statusEl.textContent = STATUS_LABEL[s] || s;
  orb.className = "vp-orb " + (s || "");
}
function showError(msg) {
  if (!msg) { errEl.classList.remove("show"); errEl.textContent = ""; return; }
  errEl.textContent = msg;
  errEl.classList.add("show");
}
function renderTranscript(messages) {
  // Clear old messages (keep the hint only when empty).
  body.querySelectorAll(".vp-msg,.vp-interim").forEach((n) => n.remove());
  interimEl = null;
  messages = [...earlier, ...(messages || [])];
  if (messages && messages.length) {
    const hint = body.querySelector(".vp-hint");
    if (hint) hint.remove();
    for (const m of messages) {
      const div = document.createElement("div");
      div.className = "vp-msg " + (m.role === "user" ? "user" : "assistant");
      if (m.role === "user") {
        if (heard.has(m)) {
          const tag = document.createElement("span");
          tag.className = "vp-heard";
          tag.textContent = "Heard";
          div.appendChild(tag);
        }
        div.appendChild(document.createTextNode(m.text));
      } else {
        fillWithLinks(div, cleanAnswer(m.text));
      }
      body.appendChild(div);
    }
  }
  updateSuggestions(messages);
  body.scrollTop = body.scrollHeight;
}
function renderInterim(text) {
  if (!text) { if (interimEl) { interimEl.remove(); interimEl = null; } return; }
  if (!interimEl) {
    interimEl = document.createElement("div");
    interimEl.className = "vp-interim";
    body.appendChild(interimEl);
  }
  interimEl.textContent = text;
  body.scrollTop = body.scrollHeight;
}

// ---- call control ---------------------------------------------------------
function ensureClient() {
  if (client) return client;
  const c = new VoiceClient({ agent: AGENT, name: roomName(), query: { analytics: analyticsChoice() } });
  client = c;
  client.addEventListener("statuschange", (s) => { if (client === c) setStatus(s); });
  client.addEventListener("transcriptchange", (m) => { if (client === c) { noteNewMessages(m); renderTranscript(m); } });
  client.addEventListener("interimtranscript", renderInterim);
  client.addEventListener("error", (e) => showError(e || null));
  // The server ends a call after 5 minutes (src/voice-limits.ts): stop the microphone here too and say why.
  client.addEventListener("custommessage", (msg) => {
    if (client !== c || !msg || msg.type !== "call_limit") return;
    if (inCall) endCall();
    showError(msg.message || "Calls are limited to 5 minutes.");
  });
  client.addEventListener("mutechange", (m) => { muteBtn.textContent = m ? "Unmute" : "Mute"; });
  client.addEventListener("connectionchange", (ok) => {
    if (!ok && inCall) showError("Connection lost. Try starting the call again.");
  });
  client.connect();
  return client;
}

async function startCall() {
  showError(null);
  try {
    ensureClient();
    callBtn.disabled = true;
    await client.startCall();
    inCall = true;
    callBtn.textContent = "⏹ End call";
    callBtn.classList.remove("primary");
    callBtn.classList.add("danger");
    muteBtn.disabled = false;
  } catch (err) {
    showError(
      (err && err.name === "NotAllowedError")
        ? "Microphone permission was denied. Allow mic access and try again."
        : "Couldn't start the call: " + (err?.message || err)
    );
  } finally {
    callBtn.disabled = false;
  }
}

function endCall() {
  try { client?.endCall(); } catch {}
  inCall = false;
  callBtn.textContent = "🎙️ Start call";
  callBtn.classList.add("primary");
  callBtn.classList.remove("danger");
  muteBtn.disabled = true;
  muteBtn.textContent = "Mute";
  setStatus("idle");
  if (choicePending) reconnectForChoice();
}

// The permission is fixed for a connection, so when the choice changes (Cookie preferences), open a
// new connection to the same room: right away when idle, or as soon as a call ends.
let choicePending = false;
function reconnectForChoice() {
  if (!client) return;
  if (inCall) { choicePending = true; return; }
  choicePending = false;
  earlier = [...earlier, ...client.transcript];
  const old = client;
  client = null;
  try { old.disconnect(); } catch {}
  ensureClient();
}
document.addEventListener("analytics-choice", reconnectForChoice);

// ---- events ---------------------------------------------------------------
fab.addEventListener("click", () => { openPanel(true); ensureClient(); });
$("#vpClose").addEventListener("click", () => { if (inCall) endCall(); openPanel(false); });
callBtn.addEventListener("click", () => (inCall ? endCall() : startCall()));
muteBtn.addEventListener("click", () => client?.toggleMute());

// Text mode — works without a mic/call: sendText() routes through onTurn() (D1),
// and when not in a call the agent replies with text only (no TTS needed).
function sendQuestion(q) {
  showError(null);
  ensureClient();
  // The socket may still be opening; wait (up to ~5s) for it, then send.
  let tries = 0;
  const trySend = () => {
    if (client.connected) { pendingTyped.push(q); client.sendText(q); return; }
    if (tries++ < 25) { setTimeout(trySend, 200); return; }
    showError("Couldn't reach the agent. Check the connection and try again.");
  };
  trySend();
}
textForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = textInput.value.trim();
  if (!q) return;
  sendQuestion(q);
  textInput.value = "";
  textInput.focus();
});
