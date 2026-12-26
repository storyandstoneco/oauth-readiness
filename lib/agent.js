// The live research agent: investigates one app and returns a validated guide.
// Runs on Google Gemini's free tier (function calling) + free tools:
//   Phase 1 (research): the model calls web_search / read_page / composio_lookup /
//     oauth_discovery / probe_authorize / http_probe until it calls done_researching.
//   Phase 2 (write): the model writes the guide as JSON constrained by our schema;
//     we validate it (incl. evidence ids) and send errors back for a fix.
// If a model's free quota is exhausted, the next free model is tried.

import { GoogleGenAI } from "@google/genai";
import { CUSTOM_TOOLS, runCustomTool, COMPOSIO_CALLBACK, PROBE_CLIENT_ID } from "./tools.js";
import { GUIDE_SCHEMA, validateGuide } from "./validate.js";

const MODELS = (process.env.GEMINI_MODEL || "gemini-3.5-flash,gemini-3.8-flash,gemini-3.6-flash,gemini-helium,gemini-flash-latest,gemini-4-hydrogen,gemini-2.5-flash,gemini-3.5-flash-lite")
  .split(",").map((s) => s.trim()).filter(Boolean);
const THINKING = process.env.GEMINI_THINKING || "LOW";
const SOFT_LIMIT_MS = Number(process.env.GUIDE_SOFT_LIMIT_MS || 110_000); // stop researching, start writing
const HARD_LIMIT_MS = Number(process.env.GUIDE_HARD_LIMIT_MS || 285_000); // Vercel max is 300s
const MAX_RESEARCH_TURNS = 14;
const CALL_TIMEOUT_MS = Number(process.env.GEMINI_CALL_TIMEOUT_MS || 40_000); // research turns
const WRITE_TIMEOUT_MS = Number(process.env.GEMINI_WRITE_TIMEOUT_MS || 100_000); // writing the full guide
const BUDGET = { web_search: 6, read_page: 8, probes: 6 }; // probes = oauth_discovery + probe_authorize + http_probe

const TODAY = () => new Date().toISOString().slice(0, 10);

const SYSTEM = `You research how a developer gets their own OAuth app ready for one third-party provider, and you write a guide they can follow and share.

## The developer's situation
They build an AI agent or SaaS product on Composio. Their end users connect accounts (Gmail, Slack, ...) through an OAuth app. Composio provides a managed OAuth app for some toolkits (its directory lists 159 "Composio-managed" and 930 "bring your own"). The managed app is fine for prototyping, but its quota is shared across all Composio customers, the consent screen shows Composio's name, and it only has the scopes Composio got approved. So for production — or immediately, for toolkits without a managed app — the developer registers their own OAuth app at the provider and pastes client ID and secret into a Composio auth config. The redirect URI to register is normally ${COMPOSIO_CALLBACK} (some toolkit pages still show the older https://backend.composio.dev/api/v1/auth-apps/add, which is supported; it must exactly match the auth config's oauth_redirect_uri).

What they need from you: how hard this provider is, hands-on time and calendar wait to reach (1) "test" — they and a few test users can connect, and (2) "production" — any customer can connect at the scale they need; every gate in the way (app review, verification, security assessment, partner program, paid API tier, user caps, admin consent in the customer's org); the nuances that bite later (token expiry, refresh rules, redirect URI rules, per-tenant domains, deprecations); and which steps an AI agent can do for them versus what needs their own login, identity, payment, legal acceptance or judgement.

## How to work (research phase)
1. Call composio_lookup first. Note managed vs bring-your-own, the callback URL and default scopes from the toolkit page.
2. Use web_search to find the provider's OFFICIAL developer docs: app registration, OAuth flow, scopes, app review / verification / marketplace / publishing requirements, pricing or access tiers, rate limits, token lifetimes. Search for recent (last ~18 months) policy changes — they are what make old guides wrong. read_page the most important official pages. Community posts are allowed but count as "community" and are never the only support for a blocking gate.
3. Test what you can, cheaply and safely: oauth_discovery on the auth domain; probe_authorize against the real authorize endpoint (it uses the fake client_id "${PROBE_CLIENT_ID}" and Composio's callback, so expect an "unknown client" error — note exactly what the provider says); http_probe on the developer console URL (login wall?) or POST a bogus code to the token endpoint to see the error format. 2–5 probes. Never attempt to sign up, log in, or submit anything.
4. Call several tools at once when they are independent. Budget: ${BUDGET.web_search} searches, ${BUDGET.read_page} page reads, ${BUDGET.probes} probes. When you have enough, call done_researching.

Keep track of every URL you read and every probe you ran: in the writing phase you will cite them as S1, S2... (sources) and P1, P2... (probes).

Today is {{TODAY}}.`;

const WRITE_INSTRUCTIONS = `Now write the guide as JSON matching the schema.

Evidence rules (the reader sees these labels):
- evidence[] = sources you actually read or saw in search results, ids S1, S2...; kind provider-doc / composio-doc / community / other; note = what that source established.
- probes[] = tool calls you actually ran (oauth_discovery, probe_authorize, http_probe), ids P1, P2...; request = the exact URL; observed = status / error code / message; conclusion must not overclaim (a login redirect proves the endpoint exists, not that an app will work).
- Every claim object has an "evidence" array of those ids. If nothing you read supports a claim, leave the array empty — it is shown as "inferred". Never attach an unrelated source.
- Review/approval times are often anecdotal: say whose estimate it is and add the gap to uncertain[].
- uncertain[] lists concrete things you could not verify and why. confidence is "high" only if gates and timings come from official docs and probes agreed.
- milestones: exactly two items, ids "test" and "production". hands_on_minutes is [min, max].

Step ownership: owner "agent" = an agent can do it without the developer's login (research, drafting privacy policy / scope justification / demo-video script / app manifest, building the Composio auth-config payload, probing URLs, testing the connection once credentials exist). "you" = needs their login, identity or business verification, payment, legal acceptance, a recording of their real app, or a product decision. "together" = agent prepares, developer submits.

Style: plain, direct developer English; concrete values (exact URLs, field names, scope strings); no marketing. app.slug is lowercase letters/digits/hyphens. If the app is ambiguous, say which product you chose in uncertain[]. If the provider has no OAuth (API keys only), still write the guide and say so in the headline.`;

const DONE_TOOL = {
  name: "done_researching",
  description: "Call when research and probes are complete and you are ready to write the guide.",
  input_schema: { type: "object", properties: { summary: { type: "string", description: "One line: what you found" } } },
};

const declarations = [...CUSTOM_TOOLS, DONE_TOOL].map((t) => ({
  name: t.name,
  description: t.description,
  parametersJsonSchema: t.input_schema,
}));

function summarize(name, result) {
  if (name === "composio_lookup") {
    return result.in_directory
      ? `${result.toolkit.name}: ${result.toolkit.managed_oauth ? "Composio-managed OAuth available" : "bring your own OAuth app"}`
      : "not in Composio's OAuth directory";
  }
  if (name === "oauth_discovery") {
    return result.discovered
      ? `discovery document found${result.dynamic_client_registration ? " — dynamic client registration advertised" : ""}`
      : "no discovery document";
  }
  if (name === "web_search") return `${result.results.length} results`;
  if (name === "read_page") return `read ${result.text?.length || 0} chars${result.via === "fetch" ? ` (HTTP ${result.status})` : ""}`;
  if (result?.final_status != null) {
    const chain = result.redirect_chain.map((h) => h.status).join(" → ");
    return `HTTP ${chain}${result.looks_like_login_page ? " (login page)" : ""}${result.title ? ` — "${result.title.slice(0, 60)}"` : ""}`;
  }
  return "done";
}

function isQuotaOrMissing(err) {
  const status = err?.status ?? err?.code;
  const msg = String(err?.message || "");
  return status === 429 || status === 404 || status === 503 || /RESOURCE_EXHAUSTED|quota|not found|is not supported|UNAVAILABLE|overloaded/i.test(msg);
}

/**
 * Run the agent. `emit(event)` receives progress events; resolves with the guide.
 * Events: status | note | search | results | fetch | tool | tool_result | guide | error | done
 */
export async function researchApp(query, emit = () => {}, { signal, apiKey, baseUrl } = {}) {
  const key = apiKey || process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set.");
  const ai = new GoogleGenAI({ apiKey: key, ...(baseUrl || process.env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: baseUrl || process.env.GEMINI_BASE_URL } } : {}) });
  const started = Date.now();
  const usage = { input: 0, output: 0, searches: 0, fetches: 0, probes: 0, turns: 0, model: null };
  const spent = { web_search: 0, read_page: 0, probes: 0 };
  const ledger = { read: [], seen: [], probes: [] }; // what actually happened, handed to the writer
  let modelIdx = 0;

  // Free-tier models are often briefly overloaded (503) or out of quota (429). Rotate through
  // the list; after a full pass with no success, pause and try again until the time runs out.
  const dead = new Set(); // 404 / model not offered to this key: never retry
  async function call(contents, config, callTimeout = CALL_TIMEOUT_MS) {
    let failures = 0;
    for (;;) {
      if (signal?.aborted) throw new Error("aborted");
      const left = HARD_LIMIT_MS - (Date.now() - started);
      if (left < 5000) throw new Error("Free Gemini models stayed busy for too long. Please try again in a minute.");
      const alive = MODELS.filter((m) => !dead.has(m));
      if (!alive.length) throw new Error("No usable Gemini model for this API key.");
      const model = alive[modelIdx % alive.length];
      const timeout = AbortSignal.timeout(Math.min(callTimeout, left));
      try {
        const thinking = /^gemini-(3|4|helium)/.test(model) ? { thinkingConfig: { thinkingLevel: THINKING } } : {};
        const res = await ai.models.generateContent({
          model,
          contents,
          config: { ...config, ...thinking, abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout },
        });
        usage.turns++;
        usage.model = model;
        usage.input += res.usageMetadata?.promptTokenCount || 0;
        usage.output += res.usageMetadata?.candidatesTokenCount || 0;
        return res;
      } catch (err) {
        if (signal?.aborted) throw err;
        const status = err?.status ?? err?.code;
        if (status === 400 && /API key/i.test(String(err.message))) throw new Error("The server's Gemini API key is invalid.");
        const timedOut = timeout.aborted;
        if (!timedOut && !isQuotaOrMissing(err)) throw err;
        if (status === 404) dead.add(model);
        failures++;
        const next = MODELS.filter((m) => !dead.has(m))[(modelIdx + 1) % Math.max(1, alive.length - (status === 404 ? 1 : 0))];
        emit({ t: "status", msg: `${model} ${timedOut ? "timed out" : status === 429 ? "is out of free quota" : "is busy"}; trying ${next || "again"}` });
        modelIdx++;
        if (failures % alive.length === 0) await new Promise((r) => setTimeout(r, Math.min(4000 * (failures / alive.length), 12000)));
      }
    }
  }

  const system = SYSTEM.replace("{{TODAY}}", TODAY());
  const contents = [{ role: "user", parts: [{ text: `Research the OAuth setup for: ${query}` }] }];
  emit({ t: "status", msg: `Starting research on “${query}”` });

  // ---------- Phase 1: research ----------
  for (let turn = 0; turn < MAX_RESEARCH_TURNS; turn++) {
    const res = await call(contents, {
      systemInstruction: system,
      tools: [{ functionDeclarations: declarations }],
    });
    const content = res.candidates?.[0]?.content;
    if (!content?.parts?.length) throw new Error(`The model returned nothing (${res.candidates?.[0]?.finishReason || "no candidate"}).`);
    contents.push(content); // keep the model's parts verbatim (incl. thought signatures)

    const text = content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(" ").trim();
    if (text) emit({ t: "note", text: text.slice(0, 400) });

    const calls = res.functionCalls || [];
    if (!calls.length || calls.some((c) => c.name === "done_researching")) break;

    const responses = await Promise.all(
      calls.map(async (fc) => {
        const name = fc.name;
        const args = fc.args || {};
        const bucket = ["oauth_discovery", "probe_authorize", "http_probe"].includes(name) ? "probes" : name;
        const reply = (response) => ({ functionResponse: { ...(fc.id ? { id: fc.id } : {}), name, response } });
        if (!CUSTOM_TOOLS.some((t) => t.name === name)) return reply({ error: `unknown tool ${name}` });
        if (BUDGET[bucket] != null && spent[bucket] >= BUDGET[bucket]) {
          return reply({ error: `Budget for ${bucket} used up. Work with what you have, or call done_researching.` });
        }
        if (BUDGET[bucket] != null) spent[bucket]++;
        if (name === "web_search") { usage.searches++; emit({ t: "search", query: args.query }); }
        else if (name === "read_page") { usage.fetches++; emit({ t: "fetch", url: args.url }); }
        else { if (bucket === "probes") usage.probes++; emit({ t: "tool", name, input: args }); }
        try {
          const out = await runCustomTool(name, args);
          if (name === "web_search") {
            emit({ t: "results", items: out.results.slice(0, 5).map((r) => ({ title: r.title, url: r.url })) });
            out.results.forEach((r) => ledger.seen.push(`${r.title} — ${r.url}`));
          }
          if (name === "read_page") ledger.read.push(`${args.url} (${out.text?.length || 0} chars read)`);
          if (name === "composio_lookup" && out.toolkit_page?.url) ledger.read.push(`${out.toolkit_page.url} (Composio toolkit page)`);
          if (bucket === "probes") ledger.probes.push(`${name} ${JSON.stringify(args).slice(0, 300)} → ${summarize(name, out)}`);
          if (name !== "read_page" && name !== "web_search") emit({ t: "tool_result", name, summary: summarize(name, out) });
          return reply({ output: JSON.stringify(out).slice(0, 16000) });
        } catch (e) {
          if (name !== "web_search" && name !== "read_page") emit({ t: "tool_result", name, summary: `failed: ${e.message}` });
          return reply({ error: String(e.message || e) });
        }
      }),
    );
    contents.push({ role: "user", parts: responses });

    if (Date.now() - started > SOFT_LIMIT_MS) {
      emit({ t: "status", msg: "Time budget reached — writing up what was found." });
      break;
    }
  }

  // ---------- Phase 2: write the guide ----------
  emit({ t: "status", msg: "Writing the guide…" });
  const ledgerText = [
    "Ledger of what you actually did (from the tool log):",
    "Pages read — each must be in evidence[]:", ...ledger.read.map((x) => "- " + x),
    "Search results seen — add the ones you relied on to evidence[]:", ...[...new Set(ledger.seen)].slice(0, 25).map((x) => "- " + x),
    "Probes run — each must be in probes[] with what was observed:", ...ledger.probes.map((x) => "- " + x),
  ].join("\n");
  const minimums = "Minimums: at least 4 steps (registration through testing the Composio connection), at least 2 nuances, agent_split with at least 3 items on each side, and at least 2 uncertain[] items (you did not register a real app or complete a real consent flow, so say what that leaves unverified).";
  contents.push({ role: "user", parts: [{ text: WRITE_INSTRUCTIONS + "\n\n" + minimums + "\n\n" + ledgerText }] });
  let useSchema = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (Date.now() - started > HARD_LIMIT_MS) throw new Error("Ran out of time before the guide was finished.");
    let res;
    try {
      res = await call(contents, {
        systemInstruction: system,
        responseMimeType: "application/json",
        ...(useSchema ? { responseJsonSchema: GUIDE_SCHEMA } : {}),
      }, WRITE_TIMEOUT_MS);
    } catch (err) {
      // Some models reject large/complex schemas: fall back to plain JSON mode (we validate anyway).
      if (useSchema && err?.status === 400) { useSchema = false; attempt--; continue; }
      throw err;
    }
    const content = res.candidates?.[0]?.content;
    const raw = (content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join("");
    let guide = null;
    let errors;
    try {
      guide = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      if (guide && guide.guide && !guide.app) guide = guide.guide;
      errors = validateGuide(guide);
      if (!errors.length) {
        if (guide.steps.length < 4) errors.push(`steps: only ${guide.steps.length}; write at least 4`);
        if (guide.uncertain.length < 2) errors.push("uncertain: list at least 2 things you could not verify");
        if (guide.probes.length < Math.min(ledger.probes.length, 6)) errors.push(`probes: you ran ${ledger.probes.length} probes but listed ${guide.probes.length}; include every probe from the ledger`);
        if (guide.agent_split.agent_can.length < 3 || guide.agent_split.you_must.length < 3) errors.push("agent_split: at least 3 items on each side");
        if (attempt === 2) errors = errors.filter((e) => !/^(steps|uncertain|probes|agent_split):/.test(e)); // don't fail a usable guide on style minimums
      }
    } catch (e) {
      errors = [`Not valid JSON: ${e.message}`];
    }
    if (!errors.length) {
      guide.meta = {
        ...(guide.meta || {}),
        generated_by: `live agent (${usage.model}, free tier)`,
        generated_at: new Date().toISOString(),
        run: { seconds: Math.round((Date.now() - started) / 1000), ...usage },
      };
      emit({ t: "guide", guide });
      emit({ t: "done", seconds: guide.meta.run.seconds, usage });
      return guide;
    }
    emit({ t: "status", msg: `Guide failed validation (${errors.length} issue${errors.length > 1 ? "s" : ""}) — agent is fixing it` });
    if (content) contents.push(content);
    contents.push({ role: "user", parts: [{ text: "Fix these problems and output the complete corrected JSON:\n" + errors.slice(0, 40).join("\n") }] });
  }
  throw new Error("The agent could not produce a valid guide.");
}
