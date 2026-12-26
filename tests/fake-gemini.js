// Fake Gemini generateContent endpoint for an offline test of the agent loop.
// Call 1 (model A): 429 quota  -> agent must switch to model B
// Call 2: function calls composio_lookup + web_search (stubbed)    Call 3: done_researching
// Call 4: invalid guide JSON (bad enum)                            Call 5: valid guide
import http from "node:http";
import { readFileSync } from "node:fs";
const good = JSON.parse(readFileSync(new URL("../data/guides/github.json", import.meta.url)));
const bad = { ...good, verdict: { ...good.verdict, difficulty: "trivial" } };
export const calls = [];
const reply = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const cand = (parts) => ({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } });
export function start(port) {
  return http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const body = JSON.parse(b || "{}"); calls.push({ url: req.url, body });
      const n = calls.length;
      if (n === 1) return reply(res, 429, { error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } });
      if (n === 2) return reply(res, 200, cand([
        { text: "Checking Composio first.", thoughtSignature: "sig-1" },
        { functionCall: { id: "c1", name: "composio_lookup", args: { query: "GitHub" } } },
        { functionCall: { id: "c2", name: "oauth_discovery", args: { issuer: "https://accounts.google.com" } } },
      ]));
      if (n === 3) return reply(res, 200, cand([{ functionCall: { id: "c3", name: "done_researching", args: { summary: "ok" } } }]));
      if (n === 4) return reply(res, 200, cand([{ text: JSON.stringify(bad) }]));
      return reply(res, 200, cand([{ text: JSON.stringify(good) }]));
    });
  }).listen(port);
}
