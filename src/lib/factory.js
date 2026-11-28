"use strict";
/**
 * Factory defaults ("factory zero") and the config language.
 *
 * The factory template (templates/factory.toml) uses {{key}} placeholders for the names of
 * the built-in groups. Those names exist in every config language; switching the language
 * renames them everywhere in the template. Groups you create are data and never renamed.
 *
 * Built-in lists of the factory setup are not shipped in the image: their sources are in
 * templates/factory-lists.json and they are downloaded on first start (and kept up to date
 * like any built-in list). Custom lists of the factory setup are in templates/factory-rules/.
 */
const fs = require("fs");
const path = require("path");
const tpl = require("./template");
const builtin = require("./builtinlists");
const store = require("./store");
const { atomicWrite } = require("./backup");

const CONFIG_LANGS = ["en", "zh-CN"];

/** Names of the built-in groups in each config language. */
const GROUP_NAMES = {
  main: { en: "🚀 Main Group", "zh-CN": "🚀 节点选择" },
  all: { en: "🌍 ALL Servers Auto", "zh-CN": "🌍 自动选择" },
  other: { en: "🐟 Other", "zh-CN": "🐟 漏网之鱼" },
  failover: { en: "🛟 Auto Failover", "zh-CN": "🛟 故障转移" },
  hk: { en: "🇭🇰 Hong Kong Auto", "zh-CN": "🇭🇰 香港节点" },
  jp: { en: "🇯🇵 Japan Auto", "zh-CN": "🇯🇵 日本节点" },
  ai: { en: "🤖 AI", "zh-CN": "🤖 AI 服务" },
  media: { en: "🎬 Streaming", "zh-CN": "🎬 流媒体" },
  direct: { en: "🎯 Direct", "zh-CN": "🎯 全球直连" }
};

const lang = l => (CONFIG_LANGS.includes(l) ? l : "en");
const names = l => Object.fromEntries(Object.entries(GROUP_NAMES).map(([k, v]) => [k, v[lang(l)]]));

/** The factory template text in a config language. */
function factoryTemplate(p, l) {
  const text = fs.readFileSync(path.join(p.defaultsDir, "factory.toml"), "utf8");
  const n = names(l);
  return text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in n ? n[k] : m));
}

function factoryLists(p) {
  return JSON.parse(fs.readFileSync(path.join(p.defaultsDir, "factory-lists.json"), "utf8"));
}

/**
 * Install the factory template and lists (overwrites the template; keeps providers,
 * rename files and settings). Built-in lists are registered and downloaded later.
 */
function install(p, l, { now = Date.now() } = {}) {
  fs.mkdirSync(p.rulesDir, { recursive: true });
  store.save(p, p.templateFile, factoryTemplate(p, l));
  const dir = path.join(p.defaultsDir, "factory-rules");
  for (const f of fs.readdirSync(dir)) {
    const dst = path.join(p.rulesDir, f);
    if (!fs.existsSync(dst)) fs.copyFileSync(path.join(dir, f), dst);
  }
  const meta = builtin.loadMeta(p);
  for (const [name, url] of Object.entries(factoryLists(p).lists)) {
    const file = path.join(p.rulesDir, name);
    if (!meta[name]) meta[name] = { url, addedAt: now, updatedAt: null, checkedAt: 0, lines: 0, source: null, error: null };
    if (!fs.existsSync(file)) atomicWrite(file, builtin.header(url));
  }
  builtin.saveMeta(p, meta);
}

/** Rename the built-in groups of one config language to another, everywhere in the document. */
function renameGroups(doc, from, to) {
  const a = names(from), b = names(to);
  const map = new Map(Object.keys(a).filter(k => a[k] !== b[k]).map(k => [a[k], b[k]]));
  const existing = new Set(doc.items.filter(i => i.kind === "group").map(i => i.name));
  for (const [x, y] of map) if (!existing.has(x) || existing.has(y)) map.delete(x);
  if (!map.size) return [];
  for (const it of doc.items) {
    if (it.kind === "group") {
      if (map.has(it.name)) it.name = map.get(it.name);
      it.members = it.members.map(m => (m.startsWith("[]") && map.has(m.slice(2)) ? "[]" + map.get(m.slice(2)) : m));
    } else if (it.kind === "ruleset" && map.has(it.group)) {
      it.group = map.get(it.group);
    }
  }
  return [...map].map(([x, y]) => ({ from: x, to: y }));
}

/** Switch the config language of the template on disk (with a backup). */
function switchLanguage(p, from, to) {
  const text = store.readIfExists(p.templateFile);
  if (text == null) return [];
  const doc = tpl.parseTemplate(text);
  const renamed = renameGroups(doc, lang(from), lang(to));
  if (renamed.length) store.save(p, p.templateFile, tpl.serializeTemplate(doc));
  return renamed;
}

module.exports = { CONFIG_LANGS, GROUP_NAMES, names, factoryTemplate, factoryLists, install, renameGroups, switchLanguage };
