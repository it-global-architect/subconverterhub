"use strict";
/**
 * Evaluate the PCRE-style regexes used in templates (group members,
 * include/exclude_remarks, emoji rules) with JavaScript RegExp.
 *
 * Semantics follow the reference converter: an unanchored search, multiline,
 * Unicode. A leading global flag group such as `(?i)` becomes a RegExp flag;
 * scoped groups such as `(?i:...)` are supported natively by Node >= 23.
 * A regex that does not compile never matches.
 */

const cache = new Map();

function compile(src) {
  if (cache.has(src)) return cache.get(src);
  let body = String(src);
  let flags = "m";
  const lead = /^\(\?([a-zA-Z]+)\)/.exec(body);
  if (lead && /^[imsx]+$/.test(lead[1])) {
    body = body.slice(lead[0].length);
    if (lead[1].includes("i")) flags += "i";
    if (lead[1].includes("s")) flags += "s";
  }
  let re = null;
  for (const f of [flags + "u", flags]) {
    try { re = new RegExp(body, f); break; } catch {}
  }
  if (cache.size > 5000) cache.clear();
  cache.set(src, re);
  return re;
}

/** true if `pattern` is found anywhere in `text`. */
function find(text, pattern) {
  const re = compile(pattern);
  return !!re && re.test(String(text));
}

function isValid(pattern) {
  return compile(pattern) !== null;
}

module.exports = { compile, find, isValid };
