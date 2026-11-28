"use strict";
/**
 * Generate a Mihomo (Clash Meta) configuration from provider nodes and a
 * subconverter-style template.
 *
 * Pipeline (same order and semantics as the reference subconverter run with
 * new_name=true&emoji=true&sort=true&udp=true&scv=true&fdn=true):
 *   1. parse every node URI of every active provider (broken ones are skipped)
 *   2. include_remarks / exclude_remarks from the template
 *   3. remove leading emoji, apply template `rename=` rules, add flag emoji
 *   4. stable sort by name (byte order)
 *   5. build proxies: `=` becomes `-`, duplicate names get " 2", " 3"...;
 *      udp: true, skip-cert-verify: true where it applies; deprecated ciphers dropped
 *   6. custom_proxy_group -> proxy-groups (`[]ref`, regex members, `!!` matchers)
 *   7. surge_ruleset -> rules, in template order. Lists become rule-providers
 *      (one RULE-SET line each) or inline rules (mode "inline").
 */
const yaml = require("js-yaml");
const pcre = require("./pcre");
const { parseUri } = require("./uri");
const tpl = require("../template");
const SH = require("../../../public/shared.js");
const rl = require("./rules");

const DEFAULT_OPTIONS = {
  emoji: true,
  sort: true,
  udp: true,
  scv: true,
  fdn: true,
  rules: "providers", // or "inline"
  lazy: true, // Mihomo: url-test/fallback/load-balance groups skip health checks while unused
  providerInterval: 86400
};

const HEADER = {
  port: 7890,
  "socks-port": 7891,
  "allow-lan": true,
  mode: "rule",
  "log-level": "info",
  "external-controller": "127.0.0.1:9090"
};

/** Template settings that are not groups or rulesets. */
function templateSettings(doc) {
  const all = key => doc.items
    .filter(i => i.kind === "raw")
    .map(i => i.raw.match(new RegExp(`^${key}=(.*)$`)))
    .filter(Boolean)
    .map(m => m[1]);
  return {
    include: all("include_remarks").filter(s => s !== ""),
    exclude: all("exclude_remarks").filter(s => s !== ""),
    rename: all("rename").map(s => {
      const i = s.lastIndexOf("@");
      return i === -1 ? null : { match: s.slice(0, i), replace: s.slice(i + 1) };
    }).filter(Boolean),
    emoji: all("emoji").map(s => {
      const i = s.lastIndexOf(",");
      return i === -1 ? null : { match: s.slice(0, i), emoji: s.slice(i + 1) };
    }).filter(Boolean)
  };
}

/** Parse an emoji rules file: lines `regex,emoji` (split at the last comma). */
function parseEmojiRules(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith("#") && !l.startsWith("//"))
    .map(l => {
      const i = l.lastIndexOf(",");
      return i === -1 ? null : { match: l.slice(0, i), emoji: l.slice(i + 1).trim() };
    })
    .filter(r => r && r.match && r.emoji);
}

const TYPE_NAMES = {
  ss: "SS", ssr: "SSR", vmess: "VMESS", trojan: "TROJAN", vless: "VLESS", anytls: "ANYTLS",
  hysteria2: "HYSTERIA2", tuic: "TUIC", http: "HTTP", socks5: "SOCKS5", snell: "SNELL", wireguard: "WIREGUARD"
};

/** `n` matches "n", "a-b", "!n", "!a-b", "n-" (<= n), "n+" (>= n), comma separated. */
function matchRange(range, target) {
  let match = false;
  for (const x of String(range).split(",")) {
    let m;
    if (/^-?\d+$/.test(x)) { if (parseInt(x, 10) === target) match = true; }
    else if ((m = /^(\d+)-(\d+)$/.exec(x))) { if (target >= +m[1] && target <= +m[2]) match = true; }
    else if ((m = /^!-?(\d+)$/.exec(x))) { match = parseInt(x.slice(1), 10) !== target; }
    else if ((m = /^!(\d+)-(\d+)$/.exec(x))) { match = !(target >= +m[1] && target <= +m[2]); }
    else if ((m = /^(\d+)-$/.exec(x))) { if (+m[1] >= target) match = true; }
    else if ((m = /^(\d+)\+$/.exec(x))) { if (+m[1] <= target) match = true; }
  }
  return match;
}

/**
 * `!!GROUP=`, `!!GROUPID=`, `!!INSERT=`, `!!TYPE=`, `!!PORT=`, `!!SERVER=` prefixes.
 * @returns {{ ok: boolean, rule: string }} rule = remaining regex ("" = match all)
 */
function applyMatcher(rule, node) {
  let m;
  if ((m = /^!!GROUP=(.+?)(?:!!(.*))?$/.exec(rule))) return { ok: pcre.find(node.group, m[1]), rule: m[2] || "" };
  if ((m = /^!!(GROUPID|INSERT)=([\d\-+!,]+)(?:!!(.*))?$/.exec(rule))) {
    const dir = m[1] === "INSERT" ? -1 : 1;
    return { ok: matchRange(m[2], dir * node.groupId), rule: m[3] || "" };
  }
  if ((m = /^!!TYPE=(.+?)(?:!!(.*))?$/.exec(rule))) {
    const t = TYPE_NAMES[node.proxy.type];
    return { ok: !!t && pcre.find(t, `^(?:${m[1]})$`), rule: m[2] || "" };
  }
  if ((m = /^!!PORT=(.+?)(?:!!(.*))?$/.exec(rule))) return { ok: matchRange(m[1], node.proxy.port), rule: m[2] || "" };
  if ((m = /^!!SERVER=(.+?)(?:!!(.*))?$/.exec(rule))) return { ok: pcre.find(node.proxy.server, m[1]), rule: m[2] || "" };
  return { ok: true, rule };
}

function matches(rule, node) {
  const r = applyMatcher(rule, node);
  return r.ok && (r.rule === "" || pcre.find(node.name, r.rule));
}

/** Strip leading 4-byte emoji (U+1F000..U+1FFFF), like the reference converter. */
function removeEmoji(name) {
  let s = name;
  for (;;) {
    const cp = s.codePointAt(0);
    if (cp >= 0x1f000 && cp <= 0x1ffff) s = s.slice(2);
    else break;
  }
  return s === "" ? name : s;
}

const trimSpaces = s => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

function pcreReplace(text, pattern, replacement) {
  const re = pcre.compile(pattern);
  if (!re) return text;
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return text.replace(g, String(replacement).replace(/\$\{(\d+)\}/g, "$$$1"));
}

const byteCompare = (a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

/** "300,5,50" -> { interval, timeout, tolerance } */
function parseTimes(s) {
  const [interval, timeout, tolerance] = String(s ?? "").split(",").map(v => parseInt(v, 10) || 0);
  return { interval: interval || 0, timeout: timeout || 0, tolerance: tolerance || 0 };
}

function groupFrom(name, type, url, interval, options) {
  const g = { name, type };
  if (type === "load-balance") g.strategy = "consistent-hashing";
  if (["url-test", "fallback", "load-balance"].includes(type)) {
    if (options.lazy) g.lazy = true;
    g.url = url || "http://www.gstatic.com/generate_204";
    const t = parseTimes(interval);
    if (t.interval > 0) g.interval = t.interval;
    if (t.tolerance > 0) g.tolerance = t.tolerance;
  }
  return g;
}

/**
 * Template groups -> proxy-groups, including the auto-managed ones (public/shared.js):
 * `✔️ {provider}` with `@provider` expands to one group per provider that has servers,
 * `@all` is every server, `[]@providers` adds provider groups, and references to
 * providers without a group are dropped.
 */
function buildGroups(doc, nodes, options, warnings, providers) {
  const groups = [];
  const info = SH.autoInfo(doc);
  const withNodes = new Set(nodes.map(n => n.provider));
  const active = providers.map(p => p.name).filter(n => withNodes.has(n));
  for (const prov of providers) if (!withNodes.has(prov.name) && info.pattern) {
    warnings.push(`Provider ${prov.name} has no servers; its group "${SH.providerGroupName(info.pattern, prov.name)}" is left out`);
  }
  for (const it of doc.items) {
    if (it.kind !== "group" || !it.enabled) continue;
    const type = it.type === "smart" ? "url-test" : it.type;
    if (!["select", "relay", "url-test", "fallback", "load-balance"].includes(type)) {
      warnings.push(`Group "${it.name}" has an unsupported type "${it.type}" and was skipped`);
      continue;
    }
    if (SH.isProviderTemplate(it)) {
      for (const prov of providers) {
        if (!active.includes(prov.name)) continue;
        const g = groupFrom(SH.providerGroupName(it.name, prov.name), type, prov.testUrl || it.url, prov.testInterval || it.interval, options);
        g.proxies = nodes.filter(n => n.provider === prov.name).map(n => n.name);
        groups.push(g);
      }
      continue;
    }
    const g = groupFrom(it.name, type, it.url, it.interval, options);
    if (SH.isAllServers(it)) {
      g.proxies = nodes.map(n => n.name);
      if (!g.proxies.length) g.proxies.push("DIRECT");
      groups.push(g);
      continue;
    }
    const resolved = SH.expandAutoMembers(it.members, info, active, it.name === info.mainName);
    const members = [];
    for (const m of resolved) {
      if (m.startsWith("[]")) { if (m.slice(2) !== it.name) members.push(m.slice(2)); continue; }
      for (const n of nodes) if (!members.includes(n.name) && matches(m, n)) members.push(n.name);
    }
    if (!members.length) members.push("DIRECT");
    g.proxies = members;
    groups.push(g);
  }
  return groups;
}

/**
 * @param {object} input
 * @param {Array<{name:string, nodes:string[], testUrl?:string, testInterval?:string}>} input.providers active providers, in order;
 *   nodes = share links; testUrl/testInterval override the provider group health check
 * @param {string} input.template template text
 * @param {Array<{match:string, emoji:string}>} input.emojiRules
 * @param {(name:string)=>string|null} input.readList content of a local rule list
 * @param {(url:string)=>{content:string|null, id:string}|null} input.readRemote cached remote ruleset
 * @param {string} input.ruleBaseUrl base URL the client uses to download rule-providers
 * @param {object} [input.options] see DEFAULT_OPTIONS
 * @returns {{ yaml: string, config: object, stats: object, warnings: string[], skipped: object[] }}
 */
function generate(input) {
  const options = { ...DEFAULT_OPTIONS, ...(input.options || {}) };
  const doc = tpl.parseTemplate(String(input.template || ""));
  SH.pinFinal(doc); // []FINAL is always the last rule
  const settings = templateSettings(doc);
  const emojiRules = settings.emoji.length ? settings.emoji : input.emojiRules || [];
  const warnings = [];
  const skipped = [];

  // 1-2. parse + filter
  let nodes = [];
  (input.providers || []).forEach((prov, groupId) => {
    (prov.nodes || []).forEach((uri, index) => {
      const p = parseUri(uri);
      if (p.error) {
        skipped.push({ provider: prov.name, index, reason: p.error });
        return;
      }
      const node = { name: p.name, group: p._group || prov.name, groupId, provider: prov.name, index, proxy: p };
      const excluded = settings.exclude.some(r => matches(r, node));
      const included = !settings.include.length || settings.include.some(r => matches(r, node));
      if (excluded || !included) {
        skipped.push({ provider: prov.name, index, reason: "filtered by include/exclude_remarks", name: node.name });
        return;
      }
      nodes.push(node);
    });
  });

  // 3. emoji + rename
  for (const n of nodes) {
    if (options.emoji) n.name = trimSpaces(removeEmoji(n.name));
    const original = n.name;
    for (const r of settings.rename) {
      const m = applyMatcher(r.match, n);
      if (m.ok && m.rule) n.name = pcreReplace(n.name, m.rule, r.replace);
    }
    if (!n.name) n.name = original;
    if (options.emoji) {
      for (const e of emojiRules) {
        const m = applyMatcher(e.match, n);
        if (m.ok && m.rule && pcre.find(n.name, m.rule)) { n.name = `${e.emoji} ${n.name}`; break; }
      }
    }
  }

  // 4. sort (Array.prototype.sort is stable)
  if (options.sort) nodes.sort((a, b) => byteCompare(a.name, b.name));

  // 5. proxies
  const proxies = [];
  const used = new Set();
  const finalNodes = [];
  for (const n of nodes) {
    const p = n.proxy;
    if (options.fdn && p._deprecated) {
      skipped.push({ provider: n.provider, index: n.index, reason: `deprecated cipher ${p.cipher}`, name: n.name });
      continue;
    }
    let name = n.name.replace(/=/g, "-");
    const base = name;
    for (let c = 2; used.has(name); c++) name = `${base} ${c}`;
    used.add(name);
    n.name = name;
    const out = { name };
    for (const [k, v] of Object.entries(p)) if (k !== "name" && !k.startsWith("_")) out[k] = v;
    if (p._scvCapable) {
      const scv = options.scv || p._insecure;
      if (p.type === "ss") out["plugin-opts"] = { ...out["plugin-opts"], "skip-cert-verify": !!scv };
      else if (scv) out["skip-cert-verify"] = true;
    }
    if (options.udp) out.udp = true;
    proxies.push(out);
    finalNodes.push(n);
  }

  // 6. groups
  const groups = buildGroups(doc, finalNodes, options, warnings, input.providers || []);

  // 7. rules
  const rules = [];
  const ruleProviders = {};
  const providerBySource = new Map();
  const expanded = [];
  const base = String(input.ruleBaseUrl || "").replace(/\/+$/, "");
  const uniqueName = wanted => {
    const clean = wanted.replace(/[^\w.\-]+/g, "_") || "rules";
    let n = clean;
    for (let c = 2; ruleProviders[n]; c++) n = `${clean}-${c}`;
    return n;
  };

  for (const it of options.skipRules ? [] : doc.items) {
    if (it.kind !== "ruleset" || !it.enabled) continue;
    const group = it.group;
    if (it.source.startsWith("[]")) {
      const r = rl.inlineRule(it.source, group);
      rules.push(r);
      expanded.push(r);
      continue;
    }
    const { type, source } = rl.splitSourceType(it.source);
    let content = null;
    let url = null;
    let label = null;
    const local = tpl.localListName(it.source) || tpl.localListName(source);
    if (local) {
      content = input.readList ? input.readList(local) : null;
      url = `${base}/rules/${encodeURIComponent(local)}`;
      label = local.replace(/\.list$/i, "");
    } else if (/^https?:\/\//i.test(source)) {
      const r = input.readRemote ? input.readRemote(source, type) : null;
      content = r ? r.content : null;
      url = r ? `${base}/rules/remote/${r.id}.list` : null;
      label = "remote-" + (decodeURIComponent(source.split(/[?#]/)[0].split("/").pop() || "list").replace(/\.\w+$/, ""));
    } else {
      warnings.push(`Ruleset "${it.source}" (${group}) is not a local list, URL or inline rule; skipped`);
      continue;
    }
    if (url && type !== "surge") url += `?type=${type}`;
    if (content == null) {
      warnings.push(`Rule list "${it.source}" could not be read; skipped`);
      continue;
    }
    const conv = rl.convertList(content, type);
    if (conv.terminal.length) warnings.push(`Rule list "${it.source}" contains MATCH/FINAL lines; they were ignored`);
    if (!conv.rules.length) {
      warnings.push(`Rule list "${it.source}" has no usable rules; skipped`);
      continue;
    }
    for (const line of conv.rules) expanded.push(rl.withGroup(line, group));
    if (options.rules === "inline") {
      for (const line of conv.rules) rules.push(rl.withGroup(line, group));
      continue;
    }
    const key = `${type}|${local || source}`;
    let name = providerBySource.get(key);
    if (!name) {
      name = uniqueName(label);
      providerBySource.set(key, name);
      ruleProviders[name] = {
        type: "http",
        behavior: "classical",
        format: "text",
        url,
        interval: options.providerInterval,
        // Without an explicit DIRECT, Mihomo routes the download through its own rules,
        // which wait for these same providers: the first load times out.
        proxy: "DIRECT"
      };
    }
    rules.push(`RULE-SET,${name},${group}`);
  }

  const config = { ...HEADER, proxies, "proxy-groups": groups };
  if (Object.keys(ruleProviders).length) config["rule-providers"] = ruleProviders;
  config.rules = rules;

  return {
    yaml: toYaml(config),
    config,
    expandedRules: expanded,
    // where every input node went: final proxy name, or why it was left out
    trace: finalNodes.map(n => ({ provider: n.provider, index: n.index, name: n.name }))
      .concat(skipped.map(x => ({ provider: x.provider, index: x.index, name: null, reason: x.reason }))),
    warnings,
    skipped,
    stats: {
      proxies: proxies.length,
      groups: groups.length,
      rules: rules.length,
      expandedRules: expanded.length,
      ruleProviders: Object.keys(ruleProviders).length,
      skipped: skipped.length
    }
  };
}

/** Proxies one per line in flow style, everything else in block style. */
function toYaml(config) {
  const dump = (obj, extra) => yaml.dump(obj, { lineWidth: -1, noRefs: true, quotingType: '"', ...extra });
  const out = [];
  for (const [k, v] of Object.entries(config)) {
    if (k === "proxies" && v.length) {
      out.push("proxies:");
      for (const p of v) out.push("  - " + dump(p, { flowLevel: 0 }).trimEnd());
    } else {
      out.push(dump({ [k]: v }).trimEnd());
    }
  }
  return out.join("\n") + "\n";
}

module.exports = { generate, parseEmojiRules, templateSettings, removeEmoji, matchRange, toYaml, DEFAULT_OPTIONS };
