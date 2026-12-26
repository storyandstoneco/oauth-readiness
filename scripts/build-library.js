// Copy validated guides to public/ and write the library index the UI loads.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import { validateGuide } from "../lib/validate.js";
const src = new URL("../data/guides/", import.meta.url);
const out = new URL("../public/data/guides/", import.meta.url);
mkdirSync(out, { recursive: true });
const index = [];
for (const f of readdirSync(src).filter((f) => f.endsWith(".json")).sort()) {
  const g = JSON.parse(readFileSync(new URL(f, src), "utf8"));
  const errs = validateGuide(g);
  if (errs.length) { console.error(`skip ${f}: ${errs[0]}`); continue; }
  writeFileSync(new URL(f, out), JSON.stringify(g));
  const m = Object.fromEntries(g.milestones.map((x) => [x.id, x]));
  index.push({
    slug: g.app.slug, name: g.app.name, summary: g.app.summary,
    managed: g.composio.managed_oauth, difficulty: g.verdict.difficulty, headline: g.verdict.headline,
    test: m.test, production: m.production, confidence: g.confidence,
    sources: g.evidence.length, probes: g.probes.length, gates: g.gates.length,
    verified: existsSync(new URL(`../data/verification/${f}`, import.meta.url)),
  });
}
const vsrc = new URL("../data/verification/", import.meta.url), vout = new URL("../public/data/verification/", import.meta.url);
mkdirSync(vout, { recursive: true });
if (existsSync(vsrc)) for (const f of readdirSync(vsrc).filter((f) => f.endsWith(".json"))) copyFileSync(new URL(f, vsrc), new URL(f, vout));
const order = { easy: 0, moderate: 1, hard: 2, gated: 3 };
index.sort((a, b) => order[a.difficulty] - order[b.difficulty] || a.name.localeCompare(b.name));
writeFileSync(new URL("../public/data/library.json", import.meta.url), JSON.stringify({ built: new Date().toISOString(), guides: index }, null, 1));
console.log(`library.json: ${index.length} guides`);
