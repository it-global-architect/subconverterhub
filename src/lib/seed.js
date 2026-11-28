"use strict";
/**
 * First start: create DATA_DIR and copy the built-in defaults from templates/.
 * Never overwrites anything that already exists.
 */
const fs = require("fs");
const path = require("path");

function copyIfMissing(src, dst, log) {
  if (fs.existsSync(dst) || !fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  log.push(path.basename(dst));
  return true;
}

function dirHas(dir, ext) {
  try { return fs.readdirSync(dir).some(n => n.endsWith(ext)); } catch { return false; }
}

function seedDataDir(p) {
  const d = p.defaultsDir;
  const log = [];
  for (const dir of [p.dataDir, p.renameDir, p.cacheDir, p.rulesDir, p.backupsDir]) fs.mkdirSync(dir, { recursive: true });
  copyIfMissing(path.join(d, "providers.yaml"), p.providersFile, log);
  copyIfMissing(path.join(d, "emoji.txt"), path.join(p.dataDir, "emoji.txt"), log);
  if (!fs.existsSync(p.templateFile)) {
    // factory zero: the setup wizard may switch the config language later
    require("./factory").install(p, require("./settings").load(p).configLanguage || "en");
    log.push("template.toml (factory)");
  }
  if (!dirHas(p.renameDir, ".txt")) {
    for (const f of fs.readdirSync(path.join(d, "rename"))) copyIfMissing(path.join(d, "rename", f), path.join(p.renameDir, f), log);
  }
  return log;
}

module.exports = { seedDataDir };
