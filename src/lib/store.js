"use strict";
/**
 * Paths inside DATA_DIR, the providers file and fetch status.
 *
 * DATA_DIR layout:
 *   providers.yaml      providers (url with token, prefix, userAgent, renameFile, enabled)
 *   rename/*.txt        node rename rules
 *   cache/*.json        last good node list per provider ({time, data})
 *   cache/_status.json  result of the last fetch per provider
 *   template.toml       subconverter template (local lists referenced as rules/<name>.list)
 *   rules/*.list        rule lists
 *   settings.json       admin password hash, /sub access token
 *   backups/            <subdir>/<file>.bak-YYYYMMDD-HHMMSS
 */
const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");
const { saveWithBackup } = require("./backup");

function resolvePaths(env = process.env) {
  const root = path.resolve(__dirname, "..", "..");
  const dataDir = path.resolve(env.DATA_DIR || path.join(root, "data"));
  const port = parseInt(env.PORT || "8080", 10) || 8080;
  return {
    root,
    dataDir,
    port,
    providersFile: path.join(dataDir, "providers.yaml"),
    renameDir: path.join(dataDir, "rename"),
    cacheDir: path.join(dataDir, "cache"),
    templateFile: path.join(dataDir, "template.toml"),
    rulesDir: path.join(dataDir, "rules"),
    settingsFile: path.join(dataDir, "settings.json"),
    backupsDir: path.join(dataDir, "backups"),
    defaultsDir: path.join(root, "templates"),
    // base URL subconverter uses to reach this app (never leaves the container)
    internalBase: (env.INTERNAL_BASE_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, ""),
    backupKeep: Math.max(1, parseInt(env.BACKUP_KEEP || "20", 10) || 20),
    staleMs: (parseFloat(env.STALE_DAYS || "2") || 2) * 86400000
  };
}

/** Options for backup.* so backups of `file` go to backups/<subdir>/. */
function backupOpts(p, file) {
  const rel = path.relative(p.dataDir, path.dirname(file));
  const sub = rel && !rel.startsWith("..") ? rel : "";
  return { keep: p.backupKeep, dir: path.join(p.backupsDir, sub) };
}

function save(p, file, content) {
  return saveWithBackup(file, content, backupOpts(p, file));
}

const NAME_RE = /^[A-Z0-9_-]{1,40}$/;

function loadProviders(p) {
  if (!fs.existsSync(p.providersFile)) return { providers: {} };
  const cfg = yaml.load(fs.readFileSync(p.providersFile, "utf8")) || {};
  if (!cfg.providers || typeof cfg.providers !== "object") cfg.providers = {};
  return cfg;
}

/**
 * js-yaml drops comments. To keep the comments of providers.yaml we remember
 * the block of comments/blank lines before each key (by path, e.g.
 * providers.EXAMPLE.userAgent) and its end-of-line comment, and re-apply them
 * to the new YAML. Comments of deleted or renamed keys are lost.
 */
const KEY_LINE = /^(\s*)((?:"[^"]*"|'[^']*'|[^\s#:][^:#]*?)):(?:\s|$)/;

function keyPaths(lines) {
  const stack = [];
  return lines.map(line => {
    const m = line.match(KEY_LINE);
    if (!m || /^\s*#/.test(line)) return null;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ indent, key: m[2].replace(/^["']|["']$/g, "") });
    return stack.map(s => s.key).join(".");
  });
}

function inlineComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === "#" && i > 0 && /\s/.test(line[i - 1])) return line.slice(i);
  }
  return null;
}

function preserveComments(oldText, newText) {
  if (!oldText || !/#/.test(oldText)) return newText;
  const oldLines = oldText.replace(/\r\n/g, "\n").split("\n");
  const paths = keyPaths(oldLines);
  const before = new Map();
  const inline = new Map();
  let pending = [];
  oldLines.forEach((line, i) => {
    if (paths[i]) {
      if (pending.length) before.set(paths[i], pending);
      pending = [];
      const ic = inlineComment(line);
      if (ic) inline.set(paths[i], ic);
    } else if (/^\s*(#|$)/.test(line)) pending.push(line);
    else pending = [];
  });
  const tail = pending.filter(l => /#/.test(l));

  const newLines = newText.replace(/\n$/, "").split("\n");
  const newPaths = keyPaths(newLines);
  const out = [];
  newLines.forEach((line, i) => {
    const pth = newPaths[i];
    if (pth && before.has(pth)) out.push(...before.get(pth));
    out.push(pth && inline.has(pth) && !inlineComment(line) ? `${line} ${inline.get(pth)}` : line);
  });
  out.push(...tail);
  return out.join("\n") + "\n";
}

function dumpProviders(cfg, oldText) {
  let text = yaml.dump(cfg, { lineWidth: -1, noRefs: true, quotingType: '"' });
  try {
    text = preserveComments(oldText || "", text);
  } catch (e) {
    console.error("[providers] comments not preserved:", e.message);
  }
  return text;
}

function saveProviders(p, cfg) {
  const old = fs.existsSync(p.providersFile) ? fs.readFileSync(p.providersFile, "utf8") : "";
  return save(p, p.providersFile, dumpProviders(cfg, old));
}

/** Hide the token: keep scheme + host and the last 4 characters. */
function maskUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    const rest = (u.pathname + u.search).replace(/^\//, "");
    const tail = rest.length > 8 ? rest.slice(-4) : "";
    return `${u.protocol}//${u.host}/${rest ? "…" + tail : ""}`;
  } catch {
    return url.length > 12 ? url.slice(0, 8) + "…" + url.slice(-4) : "…";
  }
}

/** renameFile in providers.yaml is relative to DATA_DIR (e.g. rename/english.txt). */
function resolveRenameFile(p, renameFile) {
  if (!renameFile) return null;
  const full = path.resolve(p.dataDir, renameFile);
  return full.startsWith(p.dataDir + path.sep) ? full : null;
}

function statusFile(p) {
  return path.join(p.cacheDir, "_status.json");
}

function loadStatus(p) {
  try { return JSON.parse(fs.readFileSync(statusFile(p), "utf8")); } catch { return {}; }
}

function recordStatus(p, result) {
  const all = loadStatus(p);
  all[result.name] = {
    at: result.at,
    ok: result.ok,
    source: result.source,
    httpStatus: result.httpStatus,
    error: result.error,
    liveCount: result.liveCount,
    servedCount: result.nodes.length
  };
  try {
    fs.mkdirSync(p.cacheDir, { recursive: true });
    fs.writeFileSync(statusFile(p), JSON.stringify(all, null, 2));
  } catch (e) {
    console.error("[status]", e.message);
  }
}

function httpError(status, msg) {
  return Object.assign(new Error(msg), { status });
}

/** Resolve a file name inside a directory, refusing path traversal. */
function safeJoin(dir, name, exts) {
  if (typeof name !== "string" || !name || name.includes("/") || name.includes("\\") || name.startsWith(".")) {
    throw httpError(400, "Invalid file name");
  }
  if (/\.bak-|\.tmp-/.test(name)) throw httpError(400, "That name is reserved for backups");
  if (exts && !exts.some(e => name.endsWith(e))) throw httpError(400, `The extension must be ${exts.join(" or ")}`);
  const full = path.join(dir, name);
  if (path.dirname(full) !== path.resolve(dir)) throw httpError(400, "Invalid path");
  return full;
}

function listFiles(dir, exts) {
  try {
    return fs.readdirSync(dir)
      .filter(n => exts.some(e => n.endsWith(e)) && !/\.bak-|\.tmp-/.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  } catch {
    return [];
  }
}

function readIfExists(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}

module.exports = {
  resolvePaths,
  backupOpts,
  save,
  NAME_RE,
  loadProviders,
  saveProviders,
  dumpProviders,
  preserveComments,
  maskUrl,
  resolveRenameFile,
  loadStatus,
  recordStatus,
  httpError,
  safeJoin,
  listFiles,
  readIfExists
};
