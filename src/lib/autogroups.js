"use strict";
/**
 * Auto-managed groups (see public/shared.js for the template syntax):
 *   - migrateTemplate(): turn a template with hand-written provider groups into the
 *     auto form (one `✔️ {provider}` line, `@all`, `[]@providers` tokens in rule groups);
 *   - renameProvider(): keep explicit `[]✔️ X` references in sync when a provider is
 *     renamed or deleted.
 */
const SH = require("../../public/shared.js");

const DEFAULT_PATTERN = "✔️ {provider}";
const DEFAULT_ALL = "🌍 ALL Servers Auto";

const groups = doc => doc.items.filter(i => i.kind === "group");

/**
 * @param {object} doc parsed template (modified in place)
 * @param {string[]} providerNames every provider in providers.yaml, in order
 * @param {object} [opts] { pattern, allName }
 * @returns {{ changes: string[], overrides: object }} overrides: per-provider test settings
 *   that differed from the shared provider-group line ({ NAME: { testUrl, testInterval } })
 */
function migrateTemplate(doc, providerNames, opts = {}) {
  const pattern = opts.pattern || DEFAULT_PATTERN;
  const allName = opts.allName || DEFAULT_ALL;
  const changes = [];
  const overrides = {};

  // 1. hand-written provider groups -> one template line at the first one's position
  if (!groups(doc).some(g => g.enabled && SH.isProviderTemplate(g))) {
    const own = groups(doc).filter(g => g.enabled && providerNames.includes(SH.providerOfGroup(pattern, g.name)));
    if (own.length) {
      const first = own[0];
      const line = { kind: "group", enabled: true, name: pattern, type: first.type, members: [SH.PROVIDER_MEMBER], url: first.url, interval: first.interval, trailing: false };
      for (const g of own) {
        const p = SH.providerOfGroup(pattern, g.name);
        if (g.type !== line.type || (g.url || "") !== (line.url || "") || (g.interval || "") !== (line.interval || "")) {
          overrides[p] = { testUrl: g.url || undefined, testInterval: g.interval || undefined };
        }
      }
      doc.items.splice(doc.items.indexOf(first), 1, line);
      for (const g of own.slice(1)) doc.items.splice(doc.items.indexOf(g), 1);
      changes.push(`provider groups ${own.map(g => g.name).join(", ")} -> one auto line "${pattern}"`);
    }
  }

  // 2. ALL Servers Auto -> every server
  const all = groups(doc).find(g => g.enabled && g.name === allName);
  if (all && !SH.isAllServers(all)) {
    changes.push(`"${allName}" members ${JSON.stringify(all.members)} -> every server`);
    all.members = [SH.ALL_MEMBER];
  }

  // 3. rule groups: main group, ALL servers and the providers token as options
  const info = SH.autoInfo(doc);
  const cls = SH.classifyGroups(doc);
  for (const g of groups(doc)) {
    if (!g.enabled || !cls.rule.has(g.name)) continue;
    const before = g.members.slice();
    const add = m => { g.members.splice(SH.insertionIndex(g.members, info), 0, m); };
    if (info.mainName && g.name !== info.mainName && !g.members.includes("[]" + info.mainName)) add("[]" + info.mainName);
    if (info.allName && g.name !== info.allName && !g.members.includes("[]" + info.allName)) add("[]" + info.allName);
    if (!g.members.some(m => SH.parseProvidersToken(m))) add(SH.PROVIDERS_TOKEN);
    if (before[0] !== g.members[0]) throw new Error(`Migration would change the first option of "${g.name}"`);
    if (JSON.stringify(before) !== JSON.stringify(g.members)) {
      const added = g.members.filter(m => !before.includes(m));
      changes.push(`"${g.name}": added ${added.join(", ")}`);
    }
  }
  return { changes, overrides };
}

/**
 * Provider renamed (newName) or deleted (newName = null): update explicit
 * references and `except` lists. Returns true when the doc changed.
 */
function renameProvider(doc, oldName, newName) {
  const info = SH.autoInfo(doc);
  if (!info.pattern) return false;
  let changed = false;
  for (const g of groups(doc)) {
    const next = [];
    for (const m of g.members) {
      const tok = SH.parseProvidersToken(m);
      if (tok && tok.except.includes(oldName)) {
        next.push(SH.providersToken(tok.except.flatMap(x => (x === oldName ? (newName ? [newName] : []) : [x]))));
        changed = true;
        continue;
      }
      if (SH.memberProvider(m, info) === oldName) {
        changed = true;
        if (newName) next.push("[]" + SH.providerGroupName(info.pattern, newName));
        continue;
      }
      next.push(m);
    }
    g.members = next;
  }
  for (const r of doc.items) {
    if (r.kind !== "ruleset" || info.defined.has(r.group)) continue;
    if (SH.providerOfGroup(info.pattern, r.group) === oldName && newName) {
      r.group = SH.providerGroupName(info.pattern, newName);
      changed = true;
    }
  }
  return changed;
}

module.exports = { migrateTemplate, renameProvider, DEFAULT_PATTERN, DEFAULT_ALL };
