"use strict";
/**
 * Validation of Surge-style rule lists (`TYPE,value[,options]`).
 */
const { localListName } = require("./template");
const SH = require("../../public/shared.js");

const KNOWN_TYPES = new Set([
  "DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "DOMAIN-REGEX", "DOMAIN-WILDCARD",
  "IP-CIDR", "IP-CIDR6", "IP-ASN", "IP-SUFFIX", "GEOIP", "GEOSITE",
  "SRC-IP-CIDR", "SRC-IP-SUFFIX", "SRC-PORT", "DST-PORT", "IN-PORT",
  "PROCESS-NAME", "PROCESS-PATH", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX",
  "USER-AGENT", "URL-REGEX", "NETWORK", "UID", "SRC-GEOIP", "SRC-IP-ASN", "AND", "OR", "NOT", "RULE-SET", "MATCH", "FINAL"
]);
const IP_TYPES = new Set(["IP-CIDR", "IP-CIDR6", "GEOIP", "IP-ASN", "IP-SUFFIX"]);
const END_MARKER = /^\s*#\s*subconverterhub:\s*end-of-order\b/im;
// rule types the generator drops (Clash cannot use them from a Surge list)
const DROPPED_TYPES = ["USER-AGENT", "URL-REGEX", "AND", "OR", "NOT", "RULE-SET"];

function ruleLines(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((raw, i) => ({ raw, line: i + 1, t: raw.trim() }))
    .filter(l => l.t && !l.t.startsWith("#") && !l.t.startsWith(";") && !l.t.startsWith("//"));
}

/** Number of IP-CIDR/IP-CIDR6/GEOIP rules without no-resolve. */
function ipWithoutNoResolve(text) {
  return ruleLines(text).filter(l => {
    const parts = l.t.split(",").map(s => s.trim());
    return ["IP-CIDR", "IP-CIDR6", "GEOIP"].includes(parts[0].toUpperCase()) &&
      !parts.slice(2).some(o => o.toLowerCase() === "no-resolve");
  }).length;
}

/** true if the list only has IP rules (or nothing). */
function isIpOnly(text) {
  return ruleLines(text).every(l => IP_TYPES.has(l.t.split(",")[0].trim().toUpperCase()));
}

/**
 * @param {string} text content
 * @param {object} [opts] { endOfOrder: boolean } lists at the end of the order may have IP rules without no-resolve
 */
function validateRuleList(text, opts = {}) {
  const errors = [];
  const warnings = [];
  const endOfOrder = !!opts.endOfOrder || END_MARKER.test(text || "");
  let count = 0;
  for (const l of ruleLines(text)) {
    count++;
    const parts = l.t.split(",").map(s => s.trim());
    const type = parts[0].toUpperCase();
    if (!KNOWN_TYPES.has(type)) {
      errors.push(`Line ${l.line}: unknown rule type "${parts[0]}"`);
      continue;
    }
    if (parts[0] !== type) warnings.push(`Line ${l.line}: lower-case type "${parts[0]}" is ignored by Clash; write it in upper case`);
    if (!["AND", "OR", "NOT", "MATCH", "FINAL"].includes(type) && !parts[1]) {
      errors.push(`Line ${l.line}: rule without a value`);
      continue;
    }
    const opt = parts.slice(2).map(s => s.toLowerCase());
    if (["IP-CIDR", "IP-CIDR6", "GEOIP"].includes(type) && !opt.includes("no-resolve") && !endOfOrder) {
      warnings.push(`Line ${l.line}: ${type} without no-resolve forces a DNS lookup for every connection that reaches it`);
    }
    const problem = SH.LIST_TYPES.some(([t]) => t === type) ? SH.ruleValueProblem(type, parts[1]) : null;
    if (problem) errors.push(`Line ${l.line}: ${type}: ${problem}`);
    if (type === "URL-REGEX") warnings.push(`Line ${l.line}: URL-REGEX does not work in Clash and is left out of the config`);
    else if (DROPPED_TYPES.includes(type)) warnings.push(`Line ${l.line}: ${type} is not supported in Clash rule lists and is left out of the config`);
    if (["MATCH", "FINAL"].includes(type)) warnings.push(`Line ${l.line}: ${type} inside a list is ignored; use a []FINAL ruleset in the template`);
    if (type === "IP-CIDR" && parts[1] && !/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(parts[1])) {
      warnings.push(`Line ${l.line}: IP-CIDR value looks wrong: "${parts[1]}"`);
    }
  }
  return { errors, warnings, count, endOfOrder };
}

/**
 * Lists that sit at the "end of the order" in the template: after them come
 * only IP-only lists or []GEOIP/[]FINAL/[]MATCH rules.
 * @param {object} doc parsed template
 * @param {(name:string)=>string|null} readList reads a list's content
 */
function endOfOrderLists(doc, readList) {
  const rs = doc.items.filter(i => i.kind === "ruleset" && i.enabled);
  const result = new Set();
  for (let i = rs.length - 1; i >= 0; i--) {
    const src = rs[i].source;
    if (/^\[\](GEOIP|FINAL|MATCH)\b/.test(src)) continue;
    const name = localListName(src);
    if (!name) break;
    result.add(name);
    const text = readList(name);
    if (text == null || !isIpOnly(text)) break;
  }
  return result;
}

module.exports = { KNOWN_TYPES, IP_TYPES, END_MARKER, validateRuleList, endOfOrderLists, isIpOnly, ipWithoutNoResolve, ruleLines };
