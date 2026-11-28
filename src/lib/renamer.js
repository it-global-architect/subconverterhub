"use strict";
/**
 * Node name rename engine.
 *
 * File format (sections, one rule per line, `#` starts a comment):
 *
 *   [translate]                 aliases => canonical name; one pass, longest alias wins,
 *   日本 | 东京 => Japan          file order does not matter
 *   United States | 美国 => USA
 *
 *   [replace]                   applied in file order, after [translate]
 *   "Best effort" => "Best-effort"         literal (quotes keep spaces)
 *   /^(\d+)x$/i => "$1 x"                  regex with $1 groups
 *
 *   [remove]                    words/tags deleted from names
 *   IEPL | BGP | "(Recommended)"
 *
 *   [options]
 *   separators = "_|"           characters turned into spaces
 *   dedupe = tags               drop words that repeat a [tag] ("[Japan] Japan 01" -> "[Japan] 01"); or off
 *
 * Matching: an alias or term that contains CJK matches anywhere; Latin text matches whole
 * words only (not inside another word) and ignores case. Translations are padded with
 * spaces, so "中转9洛杉矶1" becomes "9 Los Angeles 1".
 *
 * The legacy format (`a|b=Final`, `a=` to delete, applied in order) is still read: it is
 * converted to the format above when parsed (see convertLegacy).
 */
const fs = require("fs");

const SECTIONS = ["translate", "replace", "remove", "options"];
const CJK = /[⺀-⿟　-〿぀-ヿ㄀-ㆿ㐀-䶿一-鿿豈-﫿＀-￯]/;
const WORD = "A-Za-z0-9À-ɏ";
const DEFAULT_OPTIONS = { separators: "_|", dedupe: "tags" };

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const escapeRe = s => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/* ---------------- parsing ---------------- */

/** Split by an unquoted separator; returns trimmed parts with quotes removed. */
function splitValues(text, sep, line, errors) {
  const parts = [];
  let cur = "";
  let quoted = false;
  let hadQuote = false;
  const push = () => { parts.push(hadQuote ? cur : cur.trim()); cur = ""; hadQuote = false; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === "\\" && i + 1 < text.length) cur += text[++i];
      else if (ch === '"') quoted = false;
      else cur += ch;
      continue;
    }
    if (ch === '"') { if (!hadQuote) cur = ""; quoted = true; hadQuote = true; continue; }
    if (text.startsWith(sep, i)) { push(); i += sep.length - 1; continue; }
    if (hadQuote && /\s/.test(ch)) continue;
    cur += ch;
  }
  if (quoted) errors.push({ line, message: "Unclosed quote" });
  push();
  return parts;
}

/** Value of one side of `=>` (quoted or bare). */
function oneValue(text) {
  const t = text.trim();
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(t);
  return m ? m[1].replace(/\\(.)/g, "$1") : t;
}

function stripComment(raw) {
  let q = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && q) { i++; continue; }
    if (ch === '"') q = !q;
    else if (ch === "#" && !q && (i === 0 || /\s/.test(raw[i - 1]))) return raw.slice(0, i);
  }
  return raw;
}

function isLegacy(text) {
  const lines = String(text || "").split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("#") && !l.startsWith("//"));
  if (!lines.length) return false;
  if (lines.some(l => /^\[(translate|replace|remove|options)\]$/i.test(l) || l.includes("=>"))) return false;
  return lines.some(l => l.includes("="));
}

/**
 * Legacy `alias1|alias2=Final` / `alias=` lines -> new format text.
 * A leading/trailing "_" in the value (the old way to force a space) is dropped:
 * translations are padded with spaces anyway.
 */
function convertLegacy(text) {
  const translate = [];
  const remove = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith("#") || l.startsWith("//")) { (translate.length || !remove.length ? translate : remove).push("# " + l.replace(/^(#|\/\/)\s?/, "")); continue; }
    const i = l.indexOf("=");
    if (i === -1) continue;
    const aliases = l.slice(0, i).split("|").map(s => s.trim()).filter(Boolean);
    const value = l.slice(i + 1).trim().replace(/^_+|_+$/g, "").trim();
    const q = s => (/^\s|\s$|[|#"=]|^\[|=>/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
    if (!aliases.length) continue;
    if (value) translate.push(`${aliases.map(q).join(" | ")} => ${q(value)}`);
    else remove.push(aliases.map(q).join(" | "));
  }
  const drop = arr => { while (arr.length && arr[arr.length - 1].startsWith("#")) arr.pop(); return arr; };
  return ["# Converted from the old format.", "", "[translate]", ...drop(translate), "", "[remove]", ...drop(remove), ""].join("\n");
}

/**
 * Parse a rename file.
 * @returns {{ translate: object[], replace: object[], remove: object[], options: object,
 *   errors: {line,message}[], warnings: {line,message}[], legacy: boolean }}
 */
function parseRenameFile(text) {
  const legacy = isLegacy(text);
  const src = legacy ? convertLegacy(text) : String(text || "");
  const out = { translate: [], replace: [], remove: [], options: { ...DEFAULT_OPTIONS }, errors: [], warnings: [], legacy };
  let section = legacy ? null : null;
  const seen = new Map();
  src.split(/\r?\n/).forEach((raw, i) => {
    const line = legacy ? null : i + 1;
    const l = stripComment(raw).trim();
    if (!l || l.startsWith("//")) return;
    const sec = /^\[([a-z]+)\]$/i.exec(l);
    if (sec) {
      section = sec[1].toLowerCase();
      if (!SECTIONS.includes(section)) { out.errors.push({ line, message: `Unknown section [${sec[1]}]; use [translate], [replace], [remove] or [options]` }); section = "?"; }
      return;
    }
    if (section === "?") return;
    if (!section) { out.errors.push({ line, message: "Rule outside a section: start with [translate], [replace], [remove] or [options]" }); return; }
    if (section === "options") {
      const m = /^([a-z]+)\s*=\s*(.*)$/i.exec(l);
      if (!m) { out.errors.push({ line, message: "Options look like: name = value" }); return; }
      const k = m[1].toLowerCase(), v = oneValue(m[2]);
      if (k === "separators") out.options.separators = v;
      else if (k === "dedupe") {
        if (!["tags", "off"].includes(v)) out.errors.push({ line, message: 'dedupe must be "tags" or "off"' });
        else out.options.dedupe = v;
      } else out.errors.push({ line, message: `Unknown option "${m[1]}"` });
      return;
    }
    if (section === "remove") {
      for (const term of splitValues(l, "|", line, out.errors).filter(t => t !== "")) {
        if (seen.has(term.toLowerCase())) out.warnings.push({ line, message: `"${term}" is already listed (line ${seen.get(term.toLowerCase())})` });
        seen.set(term.toLowerCase(), line);
        out.remove.push({ term, line });
      }
      return;
    }
    const arrow = findArrow(l);
    if (arrow === -1) { out.errors.push({ line, message: `Missing "=>": write  ${section === "translate" ? "alias | alias => Name" : "text => replacement"}` }); return; }
    const left = l.slice(0, arrow), right = oneValue(l.slice(arrow + 2));
    if (section === "translate") {
      const aliases = splitValues(left, "|", line, out.errors).filter(a => a !== "");
      if (!aliases.length) { out.errors.push({ line, message: "No alias before =>" }); return; }
      if (right === "") { out.errors.push({ line, message: "Empty translation: put words to delete in [remove]" }); return; }
      for (const a of aliases) {
        if (seen.has(a.toLowerCase())) out.warnings.push({ line, message: `"${a}" is already listed (line ${seen.get(a.toLowerCase())}); the later rule wins` });
        seen.set(a.toLowerCase(), line);
      }
      out.translate.push({ aliases, value: right, line });
      return;
    }
    // replace
    const re = /^\/(.+)\/([a-z]*)$/.exec(left.trim());
    if (re) {
      try {
        const flags = re[2].replace(/g/g, "");
        new RegExp(re[1], flags);
        out.replace.push({ regex: re[1], flags: flags + "g", to: right, line });
      } catch (e) { out.errors.push({ line, message: `Invalid regex: ${e.message}` }); }
      return;
    }
    const from = oneValue(left);
    if (from === "") { out.errors.push({ line, message: "Nothing to replace before =>" }); return; }
    out.replace.push({ from, to: right, line });
  });
  if (legacy) out.warnings.push({ line: null, message: "Old format: it is read correctly, but save it in the new format (the editor can convert it)" });
  return out;
}

function findArrow(l) {
  let q = false;
  for (let i = 0; i < l.length - 1; i++) {
    if (l[i] === "\\" && q) { i++; continue; }
    if (l[i] === '"') q = !q;
    else if (!q && l[i] === "=" && l[i + 1] === ">") return i;
  }
  return -1;
}

/* ---------------- compiling & applying ---------------- */

/** One matcher for [translate] aliases and [remove] terms: longest first, single pass. */
function compile(parsed) {
  const entries = new Map(); // key (lowercase for Latin) -> { text, value|null }
  for (const r of parsed.remove) entries.set(keyOf(r.term), { text: r.term, value: null });
  for (const t of parsed.translate) for (const a of t.aliases) entries.set(keyOf(a), { text: a, value: t.value });
  const list = [...entries.values()].sort((a, b) => b.text.length - a.text.length);
  const lookup = new Map(list.map(e => [keyOf(e.text), e]));
  const alt = list.map(e => (CJK.test(e.text) ? escapeRe(e.text) : boundary(e.text)));
  const matcher = alt.length ? new RegExp(alt.join("|"), "giu") : null;
  const replace = parsed.replace.map(r => (r.regex ? { re: new RegExp(r.regex, r.flags + (r.flags.includes("u") ? "" : "u")), to: r.to } : { from: r.from, to: r.to }));
  return { matcher, lookup, replace, options: parsed.options };
}

const keyOf = s => (CJK.test(s) ? s : s.toLowerCase());
const isWordChar = ch => !!ch && (new RegExp(`[${WORD}]`).test(ch) || CJK.test(ch) && !/[　-〿＀-／：-＠［-｀｛-･]/.test(ch));
/** Latin text: whole words only (no letter/digit right before or after). */
function boundary(text) {
  const start = new RegExp(`^[${WORD}]`).test(text) ? `(?<![${WORD}])` : "";
  const end = new RegExp(`[${WORD}]$`).test(text) ? `(?![${WORD}])` : "";
  return start + escapeRe(text) + end;
}

function cleanup(name, options) {
  let s = name
    .replace(/【/g, "[").replace(/】/g, "]").replace(/（/g, "(").replace(/）/g, ")")
    .replace(/　/g, " ");
  if (options.separators) s = s.replace(new RegExp(`[${escapeRe(options.separators)}]+`, "g"), " ");
  s = s
    .replace(/\[\s+/g, "[").replace(/\s+\]/g, "]")
    .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")")
    .replace(/\[\]|\(\)/g, " ")
    .replace(/\](?=[^\s\])}.,:;!?])/g, "] ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*-\s*$/, "")
    .trim();
  if (options.dedupe === "tags") {
    // a word that only repeats a [tag] is dropped: "[Japan] Japan 01" -> "[Japan] 01"
    const tags = [...new Set([...s.matchAll(/\[([^\]]+)\]/g)].map(m => m[1].trim()).filter(Boolean))];
    for (const t of tags) {
      s = s.replace(new RegExp(`(?<![${WORD}\\[])${escapeRe(t)}(?![${WORD}\\]])`, "giu"), "");
    }
    s = s.replace(/\s+/g, " ").replace(/\s*-\s*$/, "").trim();
  }
  return s;
}

/** Rename one node name with compiled rules. */
function renameName(name, compiled) {
  if (!name) return "";
  let s = String(name);
  if (compiled.matcher) {
    s = s.replace(compiled.matcher, (m, ...args) => {
      const e = compiled.lookup.get(keyOf(m));
      if (!e) return m;
      const str = args[args.length - 1];
      const at = args[args.length - 2];
      const before = isWordChar(str[at - 1]);
      const after = isWordChar(str[at + m.length]);
      // removed: keep the words around it apart; translated: pad only against letters, digits, CJK
      if (e.value == null) return before && after ? " " : "";
      return (before ? " " : "") + e.value + (after ? " " : "");
    });
    s = s.replace(/-{2,}/g, "-");
  }
  for (const r of compiled.replace) {
    s = r.re ? s.replace(r.re, r.to) : s.split(r.from).join(r.to);
  }
  const out = cleanup(s, compiled.options);
  return out || cleanup(String(name), compiled.options) || String(name);
}

/* ---------------- public API (kept for callers) ---------------- */

const EMPTY = compile({ translate: [], replace: [], remove: [], options: { ...DEFAULT_OPTIONS } });

/** Rules object for renameNodes()/normalizeNodeName(). */
function parseRenameRules(text) {
  return compile(parseRenameFile(text));
}

const fileCache = new Map();
function loadRenameRules(file) {
  if (!file) return EMPTY;
  try {
    if (!fs.existsSync(file)) {
      console.log("[rename] file not found: " + file);
      return EMPTY;
    }
    const st = fs.statSync(file);
    const hit = fileCache.get(file);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.rules;
    const rules = parseRenameRules(fs.readFileSync(file, "utf8"));
    fileCache.set(file, { mtime: st.mtimeMs, size: st.size, rules });
    return rules;
  } catch (e) {
    console.error("[rename]", e.message);
    return EMPTY;
  }
}

function normalizeNodeName(name, rules) {
  return renameName(name, rules && rules.lookup ? rules : EMPTY);
}

/** Apply renaming to a list of `proto://...#name` URIs. */
function renameNodes(nodes, rules) {
  return nodes.map(node => {
    const idx = node.indexOf("#");
    if (idx === -1) return node;
    return node.slice(0, idx) + "#" + encodeURIComponent(normalizeNodeName(safeDecode(node.slice(idx + 1)), rules));
  });
}

/** Words left untranslated: runs of CJK characters in the renamed names. */
function leftovers(names) {
  const count = new Map();
  for (const n of names) for (const m of String(n).matchAll(/[㐀-䶿一-鿿]+/g)) count.set(m[0], (count.get(m[0]) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).map(([text, n]) => ({ text, count: n }));
}

/** Forget parsed rename files (after a restore replaced them). */
function clearCache() { fileCache.clear(); }

module.exports = {
  clearCache,
  parseRenameFile,
  parseRenameRules,
  loadRenameRules,
  convertLegacy,
  isLegacy,
  safeDecode,
  normalizeNodeName,
  renameName,
  renameNodes,
  leftovers,
  DEFAULT_OPTIONS
};
