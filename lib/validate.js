// Minimal JSON-Schema subset validator (type, enum, required, properties, items,
// minItems, maxItems) + guide-specific checks (evidence ids must exist).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
export const GUIDE_SCHEMA = JSON.parse(readFileSync(path.join(here, "..", "schema", "guide.schema.json"), "utf8"));

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (Number.isInteger(v)) return "integer";
  return typeof v;
}

function check(schema, value, at, errors) {
  if (!schema) return;
  if (schema.type) {
    const types = [].concat(schema.type);
    const t = typeOf(value);
    const ok = types.some((x) => x === t || (x === "number" && t === "integer"));
    if (!ok) { errors.push(`${at}: expected ${types.join("|")}, got ${t}`); return; }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${at}: must be one of ${schema.enum.join(", ")} (got ${JSON.stringify(value)})`);
  }
  if (typeOf(value) === "object") {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${at}.${k}: required`);
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in value) check(sub, value[k], `${at}.${k}`, errors);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${at}: at most ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => check(schema.items, v, `${at}[${i}]`, errors));
  }
}

export function validateGuide(guide) {
  const errors = [];
  check(GUIDE_SCHEMA, guide, "guide", errors);
  if (errors.length) return errors;

  const ids = new Set([...guide.evidence.map((e) => e.id), ...guide.probes.map((p) => p.id)]);
  const walk = (v, at) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k === "evidence" && Array.isArray(x) && x.every((e) => typeof e === "string")) {
          for (const id of x) if (!ids.has(id)) errors.push(`${at}.evidence: unknown id "${id}" (define it in evidence[] or probes[])`);
        } else walk(x, `${at}.${k}`);
      }
    }
  };
  for (const k of Object.keys(guide)) if (k !== "evidence" && k !== "probes") walk(guide[k], `guide.${k}`);

  const ms = guide.milestones.map((m) => m.id).sort().join(",");
  if (ms !== "production,test") errors.push(`guide.milestones: need exactly one "test" and one "production" (got ${ms})`);
  return errors;
}
