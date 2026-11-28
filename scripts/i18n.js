#!/usr/bin/env node
"use strict";
/**
 * Message catalogs of the admin UI.
 *
 *   node scripts/i18n.js            check: every key has a translation, no stale keys, no untranslated UI text
 *   node scripts/i18n.js --write    also rewrite public/i18n/en.json from the sources (and add missing
 *                                   keys to zh-CN.json with an empty value, so they show up in review)
 *
 * Keys are the English texts, collected from:
 *   public/app.js, public/template.js   t("..."), tx("..."), plural(n, "one", "many")
 *   public/index.html                   text, title/placeholder/aria-label, [data-i18n-html] elements
 *   src/**, public/shared.js            messages shown in the admin: httpError(), invalid(), Error(),
 *                                       errors/warnings.push(), ruleValueProblem() results
 * Needs the dev dependencies (acorn).
 */
const fs = require("fs");
const path = require("path");
const acorn = require("acorn");
const walk = require("acorn-walk");

const ROOT = path.join(__dirname, "..");
const CLIENT = ["public/app.js", "public/template.js", "public/setup.js"];
const SERVER = ["public/shared.js", ...walkJs(path.join(ROOT, "src")).map(f => path.relative(ROOT, f).replace(/\\/g, "/"))];
const CAT_DIR = path.join(ROOT, "public", "i18n");

function walkJs(dir) {
  let out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, d.name);
    if (d.isDirectory()) out = out.concat(walkJs(f));
    else if (d.name.endsWith(".js")) out.push(f);
  }
  return out;
}
const parse = file => acorn.parse(fs.readFileSync(path.join(ROOT, file), "utf8"), { ecmaVersion: "latest", sourceType: "script", locations: true });
const calleeName = c => (!c ? "" : c.type === "Identifier" ? c.name : c.type === "MemberExpression" && !c.computed ? c.property.name : "");

/** Placeholder name for an expression, like the codemod used. */
function phName(expr, used) {
  let n = "x";
  if (expr.type === "Identifier") n = expr.name;
  else if (expr.type === "MemberExpression" && !expr.computed) n = expr.property.name;
  else if (expr.type === "CallExpression") n = calleeName(expr.callee) || "x";
  if (n === "length") n = "n";
  n = n.replace(/[^A-Za-z0-9_]/g, "") || "x";
  let k = n, i = 2;
  while (used.has(k)) k = n + i++;
  used.add(k);
  return k;
}
/** Message template of an expression: literal, template literal, or "a" + b concatenation. null if not text. */
function messageOf(node, used = new Set()) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    let s = "";
    node.quasis.forEach((q, i) => {
      s += q.value.cooked;
      if (i < node.expressions.length) s += `{${phName(node.expressions[i], used)}}`;
    });
    return s;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const a = messageOf(node.left, used), b = messageOf(node.right, used);
    if (a == null && b == null) return null;
    return (a ?? `{${phName(node.left, used)}}`) + (b ?? `{${phName(node.right, used)}}`);
  }
  if (node.type === "ConditionalExpression") return null;
  return null;
}
const isText = s => typeof s === "string" && /[A-Za-z]{2}/.test(s.replace(/\{[A-Za-z0-9_]+\}/g, ""));

function clientKeys() {
  const keys = new Map(); // key -> "file:line"
  for (const file of CLIENT) {
    walk.simple(parse(file), {
      CallExpression(node) {
        const name = calleeName(node.callee);
        const at = `${file}:${node.loc.start.line}`;
        if ((name === "t" || name === "tx") && node.arguments[0]) {
          const a = node.arguments[0];
          if (a.type === "Literal" && typeof a.value === "string") keys.set(a.value, at);
        }
        if (name === "plural" && node.arguments[1] && node.arguments[1].type === "Literal") {
          const one = node.arguments[1].value;
          const many = node.arguments[2] && node.arguments[2].type === "Literal" ? node.arguments[2].value : one + "s";
          keys.set(`{n} ${one}`, at);
          keys.set(`{n} ${many}`, at);
        }
      }
    });
  }
  return keys;
}

/** UI text left as a plain literal in the client files (not wrapped in t()). */
function untranslated() {
  const found = [];
  const SKIP_CALLEES = new Set(["t", "tx", "tm", "$", "querySelector", "querySelectorAll", "api", "fetch", "addEventListener", "setAttribute", "getAttribute",
    "startsWith", "endsWith", "includes", "split", "replace", "indexOf", "match", "test", "exec", "RegExp", "encodeURIComponent", "enc", "navigate", "icon",
    "closest", "has", "get", "set", "delete", "add", "remove", "toggle", "createElement", "replaceState", "join", "localeCompare", "listRef", "backupCall",
    "showHistory", "go", "log", "warn", "error", "info", "crumb", "replaceRoute", "rulesetKind", "insertAt", "Event"]);
  const ALLOWED = new Set(["use strict", "btn primary", "btn ghost status-btn ", "Shadowrocket", "Stash", "Surge", "Hiddify",
    "Clash Meta / Mihomo", "Clash Verge", "Clash for Windows", "Quantumult X", "US => USA", "ALPHA", "🇭🇰 HK ALPHA", "🎵 Spotify Group", "🚀 Main Group", "e.g. IEPL, USA", "my_rules", "streaming", "no-resolve"]);
  const SKIP_KEYS = new Set(["class", "id", "href", "type", "value", "role", "style", "autocomplete", "d", "viewBox", "rel", "target", "download", "accept", "colspan", "content-type", "x-sch", "x-sch-lang", "data-page", "source", "group", "url", "interval", "lang", "key", "code", "behavior", "block", "name", "kind", "mode", "for", "tabindex"]);
  const TEXT_PROPS = new Set(["text", "title", "label", "placeholder", "aria-label", "hint", "okText", "cancelText"]);
  for (const file of CLIENT) {
    walk.ancestor(parse(file), {
      Literal(node, anc) { check(node, anc, typeof node.value === "string" ? node.value : null); },
      TemplateLiteral(node, anc) { check(node, anc, node.quasis.map(q => q.value.cooked).join("{x}")); }
    });
    function check(node, anc, s) {
      if (s == null || ALLOWED.has(s) || /^\[(translate|replace)\]\n/.test(s)) return; // rename-file examples are data
      const plain = s.replace(/\{x\}/g, "");
      // shown text: the value of text/title/label/placeholder, or a child of el()
      let shown = false;
      for (let i = anc.length - 2; i >= 0; i--) {
        const a = anc[i];
        if (["ConditionalExpression", "LogicalExpression", "TemplateLiteral", "ArrayExpression", "SpreadElement"].includes(a.type) ||
          (a.type === "BinaryExpression" && a.operator === "+")) continue;
        if (a.type === "Property") shown = a.value === anc[i + 1] && TEXT_PROPS.has(a.key.name || a.key.value);
        else if (a.type === "CallExpression") shown = calleeName(a.callee) === "el" && a.arguments.indexOf(anc[i + 1]) >= 2;
        break;
      }
      // multi-word English, a capitalised word, or any word in shown text: UI text
      if (!(/[A-Za-z]{2,}[,.;:)]? [(]?[A-Za-z]{2,}|^[A-Z][a-z]{2,}\b/.test(plain) || (shown && /[a-z]{3,}/.test(plain)))) return;
      if (/^</.test(s) || /^[\w%-]+\/[\d.]+$/.test(s) || /^(https?:\/\/|\/|#\/|[\w.-]+\.(list|txt|toml|yaml)$)/.test(s)) return;
      for (let i = anc.length - 2; i >= 0; i--) {
        const a = anc[i];
        if (a.type === "CallExpression" && SKIP_CALLEES.has(calleeName(a.callee))) return;
        if (a.type === "Property" && a.key === anc[i + 1]) return;
        if (a.type === "Property" && SKIP_KEYS.has(a.key.name || a.key.value)) return;
        if (a.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(a.operator)) return;
        if (a.type === "SwitchCase") return;
        if (a.type === "MemberExpression" && a.property === anc[i + 1]) return;
        if (/Statement$|Declaration$/.test(a.type) && a.type !== "ReturnStatement") break;
      }
      found.push(`${file}:${node.loc.start.line}: ${JSON.stringify(s)}`);
    }
  }
  return found;
}

/** Messages produced on the server (or in shared code) that the admin shows. */
function serverKeys() {
  const keys = new Map();
  const MSG_CALLS = { httpError: 1, invalid: 0, Error: 0 };
  for (const file of SERVER) {
    const ast = parse(file);
    const add = (node, at) => {
      const m = messageOf(node);
      if (m != null && isText(m)) keys.set(m, `${file}:${at}`);
    };
    walk.ancestor(ast, {
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (name in MSG_CALLS) add(node.arguments[MSG_CALLS[name]], node.loc.start.line);
        if (name === "push" && node.callee.type === "MemberExpression") {
          const obj = node.callee.object;
          const on = obj.type === "Identifier" ? obj.name : obj.type === "MemberExpression" ? obj.property.name : "";
          if (/^(errors|warnings)$/.test(on)) {
            const a = node.arguments[0];
            if (a && a.type === "ObjectExpression") {
              const p = a.properties.find(x => x.key && (x.key.name === "message"));
              if (p) add(p.value, node.loc.start.line);
            } else add(a, node.loc.start.line);
          }
        }
      },
      NewExpression(node) { if (calleeName(node.callee) === "Error") add(node.arguments[0], node.loc.start.line); },
      ReturnStatement(node, anc) {
        const fn = [...anc].reverse().find(a => a.type === "FunctionDeclaration");
        if (!fn || fn.id.name !== "ruleValueProblem" || !node.argument) return;
        const arg = node.argument;
        const branches = arg.type === "ConditionalExpression" ? [arg.consequent, arg.alternate] : [arg];
        for (const b of branches) add(b, node.loc.start.line);
      }
    });
  }
  return keys;
}

/** Static text of index.html. */
function htmlKeys() {
  const keys = new Map();
  for (const page of ["index.html", "setup.html"]) htmlKeysOf(fs.readFileSync(path.join(ROOT, "public", page), "utf8"), keys);
  return keys;
}
function htmlKeysOf(html, keys) {
  const norm = s => s.replace(/\s+/g, " ").trim();
  let body = html.slice(html.indexOf("<body"));
  // [data-i18n-html] elements: their inner HTML is one key
  body = body.replace(/<(\w+)([^>]*\bdata-i18n-html\b[^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, attrs, inner) => { keys.set(norm(inner), "index.html"); return ""; });
  body = body.replace(/<(script|style|code|pre|textarea)\b[\s\S]*?<\/\1>/g, "");
  body = body.replace(/<option[^>]*translate="no"[^>]*>[\s\S]*?<\/option>/g, "");
  body.replace(/\b(title|placeholder|aria-label)="([^"]+)"/g, (m, a, v) => { if (isText(v)) keys.set(v.replace(/&amp;/g, "&"), "index.html"); });
  body.replace(/>([^<>]+)</g, (m, text) => {
    const v = norm(text.replace(/&amp;/g, "&").replace(/&nbsp;/g, " "));
    if (isText(v)) keys.set(v, "index.html");
  });
  const title = /<title>([^<]+)<\/title>/.exec(html);
  if (title) keys.set(title[1], "index.html");
}

function collect() {
  const all = new Map([...htmlKeys(), ...serverKeys(), ...clientKeys()]);
  return all;
}

function check({ write = false } = {}) {
  const keys = collect();
  const sorted = [...keys.keys()].sort();
  const en = Object.fromEntries(sorted.map(k => [k, k]));
  const zhFile = path.join(CAT_DIR, "zh-CN.json");
  const zh = fs.existsSync(zhFile) ? JSON.parse(fs.readFileSync(zhFile, "utf8")) : {};
  const missing = sorted.filter(k => !zh[k]);
  const stale = Object.keys(zh).filter(k => !keys.has(k));
  const placeholderMismatch = sorted.filter(k => zh[k] && JSON.stringify((k.match(/\{\w+\}/g) || []).sort()) !== JSON.stringify((zh[k].match(/\{\w+\}/g) || []).sort()));
  if (write) {
    fs.mkdirSync(CAT_DIR, { recursive: true });
    fs.writeFileSync(path.join(CAT_DIR, "en.json"), JSON.stringify(en, null, 1) + "\n");
    const merged = Object.fromEntries(sorted.map(k => [k, zh[k] || ""]));
    fs.writeFileSync(zhFile, JSON.stringify(merged, null, 1) + "\n");
  }
  const enFile = path.join(CAT_DIR, "en.json");
  const enNow = fs.existsSync(enFile) ? JSON.parse(fs.readFileSync(enFile, "utf8")) : {};
  const enStale = JSON.stringify(Object.keys(enNow).sort()) !== JSON.stringify(sorted);
  return { keys: sorted, missing, stale, placeholderMismatch, untranslated: untranslated(), enStale, where: keys };
}

module.exports = { check, collect, untranslated };

if (require.main === module) {
  const r = check({ write: process.argv.includes("--write") });
  console.log(`${r.keys.length} keys; ${r.missing.length} without a Chinese translation; ${r.stale.length} stale; ${r.untranslated.length} untranslated literals; en.json ${r.enStale ? "out of date" : "ok"}`);
  for (const k of r.untranslated) console.log("UNTRANSLATED " + k);
  for (const k of r.placeholderMismatch) console.log("PLACEHOLDERS " + JSON.stringify(k));
  if (process.argv.includes("--missing")) for (const k of r.missing) console.log("MISSING " + JSON.stringify(k) + "  @ " + r.where.get(k));
  process.exitCode = r.missing.length || r.stale.length || r.untranslated.length || r.placeholderMismatch.length || r.enStale ? 1 : 0;
}
