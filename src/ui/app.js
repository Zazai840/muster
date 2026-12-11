// The window: four screens and the ask bar over the muster serve API. State arrives by server-sent events.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const main = $("#main");

const S = { open: new Set(), ask: {}, data: null, offline: false, sel: null, confirm: null, noting: null, note: "", errors: {}, filter: null, leaving: new Set(),
  sheet: false, repos: null, repoErr: null, q: "", pick: new Set(), spacesN: 3, proj: null, closing: null };
const SUBS = ["Claude", "Codex", "Gemini"];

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
  document.documentElement.dataset.theme = light ? "light" : "dark";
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

const screen = () => (location.hash.slice(1) || "inbox");

// ---- inbox ----
const rows = () => {
  const { flagged, ready } = S.data.inbox;
  return [...flagged.map((i) => ({ key: `r${i.id}`, item: i })), ...(ready.length ? [{ key: "pile" }, ...ready.map((i) => ({ key: `r${i.id}`, item: i }))] : [])];
};
const optionRows = () => rows();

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
    detail = `<h2 class="titles">${esc(cur.item.title)}</h2>${bodyHtml(cur.item)}${note}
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
    main.innerHTML = `<div class="head"><h1>Team</h1></div>${banner()}<div class="empty"><p>Nothing needs you. Start a mission?</p></div>`;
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
  const jobs = (m) => `<ul class="jobs">${m.jobs.map((j) => `<li><span class="j-title">${esc(j.title)}</span><span class="j-state">${esc(j.project)} · ${esc(j.state)}</span>${j.state === "Queued" || j.state === "Running" ? `<button class="glass" data-stop="${j.id}" aria-label="Stop ${esc(j.title)}"${dis}>Stop</button>` : ""}</li>`).join("")}</ul>`;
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

// ---- ask bar ----
const askIn = $("#ask-text");
const askOut = $("#ask-out");
function renderAsk() {
  const a = S.ask;
  if (a.busy) askOut.innerHTML = `<div class="panel answer" role="status" aria-label="Loading"><div class="skel-row"></div></div>`;
  else if (a.error) askOut.innerHTML = `<p class="err" role="alert">${esc(a.error)}</p>`;
  else if (a.pick) {
    const chips = a.pick.projects.map((p) => `<button type="button" class="glass chip" data-pick="${esc(p)}" aria-pressed="${a.chosen.has(p)}">${esc(p)}</button>`).join("");
    askOut.innerHTML = `<div class="panel pick" role="group" aria-label="Pick a project"><p>Which project is this for?</p><p class="why">${esc(a.pick.why.replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, "."))}</p>
      ${chips ? `<div class="actions">${chips}<button type="button" class="glass" data-pick-go${a.chosen.size ? "" : " disabled"}>Start</button></div>` : ""}</div>`;
  } else if (a.answer) askOut.innerHTML = `<div class="panel answer" role="status">${esc(a.answer)}</div>`;
  else askOut.innerHTML = "";
}
async function ask(projects) {
  const text = askIn.value.trim();
  if (!text || S.offline) return;
  S.ask = { busy: true, chosen: new Set() };
  renderAsk();
  const r = await post("/api/ask", { text, projects });
  S.ask = { chosen: new Set(projects ?? []) };
  if (!r) S.ask.error = "Couldn't reach Muster. Try again?";
  else if (r.error) S.ask.error = `${r.error} Try again?`;
  else if (r.kind === "answer") S.ask.answer = r.text;
  else if (r.kind === "pick") S.ask.pick = r;
  else {
    askIn.value = "";
    S.ask = { chosen: new Set() };
    location.hash = "#planner";
  }
  renderAsk();
}
$("#ask").addEventListener("submit", (e) => { e.preventDefault(); ask(); });
askIn.addEventListener("input", () => { if (S.ask.answer || S.ask.pick || S.ask.error) { S.ask = { chosen: new Set() }; renderAsk(); } });
askIn.addEventListener("keydown", (e) => { if (e.key === "Escape") { S.ask = { chosen: new Set() }; renderAsk(); askIn.blur(); } });
askOut.addEventListener("click", (e) => {
  const t = e.target.closest("[data-pick],[data-pick-go]");
  if (!t) return;
  if (t.dataset.pickGo !== undefined) return ask([...S.ask.chosen]);
  const c = S.ask.chosen;
  c.has(t.dataset.pick) ? c.delete(t.dataset.pick) : c.add(t.dataset.pick);
  renderAsk();
  askOut.querySelector(`[data-pick="${CSS.escape(t.dataset.pick)}"]`)?.focus();
});
document.addEventListener("keydown", (e) => {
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
const radio = (name, v, label, cur) => `<label><input type="radio" name="${name}" value="${v}"${cur === v ? " checked" : ""}> ${label}</label>`;

function renderSettings() {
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
    </section>
    <section class="panel" aria-labelledby="h-notif"><h2 id="h-notif">Notifications and sound</h2>
      ${events.map(([k, l]) => `<label><input type="checkbox" data-notify="${k}"${st.notify[k] ? " checked" : ""}> ${l}</label>`).join("")}
      <p class="muted" style="margin-top:var(--sm)">A short low tick plays with each notification.</p>
    </section>
    <section class="panel" aria-labelledby="h-look"><h2 id="h-look">Appearance</h2>
      <fieldset><legend class="vh">Theme</legend>${radio("theme", "system", "Follow the computer", st.theme)}${radio("theme", "dark", "Dark", st.theme)}${radio("theme", "light", "Light", st.theme)}</fieldset>
    </section>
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

// ---- shell ----
function render() {
  if (!S.data) {
    main.innerHTML = `<div class="head"><h1>${esc(screen()[0].toUpperCase() + screen().slice(1))}</h1></div><div role="status" aria-label="Loading"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;
    return;
  }
  const keep = document.activeElement?.dataset?.key ?? document.activeElement?.dataset?.filter ?? document.activeElement?.dataset?.proj ?? document.activeElement?.id ?? null;
  const sc = screen();
  const out = S.data.github.state === "expired";
  $(".side").hidden = out;
  if (out) return renderSignIn();
  document.querySelectorAll(".side a").forEach((a) => (a.dataset.screen === sc ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  const n = S.data.inbox.flagged.length;
  $("#n-inbox").textContent = n ? String(n) : "";
  $("#merged").textContent = String(S.data.inbox.mergedToday);
  ({ inbox: renderInbox, team: renderTeam, planner: renderPlanner, spaces: renderSpaces, settings: renderSettings }[sc] ?? renderInbox)();
  if (keep) {
    const el = document.getElementById(keep) ?? $(`[data-key="${keep}"]`) ?? $(`[data-filter="${keep}"]`) ?? $(`[data-proj="${keep}"]`);
    el?.focus();
    if (el?.type === "search") el.setSelectionRange(el.value.length, el.value.length);
  }
}

main.addEventListener("click", (e) => {
  const t = e.target.closest("[data-key],[data-act],[data-filter],[data-add-sub],[data-remove],[data-proj],[data-stop],[data-approve-m],[data-drop-m]");
  if (!t) return;
  if (t.dataset.proj) { S.proj = t.dataset.proj; S.closing = null; render(); $(`[data-proj="${S.proj}"]`)?.focus(); }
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
  else if (t.dataset.dropM) post("/api/mission/drop", { id: Number(t.dataset.dropM) });
  else if (t.dataset.remove) save({ subscriptions: S.data.settings.subscriptions.filter((s) => s !== t.dataset.remove) });
});
main.addEventListener("input", (e) => {
  if (e.target.id === "note") S.note = e.target.value;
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
  else if (t.id === "allow") save({ allowanceUsd: Number(t.value) });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && S.sheet) { S.sheet = false; S.q = ""; render(); $('[data-act="open-sheet"]')?.focus(); return; }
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
addEventListener("hashchange", () => { S.confirm = S.noting = null; render(); });
addEventListener("online", () => { S.offline = false; render(); });
addEventListener("offline", () => { S.offline = true; render(); });
render();
connect();
