// POST /api/generate  { "app": "Notion" }  ->  NDJSON stream of progress events,
// ending with {"t":"guide",...} or {"t":"error",...}.
// Works as a Vercel Node function and from scripts/dev-server.js locally.

// The agent is loaded on first use, so a load failure is reported instead of crashing the function.
let agentModule;
async function loadAgent() {
  agentModule ||= await import("../lib/agent.js");
  return agentModule.researchApp;
}

export const config = { maxDuration: 300 };

// Best-effort abuse limits (per warm instance). Put a spend limit on the API key too.
const PER_IP_PER_HOUR = Number(process.env.RATE_PER_IP_PER_HOUR || 6);
const hits = new Map();
const cache = new Map(); // normalized query -> { guide, at }
const CACHE_MS = 6 * 60 * 60 * 1000;

function clientIp(req) {
  return (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "?";
}

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (list.length >= PER_IP_PER_HOUR) return true;
  list.push(now);
  hits.set(ip, list);
  return false;
}

async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return {}; }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("allow", "POST");
    return res.end("POST only");
  }
  const body = await readJson(req);
  const app = String(body.app || "").trim().slice(0, 120);
  const send = (obj) => res.write(JSON.stringify(obj) + "\n");

  res.statusCode = 200;
  res.setHeader("content-type", "application/x-ndjson; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-accel-buffering", "no");

  if (!app || !/^[\p{L}\p{N} .,&()'’\-_/:+]+$/u.test(app)) {
    send({ t: "error", msg: "Enter an app name or website (letters, numbers, dots, dashes)." });
    return res.end();
  }
  if (process.env.ACCESS_CODE && body.code !== process.env.ACCESS_CODE) {
    send({ t: "error", msg: "This deployment needs an access code for live generation." });
    return res.end();
  }
  if (!process.env.GEMINI_API_KEY) {
    send({ t: "error", msg: "Live generation is not configured on this deployment (no GEMINI_API_KEY). The library guides still work." });
    return res.end();
  }

  const key = app.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS && !body.fresh) {
    send({ t: "status", msg: "Served from this server's recent results (generated " + new Date(hit.at).toISOString() + ")" });
    send({ t: "guide", guide: hit.guide });
    send({ t: "done", cached: true });
    return res.end();
  }
  if (limited(clientIp(req))) {
    send({ t: "error", msg: `Limit reached (${PER_IP_PER_HOUR} live guides per hour from one address). Try again later.` });
    return res.end();
  }

  const controller = new AbortController();
  res.on("close", () => { if (!res.writableEnded) controller.abort(); });
  const heartbeat = setInterval(() => send({ t: "ping" }), 15000);
  try {
    const researchApp = await loadAgent();
    const guide = await researchApp(app, send, { signal: controller.signal });
    cache.set(key, { guide, at: Date.now() });
  } catch (e) {
    if (!controller.signal.aborted) send({ t: "error", msg: String(e.message || e) });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
}
