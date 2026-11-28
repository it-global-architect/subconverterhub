/*
 * Logic shared by the browser and Node (tests):
 *  - include/exclude terms <-> template regex
 *  - classification of custom_proxy_group lines into "server groups" and "rule groups"
 *  - rule group members as typed options
 *  - server pool (include_remarks / exclude_remarks) and regex matching
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.HubShared = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const BUILTINS = ["DIRECT", "REJECT", "REJECT-TINYGIF", "PASS"];
  const SPECIAL = "\\^$.*+?()[]{}|";
  const LITERAL_RE = /^(?:[^\\^$.*+?()[\]{}|]|\\[\\^$.*+?()[\]{}|])+$/;
  const TIMED = ["url-test", "fallback", "load-balance", "smart"];

  function escapeTerm(t) {
    let out = "";
    for (const ch of String(t)) out += SPECIAL.includes(ch) ? "\\" + ch : ch;
    return out;
  }
  function unescapeTerm(t) {
    return t.replace(/\\(.)/g, "$1");
  }

  /** Split an alternation `a|b|c`, honouring escapes. */
  function splitAlternation(s) {
    const parts = [];
    let cur = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\") { cur += ch + (s[i + 1] ?? ""); i++; continue; }
      if (ch === "|") { parts.push(cur); cur = ""; continue; }
      cur += ch;
    }
    parts.push(cur);
    return parts;
  }

  function termsFrom(alt) {
    const parts = splitAlternation(alt);
    if (parts.some(p => !LITERAL_RE.test(p))) return null;
    return parts.map(unescapeTerm);
  }

  /** include/exclude -> regex in the format the template already uses. */
  function compileMatch(include, exclude) {
    const inc = (include || []).filter(t => t !== "").map(escapeTerm);
    const exc = (exclude || []).filter(t => t !== "").map(escapeTerm);
    const head = exc.length ? `^(?!.*(${exc.join("|")}))` : "";
    const tail = inc.length ? `.*(${inc.join("|")})` : ".*";
    return head + tail;
  }

  /**
   * regex -> {include, exclude}, or null when the regex cannot be represented.
   * Guarantees compileMatch(r.include, r.exclude) === regex (otherwise null).
   */
  function decompileMatch(regex) {
    if (typeof regex !== "string") return null;
    const m = regex.match(/^(?:\^\(\?!\.\*\((.+?)\)\))?\.\*(?:\((.+)\))?$/);
    if (!m) return null;
    const exclude = m[1] != null ? termsFrom(m[1]) : [];
    const include = m[2] != null ? termsFrom(m[2]) : [];
    if (!exclude || !include) return null;
    if (compileMatch(include, exclude) !== regex) return null;
    return { include, exclude };
  }

  /** `^exact name$` -> server name (or null) */
  function exactServer(regex) {
    const m = typeof regex === "string" && regex.match(/^\^(.+)\$$/);
    if (!m || !LITERAL_RE.test(m[1])) return null;
    const name = unescapeTerm(m[1]);
    return "^" + escapeTerm(name) + "$" === regex ? name : null;
  }
  function serverMember(name) {
    return "^" + escapeTerm(name) + "$";
  }

  /** Classify a group member. */
  function memberInfo(m) {
    if (m.startsWith("[]")) {
      const ref = m.slice(2);
      return { kind: BUILTINS.includes(ref) ? "builtin" : "group", ref, raw: m };
    }
    if (m.startsWith("!!")) return { kind: "advanced", raw: m };
    const server = exactServer(m);
    if (server != null) return { kind: "server", name: server, raw: m };
    const match = decompileMatch(m);
    if (match) return { kind: "match", ...match, raw: m };
    return { kind: "advanced", raw: m };
  }

  function groupsOf(doc) {
    return doc.items.filter(i => i.kind === "group");
  }

  /**
   * Rule group: some surge_ruleset points to it, OR it is a `select` group whose
   * options include another group (`[]X` other than DIRECT/REJECT).
   * Everything else is a server group (url-test/fallback/load-balance and
   * regex-only `select` groups).
   * `sticky` = names that must be treated as rule groups anyway
   * (e.g. just created in the UI, no ruleset yet).
   */
  function classifyGroups(doc, sticky) {
    const targeted = new Set(doc.items.filter(i => i.kind === "ruleset").map(r => r.group));
    const rule = new Set();
    const server = new Set();
    const auto = new Set();
    for (const g of groupsOf(doc)) {
      if (isAutoGroup(g)) { auto.add(g.name); continue; }
      const refsGroups = g.members.some(m => m.startsWith("[]") && !BUILTINS.includes(m.slice(2)));
      const isRule = targeted.has(g.name) || (g.type === "select" && refsGroups) || (sticky && sticky.has(g.name));
      (isRule ? rule : server).add(g.name);
    }
    return { rule, server, auto };
  }

  /* ---------- auto-managed groups ----------
   * Template line `custom_proxy_group=✔️ {provider}`url-test`@provider`<url>`<times>`
   *   -> one url-test group per active provider (with servers), at this position.
   * Template line `custom_proxy_group=🌍 ALL Servers Auto`url-test`@all`<url>`<times>`
   *   -> url-test over every server.
   * Member `[]@providers` (optionally `[]@providers except A,B`) in a group
   *   -> every active provider group not already listed in that group, at this position.
   *      Removing the token opts the group out of new providers.
   * A reference `[]✔️ X` to a provider group is dropped while provider X is inactive,
   * has no servers or does not exist, so nothing ever points at a missing group. */
  const PROVIDER_MEMBER = "@provider";
  const ALL_MEMBER = "@all";
  const PROVIDERS_TOKEN = "[]@providers";

  function isProviderTemplate(g) {
    return g.members.length === 1 && g.members[0] === PROVIDER_MEMBER && g.name.includes("{provider}");
  }
  function isAllServers(g) {
    return g.members.length === 1 && g.members[0] === ALL_MEMBER;
  }
  function isAutoGroup(g) {
    return isProviderTemplate(g) || isAllServers(g);
  }
  function parseProvidersToken(m) {
    if (m === PROVIDERS_TOKEN) return { except: [] };
    const x = /^\[\]@providers except (.*)$/.exec(String(m));
    return x ? { except: x[1].split(",").map(s => s.trim()).filter(Boolean) } : null;
  }
  function providersToken(except) {
    const e = (except || []).filter(Boolean);
    return e.length ? `${PROVIDERS_TOKEN} except ${e.join(",")}` : PROVIDERS_TOKEN;
  }
  function providerGroupName(pattern, provider) {
    const i = pattern.indexOf("{provider}");
    return pattern.slice(0, i) + provider + pattern.slice(i + 10);
  }
  /** Provider name when `name` fits the provider group pattern, else null. */
  function providerOfGroup(pattern, name) {
    if (!pattern) return null;
    const i = pattern.indexOf("{provider}");
    const a = pattern.slice(0, i), b = pattern.slice(i + 10);
    if (name.length <= a.length + b.length || !name.startsWith(a) || !name.endsWith(b)) return null;
    return name.slice(a.length, name.length - b.length);
  }
  const isFinalSource = s => /^\[\](FINAL|MATCH)\b/.test(String(s || ""));
  /**
   * Auto-group facts of a template: provider pattern, ALL group, the []FINAL group and the
   * main group. The main group is the first option of the []FINAL group when that option is
   * another select group (🐟 Other -> 🚀 Main Group); otherwise the []FINAL group itself.
   */
  function autoInfo(doc) {
    const enabled = groupsOf(doc).filter(g => g.enabled);
    const tpl = enabled.find(isProviderTemplate) || null;
    const all = enabled.find(isAllServers) || null;
    const fin = doc.items.filter(i => i.kind === "ruleset" && i.enabled).find(r => isFinalSource(r.source));
    const finGroup = fin ? enabled.find(g => g.name === fin.group) : null;
    let mainName = fin ? fin.group : null;
    if (finGroup && finGroup.members.length && finGroup.members[0].startsWith("[]")) {
      const first = enabled.find(g => g.name === finGroup.members[0].slice(2));
      if (first && first.type === "select" && first !== all && !isProviderTemplate(first)) mainName = first.name;
    }
    return {
      pattern: tpl ? tpl.name : null,
      providerTemplate: tpl,
      allName: all ? all.name : null,
      finalName: fin ? fin.group : null,
      // built-in failover: a fallback group over the provider groups only
      failoverName: (enabled.find(g => g.type === "fallback" && g.members.length === 1 && parseProvidersToken(g.members[0])) || {}).name || null,
      mainName,
      defined: new Set(enabled.filter(g => !isProviderTemplate(g)).map(g => g.name))
    };
  }
  /** Provider referenced by member `m` (`[]✔️ X`), or null. */
  function memberProvider(m, info) {
    if (!m.startsWith("[]") || !info.pattern) return null;
    const ref = m.slice(2);
    if (info.defined.has(ref)) return null;
    return providerOfGroup(info.pattern, ref);
  }
  /** Members that are "auto" options: main group, ALL servers, provider groups, the providers token. */
  function isAutoMember(m, info) {
    return !!parseProvidersToken(m) || memberProvider(m, info) != null ||
      (!!info.allName && m === "[]" + info.allName) || (!!info.mainName && m === "[]" + info.mainName);
  }
  /**
   * Where an added auto option goes: after the last auto option; else before the last
   * DIRECT when a group option comes before it; else at the end. (A regex member can
   * match no server, so DIRECT stays ahead of regex-only options: the first option a
   * group really offers never changes.)
   */
  function insertionIndex(members, info) {
    for (let i = members.length - 1; i >= 0; i--) if (isAutoMember(members[i], info)) return i + 1;
    const d = members.lastIndexOf("[]DIRECT");
    const groupBefore = d > 0 && members.slice(0, d).some(m => m.startsWith("[]"));
    return groupBefore ? d : members.length;
  }
  /**
   * Resolve the auto members of one group.
   * @param {string[]} members template members
   * @param {object} info autoInfo(doc)
   * @param {string[]} active providers that get a group (active, with servers), in order
   * @param {boolean} [forceToken] behave as if the providers token were present (main group)
   */
  function expandAutoMembers(members, info, active, forceToken) {
    let list = members;
    if (forceToken && !list.some(m => parseProvidersToken(m))) {
      list = list.slice();
      list.splice(insertionIndex(list, info), 0, PROVIDERS_TOKEN);
    }
    const explicit = new Set(list.map(m => memberProvider(m, info)).filter(p => p != null));
    const out = [];
    for (const m of list) {
      const tok = parseProvidersToken(m);
      if (tok) {
        if (!info.pattern) continue;
        for (const p of active) {
          const ref = "[]" + providerGroupName(info.pattern, p);
          if (!explicit.has(p) && !tok.except.includes(p) && !out.includes(ref)) out.push(ref);
        }
        continue;
      }
      const p = memberProvider(m, info);
      if (p != null) { if (active.includes(p) && !out.includes(m)) out.push(m); continue; }
      out.push(m);
    }
    return out;
  }
  /** Providers a group offers (explicit references + token), given the active list. */
  function offeredProviders(members, info, active, forceToken) {
    return expandAutoMembers(members, info, active, forceToken).map(m => memberProvider(m, info)).filter(p => p != null);
  }

  /** Read include_remarks / exclude_remarks from the raw template lines. */
  function remarksFilter(doc) {
    const get = key => {
      const it = doc.items.find(i => i.kind === "raw" && new RegExp("^" + key + "=").test(i.raw));
      return it ? it.raw.slice(key.length + 1) : null;
    };
    return { include: get("include_remarks"), exclude: get("exclude_remarks") };
  }

  /** Compile a template regex the way the generator does: search, multiline, Unicode, leading (?i). */
  const reCache = new Map();
  function toJsRegex(src) {
    if (reCache.has(src)) return reCache.get(src);
    let body = String(src);
    let flags = "m";
    const lead = /^\(\?([imsx]+)\)/.exec(body);
    if (lead) {
      body = body.slice(lead[0].length);
      if (lead[1].includes("i")) flags += "i";
      if (lead[1].includes("s")) flags += "s";
    }
    let re = null;
    for (const f of [flags + "u", flags]) {
      try { re = new RegExp(body, f); break; } catch (e) { /* try the next flag set */ }
    }
    reCache.set(src, re);
    return re;
  }

  /** Local rule list referenced by a ruleset source (`rules/<name>.list`), or null. */
  function localListName(source) {
    const m = /^((?:[a-z][a-z0-9-]*:)?)rules\/([^/\\,?#]+\.list)(,.*)?$/i.exec(String(source || ""));
    return m ? m[2] : null;
  }

  /** Apply include/exclude_remarks to the node pool (as the generator does before building groups). */
  function nodePool(nodes, doc) {
    const f = remarksFilter(doc);
    const inc = f.include ? toJsRegex(f.include) : null;
    const exc = f.exclude ? toJsRegex(f.exclude) : null;
    return nodes.filter(n => (!inc || inc.test(n.name)) && !(exc && exc.test(n.name)));
  }

  function matchNodes(regex, pool) {
    const re = toJsRegex(regex);
    if (!re) return { error: "invalid regex", nodes: [] };
    return { nodes: pool.filter(n => re.test(n.name)) };
  }

  /* ---------- ruleset order: custom lists first, then built-in, then inline rules ----------
   * kindOfList(name) -> "builtin" | "custom" for local lists. Remote URLs count as built-in
   * (they come from a public source); `[]GEOIP,...` / `[]FINAL` are "inline" and stay last. */
  const KIND_RANK = { custom: 0, builtin: 1, inline: 2 };
  function rulesetKind(source, kindOfList) {
    const s = String(source || "");
    if (s.startsWith("[]")) return "inline";
    const name = localListName(s);
    if (name) return kindOfList(name) === "builtin" ? "builtin" : "custom";
    if (s === "rules/" || s === "") return "custom";
    return "builtin";
  }
  /** Ruleset items in default order (stable within each block). Their line slots are reused. */
  /**
   * Keep the []FINAL ruleset enabled and the very last ruleset: nothing after it would ever
   * match. Extra []FINAL lines are dropped. Returns true when the document changed.
   */
  function pinFinal(doc) {
    const items = doc.items;
    const fins = items.filter(it => it.kind === "ruleset" && isFinalSource(it.source));
    if (!fins.length) return false;
    const keep = fins.find(f => f.enabled) || fins[0];
    let last = -1;
    items.forEach((it, i) => { if (it.kind === "ruleset") last = i; });
    if (fins.length === 1 && items[last] === keep && keep.enabled) return false;
    for (const f of fins) items.splice(items.indexOf(f), 1);
    keep.enabled = true;
    last = -1;
    items.forEach((it, i) => { if (it.kind === "ruleset") last = i; });
    items.splice(last + 1, 0, keep);
    return true;
  }
  function defaultRulesetOrder(doc, kindOfList) {
    const slots = [];
    const rs = [];
    doc.items.forEach((it, i) => { if (it.kind === "ruleset") { slots.push(i); rs.push(it); } });
    const sorted = rs.map((r, i) => ({ r, i, k: KIND_RANK[rulesetKind(r.source, kindOfList)] }))
      .sort((a, b) => a.k - b.k || a.i - b.i).map(x => x.r);
    const items = doc.items.slice();
    slots.forEach((slot, j) => { items[slot] = sorted[j]; });
    const out = { ...doc, items };
    pinFinal(out);
    return out;
  }
  /**
   * Rulesets out of the default order -> Map(ruleset -> reason). The smallest set of rulesets
   * to move: everything outside the longest run that is already in order.
   */
  function rulesetOrderProblems(doc, kindOfList) {
    const rs = doc.items.filter(it => it.kind === "ruleset");
    const ranks = rs.map(r => KIND_RANK[rulesetKind(r.source, kindOfList)]);
    const len = ranks.map(() => 1), prev = ranks.map(() => -1);
    for (let i = 0; i < rs.length; i++)
      for (let j = 0; j < i; j++)
        if (ranks[j] <= ranks[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
    const keep = new Set();
    let k = rs.length ? len.indexOf(Math.max(...len)) : -1;
    while (k !== -1) { keep.add(k); k = prev[k]; }
    const NAMES = ["custom lists", "built-in lists", "inline rules"];
    const out = new Map();
    rs.forEach((r, i) => {
      if (keep.has(i)) return;
      const above = ranks.slice(0, i).some(x => x > ranks[i]);
      const other = above ? Math.max(...ranks.slice(0, i)) : Math.min(...ranks.slice(i + 1));
      const what = ["Custom list", "Built-in list", "Inline rule"][ranks[i]];
      out.set(r, `${what} ${above ? "below" : "above"} ${NAMES[other]}`);
    });
    return out;
  }
  /** Where a new ruleset of this kind goes: end of its block. */
  function rulesetInsertIndex(doc, kind, kindOfList) {
    const want = KIND_RANK[kind];
    let last = -1, firstAfter = -1;
    doc.items.forEach((it, i) => {
      if (it.kind !== "ruleset") return;
      const k = KIND_RANK[rulesetKind(it.source, kindOfList)];
      if (k <= want) last = i;
      else if (firstAfter === -1) firstAfter = i;
    });
    let at = last !== -1 && (firstAfter === -1 || last < firstAfter) ? last + 1 : firstAfter !== -1 ? firstAfter : doc.items.length;
    const fin = doc.items.findIndex(it => it.kind === "ruleset" && isFinalSource(it.source));
    if (fin !== -1 && at > fin) at = fin; // nothing goes after []FINAL
    return at;
  }

  /* ---------- rule list lines (Mihomo classical rule-providers) ---------- */
  const LIST_TYPES = [
    ["DOMAIN", "Exact domain"], ["DOMAIN-SUFFIX", "Domain and subdomains"], ["DOMAIN-KEYWORD", "Domain contains"],
    ["DOMAIN-REGEX", "Domain regex"], ["DOMAIN-WILDCARD", "Domain wildcard (*, ?)"], ["GEOSITE", "Geosite category"],
    ["IP-CIDR", "IPv4 range"], ["IP-CIDR6", "IPv6 range"], ["IP-SUFFIX", "IP suffix"], ["IP-ASN", "IP ASN"], ["GEOIP", "IP country"],
    ["SRC-IP-CIDR", "Source IP range"], ["SRC-IP-SUFFIX", "Source IP suffix"], ["SRC-IP-ASN", "Source ASN"], ["SRC-GEOIP", "Source country"],
    ["DST-PORT", "Destination port"], ["SRC-PORT", "Source port"], ["IN-PORT", "Inbound port"], ["NETWORK", "tcp or udp"],
    ["PROCESS-NAME", "Process name"], ["PROCESS-NAME-REGEX", "Process name regex"], ["PROCESS-PATH", "Process path"],
    ["PROCESS-PATH-REGEX", "Process path regex"], ["UID", "Linux user id"]
  ];
  const NO_RESOLVE_TYPES = ["IP-CIDR", "IP-CIDR6", "IP-SUFFIX", "IP-ASN", "GEOIP"];

  function ipv4Cidr(v) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(v);
    return !!m && m.slice(1, 5).every(o => +o <= 255) && (m[5] === undefined || +m[5] <= 32);
  }
  function ipv6Cidr(v) {
    const [addr, pre] = v.split("/");
    if (pre !== undefined && !(/^\d{1,3}$/.test(pre) && +pre <= 128)) return false;
    if (!/^[0-9a-f:.]+$/i.test(addr) || !addr.includes(":") || (addr.match(/::/g) || []).length > 1) return false;
    const groups = addr.split(":");
    return groups.length <= 8 && groups.every(g => g === "" || /^[0-9a-f]{1,4}$/i.test(g) || ipv4Cidr(g));
  }
  function ports(v) {
    return String(v).split("/").every(part => {
      const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part.trim());
      return !!m && +m[1] >= 1 && +m[1] <= 65535 && (m[2] === undefined || (+m[2] >= +m[1] && +m[2] <= 65535));
    });
  }
  /** Problem with a rule's value, or null when it looks valid. */
  function ruleValueProblem(type, value) {
    const v = String(value || "").trim();
    if (!v) return "Value is empty";
    switch (type) {
      case "DOMAIN": case "DOMAIN-SUFFIX":
        if (v.includes("*")) return '"*" is not a wildcard here, it matches nothing: drop it (DOMAIN-SUFFIX already covers subdomains) or use DOMAIN-WILDCARD / DOMAIN-REGEX';
        return /^\.?[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)*\.?$/u.test(v) ? null : "Not a valid domain";
      case "DOMAIN-WILDCARD": return /^[\p{L}\p{N}_*?.-]+$/u.test(v) ? null : "Only letters, digits, - . * ? allowed";
      case "DOMAIN-KEYWORD": return /[\s,]/.test(v) ? "No spaces or commas" : null;
      case "DOMAIN-REGEX": case "PROCESS-NAME-REGEX": case "PROCESS-PATH-REGEX":
        try { new RegExp(v); return null; } catch (e) { return "Regex does not compile: " + e.message; }
      case "GEOSITE": return /^[a-z0-9!@:_.-]+$/i.test(v) ? null : "Not a geosite category name";
      case "IP-CIDR": return ipv4Cidr(v) && v.includes("/") ? null : "Not an IPv4 range like 10.0.0.0/8";
      case "IP-CIDR6": return ipv6Cidr(v) && v.includes("/") ? null : "Not an IPv6 range like 2001:db8::/32";
      case "SRC-IP-CIDR": return (ipv4Cidr(v) || ipv6Cidr(v)) && v.includes("/") ? null : "Not an IP range";
      case "IP-SUFFIX": case "SRC-IP-SUFFIX": return ipv4Cidr(v) || ipv6Cidr(v) ? null : "Not an IP or range";
      case "IP-ASN": case "SRC-IP-ASN": return /^\d{1,10}$/.test(v) ? null : "ASN must be a number";
      case "GEOIP": case "SRC-GEOIP": return /^[a-z]{2}$|^(lan|private)$/i.test(v) ? null : "Use a two-letter country code, LAN or PRIVATE";
      case "DST-PORT": case "SRC-PORT": case "IN-PORT": return ports(v) ? null : "Ports 1-65535, ranges like 8000-8080, several with /";
      case "NETWORK": return /^(tcp|udp)$/i.test(v) ? null : "tcp or udp";
      case "UID": return /^\d+(-\d+)?$/.test(v) ? null : "A user id or a range";
      default: return null;
    }
  }

  /** "300,5,50" <-> {interval, timeout, tolerance} */
  function parseInterval(s) {
    const [interval = "", timeout = "", tolerance = ""] = String(s ?? "").split(",");
    return { interval, timeout, tolerance };
  }
  function joinInterval(o) {
    const parts = [o.interval, o.timeout, o.tolerance].map(v => String(v ?? "").trim());
    while (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
    return parts.join(",");
  }

  return {
    BUILTINS, TIMED,
    escapeTerm, compileMatch, decompileMatch, exactServer, serverMember, memberInfo,
    classifyGroups, remarksFilter, nodePool, matchNodes, toJsRegex, localListName, parseInterval, joinInterval,
    PROVIDER_MEMBER, ALL_MEMBER, PROVIDERS_TOKEN, isProviderTemplate, isAllServers, isAutoGroup,
    parseProvidersToken, providersToken, providerGroupName, providerOfGroup, autoInfo, memberProvider,
    isAutoMember, insertionIndex, expandAutoMembers, offeredProviders,
    LIST_TYPES, NO_RESOLVE_TYPES, ruleValueProblem,
    rulesetKind, defaultRulesetOrder, rulesetOrderProblems, rulesetInsertIndex, pinFinal, isFinalSource
  };
});
