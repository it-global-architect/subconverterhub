"use strict";
/**
 * settings.json in DATA_DIR:
 *   adminPasswordHash  scrypt hash ("scrypt$N$r$p$salt$hash"); when absent, ADMIN_PASS is the password
 *   subToken           optional access token for /sub and /provider/*
 *   publicBaseUrl      optional base URL used in rule-provider links (default: the request host)
 *   ruleUpdateHours    hours between update checks of built-in rule lists (default 24)
 *   language           admin language: "en" or "zh-CN"; absent = follow the browser
 *   configLanguage     language of the built-in group names in the config: "en" or "zh-CN"
 *   setupDone          true once the first-run setup is finished
 *   keepIpAsn          true: serve IP-ASN rules of built-in lists (needs the GeoASN database)
 *
 * Every key here must survive backup & restore (test/i18n.js checks KNOWN_KEYS against the code).
 */
const fs = require("fs");
const crypto = require("crypto");
const { atomicWrite } = require("./backup");

const KNOWN_KEYS = ["adminPasswordHash", "subToken", "publicBaseUrl", "ruleUpdateHours", "language", "configLanguage", "setupDone", "keepIpAsn"];

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function load(p) {
  try {
    const s = JSON.parse(fs.readFileSync(p.settingsFile, "utf8"));
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

function save(p, settings) {
  atomicWrite(p.settingsFile, JSON.stringify(settings, null, 2) + "\n");
}

function update(p, patch) {
  const s = { ...load(p), ...patch };
  for (const [k, v] of Object.entries(s)) if (v === null || v === undefined || v === "") delete s[k];
  save(p, s);
  return s;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

function verifyHash(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, pp, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64");
  const got = crypto.scryptSync(String(password), Buffer.from(salt, "base64"), expected.length, {
    N: parseInt(N, 10), r: parseInt(r, 10), p: parseInt(pp, 10), maxmem: 256 * 1024 * 1024
  });
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Check the admin password: the stored hash wins; ADMIN_PASS is only the
 * initial password while no hash has been saved.
 */
function checkPassword(p, envPass, password) {
  const s = load(p);
  if (s.adminPasswordHash) return verifyHash(password, s.adminPasswordHash);
  return !!envPass && safeEqual(password, envPass);
}

function passwordConfigured(p, envPass) {
  return !!load(p).adminPasswordHash || !!envPass;
}

function setPassword(p, password) {
  return update(p, { adminPasswordHash: hashPassword(password) });
}

function newToken() {
  return crypto.randomBytes(18).toString("base64url");
}

module.exports = { KNOWN_KEYS, load, save, update, hashPassword, verifyHash, checkPassword, passwordConfigured, setPassword, safeEqual, newToken };
