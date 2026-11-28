"use strict";
/**
 * Provider subscriptions: fetch, base64-decode, extract node URIs, rename,
 * add the [PREFIX] tag, and fall back to the cache when the fetch fails or
 * returns no nodes. Cached nodes go through the same rename as live ones.
 */
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { renameNodes, loadRenameRules, safeDecode } = require("./renamer");
const { extractAccountInfo } = require("./accountinfo");

const DEFAULT_UA = "ClashMeta/1.18.0";

function cacheFile(cacheDir, name) {
  return path.join(cacheDir, `${name}.json`);
}

function loadCache(cacheDir, name) {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(cacheDir, name), "utf8"));
  } catch {
    return null;
  }
}

/** Cache format: {time, data, userinfo?, info?} where data is the raw node list joined by \n. */
function saveCache(cacheDir, name, data, now = Date.now(), userinfo, info) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const doc = { time: now, data };
    if (userinfo) doc.userinfo = userinfo;
    if (info) doc.info = info;
    fs.writeFileSync(cacheFile(cacheDir, name), JSON.stringify(doc, null, 2));
  } catch (e) {
    console.error("[cache]", e.message);
  }
}

async function defaultFetcher(url, userAgent) {
  const res = await axios.get(url, {
    responseType: "text",
    transformResponse: [d => d],
    headers: { "User-Agent": userAgent || DEFAULT_UA },
    timeout: 20000
  });
  return { status: res.status, data: String(res.data ?? ""), headers: res.headers };
}

function decodeBase64(text) {
  try {
    return Buffer.from(String(text).trim(), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function extractNodes(text) {
  if (!text) return [];
  const clean = text.replace(/\u0000/g, "").replace(/[​-‍﻿]/g, "");
  const regex =
    /(vless:\/\/[^\s"'<>]+|vmess:\/\/[^\s"'<>]+|trojan:\/\/[^\s"'<>]+|ss:\/\/[^\s"'<>]+|anytls:\/\/[^\s"'<>]+)/g;
  const matches = clean.match(regex);
  return matches ? [...new Set(matches)] : [];
}

function addTag(lines, prefix) {
  const tag = `[${prefix}]`;
  return lines.map(line => {
    if (!line.includes("://")) return line;
    const idx = line.indexOf("#");
    if (idx === -1) return `${line}#${tag}`;
    return `${line.slice(0, idx)}#${line.slice(idx + 1)} ${tag}`;
  });
}

/** Only the readable name of a node (never host/uuid/password). */
function nodeName(line) {
  const idx = line.indexOf("#");
  const proto = (line.match(/^([a-z0-9]+):\/\//i) || [])[1] || "?";
  const name = idx === -1 ? "" : safeDecode(line.slice(idx + 1));
  return { proto, name };
}

/** Account info of a cache file (computed for caches written before it was stored). */
function cachedInfo(cached) {
  if (!cached || !cached.data) return null;
  return cached.info || extractAccountInfo(cached.data.split("\n"), cached.userinfo, cached.time);
}

function headerOf(headers, name) {
  if (!headers) return null;
  const v = typeof headers.get === "function" ? headers.get(name) : headers[name];
  return v ? String(v) : null;
}

/**
 * Resolve one provider.
 * @param {string} name upper-case provider name
 * @param {object} provider {url, prefix, userAgent}
 * @param {object} ctx {cacheDir, rules?, renameFilePath?, fetcher?, now?}
 * @returns result with `output` (plain text, before base64) and metadata
 */
async function getProvider(name, provider, ctx) {
  const fetcher = ctx.fetcher || defaultFetcher;
  const rules = ctx.rules || loadRenameRules(ctx.renameFilePath);
  const now = ctx.now || Date.now();
  const cached = loadCache(ctx.cacheDir, name);
  const result = {
    name,
    at: now,
    source: "none",
    ok: false,
    httpStatus: null,
    error: null,
    liveCount: 0,
    nodes: [],
    output: "",
    userinfo: cached?.userinfo || null,
    info: cachedInfo(cached),
    cacheTime: cached?.time || null
  };

  const finish = rawNodes => {
    const tagged = addTag(renameNodes(rawNodes, rules), provider.prefix);
    result.nodes = tagged;
    result.output = tagged.join("\n");
    return result;
  };

  try {
    const res = await fetcher(provider.url, provider.userAgent);
    result.httpStatus = res.status;
    const nodes = extractNodes(decodeBase64(res.data));
    result.liveCount = nodes.length;

    if (nodes.length > 0) {
      const userinfo = headerOf(res.headers, "subscription-userinfo");
      const info = extractAccountInfo(nodes, userinfo, now);
      saveCache(ctx.cacheDir, name, nodes.join("\n"), now, userinfo, info);
      result.userinfo = userinfo;
      result.info = info;
      result.source = "live";
      result.ok = true;
      result.cacheTime = now;
      return finish(nodes);
    }
    result.error = "The response had 0 nodes";
    if (cached?.data) {
      result.source = "cache";
      return finish(cached.data.split("\n"));
    }
    return result;
  } catch (e) {
    result.httpStatus = e.response?.status || null;
    result.error = e.message;
    console.error(`[provider] ${name}:`, e.message);
    if (!cached?.data) return result;
    result.source = "cache";
    return finish(cached.data.split("\n"));
  }
}

module.exports = {
  DEFAULT_UA,
  cacheFile,
  loadCache,
  saveCache,
  decodeBase64,
  extractNodes,
  addTag,
  nodeName,
  cachedInfo,
  getProvider
};
