// Custom tools the live agent can call. They run on our server, not the model provider's.
// Every probe is a plain unauthenticated GET/POST with a fake client id: it proves
// what an endpoint does with an unknown app, never anything about a real account.

import dns from "node:dns/promises";
import net from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIRECTORY = JSON.parse(
  readFileSync(path.join(here, "..", "public", "data", "composio-directory.json"), "utf8"),
);

export const PROBE_CLIENT_ID = "composio-readiness-probe";
export const COMPOSIO_CALLBACK = "https://backend.composio.dev/api/v3/toolkits/auth/callback";
const UA = "oauth-readiness-probe/1.0 (+https://github.com/; research tool, unauthenticated)";
const TIMEOUT_MS = 9000;
const MAX_BYTES = 400_000;

// ---------- SSRF guard ----------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224
    );
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") ||
    v.startsWith("fe80") || v.startsWith("::ffff:127.") || v.startsWith("::ffff:10.") ||
    v.startsWith("::ffff:192.168.");
}

async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error(`Not a valid URL: ${raw}`); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Only http(s) URLs can be probed");
  if (u.port && !["80", "443"].includes(u.port)) throw new Error("Only ports 80/443 can be probed");
  if (u.username || u.password) throw new Error("URLs with credentials are not allowed");
  const host = u.hostname;
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) {
    throw new Error("Internal hostnames are not allowed");
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error("Host resolves to a private address");
  }
  return u;
}

// ---------- HTML -> text ----------
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  while (total < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  try { await reader.cancel(); } catch {}
  return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

const LOGIN_HINTS = /(sign in|log in|login|signin|password|continue with google|single sign-on|sso)/i;

/** GET/POST a URL, following redirects by hand (each hop re-checked), and report what happened. */
export async function httpProbe({ url, method = "GET", form, max_chars = 2500 }) {
  const hops = [];
  let current = url;
  let res;
  let body = "";
  for (let i = 0; i < 6; i++) {
    await assertPublicUrl(current);
    const init = {
      method: i === 0 ? method : "GET",
      redirect: "manual",
      headers: { "user-agent": UA, accept: "text/html,application/json;q=0.9,*/*;q=0.5" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    };
    if (i === 0 && method === "POST" && form) {
      init.body = new URLSearchParams(form).toString();
      init.headers["content-type"] = "application/x-www-form-urlencoded";
    }
    res = await fetch(current, init);
    const loc = res.headers.get("location");
    hops.push({ status: res.status, url: current, location: loc || undefined });
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      try { await res.body?.cancel(); } catch {}
      continue;
    }
    body = await readCapped(res);
    break;
  }
  const ctype = res?.headers.get("content-type") || "";
  const isHtml = ctype.includes("html");
  const title = isHtml ? (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").trim() : "";
  const text = isHtml ? htmlToText(body) : body;
  const finalUrl = hops[hops.length - 1]?.url;
  return {
    final_status: res?.status,
    final_url: finalUrl,
    redirect_chain: hops,
    content_type: ctype,
    title,
    looks_like_login_page: isHtml && (LOGIN_HINTS.test(title) || /login|signin|sign-in|auth/i.test(new URL(finalUrl).pathname + new URL(finalUrl).hostname)),
    excerpt: text.slice(0, Math.min(Number(max_chars) || 2500, 12000)),
    truncated: text.length > (Number(max_chars) || 2500),
  };
}

/** Try the standard discovery documents for an issuer / domain. */
export async function oauthDiscovery({ issuer }) {
  let base = issuer.trim();
  if (!/^https?:\/\//.test(base)) base = "https://" + base;
  base = base.replace(/\/+$/, "");
  const candidates = [
    `${base}/.well-known/openid-configuration`,
    `${base}/.well-known/oauth-authorization-server`,
  ];
  const results = [];
  for (const url of candidates) {
    try {
      await assertPublicUrl(url);
      const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const raw = await readCapped(res);
      let json = null;
      try { json = JSON.parse(raw); } catch {}
      if (res.ok && json && (json.authorization_endpoint || json.issuer)) {
        const pick = (k) => json[k];
        results.push({
          url, status: res.status, found: true,
          issuer: pick("issuer"),
          authorization_endpoint: pick("authorization_endpoint"),
          token_endpoint: pick("token_endpoint"),
          registration_endpoint: pick("registration_endpoint") || null,
          code_challenge_methods_supported: pick("code_challenge_methods_supported") || null,
          grant_types_supported: pick("grant_types_supported") || null,
          scopes_supported: (pick("scopes_supported") || []).slice(0, 40),
          token_endpoint_auth_methods_supported: pick("token_endpoint_auth_methods_supported") || null,
        });
      } else {
        results.push({ url, status: res.status, found: false, excerpt: raw.slice(0, 200) });
      }
    } catch (e) {
      results.push({ url, found: false, error: String(e.message || e) });
    }
  }
  const hit = results.find((r) => r.found);
  return {
    discovered: Boolean(hit),
    dynamic_client_registration: Boolean(hit?.registration_endpoint),
    note: hit?.registration_endpoint
      ? "A registration_endpoint is advertised: an agent may be able to register a client programmatically (RFC 7591), subject to the provider's policy."
      : "No dynamic client registration endpoint advertised; a human registers the app in the provider's console.",
    attempts: results,
  };
}

/** Send a real authorization request with a fake client id and Composio's callback. */
export async function probeAuthorize({ authorize_url, scope, extra_params }) {
  const u = new URL(authorize_url);
  u.searchParams.set("client_id", PROBE_CLIENT_ID);
  u.searchParams.set("redirect_uri", COMPOSIO_CALLBACK);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", "probe");
  if (scope) u.searchParams.set("scope", scope);
  for (const [k, v] of Object.entries(extra_params || {})) u.searchParams.set(k, String(v));
  const r = await httpProbe({ url: u.toString(), max_chars: 1500 });
  return { request: u.toString(), ...r };
}

// ---------- Composio directory ----------
const norm = (s) => String(s || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[^a-z0-9]/g, "");

// "https://app.hubspot.com/x" -> "hubspot", "notion.so" -> "notion", "Google Sheets" -> "googlesheets"
export function queryToName(query) {
  let s = String(query || "").trim().toLowerCase();
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/.test(s.replace(/^https?:\/\//, ""))) {
    const host = s.replace(/^https?:\/\//, "").split("/")[0].replace(/^www\./, "");
    const labels = host.split(".");
    const twoPartTld = labels.length > 2 && labels[labels.length - 2].length <= 3; // co.uk, com.au
    s = labels[labels.length - (twoPartTld ? 3 : 2)] || labels[0];
  }
  return s;
}

export function findToolkit(query) {
  const q = norm(queryToName(query));
  const all = [
    ...DIRECTORY.managed.map((r) => ({ ...r, managed: true })),
    ...DIRECTORY.byo.map((r) => ({ ...r, managed: false })),
  ];
  const exact = all.filter((r) => norm(r.name) === q || norm(r.slug) === q);
  if (exact.length) return exact;
  return all.filter((r) => norm(r.name).startsWith(q) || norm(r.slug).startsWith(q)).slice(0, 8);
}

/** Look the app up in Composio's managed-auth directory and read its toolkit page. */
export async function composioLookup({ query }) {
  const matches = findToolkit(query);
  if (!matches.length) {
    return {
      in_directory: false,
      note: "Not found in Composio's managed-auth directory (OAuth toolkits only). Either Composio has no toolkit for it, it is not OAuth, or the name differs — try the vendor's product name.",
      directory_source: DIRECTORY.source,
    };
  }
  const best = matches[0];
  let page = null;
  try {
    const res = await fetch(best.page, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const md = await readCapped(res);
    const header = md.split("## ")[1] ? md.slice(0, md.indexOf("## ")) : md.slice(0, 1500);
    const faqStart = md.indexOf("## Frequently Asked Questions");
    const faq = faqStart >= 0 ? md.slice(faqStart, faqStart + 7000) : "";
    const callbacks = [...new Set(md.match(/https:\/\/backend\.composio\.dev\/api\/[a-z0-9./_-]+/gi) || [])];
    page = {
      url: best.page,
      header: header.replace(/^---[\s\S]*?---/, "").trim().slice(0, 1500),
      callback_urls_on_page: callbacks,
      setup_faq_excerpt: faq.replace(/!\[[^\]]*\]\([^)]*\)/g, "").slice(0, 6000),
    };
  } catch (e) {
    page = { url: best.page, error: String(e.message || e) };
  }
  return {
    in_directory: true,
    toolkit: { name: best.name, slug: best.slug, managed_oauth: best.managed },
    other_matches: matches.slice(1, 5).map((m) => `${m.name} (${m.slug}, ${m.managed ? "managed" : "bring your own"})`),
    directory_source: DIRECTORY.source,
    default_callback_url: COMPOSIO_CALLBACK,
    toolkit_page: page,
  };
}

// ---------- web search + page reading (Tavily; keyless by default, free key optional) ----------
function tavilyHeaders() {
  const h = { "content-type": "application/json" };
  if (process.env.TAVILY_API_KEY) h.authorization = `Bearer ${process.env.TAVILY_API_KEY}`;
  else h["x-tavily-access-mode"] = "keyless";
  return h;
}

export async function webSearch({ query, max_results = 5 }) {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: tavilyHeaders(),
    body: JSON.stringify({ query: String(query).slice(0, 300), max_results: Math.min(Number(max_results) || 5, 8), search_depth: "basic" }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`search failed (${res.status}${res.status === 429 ? ": free search limit reached" : ""})`);
  const data = await res.json();
  return {
    query,
    results: (data.results || []).map((r) => ({ title: r.title, url: r.url, snippet: String(r.content || "").slice(0, 700) })),
  };
}

/** Read a page as clean text. Tavily Extract first (handles JS-rendered docs), plain fetch as fallback. */
export async function readPage({ url, max_chars = 9000 }) {
  await assertPublicUrl(url);
  const cap = Math.min(Number(max_chars) || 9000, 15000);
  try {
    const res = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: tavilyHeaders(),
      body: JSON.stringify({ urls: [url] }),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) {
      const data = await res.json();
      const r = (data.results || [])[0];
      if (r?.raw_content && r.raw_content.length > 200) {
        return { url, via: "extract", text: r.raw_content.slice(0, cap), truncated: r.raw_content.length > cap };
      }
    }
  } catch {}
  const probe = await httpProbe({ url, max_chars: cap });
  return { url, via: "fetch", status: probe.final_status, final_url: probe.final_url, text: probe.excerpt, truncated: probe.truncated };
}

// ---------- tool definitions for the model ----------
export const CUSTOM_TOOLS = [
  {
    name: "web_search",
    description: "Search the web. Returns titles, URLs and snippets. Use it to find the provider's official developer docs and recent policy changes.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" }, max_results: { type: "integer", description: "1-8, default 5" } },
      required: ["query"],
    },
  },
  {
    name: "read_page",
    description: "Read a web page as clean text (works on most JavaScript-rendered docs). Use it on official docs you need to quote or verify.",
    input_schema: {
      type: "object",
      properties: { url: { type: "string" }, max_chars: { type: "integer", description: "default 9000, max 15000" } },
      required: ["url"],
    },
  },
  {
    name: "composio_lookup",
    description:
      "Look up an app in Composio's managed-OAuth directory (1,089 OAuth toolkits) and read its Composio toolkit page: whether Composio provides a managed OAuth app, the auth schemes, the callback URL and default scopes Composio uses, and any setup FAQ. Call this first.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "App name, slug or domain, e.g. 'Gmail', 'hubspot', 'notion.so'" } },
      required: ["query"],
    },
  },
  {
    name: "oauth_discovery",
    description:
      "Fetch /.well-known/openid-configuration and /.well-known/oauth-authorization-server for an issuer or auth domain. Reports endpoints, PKCE support and whether dynamic client registration (an agent registering the app itself) is advertised. This is a live test; cite it as a probe.",
    input_schema: {
      type: "object",
      properties: { issuer: { type: "string", description: "Issuer URL or auth domain, e.g. https://accounts.google.com" } },
      required: ["issuer"],
    },
  },
  {
    name: "probe_authorize",
    description:
      "Send a real OAuth authorization request to the provider's authorize endpoint using a fake client_id and Composio's callback URL, then report the status codes, redirect chain and page text. Shows whether the endpoint exists and how it treats an unregistered client (error code / message). Cite it as a probe; do not overclaim.",
    input_schema: {
      type: "object",
      properties: {
        authorize_url: { type: "string", description: "The provider's authorization endpoint, without query string" },
        scope: { type: "string", description: "Space-separated scopes to request" },
        extra_params: { type: "object", description: "Extra query params, e.g. {\"code_challenge\":\"x\",\"code_challenge_method\":\"plain\"}" },
      },
      required: ["authorize_url"],
    },
  },
  {
    name: "http_probe",
    description:
      "GET (or form-POST) any public URL, following redirects, and report status codes, redirect chain, whether it lands on a login page, and a text excerpt. Use it to check developer consoles (login wall?), token endpoint error formats (POST a bogus code), or to read a docs page when you need raw text. Cite as a probe.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string" },
        method: { type: "string", enum: ["GET", "POST"] },
        form: { type: "object", description: "For POST: form fields (never real credentials)" },
        max_chars: { type: "integer", description: "Excerpt length, default 2500, max 12000" },
      },
      required: ["url"],
    },
  },
];

export async function runCustomTool(name, input) {
  switch (name) {
    case "web_search": return webSearch(input);
    case "read_page": return readPage(input);
    case "composio_lookup": return composioLookup(input);
    case "oauth_discovery": return oauthDiscovery(input);
    case "probe_authorize": return probeAuthorize(input);
    case "http_probe": return httpProbe(input);
    default: throw new Error(`Unknown tool ${name}`);
  }
}
