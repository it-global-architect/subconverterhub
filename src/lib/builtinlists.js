"use strict";
/**
 * Built-in (upstream) rule lists: downloaded from a URL (usually ACL4SSR or
 * blackmatrix7 on GitHub), cached as rules/<name>.list and refreshed on a schedule.
 * They are served to the router exactly like custom lists, so templates and
 * rule-provider names do not change.
 *
 * Metadata: DATA_DIR/rulelists.json
 *   { "<name>.list": { url, addedAt, updatedAt, checkedAt, lines, source, error,
 *                      lastChange: { at, added, removed, addedSample, removedSample } } }
 *
 * GitHub is unreliable from some networks, so raw.githubusercontent.com URLs are
 * also tried through jsDelivr mirrors. A failed or empty download keeps the last copy.
 */
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const store = require("./store");
const { atomicWrite } = require("./backup");
const { convertList } = require("./generator/rules");

const metaFile = p => path.join(p.dataDir, "rulelists.json");

function loadMeta(p) {
  try { return JSON.parse(fs.readFileSync(metaFile(p), "utf8")) || {}; } catch { return {}; }
}
function saveMeta(p, meta) {
  atomicWrite(metaFile(p), JSON.stringify(meta, null, 2) + "\n");
}

/** Download URLs to try, in order: the URL itself, then jsDelivr mirrors for GitHub raw URLs. */
function mirrorsFor(url) {
  const out = [url];
  const m = /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url);
  if (m) {
    const [, owner, repo, branch, file] = m;
    for (const host of ["cdn.jsdelivr.net", "testingcf.jsdelivr.net", "fastly.jsdelivr.net"]) out.push(`https://${host}/gh/${owner}/${repo}@${branch}/${file}`);
  }
  return out;
}

async function defaultFetch(url) {
  const res = await axios.get(url, { responseType: "text", transformResponse: [d => d], timeout: 15000, maxContentLength: 20 * 1024 * 1024, headers: { "User-Agent": "subconverterhub" } });
  return String(res.data ?? "");
}

/** Rule lines of a list (comments and blanks dropped), for diffs and checks. */
function ruleSet(text) {
  return new Set(String(text || "").split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^(#|;|\/\/)/.test(l)).map(l => l.replace(/\s*,\s*/g, ",")));
}

/** Download a list, trying mirrors. Rejects HTML pages and lists without usable rules. */
async function download(url, fetch = defaultFetch) {
  const errors = [];
  for (const u of mirrorsFor(url)) {
    try {
      const text = await fetch(u);
      if (/^\s*</.test(text)) throw new Error("got an HTML page, not a rule list");
      if (!convertList(text).rules.length) throw new Error("no usable rules in the file");
      return { text, source: u };
    } catch (e) {
      errors.push(`${new URL(u).host}: ${e.message}`);
    }
  }
  throw new Error(errors.join("; "));
}

function diff(oldText, newText) {
  const a = ruleSet(oldText), b = ruleSet(newText);
  const added = [...b].filter(x => !a.has(x)), removed = [...a].filter(x => !b.has(x));
  return { added: added.length, removed: removed.length, addedSample: added.slice(0, 20), removedSample: removed.slice(0, 20) };
}

function header(url) {
  return `# Built-in list managed by subconverterhub. Source: ${url}\n# Do not edit: it is replaced on every update. Detach it in the admin to edit it.\n`;
}

/** Create a new built-in list from a URL. */
async function create(p, name, url, { fetch } = {}) {
  const file = store.safeJoin(p.rulesDir, name, [".list"]);
  if (fs.existsSync(file)) throw Object.assign(new Error("A list with that name already exists"), { status: 409 });
  const { text, source } = await download(url, fetch);
  store.save(p, file, header(url) + text.replace(/\r\n/g, "\n"));
  const meta = loadMeta(p);
  const now = Date.now();
  meta[name] = { url, addedAt: now, updatedAt: now, checkedAt: now, lines: ruleSet(text).size, source, error: null };
  saveMeta(p, meta);
  return meta[name];
}

/**
 * Turn an existing custom list into a built-in one, only when every local rule is
 * in the upstream list (a pure copy). Otherwise nothing changes and the extra lines are returned.
 */
async function attach(p, name, url, { fetch, dryRun } = {}) {
  const file = store.safeJoin(p.rulesDir, name, [".list"]);
  const local = store.readIfExists(file);
  if (local == null) throw Object.assign(new Error("The list does not exist"), { status: 404 });
  const { text, source } = await download(url, fetch);
  const up = ruleSet(text);
  const extra = [...ruleSet(local)].filter(x => !up.has(x));
  const d = diff(local, text);
  if (extra.length) return { attached: false, localOnly: extra, change: d };
  if (dryRun) return { attached: false, dryRun: true, change: d };
  store.save(p, file, header(url) + text.replace(/\r\n/g, "\n"));
  const meta = loadMeta(p);
  const now = Date.now();
  meta[name] = { url, addedAt: now, updatedAt: now, checkedAt: now, lines: up.size, source, error: null, lastChange: { at: now, ...d } };
  saveMeta(p, meta);
  return { attached: true, change: d };
}

/** Refresh one built-in list. Never throws: failures are recorded and the old copy stays. */
async function update(p, name, { fetch } = {}) {
  const meta = loadMeta(p);
  const m = meta[name];
  if (!m) throw Object.assign(new Error("Not a built-in list"), { status: 400 });
  const file = store.safeJoin(p.rulesDir, name, [".list"]);
  const now = Date.now();
  try {
    const { text, source } = await download(m.url, fetch);
    const old = store.readIfExists(file) || "";
    const next = header(m.url) + text.replace(/\r\n/g, "\n");
    const changed = old !== next;
    if (changed) {
      const d = diff(old, text);
      store.save(p, file, next);
      m.updatedAt = now;
      m.lastChange = { at: now, ...d };
      console.log(`[rulelists] ${name} updated: +${d.added} -${d.removed}`);
    }
    Object.assign(m, { checkedAt: now, lines: ruleSet(text).size, source, error: null });
    saveMeta(p, { ...loadMeta(p), [name]: m });
    return { changed, ...m };
  } catch (e) {
    Object.assign(m, { checkedAt: now, error: e.message });
    saveMeta(p, { ...loadMeta(p), [name]: m });
    console.error(`[rulelists] ${name} update failed: ${e.message}`);
    return { changed: false, ...m };
  }
}

/** Stop managing a list: it becomes a normal custom list with the same content. */
function detach(p, name) {
  const meta = loadMeta(p);
  if (!meta[name]) throw Object.assign(new Error("Not a built-in list"), { status: 400 });
  delete meta[name];
  saveMeta(p, meta);
}

/** Lists whose last check is older than the interval. */
async function updateDue(p, hours, opts = {}) {
  const meta = loadMeta(p);
  // never downloaded yet (fresh factory lists, or the first download failed): retry on every tick
  const due = Object.entries(meta).filter(([name, m]) => fs.existsSync(path.join(p.rulesDir, name)) &&
    (!m.updatedAt || Date.now() - (m.checkedAt || 0) >= hours * 3600000)).map(([name]) => name);
  const out = [];
  for (const name of due) out.push({ name, ...(await update(p, name, opts)) });
  return out;
}

/** Background scheduler: checks every 30 minutes which lists are due. */
let running = null;
function startScheduler(p, getHours) {
  const tick = () => {
    if (running) return running;
    running = updateDue(p, Math.max(1, getHours())).catch(e => console.error("[rulelists]", e.message)).finally(() => { running = null; });
    return running;
  };
  setTimeout(tick, 5000).unref();
  const timer = setInterval(tick, 10 * 60 * 1000).unref();
  return { timer, now: tick };
}

/**
 * Content of a list as served to the router. Built-in lists lose their IP-ASN rules unless
 * settings.keepIpAsn is on: they need the GeoASN database, which many routers do not have.
 */
function servedContent(p, name, content, keepIpAsn) {
  if (content == null || keepIpAsn || !loadMeta(p)[name]) return content;
  return content.split(/\r?\n/).filter(l => !/^\s*IP-ASN\s*,/i.test(l)).join("\n");
}

module.exports = { servedContent, loadMeta, saveMeta, mirrorsFor, download, ruleSet, diff, header, create, attach, update, detach, updateDue, startScheduler };
