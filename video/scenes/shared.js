// Every scene is a pure function of time: seek(t) pauses all CSS animations at t seconds and sets typed text,
// so the recorder gets exact frames. Opened without ?seek the scene plays in real time, looping.
const ICONS = {
  Inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  Proposals: '<rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="8" rx="1"/><rect x="14" y="15" width="7" height="6" rx="1"/>',
  Team: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  Spaces: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  Code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  Planner: '<path d="M3 6h9M7 12h10M5 18h8"/>',
};
const body = document.body;
const SEARCH = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>';
if (body.dataset.shell) {
  const active = body.dataset.active || "";
  const items = Object.entries(ICONS).map(([n, p]) => `<div class="item${n === active ? " active" : ""}" data-item="${n}"><svg viewBox="0 0 24 24">${p}</svg>${n}</div>`).join("");
  body.insertAdjacentHTML("afterbegin",
    `<div class="app"><nav class="sidebar"><div class="brand">Muster</div>${items}<div class="merged"><span>Merged today</span><b id="merged">${body.dataset.merged ?? 0}</b></div></nav>` +
    `<section class="content"><div class="askbar">${SEARCH}<span id="ask" class="typed"></span><span class="ask-hint">${body.dataset.ask ?? "Ask, or give a mission"}</span><span class="kbd">⌘K</span></div></section></div><div id="main" style="position:absolute;inset:0;pointer-events:none"></div>`);
  const main = document.getElementById("main");
  const slot = document.getElementById("slot");
  if (slot) main.append(...slot.content.childNodes);
}
const typers = [];
window.typer = (sel, text, from, to) => typers.push({ el: document.querySelector(sel), text, from, to });
window.seek = (t) => {
  document.getAnimations().forEach((a) => { a.pause(); a.currentTime = t * 1000; });
  for (const k of typers) {
    const p = Math.min(1, Math.max(0, (t - k.from) / (k.to - k.from)));
    k.el.textContent = k.text.slice(0, Math.round(p * k.text.length));
  }
  window.onSeek?.(t);
};
window.DURATION = Number(body.dataset.duration);
if (!location.search.includes("seek")) {
  const t0 = performance.now();
  const loop = () => { seek(((performance.now() - t0) / 1000) % window.DURATION); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
} else seek(0);
