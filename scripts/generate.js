// Generate library guides with the same live agent the website uses.
//   node --env-file=.env scripts/generate.js "Notion" "HubSpot" ...
// Writes data/guides/<slug>.json; then run `npm run build:library`.
// To grow the library toward 100, feed it names from public/data/composio-directory.json.
import { writeFileSync } from "node:fs";
import { researchApp } from "../lib/agent.js";

const apps = process.argv.slice(2);
if (!apps.length) { console.error('usage: node scripts/generate.js "App name" [...]'); process.exit(1); }
for (const app of apps) {
  const t0 = Date.now();
  process.stdout.write(`\n▶ ${app}\n`);
  try {
    const guide = await researchApp(app, (e) => {
      if (e.t === "search") console.log(`  search: ${e.query}`);
      else if (e.t === "fetch") console.log(`  read:   ${e.url}`);
      else if (e.t === "tool") console.log(`  probe:  ${e.name} ${e.input.query || e.input.issuer || e.input.authorize_url || e.input.url || ""}`);
      else if (e.t === "tool_result") console.log(`          ↳ ${e.summary}`);
      else if (e.t === "status") console.log(`  ${e.msg}`);
    });
    const slug = guide.app.slug.toLowerCase().replace(/[^a-z0-9-]/g, "");
    guide.meta.generated_by = guide.meta.generated_by.replace("live agent", "library batch (live agent)");
    writeFileSync(new URL(`../data/guides/${slug}.json`, import.meta.url), JSON.stringify(guide, null, 2));
    console.log(`✓ ${slug}.json — ${guide.verdict.difficulty}, ${Math.round((Date.now() - t0) / 1000)}s`);
  } catch (e) {
    console.error(`✗ ${app}: ${e.message}`);
  }
}
