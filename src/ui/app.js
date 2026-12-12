// The window: four screens and the ask bar over the muster serve API. State arrives by server-sent events.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const main = $("#main");

const S = { open: new Set(), ask: {}, data: null, offline: false, sel: null, confirm: null, noting: null, note: "", errors: {}, filter: null, leaving: new Set(),
  pp: { sel: null, pick: {}, ver: "new", mode: "notes", screen: {}, compose: null, text: "", draft: {}, ask: null, errors: {} },
  out: { sel: null, pages: {}, words: {}, open: {}, by: {}, errors: {}, last: {}, sending: new Set() },
  sheet: false, repos: null, repoErr: null, q: "", pick: new Set(), spacesN: 3, proj: null, closing: null };
const SUBS = ["Claude", "Codex", "Gemini"];
const KIND = { answer: "Answer", change: "Change", propose: "Propose" };
const STATE = { done: "Done", failed: "Failed", stopped: "Stopped", "needs-you": "Needs you" };

// Costs arrive in dollars; Settings > Cost picks how they show.
function money(c) {
  const st = S.data.settings;
  if (st.currency === "gbp") return `£${(c * st.gbpPerUsd).toFixed(2)}`;
  if (st.currency === "share") return `${((c / st.allowanceUsd) * 100).toFixed(1)}%`;
  return `$${c.toFixed(2)}`;
}
const dur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

function applyTheme() {
  const t = S.data?.settings.theme ?? "system";
  const light = t === "light" || (t === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  const was = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = light ? "light" : "dark";
  // Output frames are drawn in the window's palette, so a change of Appearance draws them again.
  if (was && was !== document.documentElement.dataset.theme && S.data) render();
}
matchMedia("(prefers-color-scheme: light)").addEventListener("change", applyTheme);

async function post(path, body = {}) {
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    S.offline = false;
    return await r.json();
  } catch {
    S.offline = true;
    render();
    return null;
  }
}

function connect() {
  const es = new EventSource("/api/events");
  es.addEventListener("state", (e) => {
    if (S.offline) clearPageErrors();
    S.offline = false;
    const wasBusy = S.data?.projects.some((p) => setupBusy(p.setup));
    S.data = JSON.parse(e.data);
    // Spaces ready: the person goes to the Inbox, nearest to the first agent (A171).
    if (wasBusy && !S.data.projects.some((p) => setupBusy(p.setup)) && screen() === "spaces" && !S.data.projects.some((p) => p.setup?.steps.some((x) => x.state === "failed"))) location.hash = "#inbox";
    applyTheme();
    render();
  });
  es.onerror = () => {
    S.offline = true;
    render();
  };
}

const screen = () => (location.hash.slice(1).split("/")[0] || "inbox");
const codeId = () => Number(location.hash.split("/")[1]) || S.lastCode || null;

// ---- inbox ----
const rows = () => {
  const { flagged, ready } = S.data.inbox;
  return [...flagged.map((i) => ({ key: `r${i.id}`, item: i })), ...(ready.length ? [{ key: "pile" }, ...ready.map((i) => ({ key: `r${i.id}`, item: i }))] : [])];
};
const optionRows = () => rows();

// The result's own changed files and gate log, read only; line notes stay in Code. One fetch per result, kept while the window is open.
S.tab = {}; S.chg = {};
const selId = () => Number((S.sel ?? "").slice(1));
const TABS = [["description", "Description"], ["changes", "Changes"], ["log", "Gate log"]];
async function loadChanges(id) {
  S.chg[id] = { state: "loading" };
  try {
    const r = await fetch(`/api/diff?id=${id}`);
    const d = await r.json();
    S.offline = false;
    S.chg[id] = r.ok ? { state: "ok", file: 0, ...d } : { state: "error", error: d.error };
  } catch {
    S.offline = true;
    S.chg[id] = { state: "offline" };
  }
  render();
}

function changesHtml(id) {
  const c = S.chg[id];
  if (!c || c.state === "loading") return `<div role="status" aria-label="Loading"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;
  if (c.state !== "ok") return `<p class="err" role="alert">${esc(c.state === "offline" ? "You're offline. The changes show once you're back." : c.error)}</p>`;
  if (!c.files.length) return `<p class="muted">No changes.</p>`;
  return c.files.map((f, i) => {
    const open = c.file === i;
    const counts = `${f.add ? `<span class="add">+${f.add}</span>` : ""}${f.del ? `<span class="del"><span aria-hidden="true">−</span><span class="vh">minus </span>${f.del}</span>` : ""}`;
    const lines = f.binary ? `<p class="muted">A binary file; nothing to read here.</p>`
      : f.hunks.map((h) => `<div class="hunk">${h.map((l) => `<div class="dl ro ${l.t === "+" ? "p" : l.t === "-" ? "m" : ""}"><span class="sg" aria-hidden="true">${l.t === "+" ? "+" : l.t === "-" ? "−" : ""}</span><span class="vh">${l.t === "+" ? "Added line" : l.t === "-" ? "Removed line" : "Line"} ${l.n}: </span><span class="tx">${esc(l.s) || "&nbsp;"}</span></div>`).join("")}</div>`).join("");
    return `<button class="glass file-head" data-chg-file="${i}" aria-expanded="${open}"><span class="titles grow">${esc(f.path)}</span>${counts}</button>${open ? `<div class="diff-inline">${lines}</div>` : ""}`;
  }).join("") + (c.truncated ? `<p class="muted">The diff is long, so the end is cut.</p>` : "");
}

function logHtml(id) {
  const c = S.chg[id];
  if (!c || c.state === "loading") return `<div role="status" aria-label="Loading"><div class="skel-row"></div><div class="skel-row"></div></div>`;
  if (c.state !== "ok") return `<p class="err" role="alert">${esc(c.state === "offline" ? "You're offline. The log shows once you're back." : c.error)}</p>`;
  const g = c.gate;
  const ran = `${g.cmd ? `<code>${esc(g.cmd)}</code> ` : ""}${g.state === "passed" ? "passed" : g.state === "failed" ? `failed${g.exit == null ? " (stopped)" : ` with exit ${g.exit}`}` : "did not run"}.`;
  return `<p class="muted">The gate ${ran}</p>${g.log ? `<pre class="gatelog" tabindex="0" aria-label="Gate log">${esc(g.log)}</pre>` : `<p class="muted">The gate printed nothing.</p>`}`;
}

function bodyHtml(item) {
  const parts = item.body.split("\n\n");
  const out = [];
  parts.forEach((p, n) => {
    const h = /^## (.+)\n([\s\S]*)$/.exec(p);
    if (h) out.push(`<h3>${esc(h[1])}</h3><p>${esc(h[2])}</p>`);
    else if (n === parts.length - 1) out.push(`<p class="proof">${esc(p)}</p>`);
    else out.push(`<p class="flag-line">${esc(p)}</p>`);
  });
  return out.join("");
}

function renderInbox() {
  const { flagged, ready } = S.data.inbox;
  const all = optionRows();
  if (!all.length && firstRun()) return renderFirstRun();
  if (!all.length) {
    main.innerHTML = `<div class="head"><h1>Inbox</h1></div>${banner()}<div class="empty"><p>Nothing needs you. Start a mission?</p></div>`;
    return;
  }
  if (!all.some((r) => r.key === S.sel)) S.sel = all[0].key;
  const cur = all.find((r) => r.key === S.sel);
  const li = (r) => {
    const sel = r.key === S.sel;
    const cls = `row${S.leaving.has(r.key) ? " leaving" : ""}`;
    const label = r.key === "pile" ? `Ready pile · ${ready.length}` : `${r.item.flag ? '<span class="vh">Flagged: </span>' : ""}${esc(r.item.title)}`;
    return `<li role="option" class="${cls}" data-key="${r.key}" aria-selected="${sel}" tabindex="${sel ? 0 : -1}">${label}</li>`;
  };
  const list = [];
  if (flagged.length) list.push(`<li role="presentation" class="group">Needs you · ${flagged.length}</li>`);
  for (const r of all) {
    if (r.key === "pile") list.push(`<li role="presentation" class="group">Ready</li>`);
    list.push(li(r));
  }
  let detail;
  const err = S.errors[S.sel] ? `<p class="err" role="alert">${esc(S.errors[S.sel])}</p>` : "";
  const dis = S.offline ? " disabled" : "";
  if (cur.key === "pile") {
    detail = `<h2>Ready pile</h2><p>${ready.length} result${ready.length === 1 ? "" : "s"} with proof and no flag.</p><ul class="pile titles">${ready.map((i) => `<li>${esc(i.title)}</li>`).join("")}</ul>
      <div class="actions"><button class="glass main" data-act="approve-ready"${dis}>Approve and merge all ${ready.length}<kbd>⇧A</kbd></button></div>${err}`;
  } else {
    const conf = S.confirm === cur.key
      ? `<div class="confirm" role="group" aria-label="Confirm drop"><span>Drop this result? It will not merge.</span><button class="glass" data-act="drop-yes"${dis}>Drop</button><button class="glass" data-act="drop-no">Keep</button></div>`
      : `<button class="glass" data-act="drop"${dis}>Drop<kbd>D</kbd></button>`;
    const noting = S.noting === cur.key;
    const note = noting ? `<div class="note"><label for="note">What should change?</label><textarea id="note" rows="3">${esc(S.note)}</textarea></div>` : "";
    const send = `<button class="glass" data-act="${noting ? "send-yes" : "send"}"${dis}>Send back<kbd>S</kbd></button>`;
    const tab = S.tab[cur.item.id] ?? "description";
    if (tab !== "description" && !S.chg[cur.item.id]) loadChanges(cur.item.id);
    const tabs = `<div class="tabs" role="group" aria-label="Result view">${TABS.map(([k, n]) => `<button class="glass chip" data-tab="${k}" aria-pressed="${tab === k}">${n}</button>`).join("")}</div>`;
    const pane = tab === "changes" ? changesHtml(cur.item.id) : tab === "log" ? logHtml(cur.item.id) : bodyHtml(cur.item);
    detail = `<h2 class="titles">${esc(cur.item.title)}</h2>${tabs}<div>${pane}</div><p><a class="textlink" href="#code/${cur.item.id}">Open in Code</a> · <a class="textlink" href="#outputs/${cur.item.id}">Open the page</a></p>${note}
      <div class="actions"><button class="glass main" data-act="approve"${dis}>Approve and merge<kbd>A</kbd></button>${send}${conf}</div>${err}`;
  }
  main.innerHTML = `<div class="head"><h1>Inbox</h1></div>${banner()}
    <div class="split"><ul class="list panel" role="listbox" aria-label="Results">${list.join("")}</ul>
    <section class="detail panel" aria-label="Result">${detail}</section></div>`;
}

const banner = () => (S.offline ? `<div class="banner" role="status">You're offline. Deciding waits until you're back.</div>` : "");

function move(d) {
  const all = optionRows();
  const i = all.findIndex((r) => r.key === S.sel);
  S.sel = all[Math.min(all.length - 1, Math.max(0, i + d))]?.key ?? S.sel;
  S.confirm = S.noting = null;
  render();
  $(`[data-key="${S.sel}"]`)?.focus();
}

async function decide(act) {
  if (S.offline) return;
  const key = S.sel;
  const detail = $(".detail");
  let r;
  if (act === "approve-ready") r = await post("/api/approve-ready");
  else if (act === "send") r = await post("/api/send-back", { id: Number(key.slice(1)), note: S.note });
  else r = await post(act === "approve" ? "/api/approve" : "/api/drop", { id: Number(key.slice(1)) });
  S.confirm = null;
  if (!r) return;
  if (act === "send" && r.ok) (S.noting = null), (S.note = "");
  const bad = (Array.isArray(r) ? r : [r]).find((x) => !x.ok);
  if (bad) S.errors[key] = bad.error;
  else {
    delete S.errors[key];
    if (act !== "drop" && act !== "send") {
      detail?.classList.add("glow");
      await new Promise((ok) => setTimeout(ok, reduced() ? 0 : 300));
    }
  }
  const next = optionRows();
  const i = next.findIndex((x) => x.key === key);
  const after = next[i + 1] ?? next[i - 1];
  if (!bad && after) S.sel = after.key;
  const st = await fetch("/api/state").then((x) => x.json()).catch(() => null);
  if (st) S.data = st;
  render();
  $(`[data-key="${S.sel}"]`)?.focus();
}

// ---- team ----
const FILTERS = [["waits", "Waits on you", "Waits on you"], ["running", "Running", "Running"], ["ready", "Ready", "Ready"]];
const CLS = { "Waits on you": "s-waits", Failed: "s-failed", Ready: "s-ready" };

function renderTeam() {
  const { team, spendToday } = S.data;
  if (!team.length) {
    main.innerHTML = `<div class="head"><h1>Team</h1></div>${banner()}<div class="empty"><p>No agents yet. Start a mission?</p></div>`;
    return;
  }
  const busy = team.some((r) => ["Waits on you", "Running", "Queued", "Ready"].includes(r.state));
  if (!busy) {
    const fresh = S.data.outputs.filter((o) => !o.seen).length;
    // Unread outputs are never hidden by the idle view.
    const more = fresh ? ` <a class="textlink" href="#outputs">${fresh} new output${fresh === 1 ? "" : "s"}</a>.` : "";
    main.innerHTML = `<div class="head"><h1>Team</h1></div>${banner()}<div class="empty"><p>Nothing needs you.${more || " Start a mission?"}</p></div>`;
    return;
  }
  const want = FILTERS.find((f) => f[0] === S.filter)?.[2];
  const shown = want ? team.filter((r) => r.state === want) : team;
  const chips = FILTERS.map(([k, label]) => `<button class="glass chip" data-filter="${k}" aria-pressed="${S.filter === k}">${label}</button>`).join("");
  const cost = (r) => (r.cost !== null ? money(r.cost) : r.state === "Running" || r.state === "Queued" ? `<span class="skel" role="img" aria-label="Cost not in yet"></span>` : "–");
  const time = (r) => (!r.startedAt ? "–" : r.finishedAt ? dur(r.finishedAt - r.startedAt) : `<span data-start="${r.startedAt}">${dur(Date.now() - r.startedAt)}</span>`);
  const body = shown.map((r) => `<tr><td class="${CLS[r.state] ?? ""}">${esc(r.state)}</td><td>${esc(r.job)}</td><td>${esc(r.agent)}</td><td>${esc(r.project)}${r.space ? ` · ${esc(r.space)}` : ""}</td><td class="num">${cost(r)}</td><td class="num">${time(r)}</td></tr>`).join("");
  main.innerHTML = `<div class="head"><h1>Team</h1></div>${banner()}
    <div class="filters" role="group" aria-label="Filters">${chips}<span class="spend">Spend today ${money(spendToday)}</span></div>
    <div class="table-wrap panel" tabindex="0" role="region" aria-label="Agents"><table><thead><tr><th scope="col">State</th><th scope="col">Job</th><th scope="col">Agent</th><th scope="col">Project and space</th><th scope="col" class="num">Cost</th><th scope="col" class="num">Time</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
setInterval(() => document.querySelectorAll("[data-start]").forEach((e) => (e.textContent = dur(Date.now() - Number(e.dataset.start)))), 1000);

// ---- planner ----
const bar = (c) => {
  const pct = (n) => `${(n / c.total) * 100}%`;
  return `<div class="bar" role="img" aria-label="${c.done} of ${c.total} done, ${c.running} running, ${c.waits} waiting on you"><i class="b-done" style="width:${pct(c.done)}"></i><i class="b-run" style="width:${pct(c.running)}"></i><i class="b-wait" style="width:${pct(c.waits)}"></i></div>
    <p class="counts">${c.done} done · ${c.running} running · ${c.waits} waiting on you</p>`;
};

function renderPlanner() {
  const { missions } = S.data;
  if (!missions.length) {
    main.innerHTML = `<div class="head"><h1>Planner</h1></div>${banner()}<div class="empty"><p>No missions yet. Start one?</p></div>`;
    return;
  }
  const dis = S.offline ? " disabled" : "";
  const jobs = (m) => `<ul class="jobs">${m.jobs.map((j) => `<li><span class="j-title">${esc(j.title)}</span><span class="j-state">${esc(KIND[j.kind])} · ${esc(j.project)} · ${esc(j.state)}</span>${j.state === "Queued" || j.state === "Running" ? `<button class="glass" data-stop="${j.id}" aria-label="Stop ${esc(j.title)}"${dis}>Stop</button>` : ""}</li>`).join("")}</ul>`;
  const card = (m) => m.state === "proposed"
    ? `<section class="panel mission" aria-label="${esc(m.goal)}"><h2>${esc(m.goal)}</h2><p>The split is ${m.jobs.length} jobs, more than 10. Approve it to start them.</p>${jobs(m)}
        <div class="actions"><button class="glass main" data-approve-m="${m.id}"${dis}>Approve split</button><button class="glass" data-drop-m="${m.id}"${dis}>Drop</button></div></section>`
    : `<section class="panel mission" aria-label="${esc(m.goal)}"><h2>${esc(m.goal)}</h2>${bar(m.counts)}
        <details data-m="${m.id}"${S.open.has(m.id) ? " open" : ""}><summary>Jobs · ${m.jobs.length}</summary>${jobs(m)}</details></section>`;
  main.innerHTML = `<div class="head"><h1>Planner</h1></div>${banner()}<div class="missions">${missions.map(card).join("")}</div>`;
}
main.addEventListener("toggle", (e) => {
  const id = Number(e.target.dataset?.m);
  if (id) e.target.open ? S.open.add(id) : S.open.delete(id);
}, true);

// ---- proposals ----
const PSTATE = { ready: "Ready", revising: "Revising", held: "Held", approved: "Approved" };
const letter = (i) => String.fromCharCode(65 + i);

function diagram(o, noted) {
  const H = 28, GAP = 20, W = 150;
  const y = (i) => 8 + i * (H + GAP);
  const edge = ([a, b]) => {
    const x = W + 10 + 10 * Math.min(Math.abs(a - b), 4);
    return `<path d="M${W + 8},${y(a) + H / 2} C${x},${y(a) + H / 2} ${x},${y(b) + H / 2} ${W + 8},${y(b) + H / 2}" marker-end="url(#ah)" />`;
  };
  const nodes = o.nodes.map((n, i) => `<g class="node${noted.has(n.label) ? " noted" : ""}" role="button" tabindex="0" data-pel="${i}" data-target="${esc(n.label)}"><rect x="8" y="${y(i)}" width="${W}" height="${H}" rx="6"/><text x="${8 + W / 2}" y="${y(i) + H / 2 + 4}" text-anchor="middle">${esc(n.label.length > 22 ? n.label.slice(0, 21) + "…" : n.label)}</text></g>`).join("");
  const h = y(o.nodes.length);
  return `<svg class="diagram" viewBox="0 0 ${W + 70} ${h}" role="group" aria-label="Diagram"><defs><marker id="ah" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" /></marker></defs><g class="edges">${o.edges.map(edge).join("")}</g>${nodes}</svg>`;
}

// `live` is true only for the newest version: an old one is for comparing, not for notes.
function optionBody(o, oi, live, noted) {
  if (o.kind === "diagram") return diagram(o, noted);
  const key = `${S.pp.sel}:${oi}`;
  const si = Math.min(S.pp.screen[key] ?? 0, o.screens.length - 1);
  const scr = o.screens[si];
  const tabs = o.screens.length > 1 ? `<div class="mock-tabs" role="group" aria-label="Screens">${o.screens.map((s, i) => `<button type="button" class="chip glass" data-pscreen="${oi}:${i}" aria-pressed="${i === si}">${esc(s.name)}</button>`).join("")}</div>` : "";
  const els = scr.elements.map((e, i) => {
    const target = `${scr.name} › ${e.label}`;
    return `<div class="el${noted.has(target) ? " noted" : ""}${e.goTo ? " link" : ""}" role="button" tabindex="${live ? 0 : -1}" data-pel="${i}" data-target="${esc(target)}"${e.goTo ? ` data-goto="${esc(e.goTo)}"` : ""}>${esc(e.label)}${e.goTo ? `<span class="hint"> → ${esc(e.goTo)}</span>` : ""}</div>`;
  }).join("");
  return `${tabs}<div class="mock" role="group" aria-label="${esc(scr.name)}">${els}</div>`;
}

function renderProposals() {
  const P = S.data.proposals;
  const pp = S.pp;
  if (!P.length) {
    main.innerHTML = `<div class="head"><h1>Proposals</h1></div>${banner()}<div class="empty"><p>No proposals yet. Ask the bar to "Propose …" something.</p></div>`;
    return;
  }
  if (!P.some((p) => p.id === pp.sel)) pp.sel = P.at(-1).id;
  const p = P.find((x) => x.id === pp.sel);
  const dis = S.offline ? " disabled" : "";
  const rows = P.map((x) => `<li role="option" class="row prow" data-pkey="${x.id}" aria-selected="${x.id === pp.sel}" tabindex="${x.id === pp.sel ? 0 : -1}"><span class="ptitle">${esc(x.goal)}</span><span class="muted">${PSTATE[x.state]}</span>${x.state === "revising" ? `<div class="bar" role="img" aria-label="Revising"><i class="b-done" data-since="${x.updated_at}"></i></div>` : ""}</li>`).join("");

  const last = p.versions.length - 1;
  const mode = p.versions.length > 1 ? pp.ver : "new";
  const drafts = pp.draft[p.id] ?? [];
  const notedFor = (oi, v) => new Set([...p.notes.filter((n) => n.version === v), ...(v === last ? drafts : [])].filter((n) => n.option === oi && n.kind === "element").map((n) => n.target));
  const show = mode === "both" ? [last - 1, last] : [mode === "old" ? last - 1 : last];
  const cols = p.versions[last].map((_, oi) => {
    const chosen = pp.pick[p.id] === oi;
    const panes = show.map((v) => {
      const o = p.versions[v][oi];
      return `<div class="pane${v !== last ? " old" : ""}" data-opt="${oi}" data-ver="${v}">${show.length > 1 ? `<p class="muted">${v === last ? "New" : "Old"}</p>` : ""}${show.length > 1 || v === last ? "" : `<p class="muted">Old</p>`}<h4 class="otitle">${esc(o.title)}</h4><p class="muted osum">${esc(o.summary)}</p>${optionBody(o, oi, v === last, notedFor(oi, v))}</div>`;
    }).join("");
    return `<fieldset class="opt panel${chosen ? " pick" : ""}${show.length > 1 ? " wide" : ""}"><legend class="vh">Option ${letter(oi)}</legend><label class="choose"><input type="radio" name="opt-${p.id}" value="${oi}"${chosen ? " checked" : ""}${p.state === "approved" || p.state === "revising" ? " disabled" : ""}> Option ${letter(oi)}</label><div class="panes">${panes}</div></fieldset>`;
  }).join("");

  const chips = (name, items, cur) => `<div class="chips" role="group" aria-label="${name}">${items.map(([v, l]) => `<button type="button" class="chip glass" data-p${name === "View" ? "ver" : "mode"}="${v}" aria-pressed="${cur === v}">${l}</button>`).join("")}</div>`;
  const tools = `<div class="ptools">${p.versions.length > 1 ? chips("View", [["new", "New"], ["old", "Old"], ["both", "Old and new"]], mode) : ""}${chips("Mode", [["notes", "Notes"], ["try", "Try it"]], pp.mode)}<span class="muted">${pp.mode === "notes" ? "Highlight words or click an element to leave a note." : "Click a linked element to open its screen."}</span></div>`;

  const c = pp.compose;
  const composer = c && c.id === p.id ? `<div class="note panel pcompose"><label for="pnote">Note on ${c.kind === "text" ? `“${esc(c.target)}”` : esc(c.target)} (option ${letter(c.option)})</label><textarea id="pnote" rows="2">${esc(pp.text)}</textarea><div class="actions"><button class="glass" data-pact="add-note"${pp.text.trim() ? "" : " disabled"}>Add note</button><button class="glass" data-pact="cancel-note">Cancel</button></div></div>` : "";
  const dl = drafts.length ? `<ul class="pdraft" aria-label="Notes to send">${drafts.map((n, i) => `<li><span><b>${letter(n.option)}</b> ${esc(n.kind === "text" ? `“${n.target}”` : n.target)}: ${esc(n.text)}</span><button class="glass" data-pact="del-note" data-i="${i}" aria-label="Remove note ${i + 1}">Remove</button></li>`).join("")}</ul>` : "";

  const busy = p.state === "revising";
  const done = p.state === "approved";
  const picked = pp.pick[p.id];
  const mission = done && S.data.missions.find((m) => m.id === p.mission_id);
  const status = busy ? `<div class="pstatus"><div class="bar" role="img" aria-label="Revising"><i class="b-done" data-since="${p.updated_at}"></i></div><p class="counts">Revising · <span data-since-text="${p.updated_at}"></span></p></div>`
    : done ? `<p class="ok">Approved: ${esc(p.versions.at(-1)[p.picked]?.title ?? "")}. ${mission?.state === "proposed" ? "Its split waits in the Planner for your approval." : "Its jobs are in the Planner."}</p>`
    : p.state === "held" ? `<p class="muted">Held. Approve it when you're ready.</p>` : "";
  const ask = pp.ask && pp.ask.id === p.id ? `<div class="panel pick" role="group" aria-label="Pick a project"><p>Which project is this for?</p><p class="why">${esc(pp.ask.why.replace(/^./, (x) => x.toUpperCase()).replace(/\.?$/, "."))}</p><div class="actions">${pp.ask.projects.map((n) => `<button type="button" class="glass chip" data-pproj="${esc(n)}" aria-pressed="${pp.ask.chosen.has(n)}">${esc(n)}</button>`).join("")}<button type="button" class="glass" data-pact="approve-go"${pp.ask.chosen.size ? "" : " disabled"}>Start</button></div></div>` : "";
  const err = p.error || pp.errors[p.id] ? `<p class="err" role="alert">${esc(pp.errors[p.id] || p.error)}</p>` : "";

  const actions = done ? "" : `<div class="actions"><button class="glass main" data-pact="approve"${picked === undefined || busy || S.offline ? " disabled" : ""}>${picked === undefined ? "Approve" : `Approve ${letter(picked)}`}</button><button class="glass" data-pact="send-notes"${drafts.length && !busy && !S.offline ? "" : " disabled"}>Send notes${drafts.length ? ` · ${drafts.length}` : ""}</button><button class="glass" data-pact="hold"${p.state !== "ready" || S.offline ? " disabled" : ""}>Hold</button>${picked === undefined && !busy ? `<span class="muted">Pick an option to approve it.</span>` : ""}</div>`;

  main.innerHTML = `<div class="head"><h1>Proposals</h1></div>${banner()}
    <div class="split"><ul class="list panel" role="listbox" aria-label="Proposals">${rows}</ul>
    <section class="detail panel" aria-label="Proposal"><h2 class="titles">${esc(p.goal)}</h2>${status}${tools}<div class="opts" data-pid="${p.id}" data-mode="${pp.mode}">${cols}</div>${composer}${dl}${ask}${err}${actions}</section></div>`;
  tickBars();
}

function tickBars() {
  document.querySelectorAll("[data-since]").forEach((e) => {
    const s = (Date.now() - Number(e.dataset.since)) / 1000;
    // No agent reports its progress, so the bar assumes a minute and stops short of full.
    e.style.width = `${Math.min(90, (s / 60) * 100)}%`;
  });
  document.querySelectorAll("[data-since-text]").forEach((e) => (e.textContent = dur(Date.now() - Number(e.dataset.sinceText))));
}
setInterval(tickBars, 1000);

async function proposalAct(act, extra = {}) {
  const pp = S.pp;
  const id = pp.sel;
  delete pp.errors[id];
  let r;
  if (act === "hold") r = await post("/api/proposals/hold", { id });
  else if (act === "send-notes") {
    r = await post("/api/proposals/revise", { id, notes: pp.draft[id] });
    if (r && !r.error) delete pp.draft[id];
  } else {
    r = await post("/api/proposals/approve", { id, option: pp.pick[id], ...extra });
    if (r?.kind === "pick") pp.ask = { id, why: r.why, projects: r.projects, chosen: new Set() };
    else if (r && !r.error) pp.ask = null;
  }
  if (!r) return;
  if (r.error) pp.errors[id] = `${r.error} Try again?`;
  const st = await fetch("/api/state").then((x) => x.json()).catch(() => null);
  if (st) S.data = st;
  render();
}

main.addEventListener("click", (e) => {
  const t = e.target.closest("[data-pkey],[data-pact],[data-pel],[data-pscreen],[data-pver],[data-pmode],[data-pproj]");
  if (!t) return;
  const pp = S.pp;
  if (t.dataset.pkey) { pp.sel = Number(t.dataset.pkey); pp.compose = null; pp.ask = null; render(); $(`[data-pkey="${pp.sel}"]`)?.focus(); }
  else if (t.dataset.pver) { pp.ver = t.dataset.pver; render(); $(`[data-pver="${pp.ver}"]`)?.focus(); }
  else if (t.dataset.pmode) { pp.mode = t.dataset.pmode; render(); $(`[data-pmode="${pp.mode}"]`)?.focus(); }
  else if (t.dataset.pscreen) { const [o, i] = t.dataset.pscreen.split(":"); pp.screen[`${pp.sel}:${o}`] = Number(i); render(); $(`[data-pscreen="${t.dataset.pscreen}"]`)?.focus(); }
  else if (t.dataset.pproj) { const c = pp.ask.chosen; c.has(t.dataset.pproj) ? c.delete(t.dataset.pproj) : c.add(t.dataset.pproj); render(); $(`[data-pproj="${CSS.escape(t.dataset.pproj)}"]`)?.focus(); }
  else if (t.dataset.pel !== undefined) {
    const pane = t.closest(".pane");
    if (!pane || Number(pane.dataset.ver) !== S.data.proposals.find((x) => x.id === pp.sel).versions.length - 1) return;
    const o = Number(pane.dataset.opt);
    if (pp.mode === "try") {
      if (!t.dataset.goto) return;
      const scr = S.data.proposals.find((x) => x.id === pp.sel).versions.at(-1)[o].screens;
      pp.screen[`${pp.sel}:${o}`] = Math.max(0, scr.findIndex((s) => s.name === t.dataset.goto));
      render();
    } else if (!String(getSelection())) { pp.compose = { id: pp.sel, option: o, kind: "element", target: t.dataset.target }; pp.text = ""; render(); $("#pnote")?.focus(); }
  } else if (t.dataset.pact === "add-note") {
    (pp.draft[pp.sel] ??= []).push({ option: pp.compose.option, kind: pp.compose.kind, target: pp.compose.target, text: pp.text.trim() });
    pp.compose = null; pp.text = ""; render();
  } else if (t.dataset.pact === "cancel-note") { pp.compose = null; pp.text = ""; render(); }
  else if (t.dataset.pact === "del-note") { pp.draft[pp.sel].splice(Number(t.dataset.i), 1); render(); }
  else if (t.dataset.pact === "approve-go") proposalAct("approve", { projects: [...pp.ask.chosen] });
  else if (t.dataset.pact) proposalAct(t.dataset.pact);
});
// Highlighting words in a live option opens a note on them, as clicking an element does [A130].
main.addEventListener("mouseup", () => {
  const sel = getSelection();
  const text = String(sel).trim();
  const pane = sel?.anchorNode?.parentElement?.closest(".pane");
  const pp = S.pp;
  if (!text || !pane || S.data?.proposals === undefined || screen() !== "proposals" || pp.mode !== "notes") return;
  if (pane.closest(".opts") !== sel.focusNode?.parentElement?.closest(".opts")) return;
  const p = S.data.proposals.find((x) => x.id === pp.sel);
  if (!p || Number(pane.dataset.ver) !== p.versions.length - 1 || p.state === "revising" || p.state === "approved") return;
  pp.compose = { id: pp.sel, option: Number(pane.dataset.opt), kind: "text", target: text.slice(0, 300) };
  pp.text = "";
  render();
  $("#pnote")?.focus();
});
main.addEventListener("keydown", (e) => {
  const t = e.target.closest?.("[data-pel]");
  if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); t.dispatchEvent(new MouseEvent("click", { bubbles: true })); }
});
main.addEventListener("change", (e) => {
  if (e.target.name?.startsWith("opt-")) { S.pp.pick[S.pp.sel] = Number(e.target.value); render(); document.querySelector(`input[name="${e.target.name}"][value="${e.target.value}"]`)?.focus(); }
});
main.addEventListener("input", (e) => { if (e.target.id === "pnote") { S.pp.text = e.target.value; const b = $('[data-pact="add-note"]'); if (b) b.disabled = !S.pp.text.trim(); } });

// ---- outputs ----
const when = (ms) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
const outId = () => Number(location.hash.split("/")[1]) || null;

// A page is agent-written HTML, so it is drawn in a sealed frame: no scripts, no network, no reach into Muster. It follows the window's Appearance (design/answers.md):
// the frame defines the palette as custom properties (the same names the agent is told to use) and Muster's own page is drawn from them.
const PALETTE = {
  dark: "--page:#1C1C1E;--panel:#2C2C2E;--text:#FFFFFF;--muted:#AEAEB2;--good:#30D158;--caution:#FFD60A;--bad:#FF6961;--edge:rgba(255,255,255,.14);--good-fill:rgba(48,209,88,.18);--caution-fill:rgba(255,214,10,.18);--bad-fill:rgba(255,105,97,.18)",
  light: "--page:#E5E5EA;--panel:#F7F7FA;--text:#1C1C1E;--muted:#636366;--good:#1E7B34;--caution:#A05A00;--bad:#C4001A;--edge:rgba(0,0,0,.14);--good-fill:rgba(30,123,52,.14);--caution-fill:rgba(160,90,0,.14);--bad-fill:rgba(196,0,26,.12)",
};
const frameCss = (light) => `:root{${PALETTE[light ? "light" : "dark"]};color-scheme:${light ? "light" : "dark"}}body{margin:0;padding:16px;background:var(--page);color:var(--text);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI Variable","Segoe UI",system-ui,sans-serif}
h1{font-size:17px;font-weight:600;margin:0 0 12px}h2{font-size:13px;font-weight:600;color:var(--muted);margin:12px 0 0}p{margin:8px 0}figure{margin:12px 0;padding:12px;background:var(--panel);border-radius:6px}svg{max-width:100%;height:auto}
svg.track text{fill:var(--text);font-size:13px}.node{fill:var(--panel);stroke:var(--edge)}.node.ok{fill:var(--good-fill);stroke:var(--good)}.node.bad{fill:var(--bad-fill);stroke:var(--bad)}.node.warn{fill:var(--caution-fill);stroke:var(--caution)}.edge{stroke:var(--muted);stroke-width:2;fill:none}
.stats{display:flex;gap:12px;flex-wrap:wrap}.stat{padding:8px 16px;background:var(--panel);border-radius:6px}.stat b{display:block;font-size:17px}.stat span{color:var(--muted)}`;
const isLight = () => document.documentElement.dataset.theme === "light";
// sandbox="" keeps scripts and top navigation out, but a link could still send the frame itself to a web page. So the page is cleaned before it is drawn:
// nothing that loads, submits or navigates survives, and the frame's policy forbids it a second time.
// A template holds markup the parser does not walk, which would come alive when the page is parsed again as a frame document, so it goes too.
const GONE = "script,template,iframe,frame,frameset,object,embed,link,meta,base,form,audio,video,source,track,portal,map,area,noscript";
const LINKS = ["href", "xlink:href", "src", "srcset", "action", "formaction", "poster", "data"];
function sanitize(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  t.content.querySelectorAll(GONE).forEach((n) => n.remove());
  for (const n of [...t.content.querySelectorAll("*")]) {
    if (n.localName === "a") {
      const w = document.createElementNS(n.namespaceURI, n.namespaceURI === "http://www.w3.org/2000/svg" ? "g" : "span");
      while (n.firstChild) w.appendChild(n.firstChild);
      n.replaceWith(w);
      continue;
    }
    for (const at of [...n.attributes]) {
      const name = at.name.toLowerCase();
      if (name.startsWith("on") || (LINKS.includes(name) && !/^\s*(data:image\/|#)/i.test(at.value))) n.removeAttribute(at.name);
    }
  }
  return t.innerHTML;
}
// Cleaning and escaping a page walks all of it, and so does escaping its words, so the finished display (frame markup and the readable words) is prepared once per job and
// per current page key, and reused by both frames. A job's entry is replaced when its key changes and dropped when the job is no longer listed.
const docs = new Map();
const frameDocOf = (html, light) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'"><style>${frameCss(light)}</style>${sanitize(html)}`;
// A page is cached with the state and note it was fetched under: Muster's own fallback page names how the job ended, so a change of state fetches it again.
const pageKey = (id) => { const x = S.data.outputs.find((o) => o.id === id); return x ? `${id}|${x.state}|${x.note ?? ""}` : String(id); };
// The same Answer can be open under the bar and on Outputs; each surface keeps its own words state, defaulting to what the page asked for.
const openOf = (key, surface) => S.out.open[`${key}#${surface}`] ?? S.out.open[key];
function shownDoc(id, page) {
  const key = pageKey(id), slot = String(id), kept = docs.get(slot), light = isLight();
  if (kept && kept.key === key && kept.page === page && kept.light === light) return kept;
  const w = S.out.words[key];
  // The cleaned page may draw less than it says (a stylesheet can hide words), so the words stay readable under it, open when the page carries a stylesheet.
  const entry = { key, page, light, markup: esc(frameDocOf(page, light)), text: w ? `<p class="textalt">${esc(w)}</p>` : "" };
  docs.set(slot, entry);
  const live = new Set((S.data?.outputs ?? []).map((o) => o.id));
  for (const k of docs.keys()) if (!live.has(Number(k)) && k !== slot) docs.delete(k);
  return entry;
}
// What the reader opened or closed is kept per page and surface, so a repaint (a change of Appearance, a refreshed state) builds each copy as they left it.
document.addEventListener("toggle", (e) => { const o = e.target.dataset?.o; if (o && e.target.classList.contains("words") && S.data) S.out.open[`${pageKey(Number(o))}#${e.target.dataset.s}`] = e.target.open; }, true);
// The markup never names whether the disclosure is open, so toggling it leaves the markup unchanged and nothing is repainted; syncWords sets the state on the element after a repaint.
const frameFor = (id, title, page, cls = "outframe") => {
  const d = shownDoc(id, page);
  const alt = d.text ? `<details class="words" data-o="${id}" data-s="${cls}"><summary>Read it as text</summary>${d.text}</details>` : "";
  return `<iframe class="${cls}" sandbox="" referrerpolicy="no-referrer" title="Output page: ${esc(title)}" srcdoc="${d.markup}"></iframe>${alt}`;
};
const syncWords = (root) => root?.querySelectorAll("details.words").forEach((el) => { const want = !!openOf(pageKey(Number(el.dataset.o)), el.dataset.s); if (el.open !== want) el.open = want; });
async function loadPage(id) {
  const key = pageKey(id);
  if (S.out.pages[key] !== undefined) return;
  S.out.pages[key] = null;
  const r = await fetch(`/api/output?id=${id}`).then((x) => x.json()).catch(() => ({ error: "offline" }));
  // A reply for a state the job has since left is dropped: it must neither replace the current page nor evict it.
  if (pageKey(id) !== key) { delete S.out.pages[key]; return; }
  S.out.words[key] = r.words ?? "";
  S.out.open[key] = !!r.open;
  S.out.pages[key] = r.html ?? { error: r.error };
  // Entries kept under an earlier state or note of the same job are superseded.
  for (const k of Object.keys(S.out.pages)) if (k !== key && k.startsWith(`${id}|`)) { delete S.out.pages[k]; delete S.out.words[k]; }
  for (const k of Object.keys(S.out.open)) if (k.startsWith(`${id}|`) && !k.startsWith(`${key}`)) delete S.out.open[k];
  if (S.ask.watch) renderAsk();
  if (screen() === "outputs") render();
}
// A page that failed to load is tried again when the person asks, selects its row, or Muster is reached again.
const clearPageErrors = () => { for (const [id, p] of Object.entries(S.out.pages)) if (p && typeof p === "object") delete S.out.pages[id]; };

// The Outputs screen keeps one shell and patches its slots, so a page the person is reading does not reload when the team's state refreshes.
function patch(slot, html) {
  const el = $(`#${slot}`);
  if (!el || S.out.last[slot] === html) return false;
  el.innerHTML = html;
  S.out.last[slot] = html;
  return true;
}
function renderOutputs() {
  const list = S.data.outputs;
  const o = S.out;
  if (!list.length) {
    main.innerHTML = `<div class="head"><h1>Outputs</h1></div>${banner()}<div class="empty"><p>No outputs yet. Ask the bar something.</p></div>`;
    return;
  }
  o.sel = list.some((x) => x.id === outId()) ? outId() : list.some((x) => x.id === o.sel) ? o.sel : list[0].id;
  const cur = list.find((x) => x.id === o.sel);
  loadPage(cur.id);
  if (!$("#o-list")) {
    o.last = {};
    main.innerHTML = `<div class="head"><h1>Outputs</h1></div><div id="o-banner"></div>
      <div class="split"><ul class="list panel" role="listbox" aria-label="Outputs" id="o-list"></ul>
      <section class="detail outview panel" aria-label="Output"><div id="o-head"></div><div id="o-frame" class="outslot"></div><div id="o-foot"></div></section></div>`;
  }
  const dis = S.offline ? " disabled" : "";
  const busy = o.sending.has(cur.id) ? " disabled" : "";
  patch("o-banner", banner());
  patch("o-list", list.map((x) => `<li role="option" class="row" data-okey="${x.id}" aria-selected="${x.id === o.sel}" tabindex="${x.id === o.sel ? 0 : -1}">${x.seen ? "" : '<span class="vh">New: </span><span class="dot" aria-hidden="true"></span>'}<span class="ptitle">${esc(x.title)}</span><span class="muted">${KIND[x.kind]}</span></li>`).join(""));
  const meta = [KIND[cur.kind], cur.project, STATE[cur.state] === "Done" ? null : STATE[cur.state], when(cur.at), cur.cost !== null ? money(cur.cost) : null].filter(Boolean).map(esc).join(" · ");
  patch("o-head", `<h2 class="titles">${esc(cur.title)}</h2><p class="muted">${meta}</p>${cur.note ? `<p class="verdict ${cur.state}" role="status">${esc(cur.note)}</p>` : ""}`);
  const page = o.pages[pageKey(cur.id)];
  // Muster's own note is above the frame, so what the agent drew can never read as the verdict.
  // The disclosure's state is applied only to a mounted replacement; one left in place keeps what the reader just did, even before the browser has reported the toggle.
  if (patch("o-frame", typeof page === "string" ? frameFor(cur.id, cur.title, page)
    : page ? `<p class="err" role="alert">The page couldn't be loaded.</p><div class="actions"><button class="glass" data-oact="reload"${dis}>Try again</button></div>`
    : `<div role="status" aria-label="Loading"><div class="skel-row"></div><div class="skel-row"></div></div>`)) syncWords($("#o-frame"));
  const mine = draft(cur.id);
  const asking = mine.asking;
  const follow = asking ? `<div class="note"><label for="ofollow">What do you want to know next?</label><textarea id="ofollow" rows="3">${esc(mine.text)}</textarea></div>` : "";
  const err = o.errors[cur.id] ? `<p class="err" role="alert">${esc(o.errors[cur.id])}</p>` : "";
  const msg = mine.msg ? `<p class="muted" role="status">${esc(mine.msg)}</p>` : "";
  // The foot holds the follow-up box; it is rebuilt only when its words change, never while the person types.
  patch("o-foot", `${follow}${msg}<div class="actions"><button class="glass main" data-oact="seen"${dis}>Got it</button><button class="glass" data-oact="${asking ? "follow-yes" : "follow"}"${dis}${busy}>Ask a follow-up</button>${cur.kind === "answer" && cur.state === "done" ? `<button class="glass" data-oact="doc"${dis}${busy}>Save as a doc</button>` : ""}${cur.proposal ? `<button class="glass" data-oact="options"${dis}>Open the options</button>` : ""}</div>${err}`);
}

// What the person is typing, and the feedback of an action, belong to the output they were made on: another output's draft or message is never touched by it.
const draft = (id) => (S.out.by[id] ??= { asking: false, text: "", msg: null });
function pickOutput(id) {
  const o = S.out;
  o.sel = id;
  if (typeof o.pages[pageKey(id)] === "object" && o.pages[pageKey(id)]) delete o.pages[pageKey(id)];
  if (location.hash.startsWith("#outputs/")) location.hash = "#outputs";
  render();
  $(`[data-okey="${id}"]`)?.focus();
}

async function outputAct(act) {
  const o = S.out;
  const id = o.sel;
  if (o.sending.has(id)) return;
  const mine = draft(id);
  mine.msg = null;
  delete o.errors[id];
  if (act === "options") { const p = S.data.outputs.find((x) => x.id === id)?.proposal; if (p) { S.pp.sel = p; location.hash = "#proposals"; } return; }
  if (act === "reload") { delete o.pages[pageKey(id)]; render(); return; }
  if (act === "follow") { mine.asking = true; mine.text = ""; render(); $("#ofollow")?.focus(); return; }
  if (S.offline) return;
  let r;
  if (act === "seen") {
    const list = S.data.outputs;
    const i = list.findIndex((x) => x.id === id);
    r = await post("/api/outputs/seen", { id });
    const next = list[i + 1] ?? list[i - 1];
    if (next && r?.ok) o.sel = next.id;
    if (location.hash.startsWith("#outputs/")) location.hash = "#outputs";
  } else {
    // One press starts one job: both actions stay disabled, with their feedback beside this output, until the answer comes back.
    o.sending.add(id);
    const sent = act === "doc" ? "" : mine.text;
    mine.msg = "Sending...";
    render();
    try { r = await post("/api/outputs/follow-up", { id, kind: act === "doc" ? "change" : "answer", text: sent }); } finally { o.sending.delete(id); mine.msg = null; }
    // Only the draft that was sent is cleared: text typed since, or a follow-up that was not sent at all (Save as a doc), stays.
    if (r?.ok && act !== "doc" && mine.text === sent) { mine.asking = false; mine.text = ""; }
    if (r?.ok) { mine.msg = act === "doc" ? "Saving it as a doc. The result will reach the Inbox." : "Asked. The answer will appear here."; }
  }
  if (r?.error) o.errors[id] = r.error;
  render();
}
main.addEventListener("click", (e) => {
  const t = e.target.closest("[data-okey],[data-oact]");
  if (!t) return;
  if (t.dataset.okey) pickOutput(Number(t.dataset.okey));
  else outputAct(t.dataset.oact);
});
main.addEventListener("keydown", (e) => {
  const row = e.target.closest?.("[data-okey]");
  if (!row || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
  e.preventDefault();
  const ids = S.data.outputs.map((x) => x.id);
  const next = ids[ids.indexOf(Number(row.dataset.okey)) + (e.key === "ArrowDown" ? 1 : -1)];
  if (next !== undefined) pickOutput(next);
});
main.addEventListener("input", (e) => { if (e.target.id === "ofollow") draft(S.out.sel).text = e.target.value; });

// ---- ask bar ----
const askIn = $("#ask-text");
const askOut = $("#ask-out");
// The bar's panel is rebuilt only when its markup changes, so a state refresh never reloads the answer being read or drops focus from its links.
let askHtml = "";
function setAsk(html) {
  if (askHtml === html) return;
  askHtml = html;
  askOut.innerHTML = html;
}
// The watched answers' shell: set up once, then each slot is patched on its own (see renderAsk).
const askJobs = new Map();
function setAskShell() {
  if ($("#ask-frames")) return;
  askJobs.clear();
  setAsk(`<div class="panel answer" role="status"><div id="ask-frames"></div><ul id="ask-links" class="titles"></ul><div id="ask-pending"></div></div>`);
}
function renderAsk() {
  const a = S.ask;
  if (a.busy) setAsk(`<div class="panel answer" role="status" aria-label="Loading"><div class="skel-row"></div></div>`);
  else if (a.error) setAsk(`<p class="err" role="alert">${esc(a.error)}</p>`);
  else if (a.pick) {
    const chips = a.pick.projects.map((p) => `<button type="button" class="glass chip" data-pick="${esc(p)}" aria-pressed="${a.chosen.has(p)}">${esc(p)}</button>`).join("");
    setAsk(`<div class="panel pick" role="group" aria-label="Pick a project"><p>Which project is this for?</p><p class="why">${esc(a.pick.why.replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, "."))}</p>
      ${chips ? `<div class="actions">${chips}<button type="button" class="glass" data-pick-go${a.chosen.size ? "" : " disabled"}>Start</button></div>` : ""}</div>`);
  } else if (a.watch) {
    // Each Answer of the mission is drawn under the bar as it lands, with a link to every output of the mission on Outputs, whatever the rest of the mission is.
    // Every Answer has its own slot, patched only when its own markup changes, so a sibling landing never reloads one being read.
    const mine = S.data.outputs.filter((x) => x.mission === a.watch.mission);
    const waiting = S.data.missions.find((m) => m.id === a.watch.mission && m.state === "proposed");
    const answers = mine.filter((x) => x.kind === "answer");
    // A dropped mission (here or in another window, before or after this wait began) sends nothing more, so the wait ends. The service keeps that fact; the list does not.
    if (S.data.droppedMissions.includes(a.watch.mission) && answers.length < a.watch.answers) { S.ask = { chosen: new Set() }; return renderAsk(); }
    setAskShell();
    const slots = $("#ask-frames");
    for (const el of [...slots.children]) if (!answers.some((x) => String(x.id) === el.dataset.askJob)) { askJobs.delete(el.dataset.askJob); el.remove(); }
    answers.forEach((x) => {
      loadPage(x.id);
      const page = S.out.pages[pageKey(x.id)];
      const html = typeof page === "string" ? frameFor(x.id, x.title, page, "askframe")
        : page ? `<p class="err" role="alert">The answer couldn't be loaded.</p><div class="actions"><button type="button" class="glass" data-ask-retry="${x.id}">Try again</button></div>`
        : `<div role="status" aria-label="Loading"><div class="skel-row"></div></div>`;
      // A slot is never moved once placed (moving a frame reloads it): a new answer goes after those already there.
      let el = slots.querySelector(`[data-ask-job="${x.id}"]`);
      if (!el) { el = document.createElement("div"); el.dataset.askJob = x.id; slots.appendChild(el); }
      if (askJobs.get(String(x.id)) !== html) { askJobs.set(String(x.id), html); el.innerHTML = html; syncWords(el); }
    });
    // Each link is its own element, added, retitled or removed alone, so the one with keyboard focus keeps it.
    const ul = $("#ask-links");
    for (const el of [...ul.children]) if (!mine.some((x) => String(x.id) === el.dataset.askLink)) el.remove();
    mine.forEach((x) => {
      let li = ul.querySelector(`[data-ask-link="${x.id}"]`);
      if (!li) { li = document.createElement("li"); li.dataset.askLink = x.id; li.innerHTML = `<a class="textlink" href="#outputs/${x.id}"></a>`; ul.appendChild(li); }
      if (li.firstChild.textContent !== x.title) li.firstChild.textContent = x.title;
    });
    const pending = waiting ? `<p class="muted">The split waits for your approval in the Planner.</p>` : answers.length < a.watch.answers ? `<div role="status" aria-label="Working on it"><div class="skel-row"></div></div>` : "";
    if ($("#ask-pending").dataset.html !== pending) { $("#ask-pending").dataset.html = pending; $("#ask-pending").innerHTML = pending; }
  } else setAsk("");
}
// The bar's chip names what the line will start. It is a guess from the words until the person switches it (⌘J); once switched, it is their choice and the service gives every job that kind.
const KINDS = ["Answer", "Change", "Propose"];
// A leading "@project" only names the project, so the words after it decide.
const guessKind = (t) => (t = t.replace(/^@\S+\s+/, ""), /^propose\b/i.test(t) ? "Propose" : /\?$/.test(t) || /^(show|explain|describe|how|what|why|who|where|when|which|is|are|does|do|can)\b/i.test(t) ? "Answer" : "Change");
const kindIn = $("#ask-kind");
function renderKind() {
  const text = askIn.value.trim();
  if (!text) S.kind = null;
  kindIn.hidden = !text;
  if (!text) return;
  const k = S.kind ?? guessKind(text);
  kindIn.textContent = k;
  kindIn.dataset.kind = k;
  kindIn.setAttribute("aria-label", `${k}${S.kind ? "" : ", guessed"}. Press ⌘J to switch.`);
}
function cycleKind() {
  if (!askIn.value.trim()) return;
  S.kind = KINDS[(KINDS.indexOf(S.kind ?? guessKind(askIn.value.trim())) + 1) % KINDS.length];
  renderKind();
}
async function ask(projects) {
  const text = askIn.value.trim();
  if (!text || S.offline) return;
  const kind = (S.kind ?? guessKind(text)).toLowerCase();
  S.ask = { busy: true, chosen: new Set() };
  renderAsk();
  const r = await post("/api/ask", { text, projects, kind });
  S.ask = { chosen: new Set(projects ?? []) };
  if (!r) S.ask.error = "Couldn't reach Muster. Try again?";
  else if (r.error) S.ask.error = `${r.error} Try again?`;
  else if (r.kind === "pick") S.ask.pick = r;
  else if (r.kind === "proposal") {
    askIn.value = "";
    renderKind();
    S.ask = { chosen: new Set() };
    S.pp.sel = r.proposal;
    location.hash = "#proposals";
  }
  else {
    askIn.value = "";
    renderKind();
    // A mission with an Answer keeps it under the bar; one with anything else opens the Planner as well.
    S.ask = { chosen: new Set(), ...(r.answers > 0 && { watch: { mission: r.mission, answers: r.answers } }) };
    if (r.kind !== "started" || r.answers < r.jobs) location.hash = "#planner";
  }
  renderAsk();
}
$("#ask").addEventListener("submit", (e) => { e.preventDefault(); ask(); });
kindIn.addEventListener("click", () => { cycleKind(); askIn.focus(); });
askIn.addEventListener("input", () => { renderKind(); if (S.ask.watch || S.ask.pick || S.ask.error) { S.ask = { chosen: new Set() }; renderAsk(); } });
askIn.addEventListener("keydown", (e) => { if (e.key === "Escape") { S.ask = { chosen: new Set() }; renderAsk(); askIn.blur(); } });
askOut.addEventListener("click", (e) => {
  const retry = e.target.closest("[data-ask-retry]");
  if (retry) { delete S.out.pages[pageKey(Number(retry.dataset.askRetry))]; renderAsk(); return; }
  const t = e.target.closest("[data-pick],[data-pick-go]");
  if (!t) return;
  if (t.dataset.pickGo !== undefined) return ask([...S.ask.chosen]);
  const c = S.ask.chosen;
  c.has(t.dataset.pick) ? c.delete(t.dataset.pick) : c.add(t.dataset.pick);
  renderAsk();
  askOut.querySelector(`[data-pick="${CSS.escape(t.dataset.pick)}"]`)?.focus();
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "j" && document.activeElement === askIn) { e.preventDefault(); cycleKind(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); askIn.focus(); askIn.select(); }
});

// ---- settings ----
async function save(patch) {
  const r = await post("/api/settings", patch);
  if (r && !r.error) {
    S.data.settings = r;
    applyTheme();
    render();
  }
}
const CAPS = [["jobUsd", "Most one job may cost, in dollars"], ["dayUsd", "Most a day may cost, in dollars"], ["jobTokens", "Most one job may use, in tokens"], ["dayTokens", "Most a day may use, in tokens"]];
const radio = (name, v, label, cur) => `<label><input type="radio" name="${name}" value="${v}"${cur === v ? " checked" : ""}> ${label}</label>`;

// The licence text (A28) is one page of Settings: #settings/licence shows it in place of the sections, with a Back control.
let licence = null; // the LICENSE text, fetched once; { error } when it cannot be read
async function loadLicence() {
  try {
    const r = await fetch("/api/licence");
    const j = await r.json();
    licence = r.ok ? j.text : { error: j.error };
  } catch {
    licence = { error: "The licence could not be read." };
  }
  if (screen() === "settings") render();
}
function renderLicence() {
  if (licence === null) loadLicence();
  const text = licence === null ? `<p class="muted">Loading the licence</p>` : licence.error ? `<p class="err" role="alert">${esc(licence.error)}</p>` : `<pre class="licence" tabindex="0" aria-label="Licence text">${esc(licence)}</pre>`;
  main.innerHTML = `<div class="head"><h1>Licence</h1></div>${banner()}
  <div class="settings">
    <div class="actions" style="margin-top:0"><button class="glass" data-licence-back>Back</button></div>
    <section class="panel" aria-labelledby="h-licence"><h2 id="h-licence">Full text</h2>${text}</section>
  </div>`;
}
main.addEventListener("click", (e) => { if (e.target.closest("[data-licence-back]")) location.hash = "#settings"; });

function renderSettings() {
  if (location.hash.split("/")[1] === "licence") { renderLicence(); return; }
  const st = S.data.settings;
  const subs = st.subscriptions.map((s) => `<li class="row" style="cursor:default">${s}<button class="glass" style="margin-left:auto" data-remove="${s}" aria-label="Remove ${s}">Remove</button></li>`).join("");
  const free = SUBS.filter((s) => !st.subscriptions.includes(s));
  const events = [["question", "An agent asks something"], ["proposal", "A proposal is ready"], ["flag", "A flagged result arrives"], ["stuck", "An agent is stuck or over its cost cap"]];
  main.innerHTML = `<div class="head"><h1>Settings</h1></div>${banner()}
  <div class="settings">
    <section class="panel" aria-labelledby="h-subs"><h2 id="h-subs">Subscriptions</h2>
      ${subs ? `<ul style="list-style:none;margin:0 0 var(--sm);padding:0">${subs}</ul>` : ""}
      ${free.length ? `<div class="actions" style="margin-top:0"><label class="vh" for="add-sub">Subscription</label><select id="add-sub">${free.map((s) => `<option>${s}</option>`).join("")}</select><button class="glass" data-add-sub>Add subscription</button></div>` : ""}
    </section>
    <section class="panel" aria-labelledby="h-spaces"><h2 id="h-spaces">Spaces</h2>
      ${S.data.projects.length ? `<ul style="list-style:none;margin:0;padding:0">${S.data.projects.map((p) => `<li class="titles">${esc(p.name)} · ${p.spaces} space${p.spaces === 1 ? "" : "s"}</li>`).join("")}</ul>` : `<p class="muted">No projects yet.</p>`}
    </section>
    <section class="panel" aria-labelledby="h-cost"><h2 id="h-cost">Cost</h2>
      <fieldset><legend class="vh">Show cost as</legend>${radio("currency", "usd", "Dollars", st.currency)}${radio("currency", "gbp", "Pounds", st.currency)}${radio("currency", "share", "Share of the subscription", st.currency)}</fieldset>
      ${st.currency === "gbp" ? `<label>Pounds per dollar <input type="number" step="0.01" min="0.01" id="rate" value="${st.gbpPerUsd}"></label>` : ""}
      ${st.currency === "share" ? `<label>Monthly allowance in dollars <input type="number" step="1" min="1" id="allow" value="${st.allowanceUsd}"></label>` : ""}
      <fieldset class="caps"><legend>Spending caps</legend>
        ${CAPS.map(([k, l]) => `<label>${l} <input type="number" step="any" min="0.01" data-cap="${k}" value="${st.caps[k] ?? ""}" placeholder="No cap"></label>`).join("")}
        <p class="muted">An agent over a cap is stopped and its result is flagged. Tokens count only for agents that report no price. Leave a box empty for no cap.</p>
      </fieldset>
    </section>
    <section class="panel" aria-labelledby="h-notif"><h2 id="h-notif">Notifications and sound</h2>
      ${events.map(([k, l]) => `<label><input type="checkbox" data-notify="${k}"${st.notify[k] ? " checked" : ""}> ${l}</label>`).join("")}
      <p class="muted" style="margin-top:var(--sm)">A short low tick plays with each notification.</p>
    </section>
    <section class="panel" aria-labelledby="h-look"><h2 id="h-look">Appearance</h2>
      <fieldset><legend class="vh">Theme</legend>${radio("theme", "system", "Follow the computer", st.theme)}${radio("theme", "dark", "Dark", st.theme)}${radio("theme", "light", "Light", st.theme)}</fieldset>
    </section>
    <a class="licence-link" href="#settings/licence">Licence</a>
  </div>`;
}

// ---- spaces, add project, first run, sign in ----
const ready = (p) => p.slots.filter((x) => x.state !== "missing" && x.state !== "starting").length;
const setupDone = (st) => st && st.steps.every((x) => x.state === "done");
const setupBusy = (st) => st && !setupDone(st);
const firstRun = () => S.data.team.length === 0 && (!S.data.projects.length || S.data.projects.some((p) => setupBusy(p.setup)));

async function signIn() {
  const r = await post("/api/github/sign-in");
  if (r?.error) S.errors.signin = r.error;
  else delete S.errors.signin;
  render();
}

function signInBlock() {
  const g = S.data.github;
  const err = S.errors.signin ? `<p class="err" role="alert">${esc(S.errors.signin)}</p>` : "";
  if (g.signIn) return `<p>Enter this code at ${esc(g.signIn.url.replace("https://", ""))}:</p><p class="code">${esc(g.signIn.code)}</p><p class="muted">Waiting for you to finish in the browser.</p>${err}`;
  return `<div class="actions" style="margin-top:var(--md)"><button class="glass main" data-act="signin"${S.offline ? " disabled" : ""}>Sign in to GitHub</button></div>${err}`;
}

function renderSignIn() {
  main.innerHTML = `<div class="empty"><div class="signin"><h1>Sign in to GitHub</h1><p>${S.data.github.signIn ? "" : "Your GitHub sign-in ended. Sign in again to carry on."}</p>${signInBlock()}</div></div>`;
}

async function loadRepos() {
  if (S.repos !== null || S.data.github.state !== "in") return;
  S.repos = "loading";
  S.repoErr = null;
  try {
    const r = await fetch("/api/repos");
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    S.repos = j;
  } catch (e) {
    S.repos = null;
    S.repoErr = e.message || "Couldn't reach GitHub.";
  }
  render();
}

function repoList() {
  if (S.repoErr) return `<p class="err" role="alert">Couldn't load your repos: ${esc(S.repoErr)} <button class="glass" data-act="reload-repos">Retry</button></p>`;
  if (!Array.isArray(S.repos)) return `<div role="status" aria-label="Loading repos"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;
  const taken = new Set(S.data.projects.map((p) => p.name));
  const q = S.q.trim().toLowerCase();
  const shown = S.repos.filter((r) => !q || r.fullName.toLowerCase().includes(q));
  if (!shown.length && q) return `<p class="muted">No repos match “${esc(S.q.trim())}”.</p>`;
  return `<ul class="repos">${shown.map((r) => `<li><label><input type="checkbox" data-repo="${esc(r.fullName)}"${S.pick.has(r.fullName) ? " checked" : ""}${taken.has(r.name) ? " disabled" : ""}> <span class="titles">${esc(r.fullName)}</span> <span class="muted">${taken.has(r.name) ? "Already a project" : r.private ? "Private" : ""}</span></label></li>`).join("")}</ul>`;
}

function picker(cancel) {
  const n = S.pick.size;
  const err = S.errors.add ? `<p class="err" role="alert">${esc(S.errors.add)}</p>` : "";
  return `<label class="vh" for="repo-q">Search your repos</label><input id="repo-q" type="search" placeholder="Search your repos" value="${esc(S.q)}">
    <div id="repo-list" class="repo-box">${repoList()}</div>
    <label class="spaces-n">Spaces for each project <input type="number" id="spaces-n" min="1" max="20" step="1" value="${S.spacesN}"></label>${err}
    <div class="actions"><button class="glass main" data-act="add-repos"${n && !S.offline ? "" : " disabled"}>${n > 1 ? `Add ${n} projects` : "Add project"}</button>${cancel ? `<button class="glass" data-act="close-sheet">Cancel</button>` : ""}</div>`;
}

async function addRepos() {
  const r = await post("/api/projects", { repos: [...S.pick], spaces: S.spacesN });
  if (!r) return;
  if (r.error) { S.errors.add = r.error; return render(); }
  const bad = r.filter((x) => !x.ok);
  S.errors.add = bad.map((x) => `${x.name}: ${x.error}`).join(" ") || null;
  if (!S.errors.add) delete S.errors.add;
  for (const x of r) if (x.ok) S.proj ??= x.name;
  S.pick = new Set();
  if (!bad.length) { S.sheet = false; S.q = ""; }
  const st = await fetch("/api/state").then((x) => x.json()).catch(() => null);
  if (st) S.data = st;
  render();
}

const left = (eta) => (eta ? `About ${dur(Math.max(0, eta - Date.now()))} left` : "");

function stepsPanel(sets, name) {
  const steps = sets.flatMap((s) => s.steps);
  const doneN = steps.filter((x) => x.state === "done").length;
  const eta = Math.max(0, ...sets.map((s) => s.eta ?? 0));
  const failed = steps.find((x) => x.state === "failed");
  const mark = { done: "Done", running: "Starting", waiting: "Waiting", failed: "Failed" };
  const retry = failed ? `<div class="actions"><button class="glass" data-act="retry"${S.offline ? " disabled" : ""}>Retry</button><button class="glass" data-act="remove-project">Remove project</button></div>` : "";
  return `<div class="setup" aria-label="Starting spaces">
    <div class="bar" role="progressbar" aria-label="Starting spaces" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round((doneN / steps.length) * 100)}"><span style="width:${(doneN / steps.length) * 100}%"></span></div>
    <p class="muted" data-eta="${eta || ""}">${failed ? "" : left(eta)}</p>
    <ol class="steps">${steps.map((x) => `<li class="st-${x.state}"><span>${esc(x.label)}</span><span class="muted">${mark[x.state]}</span>${x.error ? `<p class="err" role="alert">${esc(x.label)} didn't finish: ${esc(x.error.replace(/\.?$/, "."))} Retry?</p>` : ""}</li>`).join("")}</ol>${retry}</div>`;
}
setInterval(() => document.querySelectorAll("[data-eta]").forEach((e) => e.dataset.eta && (e.textContent = left(Number(e.dataset.eta)))), 1000);

function renderFirstRun() {
  const g = S.data.github;
  const sets = S.data.projects.map((p) => p.setup).filter(Boolean);
  const mark = (n, label, state) => `<span class="n" aria-hidden="true">${state === "done" ? "✓" : n}</span><h2>${label}</h2>`;
  const signed = g.state === "in";
  if (signed && !S.data.projects.length) loadRepos();
  main.innerHTML = `<div class="head"><h1>Inbox</h1></div>${banner()}
    <div class="empty first"><div class="panel firstrun"><ol>
      <li class="${signed ? "done" : "now"}">${mark(1, "Sign in to GitHub", signed ? "done" : "now")}${signed ? `<p class="muted">Signed in as ${esc(g.user)}.</p>` : signInBlock()}</li>
      <li class="${signed && !S.data.projects.length ? "now" : S.data.projects.length ? "done" : ""}">${mark(2, "Pick repos", S.data.projects.length ? "done" : "now")}${signed && !S.data.projects.length ? picker(false) : ""}</li>
      <li class="${sets.length ? "now" : ""}">${mark(3, "Spaces created", "next")}${sets.length ? stepsPanel(sets) : ""}</li>
    </ol></div></div>`;
}

function renderSpaces() {
  const ps = S.data.projects;
  const add = `<button class="glass main" data-act="open-sheet"${S.offline ? " disabled" : ""}>Add project</button>`;
  if (S.sheet) loadRepos();
  const sheet = S.sheet ? `<div class="scrim"><section class="sheet panel" role="dialog" aria-modal="true" aria-labelledby="sheet-h"><h2 id="sheet-h">Add project</h2>${picker(true)}</section></div>` : "";
  let body;
  if (!ps.length) body = `<div class="empty"><p>No projects yet. Add one to give your team spaces.</p></div>`;
  else {
    if (!ps.some((p) => p.name === S.proj)) S.proj = ps[0].name;
    const cur = ps.find((p) => p.name === S.proj);
    const status = (p) => (p.setup?.steps.some((x) => x.state === "failed") ? "Didn't start" : setupBusy(p.setup) ? `${ready(p)} of ${p.spaces} spaces ready` : p.slots.some((x) => x.state === "missing") ? "Not ready" : `${p.spaces} space${p.spaces === 1 ? "" : "s"}`);
    const list = ps.map((p) => `<li role="option" class="row" data-proj="${esc(p.name)}" aria-selected="${p.name === S.proj}" tabindex="${p.name === S.proj ? 0 : -1}"><span class="titles">${esc(p.name)}</span><span class="muted" style="margin-left:auto">${status(p)}</span></li>`).join("");
    const err = S.errors[`p:${cur.name}`] ? `<p class="err" role="alert">${esc(S.errors[`p:${cur.name}`])}</p>` : "";
    const missing = !cur.setup && cur.slots.some((x) => x.state === "missing");
    const conf = S.closing === cur.name
      ? `<div class="confirm text-first" role="group" aria-label="Confirm close"><span>Close space ${esc(cur.name)}/${cur.spaces}? Its copy of the project is deleted. Merged work is not touched.</span><button class="glass" data-act="close-yes">Close space</button><button class="glass" data-act="close-no">Keep</button></div>`
      : `<button class="glass" data-act="close-space"${S.offline || cur.spaces < 2 ? " disabled" : ""}>Close space</button>`;
    body = `<div class="split"><ul class="list panel" role="listbox" aria-label="Projects">${list}</ul>
      <section class="detail panel" aria-label="Project">${cur.setup && !setupDone(cur.setup) ? stepsPanel([cur.setup]) : ""}
        <h2 class="titles">${esc(cur.name)}</h2><p class="muted titles">${esc(cur.repo)}</p>
        ${missing ? `<p class="flag-line">Some spaces are not ready. <button class="glass" data-act="retry">Retry</button></p>` : ""}
        <ul class="slots">${cur.slots.map((x) => `<li><span>${esc(cur.name)}/${x.n}</span><span class="muted">${x.state === "in use" ? `In use: ${esc(x.job)}` : { ready: "Ready", starting: "Starting", missing: "Not ready" }[x.state]}</span></li>`).join("")}</ul>
        <div class="actions">${conf}</div>${cur.spaces < 2 ? `<p class="muted">A project keeps at least one space.</p>` : ""}${err}</section></div>`;
  }
  main.innerHTML = `<div class="screen"${S.sheet ? " inert" : ""}><div class="head"><h1>Spaces</h1><span style="margin-left:auto">${add}</span></div>${banner()}${body}</div>${sheet}`;
  if (S.sheet && !document.activeElement?.closest?.(".sheet")) $("#repo-q")?.focus();
}

async function spaceAct(act) {
  const name = S.proj;
  if (act === "close-space") { S.closing = name; return render(); }
  if (act === "close-no") { S.closing = null; return render(); }
  const path = act === "close-yes" ? "/api/spaces/close" : act === "retry" ? "/api/projects/retry" : "/api/projects/remove";
  S.closing = null;
  const r = await post(path, { name });
  if (r?.error) S.errors[`p:${name}`] = r.error; else delete S.errors[`p:${name}`];
  const st = await fetch("/api/state").then((x) => x.json()).catch(() => null);
  if (st) S.data = st;
  render();
}

// ---- code ----
// Read only: the diff and the changed files of a result in the Inbox, with notes on lines. Notes go back through Send back; agents make every change.
const noteKey = (f, l) => `${f}:${l.t}${l.n}`;
async function loadCode(id) {
  S.code = { id, state: "loading", notes: S.notes[id] ?? (S.notes[id] = {}), file: 0, open: null, draft: "" };
  render();
  try {
    const r = await fetch(`/api/diff?id=${id}`);
    const d = await r.json();
    S.offline = false;
    Object.assign(S.code, r.ok ? { state: "ok", ...d } : { state: "error", error: d.error });
  } catch {
    S.offline = true;
    S.code.state = "offline";
  }
  render();
}
S.notes = {};

function renderCode() {
  const id = codeId();
  const head = `<div class="head"><h1>Code</h1></div>${banner()}`;
  if (!id) {
    main.innerHTML = `${head}<div class="empty"><p>Open a result in Code from the Inbox.</p></div>`;
    return;
  }
  if (S.code?.id !== id) { S.lastCode = id; loadCode(id); return; }
  const c = S.code;
  if (c.state === "loading") { main.innerHTML = `${head}<div role="status" aria-label="Loading"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`; return; }
  if (c.state === "error" || c.state === "offline") {
    const msg = c.state === "offline" ? "You're offline. The code shows once you're back." : c.error;
    main.innerHTML = `${head}<p class="err" role="alert">${esc(msg)} <a class="textlink" href="#inbox">Back to the Inbox</a></p>`;
    return;
  }
  const keepScroll = $(".diff")?.scrollTop ?? 0;
  const f = c.files[c.file] ?? c.files[0];
  const total = Object.keys(c.notes).length;
  const files = c.files.map((x, i) => `<li role="option" class="row" data-file="${i}" aria-selected="${i === c.file}" tabindex="${i === c.file ? 0 : -1}"><span class="titles grow">${esc(x.path)}</span>${x.add ? `<span class="add">+${x.add}</span>` : ""}${x.del ? `<span class="del"><span aria-hidden="true">−</span><span class="vh">minus </span>${x.del}</span>` : ""}</li>`).join("");
  const lineHtml = (l) => {
    const k = noteKey(f.path, l), saved = c.notes[k], open = c.open === k;
    const sign = l.t === "+" ? "+" : l.t === "-" ? "−" : "";
    const what = l.t === "+" ? "Added line" : l.t === "-" ? "Removed line" : "Line";
    const row = `<div class="dl ${l.t === "+" ? "p" : l.t === "-" ? "m" : ""}${saved !== undefined ? " has" : ""}" role="button" tabindex="0" data-line="${esc(k)}" aria-label="${what} ${l.n}: ${esc(l.s)}. Add a note"><span class="sg" aria-hidden="true">${sign}</span><span class="tx">${esc(l.s) || "&nbsp;"}</span></div>`;
    const form = open ? `<div class="cnote"><label for="cnote">What should change?</label><textarea id="cnote" rows="2" data-note="${esc(k)}">${esc(c.draft)}</textarea><div class="row-btns"><button class="glass" data-add="${esc(k)}">Add note</button><button class="glass" data-cancel>Cancel</button></div></div>`
      : saved !== undefined ? `<div class="cnote saved"><span class="grow">${esc(saved)}</span><button class="glass" data-del="${esc(k)}" aria-label="Remove note on line ${l.n}">Remove</button></div>` : "";
    return row + form;
  };
  const body = f
    ? f.binary ? `<p class="muted">A binary file; nothing to read here.</p>`
    : f.hunks.map((h) => `<div class="hunk">${h.map(lineHtml).join("")}</div>`).join("")
    : `<p class="muted">No changes.</p>`;
  const err = c.sendError ? `<p class="err" role="alert">${esc(c.sendError)}</p>` : "";
  const dis = S.offline ? " disabled" : "";
  main.innerHTML = `<div class="head"><h1>Code</h1><span class="muted titles">${esc(c.title)}</span><a class="textlink back" href="#inbox">Back to the Inbox</a></div>${banner()}
    <div class="split"><ul class="list panel" role="listbox" aria-label="Changed files">${files}</ul>
    <section class="detail panel codeview" aria-label="${f ? esc(f.path) : "Changes"}"><h2 class="titles">${f ? esc(f.path) : "No changes"}</h2>
      <div class="diff">${body}${c.truncated && c.file === c.files.length - 1 ? `<p class="muted">The diff is long, so the end is cut.</p>` : ""}</div>
      <div class="actions"><button class="glass main" data-send-notes${total && !dis ? "" : " disabled"}>Send notes back</button><span class="muted">${total ? `${total} note${total === 1 ? "" : "s"}` : "Click a line to add a note."}</span></div>${err}
    </section></div>`;
  const d = $(".diff");
  if (d) d.scrollTop = keepScroll;
}

async function sendNotes() {
  const c = S.code;
  const lines = Object.entries(c.notes).map(([k, text]) => {
    const [path, at] = [k.slice(0, k.lastIndexOf(":")), k.slice(k.lastIndexOf(":") + 1)];
    const l = c.files.find((x) => x.path === path)?.hunks.flat().find((x) => `${x.t}${x.n}` === at);
    return `- ${path}, ${l.t === "-" ? "removed line" : "line"} ${l.n} (${l.s.trim()}): ${text}`;
  });
  const r = await post("/api/send-back", { id: c.id, note: `Notes from reading your change:\n${lines.join("\n")}` });
  if (!r) return;
  if (!r.ok) { c.sendError = r.error; render(); return; }
  delete S.notes[c.id];
  S.code = null;
  S.lastCode = null;
  location.hash = "#inbox";
}

// ---- shell ----
function render() {
  if (!S.data) {
    main.innerHTML = `<div class="head"><h1>${esc(screen()[0].toUpperCase() + screen().slice(1))}</h1></div><div role="status" aria-label="Loading"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;
    return;
  }
  const keep = document.activeElement?.dataset?.key ?? document.activeElement?.dataset?.filter ?? document.activeElement?.dataset?.proj ?? document.activeElement?.id ?? null;
  const keepOut = document.activeElement?.dataset?.okey ?? null;
  const sc = screen();
  const out = S.data.github.state === "expired";
  $(".side").hidden = out;
  if (out) return renderSignIn();
  document.querySelectorAll(".side a").forEach((a) => (a.dataset.screen === sc ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  const n = S.data.inbox.flagged.length;
  $("#n-inbox").textContent = n ? String(n) : "";
  const np = S.data.proposals.filter((x) => x.state === "ready").length;
  $("#n-proposals").textContent = np ? String(np) : "";
  const nu = S.data.outputs.filter((x) => !x.seen).length;
  $("#n-outputs").textContent = nu ? String(nu) : "";
  if (S.ask.watch) renderAsk();
  $("#merged").textContent = String(S.data.inbox.mergedToday);
  ({ inbox: renderInbox, team: renderTeam, proposals: renderProposals, outputs: renderOutputs, planner: renderPlanner, spaces: renderSpaces, code: renderCode, settings: renderSettings }[sc] ?? renderInbox)();
  if (keep) {
    const el = document.getElementById(keep) ?? $(`[data-key="${keep}"]`) ?? $(`[data-filter="${keep}"]`) ?? $(`[data-proj="${keep}"]`);
    el?.focus();
    if (el?.type === "search") el.setSelectionRange(el.value.length, el.value.length);
  }
  if (keepOut) $(`[data-okey="${keepOut}"]`)?.focus();
}

main.addEventListener("click", (e) => {
  const t = e.target.closest("[data-key],[data-act],[data-filter],[data-add-sub],[data-remove],[data-proj],[data-stop],[data-approve-m],[data-drop-m],[data-file],[data-line],[data-add],[data-cancel],[data-del],[data-send-notes],[data-tab],[data-chg-file]");
  if (!t) return;
  const c = S.code;
  if (t.dataset.tab) { S.tab[selId()] = t.dataset.tab; render(); $(`[data-tab="${t.dataset.tab}"]`)?.focus(); }
  else if (t.dataset.chgFile !== undefined) { const x = S.chg[selId()]; const i = Number(t.dataset.chgFile); x.file = x.file === i ? -1 : i; render(); $(`[data-chg-file="${i}"]`)?.focus(); }
  else if (t.dataset.file) { c.file = Number(t.dataset.file); c.open = null; render(); $(`[data-file="${c.file}"]`)?.focus(); }
  else if (t.dataset.line) { c.open = t.dataset.line; c.draft = c.notes[c.open] ?? ""; render(); $("#cnote")?.focus(); }
  else if (t.dataset.add !== undefined) { const v = c.draft.trim(); if (v) c.notes[t.dataset.add] = v; else delete c.notes[t.dataset.add]; c.open = null; render(); }
  else if (t.dataset.cancel !== undefined) { const k = c.open; c.open = null; render(); $(`[data-line="${CSS.escape(k)}"]`)?.focus(); }
  else if (t.dataset.del) { delete c.notes[t.dataset.del]; render(); }
  else if (t.dataset.sendNotes !== undefined) sendNotes();
  else if (t.dataset.proj) { S.proj = t.dataset.proj; S.closing = null; render(); $(`[data-proj="${S.proj}"]`)?.focus(); }
  else if (t.dataset.act === "signin") signIn();
  else if (t.dataset.act === "open-sheet") { S.sheet = true; render(); }
  else if (t.dataset.act === "close-sheet") { S.sheet = false; S.q = ""; render(); $('[data-act="open-sheet"]')?.focus(); }
  else if (t.dataset.act === "reload-repos") { S.repoErr = null; S.repos = null; render(); }
  else if (t.dataset.act === "add-repos") addRepos();
  else if (["close-space", "close-yes", "close-no", "retry", "remove-project"].includes(t.dataset.act)) spaceAct(t.dataset.act);
  else if (t.dataset.key) { S.sel = t.dataset.key; S.confirm = null; S.noting = null; render(); $(`[data-key="${S.sel}"]`)?.focus(); }
  else if (t.dataset.act === "drop") { S.confirm = S.sel; render(); $('[data-act="drop-yes"]')?.focus(); }
  else if (t.dataset.act === "send") { S.noting = S.sel; render(); $("#note")?.focus(); }
  else if (t.dataset.act === "drop-no") { S.confirm = null; render(); $('[data-act="drop"]')?.focus(); }
  else if (t.dataset.act) decide(t.dataset.act === "drop-yes" ? "drop" : t.dataset.act === "send-yes" ? "send" : t.dataset.act);
  else if (t.dataset.filter) { S.filter = S.filter === t.dataset.filter ? null : t.dataset.filter; render(); }
  else if (t.dataset.addSub !== undefined) save({ subscriptions: [...S.data.settings.subscriptions, $("#add-sub").value] });
  else if (t.dataset.stop) post("/api/stop", { id: Number(t.dataset.stop) });
  else if (t.dataset.approveM) post("/api/mission/approve", { id: Number(t.dataset.approveM) });
  else if (t.dataset.dropM) {
    // The bar's wait ends when the service no longer lists the mission (see renderAsk), not on the click: a refused or lost request leaves the split waiting.
    post("/api/mission/drop", { id: Number(t.dataset.dropM) });
  }
  else if (t.dataset.remove) save({ subscriptions: S.data.settings.subscriptions.filter((s) => s !== t.dataset.remove) });
});
main.addEventListener("input", (e) => {
  if (e.target.id === "note") S.note = e.target.value;
  if (e.target.id === "cnote") S.code.draft = e.target.value;
  if (e.target.id === "spaces-n") S.spacesN = Number(e.target.value);
  if (e.target.id !== "repo-q") return;
  S.q = e.target.value;
  $("#repo-list").innerHTML = repoList();
});
main.addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.repo) { t.checked ? S.pick.add(t.dataset.repo) : S.pick.delete(t.dataset.repo); const b = $('[data-act="add-repos"]'); b.disabled = !S.pick.size; b.textContent = S.pick.size > 1 ? `Add ${S.pick.size} projects` : "Add project"; return; }
  if (t.id === "spaces-n") { S.spacesN = Number(t.value); return; }
  if (t.name === "theme" || t.name === "currency") save({ [t.name]: t.value });
  else if (t.dataset.notify) save({ notify: { [t.dataset.notify]: t.checked } });
  else if (t.id === "rate") save({ gbpPerUsd: Number(t.value) });
  else if (t.dataset.cap) save({ caps: { [t.dataset.cap]: t.value === "" ? null : Number(t.value) } });
  else if (t.id === "allow") save({ allowanceUsd: Number(t.value) });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && S.sheet) { S.sheet = false; S.q = ""; render(); $('[data-act="open-sheet"]')?.focus(); return; }
  if (screen() === "code" && S.code) {
    if (e.key === "Escape" && S.code.open) { const k = S.code.open; S.code.open = null; render(); $(`[data-line="${CSS.escape(k)}"]`)?.focus(); }
    else if ((e.key === "Enter" || e.key === " ") && (e.target.dataset?.line || e.target.dataset?.file)) { e.preventDefault(); e.target.click(); }
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.target.dataset?.file) {
      e.preventDefault();
      const n = Math.min(S.code.files.length - 1, Math.max(0, S.code.file + (e.key === "ArrowDown" ? 1 : -1)));
      $(`[data-file="${n}"]`)?.click();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || !S.data || screen() !== "inbox") return;
  if (e.key === "Escape" && S.noting) { S.noting = null; render(); $('[data-act="send"]')?.focus(); return; }
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (S.noting) return;
  if (e.key === "Escape" && S.confirm) { S.confirm = null; render(); $('[data-act="drop"]')?.focus(); return; }
  if (S.confirm) return;
  const cur = S.sel;
  if (e.key === "j" || e.key === "ArrowDown" && e.target.getAttribute("role") === "option") { e.preventDefault(); move(1); }
  else if (e.key === "k" || e.key === "ArrowUp" && e.target.getAttribute("role") === "option") { e.preventDefault(); move(-1); }
  else if (e.key === "A") decide("approve-ready");
  else if (e.key === "a") decide(cur === "pile" ? "approve-ready" : "approve");
  else if (e.key === "s" && cur && cur !== "pile") { e.preventDefault(); S.noting = cur; render(); $("#note")?.focus(); }
  else if (e.key === "d" && cur && cur !== "pile") { S.confirm = cur; render(); $('[data-act="drop-yes"]')?.focus(); }
});

$("#collapse").addEventListener("click", () => {
  const c = $(".side").classList.toggle("collapsed");
  $("#collapse").setAttribute("aria-pressed", String(c));
});
addEventListener("hashchange", () => { S.confirm = S.noting = null; if (S.code && S.code.id !== codeId()) S.code = null; render(); });
addEventListener("online", () => { S.offline = false; clearPageErrors(); render(); });
addEventListener("offline", () => { S.offline = true; render(); });
render();
connect();
