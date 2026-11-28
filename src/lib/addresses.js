"use strict";
/**
 * Addresses this server has been reached on, so the admin can show every subscription URL
 * (for example the LAN ip:port and a reverse-proxy domain), not only the one the browser used.
 *
 * Learned from incoming requests: a request with X-Forwarded-For / X-Real-IP came through a
 * reverse proxy, any other one reached the server directly. Loopback hosts (health checks,
 * docker exec) are ignored. Kept in cache/addresses.json: it is derived state, rebuilt by
 * normal traffic and specific to this server, so backups leave it out (see datapack.js).
 */
const fs = require("fs");
const path = require("path");

const MAX = 8;
const SAVE_EVERY_MS = 60 * 1000;
const HOST_RE = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

function file(p) { return path.join(p.cacheDir, "addresses.json"); }

function isLoopback(host) {
  const h = String(host || "").toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return !h || h === "localhost" || h === "::1" || h.startsWith("127.") || h === "0.0.0.0";
}

/** Origin and route of one request, or null when it should not be remembered. */
function fromRequest(req) {
  const host = req.get("x-forwarded-host") || req.get("host");
  if (!host || isLoopback(host) || !HOST_RE.test(host)) return null;
  const proxied = !!(req.get("x-forwarded-for") || req.get("x-real-ip"));
  const fwdProto = String(req.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const proto = proxied && (fwdProto === "https" || fwdProto === "http") ? fwdProto : req.protocol;
  return { origin: `${proto}://${host.toLowerCase()}`, via: proxied ? "proxy" : "direct" };
}

function createTracker(p, { now = Date.now } = {}) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file(p), "utf8")).filter(a => a && a.origin && a.via); } catch { list = []; }
  let dirty = false, savedAt = 0;

  function save(force) {
    if (!dirty || (!force && now() - savedAt < SAVE_EVERY_MS)) return;
    try {
      fs.mkdirSync(p.cacheDir, { recursive: true });
      fs.writeFileSync(file(p), JSON.stringify(list, null, 2));
      dirty = false; savedAt = now();
    } catch { /* cache only */ }
  }

  function note(req) {
    const a = fromRequest(req);
    if (!a) return;
    const old = list.find(x => x.origin === a.origin);
    if (old && old.via === a.via && now() - old.lastSeen < SAVE_EVERY_MS) return;
    list = [{ ...a, lastSeen: now() }, ...list.filter(x => x.origin !== a.origin)].slice(0, MAX);
    dirty = true;
    save(!old);
  }

  return {
    middleware: (req, res, next) => { note(req); next(); },
    list: () => list.map(x => ({ ...x })),
    flush: () => save(true)
  };
}

module.exports = { createTracker, fromRequest, isLoopback };
