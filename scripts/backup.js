#!/usr/bin/env node
"use strict";
/**
 * Export the whole configuration as one backup file (same format as the admin's Backup & restore page).
 *
 *   node scripts/backup.js [-o FILE] [--data DIR] [--no-cache] [--with-backups] [--encrypt]
 *
 *   -o FILE          where to write (default: ./subconverterhub-backup-YYYYMMDD-HHMM.tar.gz[.enc]); "-" for stdout
 *   --data DIR       data directory (default: $DATA_DIR or ./data)
 *   --no-cache       leave out the provider caches and account info
 *   --with-backups   include the internal history (DATA_DIR/backups)
 *   --encrypt        encrypt with the passphrase in $SCH_BACKUP_PASSPHRASE (AES-256-GCM)
 *
 * In Docker:  docker exec subconverterhub node scripts/backup.js -o - > subconverterhub-backup.tar.gz
 * The file holds provider tokens and the admin password hash: keep it private.
 */
const fs = require("fs");
const store = require("../src/lib/store");
const datapack = require("../src/lib/datapack");

const args = process.argv.slice(2);
const opt = { cache: true, backups: false, out: null, data: null, encrypt: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-o" || a === "--out") opt.out = args[++i];
  else if (a === "--data") opt.data = args[++i];
  else if (a === "--no-cache") opt.cache = false;
  else if (a === "--with-backups") opt.backups = true;
  else if (a === "--encrypt") opt.encrypt = true;
  else { console.error(`Unknown argument: ${a}`); process.exit(2); }
}
const passphrase = opt.encrypt ? process.env.SCH_BACKUP_PASSPHRASE || "" : "";
if (opt.encrypt && passphrase.length < 8) { console.error("Set SCH_BACKUP_PASSPHRASE (at least 8 characters) to encrypt"); process.exit(2); }
const p = store.resolvePaths(opt.data ? { ...process.env, DATA_DIR: opt.data } : process.env);
const out = datapack.exportData(p, { cache: opt.cache, backups: opt.backups, passphrase });
if (opt.out === "-") process.stdout.write(out.buffer);
else {
  const file = opt.out || out.filename;
  fs.writeFileSync(file, out.buffer, { mode: 0o600 });
  console.error(`Wrote ${file}: ${out.manifest.counts.files} files, ${out.buffer.length} bytes${passphrase ? ", encrypted" : ""}`);
}
