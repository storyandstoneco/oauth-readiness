// OAuth Readiness — single-page front end. No framework, no build step.
// Routes:  #/            library + search
//          #/guide/<slug> library guide
//          #/live/<query> run the live agent
//          #/g/<packed>   a shared live guide (guide JSON compressed into the URL)
//          #/method       method, evidence model, verification log

const view = document.getElementById("view");
const state = { library: null, directory: null, verification: {} };

// ---------- utils ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Light inline formatting for model text: `code` and bare URLs.
const fmt = (s) => esc(s)
  .replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:])/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
const json = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); };
const norm = (s) => String(s || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[^a-z0-9]/g, "");
function toast(msg) { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2200); }

function nameFromQuery(q) {
  let s = String(q || "").trim().toLowerCase();
  const bare = s.replace(/^https?:\/\//, "");
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/.test(bare)) {
    const labels = bare.split("/")[0].replace(/^www\./, "").split(".");
    const two = labels.length > 2 && labels[labels.length - 2].length <= 3;
    s = labels[labels.length - (two ? 3 : 2)] || labels[0];
  }
  return s;
}

const mins = ([a, b]) => {
  const f = (m) => (m >= 120 ? `${+(m / 60).toFixed(m % 60 ? 1 : 0)} h` : `${m} min`);
  if (a === b) return f(a);
  if (a >= 120 && b >= 120) return `${+(a / 60).toFixed(a % 60 ? 1 : 0)}–${+(b / 60).toFixed(b % 60 ? 1 : 0)} h`;
  return `${f(a)} – ${f(b)}`;
};
const days = (w) => {
  if (!w || !w.max_days) return "none";
  const f = (d) => (d === 0 ? "0" : d < 1 ? `${Math.max(1, Math.round(d * 24))} h` : d < 14 ? `${+d.toFixed(1)} d` : `${Math.round(d / 7)} wk`);
  if (w.min_days === w.max_days) return f(w.max_days);
  if (w.min_days >= 14) return `${Math.round(w.min_days / 7)}–${Math.round(w.max_days / 7)} wk`;
  if (w.max_days >= 14) return `${f(w.min_days).replace(/ d$/, " d")} – ${Math.round(w.max_days / 7)} wk`;
  return `${f(w.min_days)} – ${f(w.max_days)}`;
};

// ---------- compression for share links ----------
async function pack(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const buf = new Uint8Array(await new Response(cs).arrayBuffer());
  let bin = ""; for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function unpack(str) {
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return JSON.parse(await new Response(ds).text());
}

// ---------- data ----------
async function loadLibrary() {
  if (!state.library) {
    const [lib, dir] = await Promise.all([json("/data/library.json"), json("/data/composio-directory.json")]);
    state.library = lib;
    state.directory = [
      ...dir.managed.map((r) => ({ ...r, managed: true })),
      ...dir.byo.map((r) => ({ ...r, managed: false })),
    ];
    state.dirMeta = dir;
  }
  return state.library;
}

function suggestions(q) {
  const n = norm(nameFromQuery(q));
  if (!n) return [];
  const lib = state.library.guides.filter((g) => norm(g.name).includes(n) || norm(g.slug).includes(n))
    .map((g) => ({ kind: "guide", label: g.name, slug: g.slug, note: `guide ready · ${g.difficulty}` }));
  const seen = new Set(lib.map((x) => norm(x.label)));
  const dir = state.directory.filter((r) => (norm(r.name).startsWith(n) || norm(r.slug).startsWith(n)) && !seen.has(norm(r.name)))
    .slice(0, 6).map((r) => ({ kind: "live", label: r.name, note: r.managed ? "Composio-managed · generate live" : "bring your own · generate live" }));
  return [...lib, ...dir].slice(0, 8);
}

// ---------- evidence chips ----------
function chips(ids, g) {
  if (!ids || !ids.length) return '<span class="ev ev-i" title="No source or probe directly supports this; it is the researcher\'s inference">inferred</span>';
  return ids.map((id) => {
    const isP = id.startsWith("P");
    const item = isP ? g.probes.find((p) => p.id === id) : g.evidence.find((e) => e.id === id);
    const title = item ? (isP ? `Probe: ${item.what}` : `${item.title}`) : id;
    return `<a class="ev ${isP ? "ev-p" : "ev-s"}" href="#${anchorId(id)}" data-anchor="${anchorId(id)}" title="${esc(title)}">${esc(id)}</a>`;
  }).join("");
}
const anchorId = (id) => `ev-${id}`;

// ---------- views ----------
function difficultyBadge(d) { return `<span class="diff ${esc(d)}">${esc(d)}</span>`; }

function card(g) {
  return `<a class="card" href="#/guide/${esc(g.slug)}">
    <div class="row"><h3>${esc(g.name)}</h3>${difficultyBadge(g.difficulty)}</div>
    <p>${esc(g.headline)}</p>
    <div class="times">
      <div><b>Ready to test</b>${mins(g.test.hands_on_minutes)} · wait ${days(g.test.wait)}</div>
      <div><b>Production</b>${mins(g.production.hands_on_minutes)} · wait ${days(g.production.wait)}</div>
    </div>
    <div class="badges">
      <span class="tag">${g.managed === true ? "Composio-managed app exists" : g.managed === false ? "Bring your own app" : "Not in Composio directory"}</span>
      <span class="tag">${g.sources} sources · ${g.probes} probes</span>
      ${g.verified ? '<span class="tag ok">independently checked</span>' : ""}
    </div>
  </a>`;
}

async function renderHome() {
  view.innerHTML = `<div class="notice">Loading…</div>`;
  const lib = await loadLibrary();
  const total = state.directory.length, managed = state.directory.filter((d) => d.managed).length;
  view.innerHTML = `
  <section class="hero">
    <h1>How hard is it to ship your own OAuth app?</h1>
    <p class="lede">For each provider: difficulty, hands-on time and calendar wait to reach <b>test</b> and <b>production</b>, the reviews and paid tiers in the way, the nuances that break things later, and which steps an agent can do for you. Every claim is labelled with what supports it.</p>
    <div class="search">
      <form id="sf" autocomplete="off">
        <input id="q" type="text" placeholder="Any app name or website, e.g. Notion, hubspot.com, Zoho CRM" aria-label="App name or website" maxlength="120">
        <button class="btn" type="submit">Get guide</button>
      </form>
      <div class="suggest" id="sg" hidden></div>
      <p class="hint">Library guides open instantly. Anything else starts a live research agent (≈2–4 min on free models) that reads the provider's docs, probes their OAuth endpoints and writes a shareable guide. Try: <button data-q="Notion">Notion</button> · <button data-q="zoom.us">zoom.us</button> · <button data-q="QuickBooks">QuickBooks</button></p>
    </div>
  </section>
  <div class="strip">
    <div><b>${lib.guides.length}</b><span>library guides, varied setup problems</span></div>
    <div><b>${total.toLocaleString()}</b><span>OAuth toolkits in Composio's directory</span></div>
    <div><b>${(total - managed).toLocaleString()}</b><span>have no Composio-managed app: you must bring your own</span></div>
    <div><b>${lib.guides.filter((g) => g.verified).length}</b><span>guides re-checked by an independent agent</span></div>
  </div>
  <h2>Library</h2>
  <p class="meta">Sorted from easiest to hardest. Times assume you know OAuth; "wait" is calendar time you can't speed up (reviews, verification, approvals).</p>
  <div class="cards">${lib.guides.map(card).join("")}</div>`;

  const q = document.getElementById("q"), sg = document.getElementById("sg"), sf = document.getElementById("sf");
  let items = [], sel = -1;
  const draw = () => {
    items = suggestions(q.value);
    sg.hidden = !items.length;
    sg.innerHTML = items.map((it, i) => `<button type="button" data-i="${i}" class="${i === sel ? "on" : ""}"><span>${esc(it.label)}</span><small>${esc(it.note)}</small></button>`).join("");
  };
  const go = (it) => { location.hash = it.kind === "guide" ? `#/guide/${it.slug}` : `#/live/${encodeURIComponent(it.label)}`; };
  q.addEventListener("input", () => { sel = -1; draw(); });
  q.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); draw(); e.preventDefault(); }
    if (e.key === "ArrowUp") { sel = Math.max(sel - 1, -1); draw(); e.preventDefault(); }
    if (e.key === "Escape") sg.hidden = true;
  });
  sg.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) go(items[+b.dataset.i]); });
  sf.addEventListener("submit", (e) => {
    e.preventDefault();
    if (sel >= 0 && items[sel]) return go(items[sel]);
    const v = q.value.trim(); if (!v) return q.focus();
    const exact = state.library.guides.find((g) => norm(g.name) === norm(nameFromQuery(v)) || g.slug === norm(nameFromQuery(v)));
    location.hash = exact ? `#/guide/${exact.slug}` : `#/live/${encodeURIComponent(v)}`;
  });
  view.querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => { location.hash = `#/live/${encodeURIComponent(b.dataset.q)}`; }));
  document.addEventListener("click", (e) => { if (!e.target.closest(".search")) sg.hidden = true; }, { once: true });
}

function renderGuide(g, { source, shareUrl } = {}) {
  const m = Object.fromEntries(g.milestones.map((x) => [x.id, x]));
  const c = g.composio || {};
  const ver = state.verification[g.app.slug];
  const meta = g.meta || {};
  const verdictsCount = ver ? ver.claims.reduce((a, x) => ((a[x.verdict] = (a[x.verdict] || 0) + 1), a), {}) : null;

  const mile = (x, title) => x ? `<div class="mile">
      <h3>${title}<span class="meta">${chips(x.evidence, g)}</span></h3>
      <div class="big">
        <div><b>${mins(x.hands_on_minutes)}</b><span>hands-on</span></div>
        <div><b>${days(x.wait)}</b><span>waiting</span></div>
      </div>
      ${x.cost ? `<div class="cost"><b>Cost:</b> ${fmt(x.cost)}</div>` : ""}
      <div class="for">${x.wait?.for && x.wait.for !== "nothing" ? `Waiting on: ${fmt(x.wait.for)}` : esc(x.label)}</div>
    </div>` : "";

  const owners = { agent: "Agent", you: "You", together: "Together" };
  view.innerHTML = `
  <div class="crumbs"><a href="#/">Library</a> / ${esc(g.app.name)} ${source === "live" ? '· <b>live-generated</b>' : source === "shared" ? "· shared live guide" : ""}</div>
  <div class="ghead">
    <div>
      <h1>${esc(g.app.name)}: your own OAuth app</h1>
      <p class="meta">${fmt(g.app.summary)}</p>
      <div class="badges">
        <span class="tag">${c.managed_oauth === true ? "Composio-managed app exists" : c.managed_oauth === false ? "No managed app: bring your own" : "Not in Composio's directory"}</span>
        ${c.toolkit_page ? `<a class="tag" href="${esc(c.toolkit_page.replace(/\.md$/, ""))}" target="_blank" rel="noopener">Composio toolkit ${esc(c.toolkit_slug || "")} ↗</a>` : ""}
        ${g.app.developer_console ? `<a class="tag" href="${esc(g.app.developer_console)}" target="_blank" rel="noopener">Developer console ↗</a>` : ""}
        <span class="tag">confidence: ${esc(g.confidence)}</span>
        ${ver ? `<a class="tag ok" href="#verification">independently checked: ${Object.entries(verdictsCount).map(([k, v]) => `${v} ${k}`).join(", ")}</a>` : ""}
      </div>
    </div>
    <div class="actions">
      ${shareUrl !== undefined ? `<button class="btn small" id="share">Copy share link</button>` : `<button class="btn small" id="share">Copy link</button>`}
      <button class="btn small secondary" id="md">Download Markdown</button>
      <button class="btn small secondary" id="js">JSON</button>
    </div>
  </div>

  <div class="verdict">
    <div>
      <div class="meta">Difficulty</div>
      ${difficultyBadge(g.verdict.difficulty)}
      <div class="meter ${esc(g.verdict.difficulty)}"><i></i><i></i><i></i><i></i></div>
      <div class="meter-labels"><span>easy</span><span>moderate</span><span>hard</span><span>gated</span></div>
    </div>
    <div>
      <div class="headline">${fmt(g.verdict.headline)}</div>
      <p>${fmt(g.verdict.why)}</p>
    </div>
  </div>

  <div class="miles">${mile(m.test, "Ready to test")}${mile(m.production, "Ready for production")}</div>

  <div class="section">
    <h2>Do you need your own OAuth app?</h2>
    <div class="callout">${fmt(g.when_own_app)}</div>
  </div>

  ${g.gates.length ? `<div class="section"><h2>Gates between you and production</h2><div class="list">
    ${g.gates.map((x) => `<div class="item ${x.blocking ? "blocker" : "watch"}">
      <div class="t"><span>${fmt(x.title)} ${chips(x.evidence, g)}</span><span class="tag">${x.blocking ? "blocking" : "conditional"}${x.typical_wait ? ` · ${esc(x.typical_wait)}` : ""}</span></div>
      <div class="d">${fmt(x.detail)}</div>
      <div class="s">Applies when: ${fmt(x.triggered_by)}</div>
    </div>`).join("")}</div></div>` : ""}

  <div class="section">
    <h2>What an agent can do, and where you take over</h2>
    <div class="split">
      <div class="box agent"><h3>An agent can</h3><ul>${g.agent_split.agent_can.map((x) => `<li>${fmt(x)}</li>`).join("")}</ul></div>
      <div class="box you"><h3>You must</h3><ul>${g.agent_split.you_must.map((x) => `<li>${fmt(x)}</li>`).join("")}</ul></div>
    </div>
  </div>

  <div class="section">
    <h2>Steps</h2>
    <ol class="steps">${g.steps.map((s) => `<li>
      <div class="t"><span class="owner ${esc(s.owner)}">${owners[s.owner] || esc(s.owner)}</span>${s.milestone ? `<span class="phase">${esc(s.milestone)}</span>` : ""}<span>${fmt(s.title)}</span>${s.minutes ? `<span class="meta">~${s.minutes} min</span>` : ""}${chips(s.evidence, g)}</div>
      <div class="d">${fmt(s.detail)}</div>
      ${s.owner_reason ? `<div class="s meta">${fmt(s.owner_reason)}</div>` : ""}
    </li>`).join("")}</ol>
  </div>

  <div class="section">
    <h2>Configuration ${chips(g.config.evidence, g)}</h2>
    <div class="tbl"><table>
      ${c.callback_url ? `<tr><th>Redirect URI (Composio)</th><td><code>${esc(c.callback_url)}</code> ${chips(c.evidence, g)}</td></tr>` : ""}
      ${g.config.authorize_url ? `<tr><th>Authorize URL</th><td><code>${esc(g.config.authorize_url)}</code></td></tr>` : ""}
      ${g.config.token_url ? `<tr><th>Token URL</th><td><code>${esc(g.config.token_url)}</code></td></tr>` : ""}
      ${g.config.pkce ? `<tr><th>PKCE</th><td>${fmt(g.config.pkce)}</td></tr>` : ""}
      ${g.config.refresh_tokens ? `<tr><th>Tokens</th><td>${fmt(g.config.refresh_tokens)}</td></tr>` : ""}
      ${g.config.redirect_uri_rules ? `<tr><th>Redirect rules</th><td>${fmt(g.config.redirect_uri_rules)}</td></tr>` : ""}
      ${c.default_scopes?.length ? `<tr><th>Composio default scopes</th><td>${c.default_scopes.map((s) => `<code>${esc(s)}</code>`).join(" ")}</td></tr>` : ""}
    </table></div>
    ${g.config.scopes?.length ? `<h3 style="margin-top:18px">Scopes and their review tier</h3><div class="tbl"><table>
      <tr><th>Scope</th><th>Tier</th><th>Why you'd request it</th></tr>
      ${g.config.scopes.map((s) => `<tr><td><code>${esc(s.scope)}</code></td><td><span class="tier ${esc(s.tier)}">${esc(s.tier)}</span></td><td>${fmt(s.why)}</td></tr>`).join("")}
    </table></div>` : ""}
  </div>

  ${g.nuances.length ? `<div class="section"><h2>Nuances that bite later</h2><div class="list">
    ${["blocker", "watch", "info"].flatMap((sev) => g.nuances.filter((n) => n.severity === sev)).map((n) => `<div class="item ${esc(n.severity)}">
      <div class="t"><span>${fmt(n.title)} ${chips(n.evidence, g)}</span><span class="tag">${esc(n.severity)}</span></div>
      <div class="d">${fmt(n.detail)}</div></div>`).join("")}
  </div></div>` : ""}

  <div class="section">
    <h2>What we tested</h2>
    <p class="meta">Live, unauthenticated requests against the provider, sent with a fake client ID and Composio's callback. They show how the endpoints behave. They don't show that a real app will be approved.</p>
    <div class="tbl"><table>
      <tr><th>#</th><th>What</th><th>Observed</th><th>Conclusion</th></tr>
      ${g.probes.map((p) => `<tr id="${anchorId(p.id)}"><td class="mono">${esc(p.id)}</td><td>${fmt(p.what)}<div class="meta mono" style="margin-top:4px;word-break:break-all">${esc(p.request)}</div></td><td>${fmt(p.observed)}</td><td>${fmt(p.conclusion)}</td></tr>`).join("")}
    </table></div>
  </div>

  <div class="section">
    <h2>Sources</h2>
    <ol class="src">${g.evidence.map((e) => `<li id="${anchorId(e.id)}"><span class="mono">${esc(e.id)}</span> · <span class="kind">${esc(e.kind)}</span> · <a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a>${e.note ? `<div class="meta">${fmt(e.note)}</div>` : ""}</li>`).join("")}</ol>
  </div>

  ${g.uncertain.length ? `<div class="section"><h2>What we could not verify</h2><ul class="uncertain">${g.uncertain.map((u) => `<li>${fmt(u)}</li>`).join("")}</ul></div>` : ""}

  ${ver ? `<div class="section" id="verification"><h2>Independent verification</h2>
    <p class="meta">A second agent, given only this guide, re-checked its highest-impact claims against primary sources on ${esc(ver.checked_at)}. Corrections were applied to the guide above. ${fmt(ver.summary)}</p>
    <div class="tbl"><table><tr><th>Claim</th><th>Verdict</th><th>What the source says</th></tr>
    ${ver.claims.map((x) => `<tr><td>${fmt(x.claim)}</td><td class="vd"><b>${esc(x.verdict)}</b></td><td>${fmt(x.note)}${(x.checked_against || []).map((u, i) => ` <a href="${esc(u)}" target="_blank" rel="noopener">[${i + 1}]</a>`).join("")}</td></tr>`).join("")}
    </table></div></div>` : ""}

  <p class="meta" style="margin-top:28px">Generated by ${esc(meta.generated_by || "unknown")} on ${esc((meta.generated_at || "").slice(0, 10))}${meta.run ? ` · ${meta.run.seconds}s, ${meta.run.searches} searches, ${meta.run.fetches} fetches, ${meta.run.probes} probes` : ""}.</p>`;

  view.querySelectorAll("a.ev").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    const el = document.getElementById(a.dataset.anchor);
    if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.style.animation = "none"; void el.offsetWidth; el.style.animation = "flash 1.6s ease-out"; }
  }));
  document.getElementById("share").addEventListener("click", async () => {
    const url = shareUrl || location.href;
    try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { prompt("Copy this link", url); }
  });
  document.getElementById("md").addEventListener("click", () => download(`${g.app.slug}-oauth-guide.md`, toMarkdown(g), "text/markdown"));
  document.getElementById("js").addEventListener("click", () => download(`${g.app.slug}-oauth-guide.json`, JSON.stringify(g, null, 2), "application/json"));
}

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function toMarkdown(g) {
  const ev = (ids) => (ids && ids.length ? ` [${ids.join(", ")}]` : " [inferred]");
  const m = Object.fromEntries(g.milestones.map((x) => [x.id, x]));
  const L = [];
  L.push(`# ${g.app.name}: your own OAuth app`, "", g.app.summary, "");
  L.push(`**Difficulty:** ${g.verdict.difficulty} — ${g.verdict.headline}`, "", g.verdict.why, "");
  for (const [id, t] of [["test", "Ready to test"], ["production", "Ready for production"]]) {
    const x = m[id]; if (!x) continue;
    L.push(`- **${t}:** ${mins(x.hands_on_minutes)} hands-on, wait ${days(x.wait)}${x.wait.for && x.wait.for !== "nothing" ? ` (${x.wait.for})` : ""}${x.cost ? `, cost: ${x.cost}` : ""}${ev(x.evidence)}`);
  }
  L.push("", "## Do you need your own OAuth app?", "", g.when_own_app, "");
  if (g.gates.length) { L.push("## Gates", ""); g.gates.forEach((x) => L.push(`- **${x.title}** (${x.blocking ? "blocking" : "conditional"}${x.typical_wait ? `, ${x.typical_wait}` : ""})${ev(x.evidence)}: ${x.detail} _Applies when: ${x.triggered_by}_`)); L.push(""); }
  L.push("## Agent vs you", "", "**An agent can:**", ...g.agent_split.agent_can.map((x) => `- ${x}`), "", "**You must:**", ...g.agent_split.you_must.map((x) => `- ${x}`), "");
  L.push("## Steps", ""); g.steps.forEach((s, i) => L.push(`${i + 1}. **[${s.owner}] ${s.title}**${s.minutes ? ` (~${s.minutes} min)` : ""}${ev(s.evidence)} — ${s.detail}`)); L.push("");
  L.push("## Configuration", "");
  if (g.composio?.callback_url) L.push(`- Redirect URI: \`${g.composio.callback_url}\``);
  if (g.config.authorize_url) L.push(`- Authorize URL: \`${g.config.authorize_url}\``);
  if (g.config.token_url) L.push(`- Token URL: \`${g.config.token_url}\``);
  if (g.config.pkce) L.push(`- PKCE: ${g.config.pkce}`);
  if (g.config.refresh_tokens) L.push(`- Tokens: ${g.config.refresh_tokens}`);
  if (g.config.redirect_uri_rules) L.push(`- Redirect rules: ${g.config.redirect_uri_rules}`);
  (g.config.scopes || []).forEach((s) => L.push(`- \`${s.scope}\` (${s.tier}): ${s.why}`));
  L.push("");
  if (g.nuances.length) { L.push("## Nuances", ""); g.nuances.forEach((n) => L.push(`- **${n.title}** (${n.severity})${ev(n.evidence)}: ${n.detail}`)); L.push(""); }
  L.push("## What we tested", ""); g.probes.forEach((p) => L.push(`- **${p.id}** ${p.what} — \`${p.request}\` → ${p.observed}. ${p.conclusion}`)); L.push("");
  L.push("## Sources", ""); g.evidence.forEach((e) => L.push(`- **${e.id}** (${e.kind}) [${e.title}](${e.url})${e.note ? ` — ${e.note}` : ""}`)); L.push("");
  if (g.uncertain.length) { L.push("## Could not verify", ""); g.uncertain.forEach((u) => L.push(`- ${u}`)); L.push(""); }
  L.push(`_Generated by ${g.meta?.generated_by || "unknown"} on ${(g.meta?.generated_at || "").slice(0, 10)}. Confidence: ${g.confidence}._`);
  return L.join("\n");
}

async function showLibraryGuide(slug) {
  view.innerHTML = `<div class="notice">Loading…</div>`;
  await loadLibrary();
  let g;
  try { g = await json(`/data/guides/${encodeURIComponent(slug)}.json`); }
  catch { view.innerHTML = `<div class="err">No library guide for “${esc(slug)}”. <a href="#/live/${encodeURIComponent(slug)}">Generate one live</a>.</div>`; return; }
  try { state.verification[slug] = state.verification[slug] || (await json(`/data/verification/${encodeURIComponent(slug)}.json`)); } catch {}
  renderGuide(g, { source: "library" });
}

let liveRun = null;
async function runLive(query) {
  if (liveRun) liveRun.abort();
  const ctrl = new AbortController(); liveRun = ctrl;
  await loadLibrary().catch(() => {});
  const lib = state.library?.guides.find((g) => g.slug === norm(nameFromQuery(query)) || norm(g.name) === norm(nameFromQuery(query)));
  view.innerHTML = `
    <div class="crumbs"><a href="#/">Library</a> / live</div>
    <h1>Researching “${esc(query)}”</h1>
    ${lib ? `<p class="notice">There's already a library guide for ${esc(lib.name)}: <a href="#/guide/${esc(lib.slug)}">open it</a>. This live run is a fresh, independent pass.</p>` : ""}
    <p class="meta">An agent is reading the provider's developer docs, checking Composio's toolkit page, and probing the provider's live OAuth endpoints. Usually 2–4 minutes on free-tier models. <span class="elapsed" id="el"></span></p>
    <div class="live"><div class="log" id="log" aria-live="polite"><div class="k"><span class="spin"></span>Connecting…</div></div></div>`;
  const log = document.getElementById("log"), el = document.getElementById("el");
  const t0 = Date.now();
  const tick = setInterval(() => { el.textContent = `${Math.round((Date.now() - t0) / 1000)}s elapsed`; }, 1000);
  const line = (cls, html) => { const d = document.createElement("div"); d.className = cls; d.innerHTML = html; log.append(d); log.scrollTop = log.scrollHeight; };
  log.innerHTML = "";

  try {
    const res = await fetch("/api/generate", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: query, code: localStorage.getItem("accessCode") || undefined }),
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new Error(`Server returned ${res.status}`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "", guide = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!raw.trim()) continue;
        let ev; try { ev = JSON.parse(raw); } catch { continue; }
        if (ev.t === "status") line("k", "› " + esc(ev.msg));
        else if (ev.t === "note") line("n", esc(ev.text));
        else if (ev.t === "search") line("s", `search: ${esc(ev.query || "")}`);
        else if (ev.t === "results") ev.items.slice(0, 4).forEach((r) => line("k", `&nbsp;&nbsp;↳ <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title || r.url)}</a>`));
        else if (ev.t === "fetch") line("s", `read: <a href="${esc(ev.url)}" target="_blank" rel="noopener">${esc(ev.url)}</a>`);
        else if (ev.t === "tool") line("p", `${esc(ev.name)}: ${esc(ev.input.query || ev.input.issuer || ev.input.authorize_url || ev.input.url || "")}`);
        else if (ev.t === "tool_result") line("p", `&nbsp;&nbsp;↳ ${esc(ev.summary)}`);
        else if (ev.t === "error") line("e", "✗ " + esc(ev.msg));
        else if (ev.t === "guide") guide = ev.guide;
      }
    }
    clearInterval(tick);
    if (!guide) { line("e", "No guide was produced."); return; }
    const packed = await pack(guide);
    const shareUrl = `${location.origin}${location.pathname}#/g/${packed}`;
    history.replaceState(null, "", `#/g/${packed}`);
    renderGuide(guide, { source: "live", shareUrl });
    window.scrollTo(0, 0);
    toast("Guide ready. The share link holds the whole guide.");
  } catch (e) {
    clearInterval(tick);
    if (ctrl.signal.aborted) return;
    line("e", "✗ " + esc(e.message || e));
  }
}

async function renderMethod() {
  await loadLibrary();
  const slugs = state.library.guides.filter((g) => g.verified).map((g) => g.slug);
  const vers = await Promise.all(slugs.map((s) => json(`/data/verification/${s}.json`).catch(() => null)));
  const rows = vers.filter(Boolean);
  const all = rows.flatMap((v) => v.claims);
  const count = (k) => all.filter((x) => x.verdict === k).length;
  view.innerHTML = `<div class="prose">
  <h1>Method &amp; verification</h1>
  <h2>The problem</h2>
  <p>A <b>provider OAuth app</b> is the client registration (client ID, secret, redirect URI, approved scopes) that represents <em>your product</em> to Google, Slack and so on. Each of your users who clicks "connect" creates a <b>connection</b>: a token grant made through that app. Composio can lend you its own managed app for ${state.directory.filter((d) => d.managed).length} toolkits, which is perfect for prototyping. The trouble starts in production: the consent screen shows Composio's name, the quota is shared with every other Composio customer, and you only get the scopes Composio was approved for. For the other ${state.directory.filter((d) => !d.managed).length} toolkits there is no managed app at all.</p>
  <p>So the developer's real question isn't "where do I click". It's <b>how long until real customers can connect, what could block me, and what do I have to do myself?</b> These guides answer that first, then give the steps.</p>
  <h2>What each guide contains</h2>
  <ul>
    <li><b>Two milestones</b>, not one estimate: <i>test</i> (you and a few test users) and <i>production</i> (any customer, at scale). For many providers these differ by weeks.</li>
    <li><b>Hands-on time vs. waiting time</b>, kept separate. An agent can shrink the first; nothing shrinks the second.</li>
    <li><b>Gates</b>: reviews, security assessments, paid tiers, user caps, and admin consent in your customer's organisation, each with what triggers it.</li>
    <li><b>Owner on every step</b>: <span class="owner agent">Agent</span> <span class="owner together">Together</span> <span class="owner you">You</span>. Agents can research, draft justifications, policies and manifests, build the Composio auth config, probe endpoints and test connections. Logins, identity and business verification, payment, legal acceptance and product decisions stay with you.</li>
    <li><b>Evidence on every claim</b>: <span class="ev ev-s">S</span> a source the agent read, <span class="ev ev-p">P</span> a probe it ran, <span class="ev ev-i">inferred</span> no direct support.</li>
  </ul>
  <h2>How guides are made</h2>
  <ol>
    <li><b>Composio lookup.</b> The app is matched against Composio's managed-auth directory (${state.directory.length.toLocaleString()} OAuth toolkits, parsed from <a href="${esc(state.dirMeta.source)}" target="_blank" rel="noopener">docs.composio.dev</a>), and its toolkit page supplies the callback URL and default scopes.</li>
    <li><b>Provider research.</b> Official developer docs first, then recent policy changes. Community sources are labelled and never the only support for a blocking gate.</li>
    <li><b>Live probes.</b> Discovery documents, an authorize request with a fake client ID and Composio's callback, token-endpoint error formats, and whether the developer console sits behind a login. No sign-ups, logins or form submissions, ever.</li>
    <li><b>Schema validation.</b> The guide must match a strict schema, and every evidence ID must resolve. The live agent gets validation errors back and fixes them before the guide is shown.</li>
    <li><b>Independent check</b> (sampled library guides). A second agent that never saw the first one's reasoning re-checks the highest-impact claims against primary sources. Corrections are applied and logged below.</li>
  </ol>
  <h2>Verification log</h2>
  <p>${rows.length} guides sampled · ${all.length} claims checked · <b>${count("confirmed")}</b> confirmed · <b>${count("corrected")}</b> corrected · <b>${count("contradicted")}</b> contradicted · <b>${count("unverifiable")}</b> unverifiable.</p>
  ${rows.map((v) => `<h3><a href="#/guide/${esc(v.guide)}">${esc(v.guide)}</a></h3><p class="meta">${fmt(v.summary)}</p>
    <ul>${v.claims.filter((x) => x.verdict !== "confirmed").map((x) => `<li><b>${esc(x.verdict)}:</b> ${fmt(x.claim)} → ${fmt(x.correction || x.note)}</li>`).join("")}</ul>`).join("")}
  <h2>Limits</h2>
  <ul>
    <li>No provider app was actually registered and no real account was connected: that needs logins, and the brief says to keep credentials out. "Tested" means unauthenticated probes of live endpoints.</li>
    <li>Review and approval times are rarely published. Where a guide gives a range, the evidence chip shows whose estimate it is.</li>
    <li>Provider policies change often (several guides found 2025–2026 changes). Every guide shows its generation date, and live generation exists so a guide can always be rebuilt fresh.</li>
  </ul></div>`;
}

// ---------- router ----------
async function route() {
  const h = decodeURIComponent(location.hash.slice(1) || "/");
  window.scrollTo(0, 0);
  try {
    if (h === "/" || h === "") return renderHome();
    if (h.startsWith("/guide/")) return showLibraryGuide(h.slice(7));
    if (h.startsWith("/live/")) return runLive(h.slice(6));
    if (h.startsWith("/g/")) {
      const raw = location.hash.slice(4);
      const g = await unpack(raw);
      return renderGuide(g, { source: "shared", shareUrl: location.href });
    }
    if (h === "/method") return renderMethod();
    view.innerHTML = `<div class="err">Page not found. <a href="#/">Back to the library</a>.</div>`;
  } catch (e) {
    view.innerHTML = `<div class="err">Something went wrong: ${esc(e.message || e)}</div>`;
  }
}
// Optional access code for live generation: share links as https://site/?code=XYZ
const qsCode = new URLSearchParams(location.search).get("code");
if (qsCode) { localStorage.setItem("accessCode", qsCode); history.replaceState(null, "", location.pathname + location.hash); }
window.addEventListener("hashchange", route);
route();
