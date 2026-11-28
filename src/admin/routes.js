"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const store = require("../lib/store");
const backup = require("../lib/backup");
const settings = require("../lib/settings");
const remote = require("../lib/remote");
const sub = require("../lib/subscription");
const { loadCache, nodeName, addTag, cachedInfo } = require("../lib/providers");
const { loadRenameRules, safeDecode, renameNodes, parseRenameFile, convertLegacy } = require("../lib/renamer");
const tpl = require("../lib/template");
const rl = require("../lib/rulelist");
const autogroups = require("../lib/autogroups");
const builtin = require("../lib/builtinlists");
const datapack = require("../lib/datapack");
const i18n = require("../lib/i18n");
const factory = require("../lib/factory");
const SH = require("../../public/shared.js");
const { httpError } = store;

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MIN_PASSWORD = 6;

const RENAME_STARTER = `# Rename rules for node names. Lines starting with # are comments.
#
# [translate]  alias | alias => Name
#   Every alias becomes Name. One pass, the longest alias wins: the order of lines does not matter.
#   Chinese aliases match anywhere; Latin aliases match whole words only and ignore case.
#
# [replace]    "text" => "new text"     or     /regex/i => "$1 text"
#   Applied after [translate], in this order. Quotes keep leading or trailing spaces.
#
# [remove]     word | "[TAG]" | "(Recommended)"
#   Deleted from names.
#
# [options]    separators = "_|"   (turned into spaces)    dedupe = tags | off

[translate]
日本 | 东京 => Japan

[replace]

[remove]
IEPL | 专线

[options]
separators = "_|"
dedupe = tags
`;

/**
 * Basic Auth against the stored scrypt hash (or ADMIN_PASS before a password
 * has been set). Verified credentials are remembered for a few minutes so the
 * UI's many API calls do not each pay for scrypt.
 */
function basicAuth({ paths, env }) {
  const user = env.ADMIN_USER || "admin";
  const verified = new Map();
  const auth = (req, res, next) => {
    if (!settings.passwordConfigured(paths, env.ADMIN_PASS)) {
      // first run: only the setup wizard is reachable, without a password
      if (setupNeeded(paths)) {
        if (SETUP_OPEN.has(req.path) || req.path.startsWith("/i18n/") || req.path.startsWith("/api/setup")) return next();
        if (req.path === "/" || req.path === "/index.html") return res.redirect(req.baseUrl + "/setup.html");
        return res.status(403).json({ error: "Finish the setup first", code: "SETUP" });
      }
      return res.status(503).type("text/plain").send("The admin is disabled: set ADMIN_PASS for the first sign-in");
    }
    const h = req.headers.authorization || "";
    const m = h.match(/^Basic\s+(.+)$/i);
    if (m) {
      const key = crypto.createHash("sha256").update(m[1]).digest("hex");
      const until = verified.get(key);
      if (until && until > Date.now()) return next();
      const dec = Buffer.from(m[1], "base64").toString("utf8");
      const i = dec.indexOf(":");
      if (i !== -1 && settings.safeEqual(dec.slice(0, i), user) && settings.checkPassword(paths, env.ADMIN_PASS, dec.slice(i + 1))) {
        verified.set(key, Date.now() + 5 * 60 * 1000);
        return next();
      }
    }
    res.set("WWW-Authenticate", 'Basic realm="subconverterhub", charset="UTF-8"');
    res.status(401).type("text/plain").send("Sign-in required");
  };
  auth.forget = () => verified.clear();
  auth.user = user;
  return auth;
}

const SETUP_OPEN = new Set(["/setup.html", "/setup.js", "/i18n.js", "/style.css"]);
/** First run: setup not finished and no provider yet (an existing setup never sees the wizard). */
function setupNeeded(p) {
  if (settings.load(p).setupDone) return false;
  try { return Object.keys(store.loadProviders(p).providers).length === 0; } catch { return true; }
}

/** Keep the original line endings (CRLF) when saving text from the browser. */
function withEol(content, previous) {
  const text = String(content ?? "").replace(/\r\n/g, "\n");
  if (previous && /\r\n/.test(previous)) return text.replace(/\n/g, "\r\n");
  return text;
}

function maskProvidersText(text) {
  return String(text).replace(/(url:\s*["']?)([^"'\s]+)/g, (_, a, u) => a + store.maskUrl(u));
}

function buildAdmin({ paths, env, fetcher, remoteFetch, baseUrlFor, addresses, onSetupDone }) {
  const p = paths;
  const r = express.Router();
  const auth = basicAuth({ paths: p, env });

  r.use(auth);
  r.use(express.json({ limit: "5mb" }));
  // CSRF: mutations need a custom header (forces a CORS preflight, which is never allowed)
  r.use("/api", (req, res, next) => {
    if (req.method !== "GET" && req.get("x-sch") !== "1") return res.status(403).json({ error: "Missing X-Sch header" });
    next();
  });
  // setup not finished yet (password from ADMIN_PASS): the admin opens on the wizard
  r.get(["/", "/index.html"], (req, res, next) => (setupNeeded(p) ? res.redirect(req.baseUrl + "/setup.html") : next()));
  r.use(express.static(path.join(__dirname, "..", "..", "public"), { index: "index.html" }));

  /* ---------------- first-run setup ---------------- */
  const startDownloads = () => { if (typeof onSetupDone === "function") onSetupDone(); };
  r.get("/api/setup", (req, res) => {
    const s = settings.load(p);
    res.json({ needed: setupNeeded(p), passwordConfigured: settings.passwordConfigured(p, env.ADMIN_PASS), language: s.language || "auto",
      configLanguage: s.configLanguage || null, configLanguages: factory.CONFIG_LANGS, user: auth.user });
  });
  const checkSetupOpen = () => { if (!setupNeeded(p)) throw httpError(409, "The setup is already finished"); };
  const applyLanguages = (body, s) => {
    const patch = {};
    const ui = String(body.language || "auto");
    if (!["auto", "en", "zh-CN"].includes(ui)) throw httpError(400, "Unknown language");
    patch.language = ui === "auto" ? null : ui;
    const cl = String(body.configLanguage || "en");
    if (!factory.CONFIG_LANGS.includes(cl)) throw httpError(400, "Unknown language");
    return { patch, cl };
  };
  r.post("/api/setup", (req, res) => {
    checkSetupOpen();
    const b = req.body || {};
    const s = settings.load(p);
    const { patch, cl } = applyLanguages(b, s);
    if (!settings.passwordConfigured(p, env.ADMIN_PASS)) {
      const pw = String(b.password || "");
      if (pw.length < MIN_PASSWORD) throw httpError(400, `The new password needs at least ${MIN_PASSWORD} characters`);
      patch.adminPasswordHash = settings.hashPassword(pw);
    }
    if (b.subToken) patch.subToken = settings.newToken();
    // factory defaults in the chosen config language
    const from = s.configLanguage || "en";
    if (b.fresh !== false) factory.install(p, cl);
    else if (from !== cl) factory.switchLanguage(p, from, cl);
    patch.configLanguage = cl;
    patch.setupDone = true;
    const out = settings.update(p, patch);
    auth.forget();
    startDownloads();
    console.log(`[setup] finished: factory defaults, config language ${cl}`);
    res.json({ ok: true, user: auth.user, subToken: out.subToken || "" });
  });
  r.post("/api/setup/restore", express.raw({ type: () => true, limit: datapack.LIMITS.upload }), (req, res) => {
    checkSetupOpen();
    const opened = datapack.openBackup(req.body, passphraseOf(req));
    const backupSettings = opened.files.has("settings.json") ? JSON.parse(opened.files.get("settings.json").toString("utf8")) : {};
    const pwHeader = req.get("x-sch-password") ? Buffer.from(req.get("x-sch-password"), "base64").toString("utf8") : "";
    if (!backupSettings.adminPasswordHash && !settings.passwordConfigured(p, env.ADMIN_PASS) && pwHeader.length < MIN_PASSWORD) {
      throw httpError(400, "This backup has no admin password: set one in the form");
    }
    const out = datapack.restore(p, opened);
    const patch = { setupDone: true };
    if (!backupSettings.adminPasswordHash && pwHeader.length >= MIN_PASSWORD) patch.adminPasswordHash = settings.hashPassword(pwHeader);
    settings.update(p, patch);
    auth.forget();
    startDownloads();
    console.log(`[setup] finished: restored ${out.restored} files from a backup`);
    res.json({ ok: true, restored: out.restored, user: auth.user, passwordFromBackup: !!backupSettings.adminPasswordHash });
  });

  // ---------- editable files ----------
  const KINDS = {
    providers: { dir: () => p.dataDir, exts: [".yaml"], fixed: "providers.yaml" },
    template: { dir: () => p.dataDir, exts: [".toml"], fixed: "template.toml" },
    emoji: { dir: () => p.dataDir, exts: [".txt"], fixed: "emoji.txt" },
    rename: { dir: () => p.renameDir, exts: [".txt"] },
    list: { dir: () => p.rulesDir, exts: [".list"] }
  };
  function kindFile(kind, file) {
    const k = KINDS[kind];
    if (!k) throw httpError(400, "Unknown file type");
    if (k.fixed && file !== k.fixed) throw httpError(400, "Unknown file");
    return store.safeJoin(k.dir(), file, k.exts);
  }
  const bopts = file => store.backupOpts(p, file);

  // ---------- info / settings / password ----------
  r.get("/api/info", (req, res) => {
    const s = settings.load(p);
    res.json({
      dataDir: p.dataDir,
      backupKeep: p.backupKeep,
      staleDays: p.staleMs / 86400000,
      user: auth.user,
      passwordFromEnv: !s.adminPasswordHash,
      version: require("../../package.json").version
    });
  });

  r.get("/api/settings", (req, res) => {
    const s = settings.load(p);
    res.json({ subToken: s.subToken || "", publicBaseUrl: s.publicBaseUrl || "", detectedBaseUrl: `${req.protocol}://${req.get("host")}`, ruleUpdateHours: s.ruleUpdateHours || 24,
      language: s.language || "auto", configLanguage: s.configLanguage || "en", groupNames: factory.GROUP_NAMES, keepIpAsn: !!s.keepIpAsn });
  });

  r.put("/api/settings", (req, res) => {
    const patch = {};
    if ("publicBaseUrl" in req.body) {
      const v = String(req.body.publicBaseUrl || "").trim().replace(/\/+$/, "");
      if (v && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(v)) throw httpError(400, "The public address must look like http://host:port");
      patch.publicBaseUrl = v || null;
    }
    if ("subToken" in req.body) {
      const t = req.body.subToken;
      patch.subToken = t === "generate" ? settings.newToken() : t ? String(t).trim() : null;
      if (patch.subToken && !/^[\w-]{8,128}$/.test(patch.subToken)) throw httpError(400, "The token must be 8-128 letters, digits, - or _");
    }
    if ("ruleUpdateHours" in req.body) {
      const h = parseInt(req.body.ruleUpdateHours, 10);
      if (!(h >= 1 && h <= 720)) throw httpError(400, "Update every 1 to 720 hours");
      patch.ruleUpdateHours = h;
    }
    if ("language" in req.body) {
      const l = String(req.body.language || "auto");
      if (!["auto", "en", "zh-CN"].includes(l)) throw httpError(400, "Unknown language");
      patch.language = l === "auto" ? null : l;
    }
    if ("keepIpAsn" in req.body) patch.keepIpAsn = req.body.keepIpAsn === true ? true : null;
    let renamed = [];
    if ("configLanguage" in req.body) {
      const cl = String(req.body.configLanguage);
      if (!factory.CONFIG_LANGS.includes(cl)) throw httpError(400, "Unknown language");
      renamed = factory.switchLanguage(p, settings.load(p).configLanguage || "en", cl);
      patch.configLanguage = cl;
    }
    const s = settings.update(p, patch);
    res.json({ subToken: s.subToken || "", publicBaseUrl: s.publicBaseUrl || "", ruleUpdateHours: s.ruleUpdateHours || 24, language: s.language || "auto",
      configLanguage: s.configLanguage || "en", keepIpAsn: !!s.keepIpAsn, renamed });
  });

  r.post("/api/password", (req, res) => {
    const current = String(req.body.current || "");
    const next = String(req.body.next || "");
    if (!settings.checkPassword(p, env.ADMIN_PASS, current)) throw httpError(400, "The current password is wrong");
    if (next.length < MIN_PASSWORD) throw httpError(400, `The new password needs at least ${MIN_PASSWORD} characters`);
    settings.setPassword(p, next);
    auth.forget();
    console.log("[admin] password changed");
    res.json({ ok: true });
  });

  // ---------- providers ----------
  function providerView(name, prov, status) {
    const cache = loadCache(p.cacheDir, name);
    const cacheCount = cache?.data ? cache.data.split("\n").filter(Boolean).length : 0;
    const age = cache?.time ? Date.now() - cache.time : null;
    return {
      name,
      urlMasked: store.maskUrl(prov.url),
      prefix: prov.prefix || "",
      userAgent: prov.userAgent || "",
      renameFile: prov.renameFile || "",
      enabled: sub.isEnabled(prov),
      group: providerGroup(name),
      testUrl: prov.testUrl || "",
      testInterval: prov.testInterval || "",
      status: status[name] || null,
      cache: cache ? { time: cache.time, count: cacheCount, ageMs: age, stale: age != null && age > p.staleMs } : null,
      account: accountView(cachedInfo(cache))
    };
  }

  /** Account info for the browser (no node data; day counts recomputed against now). */
  function accountView(info) {
    if (!info) return null;
    const now = Date.now();
    const out = { ...info };
    if (out.expire) out.daysLeft = Math.floor((out.expire - now) / 86400000);
    if (out.reset) out.resetDaysLeft = Math.ceil((out.reset - now) / 86400000);
    out.items = (info.items || []).map(({ field, label, value, original }) => ({ field, label, value, original }));
    return out;
  }

  /** Name of the auto group a provider gets (null when the template has no provider group line). */
  function providerGroup(name) {
    const doc = templateDoc();
    const info = doc ? SH.autoInfo(doc) : null;
    return info && info.pattern ? SH.providerGroupName(info.pattern, name) : null;
  }

  /** Keep template references in sync with a renamed (newName) or deleted (null) provider. */
  function syncTemplateProvider(oldName, newName) {
    const text = store.readIfExists(p.templateFile);
    if (text == null) return null;
    const doc = tpl.parseTemplate(text);
    if (!autogroups.renameProvider(doc, oldName, newName)) return null;
    const r = backup.saveWithBackup(p.templateFile, tpl.serializeTemplate(doc), bopts(p.templateFile));
    console.log(`[admin] template references to ${oldName} ${newName ? "renamed to " + newName : "removed"}`);
    return r;
  }

  const renameRefs = () => store.listFiles(p.renameDir, [".txt"]).map(f => "rename/" + f);

  r.get("/api/providers", (req, res) => {
    const cfg = store.loadProviders(p);
    const status = store.loadStatus(p);
    res.json({
      providers: Object.entries(cfg.providers).map(([n, v]) => providerView(n, v || {}, status)),
      renameFiles: renameRefs()
    });
  });

  function cleanProvider(body, existing) {
    const out = { ...(existing || {}) };
    const url = String(body.url || "").trim();
    if (url) {
      if (!/^https?:\/\//i.test(url)) throw httpError(400, "The URL must start with http:// or https://");
      out.url = url;
    }
    if (!out.url) throw httpError(400, "The subscription URL is required");
    const prefix = String(body.prefix || "").trim();
    if (!prefix || /[[\]`,]/.test(prefix)) throw httpError(400, "The prefix is required and cannot contain [ ] ` or ,");
    out.prefix = prefix;
    const ua = String(body.userAgent || "").trim();
    if (ua) out.userAgent = ua; else delete out.userAgent;
    const rf = String(body.renameFile || "").trim().replace(/^\.\//, "");
    if (rf) {
      if (!store.resolveRenameFile(p, rf)) throw httpError(400, "The rename file must be inside the data directory");
      out.renameFile = rf;
    } else delete out.renameFile;
    if (typeof body.enabled === "boolean") out.enabled = body.enabled;
    const turl = String(body.testUrl ?? out.testUrl ?? "").trim();
    if (turl && !/^https?:\/\//i.test(turl)) throw httpError(400, "The test URL must start with http:// or https://");
    if (turl) out.testUrl = turl; else delete out.testUrl;
    const tint = String(body.testInterval ?? out.testInterval ?? "").trim();
    if (tint && !/^\d+(,\d*){0,2}$/.test(tint)) throw httpError(400, "Health check must look like 300,5,50 (interval, timeout, tolerance)");
    if (tint) out.testInterval = tint; else delete out.testInterval;
    return out;
  }

  r.post("/api/providers", (req, res) => {
    const name = String(req.body.name || "").trim().toUpperCase();
    if (!store.NAME_RE.test(name)) throw httpError(400, "Use 1-40 characters: A-Z, 0-9, _ or -");
    const cfg = store.loadProviders(p);
    if (cfg.providers[name]) throw httpError(409, `A provider named ${name} already exists`);
    cfg.providers[name] = cleanProvider(req.body);
    res.json(store.saveProviders(p, cfg));
  });

  r.put("/api/providers/:name", (req, res) => {
    const name = req.params.name.toUpperCase();
    const cfg = store.loadProviders(p);
    if (!cfg.providers[name]) throw httpError(404, "Provider not found");
    const updated = cleanProvider(req.body, cfg.providers[name]);
    const newName = String(req.body.newName || name).trim().toUpperCase();
    if (newName !== name) {
      if (!store.NAME_RE.test(newName)) throw httpError(400, "Use 1-40 characters: A-Z, 0-9, _ or -");
      if (cfg.providers[newName]) throw httpError(409, `A provider named ${newName} already exists`);
      const rebuilt = {};
      for (const [k, v] of Object.entries(cfg.providers)) rebuilt[k === name ? newName : k] = k === name ? updated : v;
      cfg.providers = rebuilt;
    } else cfg.providers[name] = updated;
    const saved = store.saveProviders(p, cfg);
    if (newName !== name) syncTemplateProvider(name, newName);
    res.json(saved);
  });

  r.put("/api/providers/:name/enabled", (req, res) => {
    const name = req.params.name.toUpperCase();
    const cfg = store.loadProviders(p);
    if (!cfg.providers[name]) throw httpError(404, "Provider not found");
    if (typeof req.body.enabled !== "boolean") throw httpError(400, "enabled must be true or false");
    cfg.providers[name].enabled = req.body.enabled;
    res.json(store.saveProviders(p, cfg));
  });

  r.put("/api/providers-order", (req, res) => {
    const order = (req.body.order || []).map(String);
    const cfg = store.loadProviders(p);
    const names = Object.keys(cfg.providers);
    if (order.length !== names.length || !names.every(n => order.includes(n))) throw httpError(400, "The order must list every provider once");
    cfg.providers = Object.fromEntries(order.map(n => [n, cfg.providers[n]]));
    res.json(store.saveProviders(p, cfg));
  });

  r.delete("/api/providers/:name", (req, res) => {
    const name = req.params.name.toUpperCase();
    const cfg = store.loadProviders(p);
    if (!cfg.providers[name]) throw httpError(404, "Provider not found");
    delete cfg.providers[name];
    const saved = store.saveProviders(p, cfg);
    const t = syncTemplateProvider(name, null);
    res.json({ ...saved, templateChanged: !!t });
  });

  r.post("/api/providers/:name/fetch", wrap(async (req, res) => {
    const name = req.params.name.toUpperCase();
    const prov = store.loadProviders(p).providers[name];
    if (!prov) throw httpError(404, "Provider not found");
    const result = await sub.fetchProvider(p, name, prov, fetcher);
    res.json({
      source: result.source,
      ok: result.ok,
      httpStatus: result.httpStatus,
      error: result.error ? String(result.error).split(prov.url).join(store.maskUrl(prov.url)) : null,
      liveCount: result.liveCount,
      cacheTime: result.cacheTime,
      nodes: result.nodes.map(nodeName)
    });
  }));

  function servedNames(name, prov, raw) {
    return addTag(renameNodes(raw, loadRenameRules(store.resolveRenameFile(p, prov.renameFile))), prov.prefix);
  }

  r.get("/api/providers/:name/cache", (req, res) => {
    const name = req.params.name.toUpperCase();
    const prov = store.loadProviders(p).providers[name];
    if (!prov) throw httpError(404, "Provider not found");
    const cache = loadCache(p.cacheDir, name);
    if (!cache?.data) return res.json({ time: null, nodes: [] });
    const raw = cache.data.split("\n").filter(Boolean);
    const served = servedNames(name, prov, raw);
    res.json({
      time: cache.time,
      nodes: raw.map((l, i) => ({ original: nodeName(l).name, served: nodeName(served[i]).name, proto: nodeName(l).proto }))
    });
  });

  // Served names (after rename + [PREFIX]) of every provider, from the cache.
  // Names only: never host, uuid or password. Used by the group previews.
  r.get("/api/nodes", (req, res) => {
    const cfg = store.loadProviders(p);
    const out = [];
    for (const [name, prov] of Object.entries(cfg.providers)) {
      const c = loadCache(p.cacheDir, name);
      if (!c?.data || !prov) continue;
      for (const l of servedNames(name, prov, c.data.split("\n").filter(Boolean))) {
        out.push({ provider: name, prefix: prov.prefix, enabled: sub.isEnabled(prov), name: nodeName(l).name });
      }
    }
    res.json({ nodes: out });
  });

  // ---------- subscription ----------
  r.get("/api/subscription", (req, res) => {
    const cfg = store.loadProviders(p);
    const s = settings.load(p);
    res.json({ ...sub.providerNames(cfg), tokenRequired: !!s.subToken, token: s.subToken || "",
      addresses: addresses ? addresses.list() : [] });
  });

  r.post("/api/subscription/test", wrap(async (req, res) => {
    const out = { status: 200, bytes: 0, ms: 0, error: null };
    try {
      const b = await sub.buildSubscription(p, { fetcher, remoteFetch, ruleBaseUrl: baseUrlFor(req, p) });
      const summary = sub.summarizeClashYaml(b.yaml);
      Object.assign(out, {
        bytes: Buffer.byteLength(b.yaml),
        ms: b.ms,
        proxies: summary.proxies,
        proxyGroups: summary.proxyGroups,
        rules: summary.rules,
        ruleProviders: summary.ruleProviders,
        expandedRules: b.stats.expandedRules,
        providers: b.providers.map(x => ({ ...x, error: x.error ? "fetch failed" : null })),
        warnings: b.warnings,
        skippedNodes: b.skipped.length,
        brokenNodes: b.skipped.filter(x => !x.name).length
      });
      if (summary.parseError) out.error = "Generated YAML does not parse: " + summary.parseError;
    } catch (e) {
      out.status = 500;
      out.error = e.message;
    }
    res.json(out); // the YAML itself (with node credentials) never goes to the browser
  }));

  // ---------- rename ----------
  /** Errors/warnings of a rename file in the shape the editors use. */
  function renameValidation(text) {
    const v = parseRenameFile(text);
    const at = x => (x.line ? `Line ${x.line}: ` : "") + x.message;
    return { errors: v.errors.map(at), warnings: v.warnings.map(at), legacy: v.legacy, lines: { errors: v.errors, warnings: v.warnings } };
  }

  r.get("/api/rename", (req, res) => {
    const cfg = store.loadProviders(p);
    const usedBy = file => Object.entries(cfg.providers)
      .filter(([, v]) => v && v.renameFile && store.resolveRenameFile(p, v.renameFile) === path.join(p.renameDir, file)).map(([k]) => k);
    res.json({
      files: store.listFiles(p.renameDir, [".txt"]).map(name => ({ name, usedBy: usedBy(name) })),
      starters: ["blank", ...store.listFiles(path.join(p.defaultsDir, "rename"), [".txt"])],
      providers: Object.entries(cfg.providers).map(([name, v]) => ({ name, renameFile: v.renameFile || "", enabled: sub.isEnabled(v || {}) }))
    });
  });

  /** Text to start a new rename file from: a bundled file or a commented blank one. */
  r.get("/api/rename/starter/:name", (req, res) => {
    if (req.params.name === "blank") return res.json({ content: RENAME_STARTER });
    const text = store.readIfExists(store.safeJoin(path.join(p.defaultsDir, "rename"), req.params.name, [".txt"]));
    if (text == null) throw httpError(404, "Unknown starter");
    res.json({ content: text });
  });

  r.post("/api/rename/convert", (req, res) => res.json({ content: convertLegacy(String(req.body.content || "")) }));

  /** Preview with the same pipeline as /sub, for one provider, using unsaved editor text. */
  r.post("/api/rename/preview", (req, res) => {
    res.json(sub.previewProvider(p, { provider: String(req.body.provider || "").toUpperCase(), content: String(req.body.content || "") }));
  });

  /** Rename a rename file and update the providers that use it. */
  r.post("/api/rename/:file/move", (req, res) => {
    const from = store.safeJoin(p.renameDir, req.params.file, [".txt"]);
    let to = String(req.body.to || "").trim();
    if (!to.endsWith(".txt")) to += ".txt";
    const dest = store.safeJoin(p.renameDir, to, [".txt"]);
    if (!fs.existsSync(from)) throw httpError(404, "The file does not exist");
    if (fs.existsSync(dest)) throw httpError(409, "A file with that name already exists");
    fs.renameSync(from, dest);
    const cfg = store.loadProviders(p);
    const moved = [];
    for (const [name, v] of Object.entries(cfg.providers)) {
      if (v && v.renameFile && store.resolveRenameFile(p, v.renameFile) === from) { v.renameFile = "rename/" + to; moved.push(name); }
    }
    if (moved.length) store.saveProviders(p, cfg);
    console.log(`[admin] rename file ${req.params.file} -> ${to}` + (moved.length ? ` (providers: ${moved.join(", ")})` : ""));
    res.json({ name: to, providers: moved });
  });

  // ---------- rule lists ----------
  function templateDoc() {
    const t = store.readIfExists(p.templateFile);
    return t == null ? null : tpl.parseTemplate(t);
  }
  function endLists() {
    const doc = templateDoc();
    if (!doc) return new Set();
    return rl.endOfOrderLists(doc, n => store.readIfExists(path.join(p.rulesDir, n)));
  }
  function listUsage() {
    const doc = templateDoc();
    const map = {};
    if (!doc) return map;
    for (const it of doc.items) {
      if (it.kind !== "ruleset" || !it.enabled) continue;
      const n = tpl.localListName(it.source);
      if (n) (map[n] = map[n] || []).push(it.group);
    }
    return map;
  }

  r.get("/api/lists", (req, res) => {
    const ends = endLists();
    const usage = listUsage();
    const meta = builtin.loadMeta(p);
    res.json({
      files: store.listFiles(p.rulesDir, [".list"]).map(f => {
        const text = store.readIfExists(path.join(p.rulesDir, f)) || "";
        const v = rl.validateRuleList(text, { endOfOrder: ends.has(f) });
        return {
          name: f, rules: v.count, errors: v.errors.length, warnings: v.warnings.length,
          usedBy: [...new Set(usage[f] || [])], endOfOrder: v.endOfOrder,
          ipOnly: rl.isIpOnly(text), ipNoResolve: rl.ipWithoutNoResolve(text), endMarker: rl.END_MARKER.test(text),
          kind: meta[f] ? "builtin" : "custom", builtin: meta[f] || null
        };
      })
    });
  });

  r.post("/api/lists/validate", (req, res) => {
    const name = String(req.body.name || "");
    res.json(rl.validateRuleList(req.body.content || "", { endOfOrder: endLists().has(name) }));
  });

  // remote rulesets (http/https sources in the template), cached and served locally
  r.get("/api/remote", (req, res) => {
    const doc = templateDoc();
    const urls = doc ? sub.remoteSources(tpl.serializeTemplate(doc)) : [];
    res.json({ rulesets: urls.map(u => ({ url: u, ...(remote.readMeta(p, remote.idOf(u)) || {}), cached: remote.read(p, u) != null })) });
  });

  r.post("/api/remote/refresh", wrap(async (req, res) => {
    const t = store.readIfExists(p.templateFile) || "";
    res.json({ results: await remote.ensure(p, sub.remoteSources(t), { force: true, fetch: remoteFetch }) });
  }));

  // ---------- built-in (upstream) lists ----------
  let catalogCache = null;
  r.get("/api/catalog", (req, res) => {
    if (!catalogCache) catalogCache = JSON.parse(fs.readFileSync(path.join(p.defaultsDir, "catalog.json"), "utf8"));
    res.json(catalogCache);
  });

  const listName = n => {
    let name = String(n || "").trim().replace(/\.list$/i, "");
    if (!/^[\w.\-]{1,60}$/.test(name)) throw httpError(400, "Use 1-60 letters, digits, '.', '-' or '_' for the name");
    return name + ".list";
  };
  const checkUrl = u => {
    const url = String(u || "").trim();
    if (!/^https?:\/\/\S+$/i.test(url)) throw httpError(400, "The URL must start with http:// or https://");
    return url;
  };

  r.post("/api/catalog/preview", wrap(async (req, res) => {
    try {
      const { text, source } = await builtin.download(checkUrl(req.body.url), remoteFetch);
      const rules = [...builtin.ruleSet(text)];
      res.json({ lines: rules.length, sample: rules.slice(0, 60), source });
    } catch (e) {
      if (e.status) throw e;
      throw httpError(502, "Download failed: " + e.message);
    }
  }));

  r.post("/api/lists/builtin", wrap(async (req, res) => {
    const name = listName(req.body.name);
    try { res.json({ name, ...(await builtin.create(p, name, checkUrl(req.body.url), { fetch: remoteFetch })) }); }
    catch (e) { if (e.status) throw e; throw httpError(502, "Download failed: " + e.message); }
  }));

  /**
   * After a list becomes built-in or custom, move the rulesets that use it into the right
   * block (custom lists first, then built-in, then inline rules). Saved with a backup.
   */
  function relocateList(name) {
    const text = store.readIfExists(p.templateFile);
    if (text == null) return false;
    const doc = tpl.parseTemplate(text);
    const meta = builtin.loadMeta(p);
    const kindOf = n => (meta[n] ? "builtin" : "custom");
    const rank = r => ({ custom: 0, builtin: 1, inline: 2 })[SH.rulesetKind(r.source, kindOf)];
    let moved = false;
    for (;;) {
      const rs = doc.items.filter(it => it.kind === "ruleset");
      const bad = rs.find((r, i) => tpl.localListName(r.source) === name &&
        (rs.slice(0, i).some(o => rank(o) > rank(r)) || rs.slice(i + 1).some(o => rank(o) < rank(r))));
      if (!bad || moved === 50) break;
      doc.items.splice(doc.items.indexOf(bad), 1);
      doc.items.splice(SH.rulesetInsertIndex(doc, SH.rulesetKind(bad.source, kindOf), kindOf), 0, bad);
      moved = (moved || 0) + 1;
    }
    if (!moved) return false;
    backup.saveWithBackup(p.templateFile, tpl.serializeTemplate(doc), bopts(p.templateFile));
    console.log(`[admin] moved ${moved} ruleset(s) using ${name} into the ${kindOf(name)} block`);
    return true;
  }

  r.post("/api/lists/:file/update", wrap(async (req, res) => {
    store.safeJoin(p.rulesDir, req.params.file, [".list"]);
    res.json(await builtin.update(p, req.params.file, { fetch: remoteFetch }));
  }));

  r.post("/api/lists/:file/attach", wrap(async (req, res) => {
    store.safeJoin(p.rulesDir, req.params.file, [".list"]);
    try {
      const out = await builtin.attach(p, req.params.file, checkUrl(req.body.url), { fetch: remoteFetch, dryRun: !!req.body.dryRun });
      if (out.attached) out.templateMoved = relocateList(req.params.file);
      res.json(out);
    }
    catch (e) { if (e.status) throw e; throw httpError(502, "Download failed: " + e.message); }
  }));

  r.post("/api/lists/:file/detach", (req, res) => {
    store.safeJoin(p.rulesDir, req.params.file, [".list"]);
    builtin.detach(p, req.params.file);
    res.json({ ok: true, templateMoved: relocateList(req.params.file) });
  });

  // ---------- template ----------
  function validateDoc(doc) {
    const providers = Object.entries(store.loadProviders(p).providers).map(([name, v]) => ({ name, enabled: sub.isEnabled(v || {}) }));
    return tpl.validateTemplate(doc, { ruleFiles: new Set(store.listFiles(p.rulesDir, [".list"])), providers });
  }

  r.post("/api/template/parse", (req, res) => {
    const doc = tpl.parseTemplate(String(req.body.text || ""));
    res.json({ doc, validation: validateDoc(doc) });
  });

  r.post("/api/template/serialize", (req, res) => {
    const doc = req.body.doc;
    if (!doc || !Array.isArray(doc.items)) throw httpError(400, "Invalid template document");
    const text = tpl.serializeTemplate(doc);
    res.json({ text, validation: validateDoc(tpl.parseTemplate(text)) });
  });

  // ---------- generic files (read / save / delete / history) ----------
  r.get("/api/file/:kind/:file", (req, res) => {
    const full = kindFile(req.params.kind, req.params.file);
    const text = store.readIfExists(full);
    if (text == null) throw httpError(404, "The file does not exist");
    if (req.params.kind === "providers") return res.json({ content: maskProvidersText(text), masked: true });
    const out = { content: text.replace(/\r\n/g, "\n"), crlf: /\r\n/.test(text) };
    if (req.params.kind === "template") {
      const doc = tpl.parseTemplate(text);
      out.doc = doc;
      out.validation = validateDoc(doc);
    }
    if (req.params.kind === "list") out.validation = rl.validateRuleList(text, { endOfOrder: endLists().has(req.params.file) });
    if (req.params.kind === "rename") out.validation = renameValidation(text);
    res.json(out);
  });

  r.put("/api/file/:kind/:file", (req, res) => {
    const { kind, file } = req.params;
    if (kind === "providers") throw httpError(400, "providers.yaml is edited on the Providers page");
    if (kind === "list" && builtin.loadMeta(p)[file]) throw httpError(409, "Built-in lists are read-only; detach the list to edit it");
    const full = kindFile(kind, file);
    const prev = store.readIfExists(full);
    if (req.body.createOnly && prev != null) throw httpError(409, "A file with that name already exists");
    let content;
    if (kind === "template" && req.body.doc) {
      content = tpl.serializeTemplate(req.body.doc);
    } else {
      content = withEol(req.body.content, prev);
      if (kind === "template" && prev != null && tpl.parseTemplate(prev).bom && !content.startsWith("﻿")) content = "﻿" + content;
    }
    if (kind === "template") {
      const d = tpl.parseTemplate(content);
      if (SH.pinFinal(d)) content = tpl.serializeTemplate(d);
    }
    let validation = null;
    if (kind === "template") validation = validateDoc(tpl.parseTemplate(content));
    if (kind === "list") validation = rl.validateRuleList(content, { endOfOrder: endLists().has(file) });
    if (kind === "rename") validation = renameValidation(content);
    if (validation && validation.errors.length && !req.body.force) {
      return res.status(422).json({ error: "Validation failed. Fix the errors or save anyway.", validation });
    }
    res.json({ ...backup.saveWithBackup(full, content, bopts(full)), validation });
  });

  r.delete("/api/file/:kind/:file", (req, res) => {
    const { kind, file } = req.params;
    if (KINDS[kind] && KINDS[kind].fixed) throw httpError(400, "This file cannot be deleted");
    const full = kindFile(kind, file);
    if (!fs.existsSync(full)) throw httpError(404, "The file does not exist");
    if (kind === "rename") {
      const used = Object.entries(store.loadProviders(p).providers)
        .filter(([, v]) => v && v.renameFile && store.resolveRenameFile(p, v.renameFile) === full).map(([k]) => k);
      if (used.length) throw httpError(409, "In use by: " + used.join(", "));
    }
    if (kind === "list" && listUsage()[file]) throw httpError(409, "The template uses this list; remove its ruleset first");
    const out = backup.deleteWithBackup(full, bopts(full));
    if (kind === "list" && builtin.loadMeta(p)[file]) builtin.detach(p, file);
    res.json(out);
  });

  r.get("/api/history/:kind/:file", (req, res) => {
    const full = kindFile(req.params.kind, req.params.file);
    res.json({ backups: backup.listBackups(full, bopts(full)).map(({ name, size, mtime, own }) => ({ name, size, mtime, own })) });
  });

  r.get("/api/history/:kind/:file/:backup", (req, res) => {
    const full = kindFile(req.params.kind, req.params.file);
    const b = backup.listBackups(full, bopts(full)).find(x => x.name === req.params.backup);
    if (!b) throw httpError(404, "Backup not found");
    const text = fs.readFileSync(b.path, "utf8");
    res.json({ content: req.params.kind === "providers" ? maskProvidersText(text) : text.replace(/\r\n/g, "\n") });
  });

  r.post("/api/history/:kind/:file/:backup/restore", (req, res) => {
    const full = kindFile(req.params.kind, req.params.file);
    res.json(backup.restoreBackup(full, req.params.backup, bopts(full)));
  });

  /* ---------------- backup & restore ---------------- */
  const passphraseOf = req => {
    const h = req.get("x-backup-passphrase");
    return h ? Buffer.from(h, "base64").toString("utf8") : "";
  };
  const rawBody = express.raw({ type: () => true, limit: datapack.LIMITS.upload });
  const sendBackup = (res, out) => {
    res.set("content-type", out.filename.endsWith(".enc") ? "application/octet-stream" : "application/gzip");
    res.set("content-disposition", `attachment; filename="${out.filename}"`);
    res.set("cache-control", "no-store");
    res.send(out.buffer);
  };

  r.get("/api/backup", (req, res) => {
    const files = datapack.collect(p, { cache: true, backups: true });
    let providers = 0;
    try { providers = Object.keys(store.loadProviders(p).providers).length; } catch {}
    res.json({
      fresh: providers === 0,
      providers,
      sizes: {
        config: files.filter(f => !f.startsWith("cache/") && !f.startsWith("backups/")).length,
        cache: files.filter(f => f.startsWith("cache/")).length,
        backups: files.filter(f => f.startsWith("backups/")).length
      },
      snapshots: datapack.listSnapshots(p),
      limits: { upload: datapack.LIMITS.upload }
    });
  });

  r.post("/api/backup/export", (req, res) => {
    const b = req.body || {};
    const passphrase = String(b.passphrase || "");
    if (passphrase && passphrase.length < 8) throw httpError(400, "Use a passphrase of at least 8 characters");
    const out = datapack.exportData(p, { cache: b.cache !== false, backups: !!b.backups, passphrase });
    console.log(`[admin] backup exported: ${out.manifest.counts.files} files${passphrase ? ", encrypted" : ""}`);
    sendBackup(res, out);
  });

  r.post("/api/backup/preview", rawBody, (req, res) => {
    res.json(datapack.preview(p, datapack.openBackup(req.body, passphraseOf(req))));
  });

  r.post("/api/backup/restore", rawBody, (req, res) => {
    const opened = datapack.openBackup(req.body, passphraseOf(req));
    const out = datapack.restore(p, opened);
    settings.update(p, { setupDone: true });
    auth.forget();
    console.log(`[admin] backup restored: ${out.restored} files, ${out.removed.length} removed, snapshot ${out.snapshot}`);
    res.json(out);
  });

  const snapshotFile = name => {
    if (!/^pre-restore-\d{8}-\d{6}\.tar\.gz$/.test(name)) throw httpError(404, "Unknown snapshot");
    const full = path.join(datapack.snapshotsDir(p), name);
    if (!fs.existsSync(full)) throw httpError(404, "Unknown snapshot");
    return full;
  };
  r.get("/api/backup/snapshots/:name", (req, res) => {
    const full = snapshotFile(req.params.name);
    sendBackup(res, { buffer: fs.readFileSync(full), filename: req.params.name });
  });
  r.post("/api/backup/snapshots/:name/restore", (req, res) => {
    const opened = datapack.openBackup(fs.readFileSync(snapshotFile(req.params.name)));
    const out = datapack.restore(p, opened);
    auth.forget();
    res.json(out);
  });

  r.use("/api", (req, res) => res.status(404).json({ error: "Unknown API route" }));
  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, next) => {
    const status = err.status || (err.type === "entity.parse.failed" ? 400 : err.type === "entity.too.large" ? 413 : 500);
    if (status >= 500) console.error("[admin]", err);
    const message = err.message || "Unexpected error";
    res.status(status).json({ error: i18n.translate(message, req.get("x-sch-lang")), code: err.code });
  });

  return r;
}

module.exports = { buildAdmin, basicAuth };
