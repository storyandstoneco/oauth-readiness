// Validate every library guide against the schema + evidence-id rules.
import { readdirSync, readFileSync } from "node:fs";
import { validateGuide } from "../lib/validate.js";
const dir = new URL("../data/guides/", import.meta.url);
let bad = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  const g = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
  const errs = validateGuide(g);
  const claims = JSON.stringify(g).match(/"evidence":\[\]/g)?.length || 0;
  console.log(`${errs.length ? "✗" : "✓"} ${f.padEnd(18)} sources=${g.evidence?.length} probes=${g.probes?.length} inferred-claims=${claims}`);
  errs.slice(0, 15).forEach((e) => console.log("    " + e));
  if (errs.length) bad++;
}
process.exit(bad ? 1 : 0);
