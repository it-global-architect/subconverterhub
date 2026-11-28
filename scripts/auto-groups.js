#!/usr/bin/env node
"use strict";
/**
 * Convert a template to auto-managed provider groups.
 *
 *   node scripts/auto-groups.js [--data DIR] [--write] [--pattern "✔️ {provider}"] [--all "🌍 ALL Servers Auto"]
 *
 * Without --write it only prints what would change. With --write, template.toml (and
 * providers.yaml, when a provider group had its own health-check settings) are saved
 * with a backup. Safe to run twice: an already converted template is left alone.
 */
const store = require("../src/lib/store");
const tpl = require("../src/lib/template");
const { migrateTemplate } = require("../src/lib/autogroups");

const args = process.argv.slice(2);
const opt = k => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
const env = { ...process.env };
if (opt("--data")) env.DATA_DIR = opt("--data");
const p = store.resolvePaths(env);

const text = store.readIfExists(p.templateFile);
if (text == null) { console.error(`No template at ${p.templateFile}`); process.exit(1); }
const cfg = store.loadProviders(p);
const doc = tpl.parseTemplate(text);
let result;
try {
  result = migrateTemplate(doc, Object.keys(cfg.providers), { pattern: opt("--pattern") || undefined, allName: opt("--all") || undefined });
} catch (e) {
  console.error("Not converted: " + e.message);
  process.exit(1);
}
if (!result.changes.length) { console.log("Nothing to change: the template already uses auto groups."); process.exit(0); }
console.log("Changes:");
for (const c of result.changes) console.log("  - " + c);
const out = tpl.serializeTemplate(doc);
const v = tpl.validateTemplate(tpl.parseTemplate(out), {
  ruleFiles: new Set(store.listFiles(p.rulesDir, [".list"])),
  providers: Object.entries(cfg.providers).map(([name, v]) => ({ name, enabled: v.enabled !== false }))
});
for (const e of v.errors) console.log("  error: " + e);
for (const w of v.warnings) console.log("  warning: " + w);
if (Object.keys(result.overrides).length) console.log("Per-provider health checks kept in providers.yaml: " + JSON.stringify(result.overrides));
if (!args.includes("--write")) { console.log("Dry run. Add --write to save (a backup is made first)."); process.exit(0); }
if (v.errors.length) { console.error("Not saved: the converted template has errors."); process.exit(1); }
console.log(store.save(p, p.templateFile, out).changed ? "template.toml saved" : "template.toml unchanged");
if (Object.keys(result.overrides).length) {
  for (const [name, o] of Object.entries(result.overrides)) Object.assign(cfg.providers[name], JSON.parse(JSON.stringify(o)));
  store.saveProviders(p, cfg);
  console.log("providers.yaml saved");
}
