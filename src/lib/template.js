"use strict";
/**
 * subconverter template (an INI-style file, conventionally named .toml).
 *
 * Model: an ordered list of lines. Each line becomes an item:
 *   - ruleset : `surge_ruleset=Group,SOURCE`   (SOURCE = rules/<name>.list, URL or `[]RULE`)
 *   - group   : `custom_proxy_group=Name`type`members...`
 *   - raw     : anything else (comment, blank, key=value, [section])
 * Rulesets/groups commented out with `;` are items with enabled=false.
 * Serializing from the fields reproduces the original text byte for byte; a
 * line that would not round-trip exactly is kept as `raw`.
 *
 * Local rule lists are referenced in a portable form, `rules/<name>.list`.
 * renderTemplate() rewrites them to an internal URL at conversion time.
 */

const BUILTIN_TARGETS = new Set(["DIRECT", "REJECT", "REJECT-TINYGIF", "PASS", "REJECT-DROP"]);
const TIMED_TYPES = new Set(["url-test", "fallback", "load-balance", "smart"]);
const GROUP_TYPES = ["select", "url-test", "fallback", "load-balance", "relay", "smart"];
const LOCAL_PREFIX = "rules/";
const LOCAL_RE = /^((?:[a-z][a-z0-9-]*:)?)rules\/([^/\\,?#]+\.list)(,.*)?$/i;

function detectEol(text) {
  return /\r\n/.test(text) ? "\r\n" : "\n";
}

function parseRulesetBody(body) {
  const i = body.indexOf(",");
  if (i === -1) return null;
  return { group: body.slice(0, i), source: body.slice(i + 1) };
}

function parseGroupBody(body) {
  const parts = body.split("`");
  if (parts.length < 2) return null;
  const name = parts[0];
  const type = parts[1];
  let rest = parts.slice(2);
  let trailing = false;
  if (rest.length && rest[rest.length - 1] === "") {
    trailing = true;
    rest = rest.slice(0, -1);
  }
  let url = null;
  let interval = null;
  if (TIMED_TYPES.has(type) && rest.length >= 2 && /^https?:\/\//i.test(rest[rest.length - 2])) {
    url = rest[rest.length - 2];
    interval = rest[rest.length - 1];
    rest = rest.slice(0, -2);
  }
  return { name, type, members: rest, url, interval, trailing };
}

function serializeItem(it) {
  if (it.kind === "raw") return it.raw;
  const prefix = (it.enabled ? "" : it.commentPrefix || ";") + (it.lead || "");
  if (it.kind === "ruleset") return `${prefix}surge_ruleset=${it.group},${it.source}`;
  if (it.kind === "group") {
    const parts = [it.name, it.type, ...(it.members || [])];
    if (it.url != null && it.url !== "") parts.push(it.url, it.interval ?? "");
    return `${prefix}custom_proxy_group=${parts.join("`")}${it.trailing ? "`" : ""}`;
  }
  return it.raw || "";
}

function parseLine(line) {
  const m = line.match(/^(;+|#+)?(\s*)(surge_ruleset|ruleset|custom_proxy_group)=(.*)$/);
  if (m) {
    const enabled = !m[1];
    const key = m[3];
    let item = null;
    if (key === "surge_ruleset") {
      const b = parseRulesetBody(m[4]);
      if (b) item = { kind: "ruleset", ...b };
    } else if (key === "custom_proxy_group") {
      const b = parseGroupBody(m[4]);
      if (b) item = { kind: "group", ...b };
    }
    if (item) {
      item.enabled = enabled;
      if (!enabled) item.commentPrefix = m[1];
      if (m[2]) item.lead = m[2];
      if (serializeItem(item) === line) return item;
    }
  }
  return { kind: "raw", raw: line };
}

function parseTemplate(text) {
  const eol = detectEol(text);
  const bom = text.charCodeAt(0) === 0xfeff;
  const body = bom ? text.slice(1) : text;
  const lines = body.split(/\r?\n/);
  return { eol, bom, items: lines.map(parseLine) };
}

function serializeTemplate(doc) {
  const text = doc.items.map(serializeItem).join(doc.eol || "\n");
  return (doc.bom ? "﻿" : "") + text;
}

/** File name of the local rule list a ruleset source points to, or null. */
function localListName(source) {
  const m = LOCAL_RE.exec(String(source || ""));
  return m ? m[2] : null;
}

function localRef(name) {
  return LOCAL_PREFIX + name;
}

/**
 * Template as subconverter should see it: every local `rules/<name>.list`
 * source (in surge_ruleset= or ruleset= lines) becomes
 * `<internalBase>/internal/rules/<name>`. Everything else is untouched.
 */
function renderTemplate(text, internalBase) {
  const base = String(internalBase).replace(/\/+$/, "");
  return String(text).replace(/^(\s*(?:surge_ruleset|ruleset)=[^,\r\n]*,)([^\r\n]*)$/gm, (line, head, source) => {
    const m = LOCAL_RE.exec(source);
    if (!m) return line;
    return `${head}${m[1]}${base}/internal/rules/${encodeURIComponent(m[2])}${m[3] || ""}`;
  });
}

/**
 * Check references.
 * @param {object} doc parsed template
 * @param {object} [opts] { ruleFiles: Set<string> names of existing .list files,
 *   providers: [{ name, enabled }] configured providers (for auto provider groups) }
 */
function validateTemplate(doc, opts = {}) {
  const SH = require("../../public/shared.js");
  const errors = [];
  const warnings = [];
  const info = SH.autoInfo(doc);
  const providers = opts.providers || null;
  const providerState = name => (providers ? providers.find(p => p.name === name) : { name, enabled: true });
  const groups = doc.items.filter(i => i.kind === "group" && i.enabled && !SH.isProviderTemplate(i));
  if (doc.items.filter(i => i.kind === "group" && i.enabled && SH.isProviderTemplate(i)).length > 1) {
    errors.push("There is more than one provider group line ({provider}); keep one");
  }
  const names = new Map();
  groups.forEach(g => names.set(g.name, (names.get(g.name) || 0) + 1));
  for (const [n, c] of names) if (c > 1) errors.push(`Duplicate group "${n}"`);

  /** Existing group (or a provider group of a configured provider). Warns about inactive providers. */
  const exists = (n, line, where) => {
    if (names.has(n) || BUILTIN_TARGETS.has(n)) return true;
    const p = SH.providerOfGroup(info.pattern, n);
    if (p == null) return false;
    const st = providerState(p);
    if (!st) { warnings.push(`Line ${line}: ${where} provider group "${n}", but there is no provider ${p}; it is left out`); return true; }
    if (st.enabled === false) warnings.push(`Line ${line}: ${where} "${n}", whose provider is inactive; it is left out until the provider is active`);
    return true;
  };
  const seenSources = new Map();

  doc.items.forEach((it, idx) => {
    const line = idx + 1;
    if (it.kind === "ruleset" && it.enabled) {
      if (!exists(it.group, line, "ruleset points to")) errors.push(`Line ${line}: ruleset points to a group that does not exist, "${it.group}"`);
      const key = it.group + "|" + it.source;
      if (seenSources.has(key)) warnings.push(`Line ${line}: duplicate ruleset (same as line ${seenSources.get(key)})`);
      else seenSources.set(key, line);
      const file = localListName(it.source);
      if (opts.ruleFiles && file && !opts.ruleFiles.has(file)) {
        const ci = [...opts.ruleFiles].find(f => f.toLowerCase() === file.toLowerCase());
        warnings.push(
          `Line ${line}: rule list "${file}" does not exist` +
            (ci ? ` (there is "${ci}"; names are case-sensitive)` : "")
        );
      }
      if (!file && !/^\[\]/.test(it.source) && !/^([a-z][a-z0-9-]*:)?https?:\/\//i.test(it.source)) {
        warnings.push(`Line ${line}: source "${it.source}" is not a local list (rules/<name>.list), a URL or an inline rule ([]...)`);
      }
    }
    if (it.kind === "group" && it.enabled) {
      if (!GROUP_TYPES.includes(it.type)) warnings.push(`Line ${line}: unknown group type "${it.type}" in "${it.name}"`);
      if (TIMED_TYPES.has(it.type) && !it.url) warnings.push(`Line ${line}: ${it.type} group "${it.name}" has no test URL/interval`);
      for (const m of it.members) {
        if (SH.parseProvidersToken(m)) {
          if (!info.pattern) warnings.push(`Line ${line}: "${it.name}" uses []@providers but there is no provider group line ({provider})`);
          continue;
        }
        if (m === SH.ALL_MEMBER || m === SH.PROVIDER_MEMBER) continue;
        if (m.startsWith("[]")) {
          const ref = m.slice(2);
          if (!exists(ref, line, `group "${it.name}" references`)) errors.push(`Line ${line}: group "${it.name}" references "[]${ref}", which does not exist`);
          if (ref === it.name) errors.push(`Line ${line}: group "${it.name}" references itself`);
        } else if (!m.startsWith("!!")) {
          try { new RegExp(m.replace(/^\(\?i\)/, "")); } catch {
            warnings.push(`Line ${line}: possibly invalid regex in "${it.name}": ${m}`);
          }
        }
      }
    }
  });

  const rs = doc.items.filter(i => i.kind === "ruleset" && i.enabled);
  const finalIdx = rs.findIndex(r => /^\[\](FINAL|MATCH)\b/.test(r.source));
  if (finalIdx === -1) warnings.push("There is no []FINAL ruleset; traffic that matches nothing has no group");
  else if (finalIdx !== rs.length - 1) warnings.push("There are rulesets after []FINAL; they will never be used");

  return { errors, warnings };
}

module.exports = {
  BUILTIN_TARGETS,
  GROUP_TYPES,
  TIMED_TYPES,
  LOCAL_PREFIX,
  parseTemplate,
  serializeTemplate,
  serializeItem,
  parseLine,
  validateTemplate,
  localListName,
  localRef,
  renderTemplate
};
