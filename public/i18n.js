/* subconverterhub i18n: message catalogs, language choice, formatting. Works in the browser and in Node.
 *
 * Keys are the English texts. Placeholders: {name}. Catalogs: public/i18n/<lang>.json.
 *   t(key, params)    translated string
 *   tx(key, params)   array of strings and DOM nodes (params may be elements), for rich text
 *   tm(message)       translate a finished English message (from the server or shared code) by
 *                     matching it against the keys with placeholders
 *   tn(n, one, many)  "{n} server" / "{n} servers" keys
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.I18N = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const LANGS = ["en", "zh-CN"];
  const catalogs = { en: {}, "zh-CN": {} };
  let lang = "en";
  let patterns = null; // [{ re, names, key }] for tm(), built lazily per language

  /**
   * "auto" follows the browser's PRIMARY language only (navigator.languages[0]):
   * zh* means Chinese, anything else English. Secondary languages are ignored,
   * because many browsers list zh-CN further down without the user preferring it.
   */
  function resolve(choice, languages) {
    if (choice === "zh-CN" || choice === "en") return choice;
    const first = String((languages || [])[0] || "").toLowerCase();
    return first === "zh" || first.startsWith("zh-") ? "zh-CN" : "en";
  }
  function setLang(l) { lang = LANGS.includes(l) ? l : "en"; patterns = null; }
  function getLang() { return lang; }
  function setCatalog(l, cat) { catalogs[l] = cat || {}; if (l === lang) patterns = null; }
  function locale() { return lang === "zh-CN" ? "zh-CN" : "en-GB"; }

  function lookup(key, l = lang) {
    const c = catalogs[l];
    return c && Object.prototype.hasOwnProperty.call(c, key) && c[key] !== "" ? c[key] : key;
  }
  function fill(str, params) {
    if (!params) return str;
    return str.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m));
  }
  function t(key, params, l) { return fill(lookup(key, l), params); }
  function tx(key, params) {
    const s = lookup(key);
    const out = [];
    let last = 0;
    s.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k, at) => {
      if (at > last) out.push(s.slice(last, at));
      out.push(params && Object.prototype.hasOwnProperty.call(params, k) ? params[k] : m);
      last = at + m.length;
      return m;
    });
    if (last < s.length) out.push(s.slice(last));
    return out;
  }
  function tn(n, one, many, l) {
    const key = n === 1 ? `{n} ${one}` : `{n} ${many || one + "s"}`;
    return t(key, { n: fmtNum(n) }, l);
  }

  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function buildPatterns(l) {
    const out = [];
    for (const key of Object.keys(catalogs.en)) {
      if (!key.includes("{")) continue;
      const names = [];
      const re = "^" + key.split(/(\{[A-Za-z0-9_]+\})/).map(part => {
        const m = /^\{([A-Za-z0-9_]+)\}$/.exec(part);
        if (m) { names.push(m[1]); return "([\\s\\S]*?)"; }
        return esc(part);
      }).join("") + "$";
      out.push({ re: new RegExp(re), names, key, fixed: key.replace(/\{[A-Za-z0-9_]+\}/g, "").length });
    }
    out.sort((a, b) => b.fixed - a.fixed); // most specific first
    return out;
  }
  /** Translate an English message produced elsewhere (server errors, validation). */
  function tm(message, l = lang, depth = 0) {
    const msg = String(message == null ? "" : message);
    if (l === "en" || !msg) return msg;
    const c = catalogs[l] || {};
    if (Object.prototype.hasOwnProperty.call(c, msg)) return c[msg] || msg;
    if (depth > 3) return msg;
    if (!patterns || patterns.lang !== l) { patterns = buildPatterns(l); patterns.lang = l; }
    for (const p of patterns) {
      const m = p.re.exec(msg);
      if (!m) continue;
      const params = {};
      p.names.forEach((n, i) => { params[n] = tm(m[i + 1], l, depth + 1); });
      return t(p.key, params, l);
    }
    return msg;
  }

  function fmtNum(n) { return typeof n === "number" ? new Intl.NumberFormat(locale()).format(n) : n; }
  function fmtDateTime(ms, opts) {
    return new Date(ms).toLocaleString(locale(), opts || { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function fmtDay(ms) { return new Date(ms).toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" }); }
  function fmtRelative(value, unit) { return new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(value, unit); }

  return { LANGS, catalogs, resolve, setLang, getLang, setCatalog, locale, t, tx, tn, tm, fmtNum, fmtDateTime, fmtDay, fmtRelative };
});
