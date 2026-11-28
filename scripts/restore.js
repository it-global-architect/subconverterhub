#!/usr/bin/env node
"use strict";
/**
 * Restore a backup file made by the admin's Backup & restore page or scripts/backup.js.
 *
 *   node scripts/restore.js FILE [--data DIR] [--yes]
 *
 *   FILE        the backup (.tar.gz or .tar.gz.enc); "-" reads stdin
 *   --data DIR  data directory (default: $DATA_DIR or ./data)
 *   --yes       restore; without it only the preview is shown
 *
 * Encrypted backups read the passphrase from $SCH_BACKUP_PASSPHRASE.
 * A snapshot of the current data is saved first (DATA_DIR/backups/snapshots).
 * The running server picks the files up on the next request; no restart needed.
 *
 * In Docker:  docker exec -i SubconverterHub node scripts/restore.js - --yes < subconverterhub-backup.tar.gz
 */
const fs = require("fs");
const store = require("../src/lib/store");
const datapack = require("../src/lib/datapack");

const args = process.argv.slice(2);
let file = null, data = null, yes = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--data") data = args[++i];
  else if (a === "--yes" || a === "-y") yes = true;
  else if (!file && (!a.startsWith("-") || a === "-")) file = a;
  else { console.error(`Unknown argument: ${a}`); process.exit(2); }
}
if (!file) { console.error("Usage: node scripts/restore.js FILE [--data DIR] [--yes]"); process.exit(2); }
const p = store.resolvePaths(data ? { ...process.env, DATA_DIR: data } : process.env);
try {
  const buf = fs.readFileSync(file === "-" ? 0 : file);
  const opened = datapack.openBackup(buf, process.env.SCH_BACKUP_PASSPHRASE || "");
  const pv = datapack.preview(p, opened);
  const m = pv.manifest;
  console.log(`Backup from SubconverterHub ${m.version}, made ${m.createdAt}${m.encrypted ? " (encrypted)" : ""}`);
  console.log(`  providers: ${pv.providers.join(", ") || "none"}`);
  console.log(`  ${pv.lists.length} rule lists, ${pv.renameFiles.length} rename files, ${m.counts.cacheFiles} cache files, ${m.counts.backupFiles} history files`);
  console.log(`  changes: ${pv.added.length} added, ${pv.changed.length} changed, ${pv.removed.length} removed, ${pv.unchanged} unchanged`);
  if (pv.passwordChanges) console.log("  the admin password becomes the one stored in the backup");
  if (!yes) { console.log("Preview only: add --yes to restore."); process.exit(0); }
  const out = datapack.restore(p, opened);
  console.log(`Restored ${out.restored} files into ${p.dataDir}. Previous data saved as backups/snapshots/${out.snapshot}`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
