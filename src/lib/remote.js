"use strict";
/**
 * Cache for remote (http/https) rulesets referenced by the template.
 * The router only ever downloads rule lists from subconverterhub, so a slow or blocked
 * upstream (GitHub, for example) never breaks the configuration.
 *
 *   cache/rulesets/<id>.list   last good content
 *   cache/rulesets/<id>.json   { url, time, status, error }
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");

const MAX_AGE_MS = 24 * 3600 * 1000;

const dirOf = p => path.join(p.cacheDir, "rulesets");
const idOf = url => crypto.createHash("sha1").update(String(url)).digest("hex").slice(0, 16);

function readMeta(p, id) {
  try { return JSON.parse(fs.readFileSync(path.join(dirOf(p), id + ".json"), "utf8")); } catch { return null; }
}

function readContent(p, id) {
  try { return fs.readFileSync(path.join(dirOf(p), id + ".list"), "utf8"); } catch { return null; }
}

async function defaultFetch(url) {
  const res = await axios.get(url, {
    responseType: "text",
    transformResponse: [d => d],
    timeout: 20000,
    maxContentLength: 20 * 1024 * 1024,
    headers: { "User-Agent": "subconverterhub" }
  });
  return String(res.data ?? "");
}

/**
 * Make sure every URL has a cached copy, refreshing copies older than maxAgeMs.
 * Failures keep the previous copy. Never throws.
 */
async function ensure(p, urls, { maxAgeMs = MAX_AGE_MS, fetch = defaultFetch, force = false } = {}) {
  fs.mkdirSync(dirOf(p), { recursive: true });
  const results = await Promise.all([...new Set(urls)].map(async url => {
    const id = idOf(url);
    const meta = readMeta(p, id);
    const has = readContent(p, id) != null;
    if (!force && has && meta && Date.now() - meta.time < maxAgeMs) return { url, id, cached: true };
    try {
      const content = await fetch(url);
      fs.writeFileSync(path.join(dirOf(p), id + ".list"), content);
      fs.writeFileSync(path.join(dirOf(p), id + ".json"), JSON.stringify({ url, time: Date.now(), status: "ok" }));
      return { url, id, fetched: true };
    } catch (e) {
      console.error(`[rulesets] ${url}: ${e.message}`);
      fs.writeFileSync(path.join(dirOf(p), id + ".json"),
        JSON.stringify({ url, time: meta ? meta.time : 0, status: "error", error: e.message, tried: Date.now() }));
      return { url, id, error: e.message, stale: has };
    }
  }));
  return results;
}

/** Cached copy of a URL: { id, content } or null. */
function read(p, url) {
  const id = idOf(url);
  const content = readContent(p, id);
  return content == null ? null : { id, content };
}

function list(p) {
  let names = [];
  try { names = fs.readdirSync(dirOf(p)).filter(n => n.endsWith(".json")); } catch {}
  return names.map(n => {
    const id = n.slice(0, -5);
    return { id, ...readMeta(p, id) };
  });
}

module.exports = { ensure, read, readContent, readMeta, list, idOf, MAX_AGE_MS };
