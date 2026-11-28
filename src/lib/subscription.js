"use strict";
/**
 * Build the subscription served at GET /sub: fetch every active provider,
 * then generate the Mihomo configuration from the template.
 */
const path = require("path");
const yaml = require("js-yaml");
const store = require("./store");
const remote = require("./remote");
const tpl = require("./template");
const rl = require("./generator/rules");
const { getProvider, loadCache, addTag } = require("./providers");
const { loadRenameRules, parseRenameRules, parseRenameFile, renameNodes, safeDecode, leftovers } = require("./renamer");
const { generate, parseEmojiRules } = require("./generator/clash");

function isEnabled(prov) {
  return !(prov && prov.enabled === false);
}

function providerNames(cfg) {
  const all = Object.entries(cfg.providers || {});
  return {
    active: all.filter(([, v]) => isEnabled(v)).map(([k]) => k),
    inactive: all.filter(([, v]) => !isEnabled(v)).map(([k]) => k)
  };
}

/** Fetch one provider (falls back to its cache) and record the result. */
async function fetchProvider(p, name, prov, fetcher) {
  const result = await getProvider(name, prov, {
    cacheDir: p.cacheDir,
    rules: loadRenameRules(store.resolveRenameFile(p, prov.renameFile)),
    fetcher
  });
  store.recordStatus(p, result);
  return result;
}

/** Remote http(s) ruleset URLs used by enabled rulesets of a template. */
function remoteSources(templateText) {
  const doc = tpl.parseTemplate(templateText);
  const urls = [];
  for (const it of doc.items) {
    if (it.kind !== "ruleset" || !it.enabled) continue;
    const { source } = rl.splitSourceType(it.source);
    if (/^https?:\/\//i.test(source)) urls.push(source);
  }
  return urls;
}

function readEmojiRules(p) {
  const text = store.readIfExists(path.join(p.dataDir, "emoji.txt"));
  return parseEmojiRules(text == null ? "" : text);
}

/** Sum upload/download/total and keep the earliest expire of all providers. */
function mergeUserinfo(values) {
  const acc = {};
  let any = false;
  for (const v of values) {
    if (!v) continue;
    for (const part of String(v).split(";")) {
      const m = /^\s*(upload|download|total|expire)\s*=\s*(\d+)\s*$/i.exec(part);
      if (!m) continue;
      any = true;
      const k = m[1].toLowerCase();
      const n = parseInt(m[2], 10);
      if (k === "expire") { if (n > 0) acc.expire = acc.expire ? Math.min(acc.expire, n) : n; }
      else acc[k] = (acc[k] || 0) + n;
    }
  }
  if (!any) return null;
  return ["upload", "download", "total", "expire"].filter(k => acc[k] != null).map(k => `${k}=${acc[k]}`).join("; ");
}

/**
 * @param {object} p paths (store.resolvePaths)
 * @param {object} opts { fetcher, ruleBaseUrl, options, remoteFetch }
 */
async function buildSubscription(p, opts = {}) {
  const started = Date.now();
  const cfg = store.loadProviders(p);
  const { active, inactive } = providerNames(cfg);
  const results = await Promise.all(active.map(n => fetchProvider(p, n, cfg.providers[n] || {}, opts.fetcher)));
  const template = store.readIfExists(p.templateFile) || "";
  const remotes = remoteSources(template);
  if (remotes.length) await remote.ensure(p, remotes, { fetch: opts.remoteFetch });

  const out = generate({
    providers: results.map(r => ({ name: r.name, nodes: r.nodes, testUrl: cfg.providers[r.name].testUrl, testInterval: cfg.providers[r.name].testInterval })),
    template,
    emojiRules: readEmojiRules(p),
    readList: name => require("./builtinlists").servedContent(p, name, store.readIfExists(path.join(p.rulesDir, name)), !!require("./settings").load(p).keepIpAsn),
    readRemote: url => remote.read(p, url),
    ruleBaseUrl: opts.ruleBaseUrl,
    options: opts.options
  });
  return {
    ...out,
    active,
    inactive,
    providers: results.map(r => ({ name: r.name, source: r.source, nodes: r.nodes.length, error: r.error, httpStatus: r.httpStatus })),
    userinfo: mergeUserinfo(results.map(r => r.userinfo)),
    ms: Date.now() - started
  };
}

/**
 * Rename preview that runs the same pipeline as /sub (rename, [PREFIX] tag, generator:
 * filters, emoji, template renames, duplicate numbering), on cached nodes.
 * `content` replaces the rename rules of `provider` (unsaved editor text).
 */
function previewProvider(p, { provider, content }) {
  const cfg = store.loadProviders(p);
  if (!cfg.providers[provider]) throw Object.assign(new Error("Provider not found"), { status: 404 });
  const parsed = parseRenameFile(content);
  const custom = parseRenameRules(content);
  const names = Object.keys(cfg.providers).filter(n => n === provider || isEnabled(cfg.providers[n]));
  const raw = {};
  const list = names.map(name => {
    const prov = cfg.providers[name];
    const c = loadCache(p.cacheDir, name);
    raw[name] = c && c.data ? c.data.split("\n").filter(Boolean) : [];
    const rules = name === provider ? custom : loadRenameRules(store.resolveRenameFile(p, prov.renameFile));
    return { name, nodes: addTag(renameNodes(raw[name], rules), prov.prefix), testUrl: prov.testUrl, testInterval: prov.testInterval, cacheTime: c ? c.time : null };
  });
  const out = generate({
    providers: list,
    template: store.readIfExists(p.templateFile) || "",
    emojiRules: readEmojiRules(p),
    ruleBaseUrl: "",
    options: { skipRules: true }
  });
  const trace = new Map(out.trace.filter(t => t.provider === provider).map(t => [t.index, t]));
  const nameOf = line => { const i = line.indexOf("#"); return i === -1 ? "" : safeDecode(line.slice(i + 1)); };
  const renamed = renameNodes(raw[provider], custom).map(nameOf);
  const rows = raw[provider].map((line, i) => {
    const t = trace.get(i) || {};
    return { original: nameOf(line), renamed: renamed[i], final: t.name || null, reason: t.name ? null : t.reason || "not sent" };
  });
  return {
    provider,
    inactive: !isEnabled(cfg.providers[provider]),
    cacheTime: list.find(x => x.name === provider).cacheTime,
    errors: parsed.errors,
    warnings: parsed.warnings,
    legacy: parsed.legacy,
    counts: { translate: parsed.translate.length, replace: parsed.replace.length, remove: parsed.remove.length },
    rows,
    leftovers: leftovers(rows.filter(r => r.final).map(r => r.renamed))
  };
}

/** Rule-provider body for a local list or a cached remote ruleset. */
function providerBody(content, type) {
  return rl.convertList(content, type || "surge").rules.join("\n") + "\n";
}

/** Summary of a Clash YAML without returning the body (it contains credentials). */
function summarizeClashYaml(text) {
  const out = { proxies: null, proxyGroups: null, rules: null, ruleProviders: null, parseError: null };
  try {
    const doc = yaml.load(text);
    if (!doc || typeof doc !== "object") throw new Error("The response is not a Clash configuration");
    out.proxies = Array.isArray(doc.proxies) ? doc.proxies.length : 0;
    out.proxyGroups = Array.isArray(doc["proxy-groups"]) ? doc["proxy-groups"].length : 0;
    out.rules = Array.isArray(doc.rules) ? doc.rules.length : 0;
    out.ruleProviders = doc["rule-providers"] ? Object.keys(doc["rule-providers"]).length : 0;
  } catch (e) {
    out.parseError = String(e.message || e).split("\n")[0].slice(0, 200);
  }
  return out;
}

module.exports = { previewProvider, isEnabled, providerNames, fetchProvider, buildSubscription, providerBody, remoteSources, mergeUserinfo, summarizeClashYaml, readEmojiRules };
