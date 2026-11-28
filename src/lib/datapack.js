"use strict";
/**
 * Backup and restore of the whole configuration as one file.
 *
 * A backup is a gzip'd tar archive:
 *   manifest.json         { format, app, version, createdAt, includes, counts, files: { path: sha256 } }
 *   data/<path>           the files of DATA_DIR (see CATEGORIES)
 * Optionally encrypted with a passphrase:
 *   "SCHUBENC01" | salt (16) | iv (12) | tag (16) | AES-256-GCM(tar.gz), key = scrypt(passphrase, salt)
 *
 * Restoring validates everything first (manifest, format, whitelisted paths, sizes,
 * checksums), saves a snapshot of the current data, then replaces the files.
 * The server reads DATA_DIR on every request, so the result applies without a restart.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const yaml = require("js-yaml");
const { atomicWrite, stamp } = require("./backup");

const FORMAT = 1;
const MAGIC = Buffer.from("SCHUBENC01");
const KDF = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const LIMITS = { upload: 48 * 1024 * 1024, total: 128 * 1024 * 1024, file: 32 * 1024 * 1024, files: 20000 };
const SNAPSHOT_DIR = "snapshots"; // under backups/
const VERSION = require("../../package.json").version;

/** What a backup holds. `optional` categories have a checkbox in the UI. */
const CATEGORIES = {
  config: { re: /^(providers\.yaml|emoji\.txt|template\.toml|settings\.json|rulelists\.json)$/ },
  rename: { re: /^rename\/[^/]+$/ },
  rules: { re: /^rules\/[^/]+\.list$/ },
  // cache/addresses.json is left out: the addresses belong to this server, not to the config
  cache: { re: /^cache\/(?:(?!addresses\.json$)[^/]+\.json|rulesets\/[^/]+)$/, optional: true },
  backups: { re: /^backups\/(?!snapshots\/)(?:[^/]+\/)?[^/]+$/, optional: true }
};
const categoryOf = rel => Object.keys(CATEGORIES).find(k => CATEGORIES[k].re.test(rel));

function badName(seg) {
  return !seg || seg === "." || seg === ".." || seg.length > 200 || /[\\\0-\x1f\x7f:*?"<>|]/.test(seg);
}
/** A path allowed inside a backup (relative to DATA_DIR, forward slashes). */
function allowedPath(rel) {
  if (typeof rel !== "string" || rel.length > 400 || rel.startsWith("/")) return false;
  if (rel.split("/").some(badName)) return false;
  return !!categoryOf(rel);
}

/* ---------- tar (ustar, regular files only) ---------- */
function tarHeader(name, size, mtime) {
  const h = Buffer.alloc(512);
  let nameBuf = Buffer.from(name, "utf8"), prefix = Buffer.alloc(0);
  if (nameBuf.length > 100) {
    const i = name.lastIndexOf("/", name.length - 1);
    prefix = Buffer.from(name.slice(0, i), "utf8");
    nameBuf = Buffer.from(name.slice(i + 1), "utf8");
    if (prefix.length > 155 || nameBuf.length > 100) throw new Error("Path too long for the archive: " + name);
  }
  nameBuf.copy(h, 0);
  const oct = (v, len) => Buffer.from(v.toString(8).padStart(len - 1, "0") + "\0", "ascii");
  oct(0o644, 8).copy(h, 100);
  oct(0, 8).copy(h, 108);
  oct(0, 8).copy(h, 116);
  oct(size, 12).copy(h, 124);
  oct(Math.floor(mtime / 1000), 12).copy(h, 136);
  h.fill(" ", 148, 156);
  h.write("0", 156, "ascii");
  h.write("ustar\0" + "00", 257, "binary");
  prefix.copy(h, 345);
  let sum = 0;
  for (const b of h) sum += b;
  Buffer.from(sum.toString(8).padStart(6, "0") + "\0 ", "ascii").copy(h, 148);
  return h;
}
function tarPack(entries) {
  const parts = [];
  for (const e of entries) {
    parts.push(tarHeader(e.name, e.data.length, e.mtime || Date.now()), e.data);
    const pad = (512 - (e.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
function tarUnpack(buf) {
  const out = [];
  let off = 0, total = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const str = (a, b) => { const s = h.subarray(a, b); const z = s.indexOf(0); return (z === -1 ? s : s.subarray(0, z)).toString("utf8"); };
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (parseInt(str(148, 156).trim(), 8) !== sum) throw invalid("The archive is damaged (bad header checksum)");
    const name = (str(345, 500) ? str(345, 500) + "/" : "") + str(0, 100);
    const size = parseInt(str(124, 136).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0 || size > LIMITS.file) throw invalid(`File too large in the archive: ${name}`);
    off += 512;
    if (off + size > buf.length) throw invalid("The archive is truncated");
    if (type === "5") { off += Math.ceil(size / 512) * 512; continue; } // directory entries are ignored
    if (type !== "0") throw invalid(`Unsupported entry in the archive: ${name}`);
    total += size;
    if (total > LIMITS.total) throw invalid("The archive is too large");
    if (out.length >= LIMITS.files) throw invalid("Too many files in the archive");
    out.push({ name, data: Buffer.from(buf.subarray(off, off + size)) });
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}

function invalid(msg) {
  const e = new Error(msg);
  e.status = 422;
  e.code = "BACKUP_INVALID";
  return e;
}

/* ---------- encryption ---------- */
const isEncrypted = buf => buf.length > MAGIC.length && buf.subarray(0, MAGIC.length).equals(MAGIC);
function encrypt(buf, passphrase) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(passphrase).normalize("NFC"), salt, 32, KDF);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}
function decrypt(buf, passphrase) {
  if (!passphrase) { const e = invalid("This backup is encrypted: enter its passphrase"); e.code = "BACKUP_PASSPHRASE"; throw e; }
  const o = MAGIC.length;
  const salt = buf.subarray(o, o + 16), iv = buf.subarray(o + 16, o + 28), tag = buf.subarray(o + 28, o + 44);
  const key = crypto.scryptSync(String(passphrase).normalize("NFC"), salt, 32, KDF);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  try { return Buffer.concat([d.update(buf.subarray(o + 44)), d.final()]); }
  catch { const e = invalid("Wrong passphrase, or the file was changed after it was made"); e.code = "BACKUP_PASSPHRASE"; throw e; }
}

/* ---------- collecting the data dir ---------- */
function walk(dir, base = "") {
  let out = [];
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    const rel = base ? `${base}/${d.name}` : d.name;
    if (d.isDirectory()) out = out.concat(walk(path.join(dir, d.name), rel));
    else if (d.isFile()) out.push(rel);
  }
  return out;
}
/** Files of DATA_DIR that belong in a backup with these options. */
function collect(p, { cache = true, backups = false } = {}) {
  return walk(p.dataDir).filter(rel => {
    const cat = categoryOf(rel);
    if (!cat || !allowedPath(rel)) return false;
    if (cat === "cache") return cache;
    if (cat === "backups") return backups;
    return true;
  }).sort();
}

function counts(files, read) {
  const c = { files: files.length, providers: 0, renameFiles: 0, lists: 0, builtinLists: 0, cacheFiles: 0, backupFiles: 0 };
  for (const f of files) {
    if (f.startsWith("rename/")) c.renameFiles++;
    else if (f.startsWith("rules/")) c.lists++;
    else if (f.startsWith("cache/")) c.cacheFiles++;
    else if (f.startsWith("backups/")) c.backupFiles++;
  }
  try { c.providers = Object.keys((yaml.load(read("providers.yaml") || "") || {}).providers || {}).length; } catch {}
  try { c.builtinLists = Object.keys(JSON.parse(read("rulelists.json") || "{}")).length; } catch {}
  return c;
}

/** Build a backup. Returns { buffer, filename, manifest }. */
function exportData(p, { cache = true, backups = false, passphrase = "", now = new Date() } = {}) {
  const files = collect(p, { cache, backups });
  const entries = [];
  const sums = {};
  for (const rel of files) {
    const full = path.join(p.dataDir, ...rel.split("/"));
    const data = fs.readFileSync(full);
    if (data.length > LIMITS.file) throw new Error(`${rel} is too large to back up`);
    sums[rel] = crypto.createHash("sha256").update(data).digest("hex");
    entries.push({ name: "data/" + rel, data, mtime: fs.statSync(full).mtimeMs });
  }
  const read = rel => { const e = entries.find(x => x.name === "data/" + rel); return e ? e.data.toString("utf8") : null; };
  const manifest = {
    format: FORMAT, app: "subconverterhub", version: VERSION, createdAt: now.toISOString(),
    encrypted: !!passphrase, includes: { cache: !!cache, backups: !!backups },
    counts: counts(files, read), files: sums
  };
  const tgz = zlib.gzipSync(tarPack([{ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2) + "\n"), mtime: now.getTime() }, ...entries]), { level: 9 });
  const s = stamp(now).slice(0, 13); // YYYYMMDD-HHMM
  return passphrase
    ? { buffer: encrypt(tgz, passphrase), filename: `subconverterhub-backup-${s}.tar.gz.enc`, manifest }
    : { buffer: tgz, filename: `subconverterhub-backup-${s}.tar.gz`, manifest };
}

/** Validate a backup file. Returns { manifest, files: Map(rel -> Buffer) } or throws (status 422). */
function openBackup(buffer, passphrase) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw invalid("The file is empty");
  if (buffer.length > LIMITS.upload) throw invalid("The file is too large");
  let tgz = buffer;
  const encrypted = isEncrypted(buffer);
  if (encrypted) tgz = decrypt(buffer, passphrase);
  let tar;
  try { tar = zlib.gunzipSync(tgz, { maxOutputLength: LIMITS.total + 1024 * 1024 }); }
  catch { throw invalid("Not a SubconverterHub backup (not a .tar.gz file)"); }
  const entries = tarUnpack(tar);
  const man = entries.find(e => e.name === "manifest.json");
  if (!man) throw invalid("Not a SubconverterHub backup (manifest.json is missing)");
  let manifest;
  try { manifest = JSON.parse(man.data.toString("utf8")); } catch { throw invalid("manifest.json is not valid JSON"); }
  if (!manifest || manifest.app !== "subconverterhub") throw invalid("Not a SubconverterHub backup");
  if (manifest.format !== FORMAT) throw invalid(`Unsupported backup format ${manifest.format} (this version reads format ${FORMAT})`);
  if (!manifest.files || typeof manifest.files !== "object") throw invalid("manifest.json has no file list");
  const files = new Map();
  for (const e of entries) {
    if (e.name === "manifest.json") continue;
    if (!e.name.startsWith("data/")) throw invalid(`Unexpected file in the backup: ${e.name}`);
    const rel = e.name.slice(5);
    if (!allowedPath(rel)) throw invalid(`File not allowed in a backup: ${e.name}`);
    if (files.has(rel)) throw invalid(`Duplicate file in the backup: ${rel}`);
    const sum = crypto.createHash("sha256").update(e.data).digest("hex");
    if (manifest.files[rel] !== sum) throw invalid(`${rel} does not match its checksum: the file was changed or damaged`);
    files.set(rel, e.data);
  }
  for (const rel of Object.keys(manifest.files)) if (!files.has(rel)) throw invalid(`${rel} is listed in the manifest but missing`);
  if (!files.has("providers.yaml") || !files.has("template.toml")) throw invalid("The backup has no providers.yaml or template.toml");
  try { yaml.load(files.get("providers.yaml").toString("utf8")); } catch { throw invalid("providers.yaml in the backup is not valid YAML"); }
  for (const j of ["settings.json", "rulelists.json"]) {
    if (files.has(j)) try { JSON.parse(files.get(j).toString("utf8")); } catch { throw invalid(`${j} in the backup is not valid JSON`); }
  }
  manifest.encrypted = encrypted;
  return { manifest, files };
}

/** What a restore would change, for the confirm dialog. */
function preview(p, opened) {
  const { manifest, files } = opened;
  const cur = new Set(collect(p, { cache: manifest.includes.cache, backups: manifest.includes.backups }));
  const read = rel => (files.has(rel) ? files.get(rel).toString("utf8") : null);
  const curRead = rel => { try { return fs.readFileSync(path.join(p.dataDir, ...rel.split("/")), "utf8"); } catch { return null; } };
  const provNames = text => { try { return Object.keys((yaml.load(text || "") || {}).providers || {}); } catch { return []; } };
  const settingsOf = text => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
  const added = [], changed = [], removed = [], same = [];
  for (const [rel, data] of files) {
    const c = cur.has(rel) ? fs.readFileSync(path.join(p.dataDir, ...rel.split("/"))) : null;
    if (!c) added.push(rel); else if (c.equals(data)) same.push(rel); else changed.push(rel);
  }
  for (const rel of cur) if (!files.has(rel)) removed.push(rel);
  const ns = settingsOf(read("settings.json")), os = settingsOf(curRead("settings.json"));
  return {
    manifest: { ...manifest, files: undefined },
    providers: provNames(read("providers.yaml")),
    currentProviders: provNames(curRead("providers.yaml")),
    lists: [...files.keys()].filter(f => f.startsWith("rules/")).map(f => f.slice(6)),
    renameFiles: [...files.keys()].filter(f => f.startsWith("rename/")).map(f => f.slice(7)),
    added, changed, removed, unchanged: same.length,
    passwordChanges: (ns.adminPasswordHash || null) !== (os.adminPasswordHash || null),
    passwordFromBackup: !!ns.adminPasswordHash,
    tokenChanges: (ns.subToken || null) !== (os.subToken || null),
    keepsCache: !manifest.includes.cache,
    keepsBackups: !manifest.includes.backups
  };
}

function snapshotsDir(p) { return path.join(p.backupsDir, SNAPSHOT_DIR); }
function listSnapshots(p) {
  return walk(snapshotsDir(p)).filter(f => /^pre-restore-\d{8}-\d{6}\.tar\.gz$/.test(f)).sort().reverse()
    .map(name => ({ name, size: fs.statSync(path.join(snapshotsDir(p), name)).size, time: fs.statSync(path.join(snapshotsDir(p), name)).mtimeMs }));
}

/**
 * Replace the data with the backup. Categories the backup does not include
 * (cache, backups) are left alone; in the others, files missing from the backup
 * are removed. Saves a snapshot of the current data first.
 */
function restore(p, opened, { now = new Date(), snapshot = true, keepSnapshots = 10 } = {}) {
  const { manifest, files } = opened;
  let snap = null;
  if (snapshot) {
    const cur = exportData(p, { cache: true, backups: false, now });
    fs.mkdirSync(snapshotsDir(p), { recursive: true });
    snap = `pre-restore-${stamp(now)}.tar.gz`;
    atomicWrite(path.join(snapshotsDir(p), snap), cur.buffer);
    for (const old of listSnapshots(p).slice(keepSnapshots)) fs.rmSync(path.join(snapshotsDir(p), old.name), { force: true });
  }
  const cats = new Set(["config", "rename", "rules"]);
  if (manifest.includes.cache) cats.add("cache");
  if (manifest.includes.backups) cats.add("backups");
  const removed = [];
  for (const rel of walk(p.dataDir)) {
    const cat = categoryOf(rel);
    if (cat && cats.has(cat) && !files.has(rel)) {
      fs.rmSync(path.join(p.dataDir, ...rel.split("/")), { force: true });
      removed.push(rel);
    }
  }
  for (const [rel, data] of files) {
    const full = path.join(p.dataDir, ...rel.split("/"));
    if (!full.startsWith(p.dataDir + path.sep)) throw invalid(`Bad path ${rel}`); // allowedPath already guarantees this
    fs.mkdirSync(path.dirname(full), { recursive: true });
    atomicWrite(full, data);
  }
  require("./renamer").clearCache();
  return { restored: files.size, removed, snapshot: snap, manifest: { ...manifest, files: undefined } };
}

module.exports = { FORMAT, LIMITS, CATEGORIES, allowedPath, collect, exportData, openBackup, preview, restore, listSnapshots, snapshotsDir, isEncrypted, tarPack, tarUnpack, encrypt };
