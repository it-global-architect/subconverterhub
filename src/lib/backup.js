"use strict";
/**
 * Every write goes through here: first a backup `<file>.bak-YYYYMMDD-HHMMSS`,
 * then the write (tmp + rename), then rotation of old backups.
 *
 * Backups live in `opts.dir` (default: next to the file). Rotation only deletes
 * backups in the format generated here (`.bak-YYYYMMDD-HHMMSS` with an optional
 * `-N` suffix). Manual backups such as `.bak-20261127b` show up in the history
 * but are never deleted.
 */
const fs = require("fs");
const path = require("path");

const OWN_BACKUP_RE = /\.bak-(\d{8})-(\d{6})(?:-(\d+))?$/;

function pad(n) {
  return String(n).padStart(2, "0");
}

function stamp(d = new Date()) {
  return (
    d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
    "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds())
  );
}

const dirOf = (file, opts) => (opts && opts.dir) || path.dirname(file);

/** All backups of a file (own and manual), newest first. */
function listBackups(file, opts) {
  const dir = dirOf(file, opts);
  const base = path.basename(file) + ".bak-";
  let names = [];
  try {
    names = fs.readdirSync(dir).filter(n => n.startsWith(base));
  } catch {
    return [];
  }
  return names
    .map(n => {
      const full = path.join(dir, n);
      let st;
      try { st = fs.statSync(full); } catch { return null; }
      return { name: n, path: full, size: st.size, mtime: st.mtimeMs, own: OWN_BACKUP_RE.test(n) };
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime || (b.name < a.name ? -1 : 1));
}

function ownBackupsSorted(file, opts) {
  // sort by name (timestamp + suffix), newest first
  const key = n => {
    const m = n.match(OWN_BACKUP_RE);
    return m[1] + m[2] + String(m[3] || 0).padStart(4, "0");
  };
  return listBackups(file, opts)
    .filter(b => b.own)
    .sort((a, b) => (key(a.name) < key(b.name) ? 1 : key(a.name) > key(b.name) ? -1 : 0));
}

function rotateBackups(file, keep, opts) {
  const removed = [];
  for (const b of ownBackupsSorted(file, opts).slice(Math.max(0, keep))) {
    try {
      fs.unlinkSync(b.path);
      removed.push(b.name);
    } catch (e) {
      console.error("[backup] could not remove", b.path, e.message);
    }
  }
  return removed;
}

/** Back up the current file (if it exists). Returns the backup path or null. */
function backupFile(file, now = new Date(), opts) {
  if (!fs.existsSync(file)) return null;
  const dir = dirOf(file, opts);
  fs.mkdirSync(dir, { recursive: true });
  const prefix = `${path.basename(file)}.bak-${stamp(now)}`;
  // same second: always-increasing -N suffix (never reuses a rotated name)
  let max = -1;
  try {
    for (const n of fs.readdirSync(dir)) {
      if (n === prefix) max = Math.max(max, 0);
      const m = n.startsWith(prefix + "-") && n.slice(prefix.length + 1).match(/^(\d+)$/);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
  } catch {}
  const target = path.join(dir, max >= 0 ? `${prefix}-${max + 1}` : prefix);
  fs.copyFileSync(file, target);
  return target;
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content);
  try {
    fs.renameSync(tmp, file);
  } catch {
    // some network filesystems refuse rename over an existing file
    fs.writeFileSync(file, content);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

/**
 * Write with backup and rotation. Does nothing if the content is unchanged.
 * @param {object} [opts] { keep, now, dir }
 * @returns {{changed:boolean, backup:string|null, removed:string[]}}
 */
function saveWithBackup(file, content, opts = {}) {
  const { keep = 20, now } = opts;
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === content) {
    return { changed: false, backup: null, removed: [] };
  }
  const backup = backupFile(file, now, opts);
  atomicWrite(file, content);
  const removed = rotateBackups(file, keep, opts);
  return { changed: true, backup, removed };
}

/** Restore a backup (backing up the current state first). */
function restoreBackup(file, backupName, opts = {}) {
  const b = listBackups(file, opts).find(x => x.name === backupName);
  if (!b) throw Object.assign(new Error("Backup not found"), { status: 404 });
  return saveWithBackup(file, fs.readFileSync(b.path, "utf8"), opts);
}

/** Delete a file, keeping a backup first. */
function deleteWithBackup(file, opts = {}) {
  const backup = backupFile(file, opts.now, opts);
  fs.unlinkSync(file);
  rotateBackups(file, opts.keep ?? 20, opts);
  return { backup };
}

module.exports = {
  OWN_BACKUP_RE,
  stamp,
  listBackups,
  rotateBackups,
  backupFile,
  atomicWrite,
  saveWithBackup,
  restoreBackup,
  deleteWithBackup
};
