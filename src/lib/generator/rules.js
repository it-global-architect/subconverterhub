"use strict";
/**
 * Turn a rule list (Surge style `TYPE,value[,option]`, Clash `payload:` or
 * QuanX style) into Clash/Mihomo classical rule lines without a target group.
 *
 * The filtering matches the reference converter exactly, so expanding a
 * rule-provider gives the same rules it would have inlined:
 *   - blank lines and lines starting with `;`, `#` or `//` are dropped
 *   - a line is kept only if it starts with one of CLASH_TYPES (prefix match,
 *     so DOMAIN-REGEX, DOMAIN-WILDCARD, IP-CIDR6, PROCESS-NAME-REGEX pass;
 *     USER-AGENT, URL-REGEX and AND/OR/NOT, which Mihomo lists cannot use, are dropped)
 *   - anything after `//` is removed
 *   - only the first 3 comma-separated fields are kept (type, value, option)
 */

const CLASH_TYPES = [
  "DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "IP-CIDR", "SRC-IP-CIDR", "GEOIP", "MATCH", "FINAL",
  "IP-CIDR6", "SRC-PORT", "DST-PORT", "PROCESS-NAME",
  // Mihomo classical rule-provider types (none of these were in the old subconverter filter)
  "GEOSITE", "IP-ASN", "IP-SUFFIX", "SRC-GEOIP", "SRC-IP-ASN", "SRC-IP-SUFFIX", "IN-PORT", "NETWORK", "UID", "PROCESS-PATH"
];

const SOURCE_TYPES = {
  surge: "surge",
  "clash-domain": "clash-domain",
  "clash-ipcidr": "clash-ipcidr",
  "clash-classic": "clash-classic",
  quanx: "quanx"
};

/** `clash-domain:https://...` -> { type: "clash-domain", source: "https://..." } */
function splitSourceType(source) {
  const m = /^([a-z][a-z0-9-]*):(?!\/\/)(.*)$/i.exec(String(source || ""));
  if (m && SOURCE_TYPES[m[1].toLowerCase()]) return { type: SOURCE_TYPES[m[1].toLowerCase()], source: m[2] };
  return { type: "surge", source: String(source || "") };
}

const isIPv4 = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);

function fromClashPayload(content, type) {
  const body = content.replace(/^payload:\r?\n/m, "");
  const items = body.split(/\r?\n/).map(l => {
    const m = /^\s*-\s+(['"]?)(.*)\1\s*$/.exec(l);
    return m ? m[2] : l;
  });
  if (type === "clash-classic") return items.join("\n");
  const out = [];
  for (let line of items) {
    line = line.trim();
    if (line.includes("//")) line = line.slice(0, line.indexOf("//")).trim();
    if (!line || line[0] === ";" || line[0] === "#") { out.push(line); continue; }
    const slash = line.indexOf("/");
    if (slash !== -1) {
      out.push((isIPv4(line.slice(0, slash)) ? "IP-CIDR," : "IP-CIDR6,") + line);
    } else if (line[0] === "." || line.startsWith("+.")) {
      let keyword = false;
      while (line.endsWith(".*")) { keyword = true; line = line.slice(0, -2); }
      out.push((keyword ? "DOMAIN-KEYWORD," : "DOMAIN-SUFFIX,") + line.slice(line[0] === "." ? 1 : 2));
    } else {
      out.push("DOMAIN," + line);
    }
  }
  return out.join("\n");
}

function fromQuanx(content) {
  return content
    .split(/\r?\n/)
    .map(l => l
      .replace(/^host/i, "DOMAIN")
      .replace(/^ip6-cidr/i, "IP-CIDR6")
      .replace(/^((?:DOMAIN(?:-(?:SUFFIX|KEYWORD))?|IP-CIDR6?|USER-AGENT),)\s*?(\S*?)(?:,(?!no-resolve).*?)(,no-resolve)?$/i,
        (_, t, v, nr) => t.toUpperCase() + v + (nr || "")))
    .join("\n");
}

/**
 * @param {string} content list file content
 * @param {string} [type] surge | clash-domain | clash-ipcidr | clash-classic | quanx
 * @returns {{ rules: string[], dropped: number, terminal: string[] }}
 *   rules: classical lines `TYPE,value[,option]`
 *   terminal: MATCH/FINAL lines found inside the list (not valid in a provider)
 */
function convertList(content, type = "surge") {
  let text = String(content || "");
  if (type !== "surge") {
    if (/^payload:\r?\n/m.test(text)) text = fromClashPayload(text, type);
    else text = fromQuanx(text);
  }
  const rules = [];
  const terminal = [];
  let dropped = 0;
  for (const raw of text.split(/\r\n|\n|\r/)) {
    let line = raw.trim();
    if (!line || line[0] === ";" || line[0] === "#" || line.startsWith("//")) continue;
    if (!CLASH_TYPES.some(t => line.startsWith(t))) { dropped++; continue; }
    if (line.includes("//")) line = line.slice(0, line.indexOf("//")).trim();
    const parts = line.split(",");
    if (parts.length < 2 || /^(MATCH|FINAL)$/.test(parts[0])) { terminal.push(line); continue; }
    rules.push(parts.slice(0, 3).join(","));
  }
  return { rules, dropped, terminal };
}

/** Insert the target group the way an inline rule would carry it. */
function withGroup(line, group) {
  const parts = line.split(",");
  if (parts.length < 2) return `${parts[0]},${group}`;
  return [parts[0], parts[1], group, ...(parts.length > 2 ? [parts[2]] : [])].join(",");
}

/** `[]GEOIP,CN` / `[]FINAL` inline rule -> `GEOIP,CN,<group>` / `MATCH,<group>`. */
function inlineRule(source, group) {
  let s = String(source).slice(2);
  if (s.startsWith("FINAL")) s = "MATCH" + s.slice(5);
  return withGroup(s, group);
}

module.exports = { CLASH_TYPES, splitSourceType, convertList, withGroup, inlineRule };
