"use strict";
/**
 * Parse share-link URIs into Mihomo (Clash Meta) proxy objects.
 *
 * Supported: vless, vmess, trojan, ss, anytls, hysteria2/hy2, tuic.
 * parseUri() never throws: an unknown or broken URI returns { error }.
 *
 * Returned proxies carry two internal fields that the generator strips:
 *   _group  subscription group (e.g. the `group` query parameter)
 *   _scvCapable  whether `skip-cert-verify` applies to this proxy
 */

function decode(s) {
  if (s == null) return "";
  try {
    return decodeURIComponent(String(s));
  } catch {
    return String(s);
  }
}

/** Fragment decoding: like URL decoding, plus `+` as space. */
function decodeName(s) {
  return decode(String(s || "").replace(/\+/g, " "));
}

function b64decode(s) {
  let t = String(s || "").trim().replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  if (!t || /[^A-Za-z0-9+/=]/.test(t)) return null;
  while (t.length % 4) t += "=";
  try {
    return Buffer.from(t, "base64").toString("utf8");
  } catch {
    return null;
  }
}

function parseQuery(q) {
  const out = {};
  if (!q) return out;
  for (const part of q.split("&")) {
    if (!part) continue;
    const i = part.indexOf("=");
    const k = decode(i === -1 ? part : part.slice(0, i));
    const v = i === -1 ? "" : decode(part.slice(i + 1));
    if (!(k in out)) out[k] = v;
  }
  return out;
}

/** Split `scheme://body?query#fragment` (query/fragment found from the right, like most clients). */
function splitUri(uri, scheme) {
  let rest = uri.slice(scheme.length + 3);
  let name = "";
  const h = rest.lastIndexOf("#");
  if (h !== -1) {
    name = decodeName(rest.slice(h + 1));
    rest = rest.slice(0, h);
  }
  rest = rest.replace("/?", "?");
  let query = "";
  const q = rest.indexOf("?");
  if (q !== -1) {
    query = rest.slice(q + 1);
    rest = rest.slice(0, q);
  }
  return { body: rest.replace(/\/+$/, ""), query: parseQuery(query), name: name.trim() };
}

/** `user@host:port` with IPv6 support. */
function userHostPort(body) {
  const at = body.lastIndexOf("@");
  if (at === -1) return null;
  const user = body.slice(0, at);
  const hp = hostPort(body.slice(at + 1));
  return hp ? { user, ...hp } : null;
}

function hostPort(s) {
  const m = /^\[([0-9a-fA-F:.]+)\]:(\d+)$/.exec(s) || /^([^:/?#]+):(\d+)$/.exec(s);
  if (!m) return null;
  const port = parseInt(m[2], 10);
  if (!port || port > 65535) return null;
  return { server: m[1], port };
}

const truthy = v => v === "1" || /^true$/i.test(String(v || ""));
const list = v => String(v || "").split(",").map(s => s.trim()).filter(Boolean);

function fail(error) {
  return { error };
}

/** Transport options shared by vless / vmess / trojan. */
function applyTransport(p, net, { host, path, serviceName, mode, headerType }) {
  switch (net) {
    case "":
    case "tcp":
      p.network = "tcp";
      if (headerType === "http") {
        p.network = "http";
        p["http-opts"] = { method: "GET", path: [path || "/"] };
        if (host) p["http-opts"].headers = { Host: [host] };
      }
      return true;
    case "ws":
      p.network = "ws";
      p["ws-opts"] = { path: path || "/" };
      if (host) p["ws-opts"].headers = { Host: host };
      return true;
    case "httpupgrade":
      p.network = "ws";
      p["ws-opts"] = { path: path || "/", "v2ray-http-upgrade": true };
      if (host) p["ws-opts"].headers = { Host: host };
      return true;
    case "grpc":
      p.network = "grpc";
      p["grpc-opts"] = { "grpc-service-name": serviceName || path || "" };
      return true;
    case "h2":
    case "http":
      p.network = "h2";
      p["h2-opts"] = { path: path || "/" };
      if (host) p["h2-opts"].host = list(host);
      return true;
    case "xhttp":
    case "splithttp":
      p.network = "xhttp";
      p["xhttp-opts"] = { path: path || "/" };
      if (host) p["xhttp-opts"].host = host;
      if (mode) p["xhttp-opts"].mode = mode;
      return true;
    default:
      return false;
  }
}

function parseVless(uri) {
  const { body, query: q, name } = splitUri(uri, "vless");
  const uhp = userHostPort(body);
  if (!uhp || !uhp.user) return fail("vless: expected uuid@host:port");
  const security = (q.security || "").toLowerCase();
  const p = { name, type: "vless", server: uhp.server, port: uhp.port, uuid: decode(uhp.user) };
  p.tls = security === "tls" || security === "reality" || security === "xtls";
  const sni = q.sni || q.peer || q.serverName || "";
  if (sni) p.servername = sni;
  if (q.flow) p.flow = q.flow;
  if (q.alpn) p.alpn = list(q.alpn);
  if (q.fp) p["client-fingerprint"] = q.fp;
  if (security === "reality") {
    if (!q.pbk) return fail("vless: reality without pbk");
    p["reality-opts"] = { "public-key": q.pbk };
    if (q.sid != null) p["reality-opts"]["short-id"] = q.sid;
    if (!p["client-fingerprint"]) p["client-fingerprint"] = "chrome";
  }
  if (q.encryption && q.encryption !== "none") p.encryption = q.encryption;
  const net = (q.type || "tcp").toLowerCase();
  if (!applyTransport(p, net, { host: q.host || "", path: q.path || "", serviceName: q.serviceName, mode: q.mode, headerType: q.headerType })) {
    return fail(`vless: unsupported transport "${net}"`);
  }
  p._insecure = truthy(q.allowInsecure) || truthy(q.insecure);
  p._scvCapable = true;
  return p;
}

function parseTrojan(uri) {
  const { body, query: q, name } = splitUri(uri, "trojan");
  const uhp = userHostPort(body);
  if (!uhp || !uhp.user) return fail("trojan: expected password@host:port");
  const p = { name, type: "trojan", server: uhp.server, port: uhp.port, password: decode(uhp.user) };
  const sni = q.sni || q.peer || "";
  if (sni) p.sni = sni;
  if (q.alpn) p.alpn = list(q.alpn);
  if (q.fp) p["client-fingerprint"] = q.fp;
  const net = (q.type || (q.ws === "1" ? "ws" : "")).toLowerCase();
  if (net && net !== "tcp") {
    if (!applyTransport(p, net, { host: q.host || "", path: q.path || q.wspath || "", serviceName: q.serviceName })) {
      return fail(`trojan: unsupported transport "${net}"`);
    }
  }
  if (q.group) p._group = q.group;
  p._insecure = truthy(q.allowInsecure) || truthy(q.insecure);
  p._scvCapable = true;
  return p;
}

const SS_CIPHERS_DEPRECATED = new Set(["chacha20"]);

function parsePlugin(str, p) {
  const parts = String(str || "").split(";");
  const plugin = parts.shift();
  const opts = {};
  for (const kv of parts) {
    const i = kv.indexOf("=");
    if (i === -1) opts[kv] = true;
    else opts[kv.slice(0, i)] = kv.slice(i + 1);
  }
  if (plugin === "obfs-local" || plugin === "simple-obfs" || plugin === "obfs") {
    p.plugin = "obfs";
    p["plugin-opts"] = { mode: opts.obfs || "http", host: opts["obfs-host"] || "" };
  } else if (plugin === "v2ray-plugin") {
    p.plugin = "v2ray-plugin";
    p["plugin-opts"] = { mode: opts.mode || "websocket", host: opts.host || "", path: opts.path || "/", tls: "tls" in opts, mux: "mux" in opts };
    p._v2rayPlugin = true;
  } else if (plugin) {
    return `ss: unsupported plugin "${plugin}"`;
  }
  return null;
}

function parseSs(uri) {
  const { body, query: q, name } = splitUri(uri, "ss");
  let method, password, server, port;
  const at = body.lastIndexOf("@");
  if (at !== -1) {
    const hp = hostPort(body.slice(at + 1));
    if (!hp) return fail("ss: bad host:port");
    ({ server, port } = hp);
    const userRaw = decode(body.slice(0, at));
    const dec = b64decode(userRaw);
    const cred = dec && dec.includes(":") ? dec : userRaw;
    const i = cred.indexOf(":");
    if (i === -1) return fail("ss: bad credentials");
    method = cred.slice(0, i);
    password = cred.slice(i + 1);
  } else {
    const dec = b64decode(body);
    const m = dec && /^(.+?):(.*)@(.+):(\d+)$/s.exec(dec);
    if (!m) return fail("ss: bad legacy link");
    method = m[1];
    password = m[2];
    const hp = hostPort(`${m[3]}:${m[4]}`);
    if (!hp) return fail("ss: bad host:port");
    ({ server, port } = hp);
  }
  const p = { name, type: "ss", server, port, cipher: method, password };
  if (q.plugin) {
    const err = parsePlugin(q.plugin, p);
    if (err) return fail(err);
  }
  if (q.group) p._group = b64decode(q.group) || q.group;
  if (SS_CIPHERS_DEPRECATED.has(method)) p._deprecated = true;
  p._scvCapable = !!p._v2rayPlugin;
  return p;
}

function parseVmess(uri) {
  const raw = uri.slice("vmess://".length);
  const h = raw.indexOf("#");
  const json = b64decode(h === -1 ? raw : raw.slice(0, h));
  let j;
  try { j = JSON.parse(json); } catch { return fail("vmess: payload is not base64 JSON"); }
  const port = parseInt(j.port, 10);
  if (!j.add || !port || !j.id) return fail("vmess: missing add/port/id");
  const p = {
    name: String(j.ps || (h !== -1 ? decodeName(raw.slice(h + 1)) : "")).trim(),
    type: "vmess", server: String(j.add), port, uuid: String(j.id),
    alterId: parseInt(j.aid, 10) || 0, cipher: j.scy || "auto"
  };
  p.tls = String(j.tls || "").toLowerCase() === "tls";
  const sni = j.sni || "";
  if (sni) p.servername = sni;
  if (j.alpn) p.alpn = list(j.alpn);
  if (j.fp) p["client-fingerprint"] = j.fp;
  const net = String(j.net || "tcp").toLowerCase();
  if (!applyTransport(p, net, { host: j.host || "", path: j.path || "", serviceName: j.path, headerType: j.type })) {
    return fail(`vmess: unsupported transport "${net}"`);
  }
  p._scvCapable = true;
  return p;
}

function parseAnytls(uri) {
  const { body, query: q, name } = splitUri(uri, "anytls");
  const uhp = userHostPort(body);
  if (!uhp || !uhp.user) return fail("anytls: expected password@host:port");
  const p = { name, type: "anytls", server: uhp.server, port: uhp.port, password: decode(uhp.user) };
  const sni = q.sni || q.peer || "";
  if (sni) p.sni = sni;
  if (q.alpn) p.alpn = list(q.alpn);
  if (q.fp) p["client-fingerprint"] = q.fp;
  p._insecure = truthy(q.insecure) || truthy(q.allowInsecure);
  p._scvCapable = true;
  return p;
}

function parseHysteria2(uri) {
  const scheme = uri.startsWith("hy2://") ? "hy2" : "hysteria2";
  const { body, query: q, name } = splitUri(uri, scheme);
  const uhp = userHostPort(body);
  if (!uhp) return fail("hysteria2: expected password@host:port");
  const p = { name, type: "hysteria2", server: uhp.server, port: uhp.port, password: decode(uhp.user) };
  const sni = q.sni || q.peer || "";
  if (sni) p.sni = sni;
  if (q.obfs) p.obfs = q.obfs;
  if (q["obfs-password"]) p["obfs-password"] = q["obfs-password"];
  if (q.mport) p.ports = q.mport;
  if (q.alpn) p.alpn = list(q.alpn);
  p._insecure = truthy(q.insecure) || truthy(q.allowInsecure);
  p._scvCapable = true;
  return p;
}

function parseTuic(uri) {
  const { body, query: q, name } = splitUri(uri, "tuic");
  const uhp = userHostPort(body);
  if (!uhp) return fail("tuic: expected uuid:password@host:port");
  const cred = decode(uhp.user);
  const i = cred.indexOf(":");
  const p = { name, type: "tuic", server: uhp.server, port: uhp.port };
  if (i === -1) p.token = cred;
  else { p.uuid = cred.slice(0, i); p.password = cred.slice(i + 1); }
  const sni = q.sni || q.peer || "";
  if (sni) p.sni = sni;
  if (q.alpn) p.alpn = list(q.alpn);
  if (q.congestion_control) p["congestion-controller"] = q.congestion_control;
  if (q.udp_relay_mode) p["udp-relay-mode"] = q.udp_relay_mode;
  if (truthy(q.disable_sni)) p["disable-sni"] = true;
  p._insecure = truthy(q.allow_insecure) || truthy(q.insecure) || truthy(q.allowInsecure);
  p._scvCapable = true;
  return p;
}

const PARSERS = [
  ["vless://", parseVless],
  ["vmess://", parseVmess],
  ["trojan://", parseTrojan],
  ["ss://", parseSs],
  ["anytls://", parseAnytls],
  ["hysteria2://", parseHysteria2],
  ["hy2://", parseHysteria2],
  ["tuic://", parseTuic]
];

/**
 * @param {string} uri a share link
 * @returns proxy object, or { error } when the URI is unsupported or broken
 */
function parseUri(uri) {
  const s = String(uri || "").trim();
  const entry = PARSERS.find(([prefix]) => s.toLowerCase().startsWith(prefix));
  if (!entry) return fail("unsupported scheme");
  try {
    const p = entry[1](s);
    if (!p.error && !p.name) p.name = `${p.server}:${p.port}`;
    return p;
  } catch (e) {
    return fail(`${entry[0].slice(0, -3)}: ${e.message}`);
  }
}

module.exports = { parseUri, parseQuery, b64decode, decodeName };
