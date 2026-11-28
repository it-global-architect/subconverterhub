"use strict";
/* Plain node:assert tests. Run with `npm test`. */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const renamer = require("../src/lib/renamer");
const providers = require("../src/lib/providers");
const tpl = require("../src/lib/template");
const rl = require("../src/lib/rulelist");
const backup = require("../src/lib/backup");

const ROOT = path.join(__dirname, "..");
const TEMPLATE = path.join(ROOT, "test", "fixtures", "template.toml");
const RULES_DIR = path.join(ROOT, "test", "fixtures", "rules");
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sch-test-"));

const RULES_TEXT = fs.readFileSync(path.join(ROOT, "templates", "rename", "english.txt"), "utf8");
const fakeNode = (proto, name) =>
  `${proto}://00000000-0000-0000-0000-000000000000@198.51.100.7:443?sni=example.invalid#${encodeURIComponent(name)}`;
const b64 = s => Buffer.from(s).toString("base64");

// ---------------------------------------------------------------- rename (see test/renamer.js)
require("./renamer")({ test });

// ---------------------------------------------------------------- tag / extract
test("tag: adds [PREFIX] with and without a name", () => {
  assert.deepStrictEqual(
    providers.addTag(["vless://a@b:1#Name", "ss://x", "not-a-uri"], "HOTEL"),
    ["vless://a@b:1#Name [HOTEL]", "ss://x#[HOTEL]", "not-a-uri"]
  );
});

test("extract: only supported URIs, no duplicates", () => {
  const text = "vless://a#1\nhttp://no\nvmess://b\nvless://a#1\n\u200btrojan://c#x anytls://d#y ss://e";
  assert.deepStrictEqual(providers.extractNodes(text), ["vless://a#1", "vmess://b", "trojan://c#x", "anytls://d#y", "ss://e"]);
});

// ---------------------------------------------------------------- provider / cache
const rules = renamer.parseRenameRules(RULES_TEXT);
const prov = { url: "https://example.invalid/sub?token=SECRET", prefix: "T" };

test("provider: success caches raw nodes and serves renamed + tagged", async () => {
  const cacheDir = tmp();
  const live = [fakeNode("vless", "🇭🇰 香港 01"), fakeNode("trojan", "[Japan] 日本直连11")];
  const r = await providers.getProvider("T", prov, {
    cacheDir, rules,
    fetcher: async () => ({ status: 200, data: b64(live.join("\n")), headers: { "subscription-userinfo": "upload=1; download=2; total=10; expire=99" } })
  });
  assert.strictEqual(r.source, "live");
  assert.strictEqual(r.nodes.length, 2);
  assert.ok(r.output.includes("#" + encodeURIComponent("🇭🇰 Hong Kong 01") + " [T]"));
  const c = JSON.parse(fs.readFileSync(path.join(cacheDir, "T.json"), "utf8"));
  assert.strictEqual(c.data, live.join("\n"));
  assert.strictEqual(c.userinfo, "upload=1; download=2; total=10; expire=99");
});

test("provider: 0 nodes falls back to the (renamed) cache without overwriting it", async () => {
  const cacheDir = tmp();
  providers.saveCache(cacheDir, "T", [fakeNode("vless", "新加坡 IEPL 专线 02")].join("\n"), 1000);
  const r = await providers.getProvider("T", prov, { cacheDir, rules, fetcher: async () => ({ status: 200, data: b64("nothing here") }) });
  assert.strictEqual(r.source, "cache");
  assert.strictEqual(providers.nodeName(r.nodes[0]).name, "Singapore 02 [T]");
  assert.strictEqual(providers.loadCache(cacheDir, "T").time, 1000);
});

test("provider: an error (403) serves the cache with renaming applied", async () => {
  const cacheDir = tmp();
  providers.saveCache(cacheDir, "GLF", [fakeNode("vless", "[United States] 美国精品直连试用2"), fakeNode("ss", "🇭🇰 香港 01")].join("\n"), 1234);
  const err = Object.assign(new Error("Request failed with status code 403"), { response: { status: 403 } });
  const log = console.error; console.error = () => {};
  const r = await providers.getProvider("GLF", { ...prov, prefix: "GLF" }, { cacheDir, rules, fetcher: async () => { throw err; } });
  console.error = log;
  assert.strictEqual(r.source, "cache");
  assert.strictEqual(r.httpStatus, 403);
  assert.strictEqual(r.cacheTime, 1234);
  assert.deepStrictEqual(r.nodes.map(n => providers.nodeName(n).name), ["[USA] Trial 2 [GLF]", "🇭🇰 Hong Kong 01 [GLF]"]);
});

test("provider: an error without a cache returns nothing", async () => {
  const log = console.error; console.error = () => {};
  const r = await providers.getProvider("X", prov, { cacheDir: tmp(), rules, fetcher: async () => { throw new Error("boom"); } });
  console.error = log;
  assert.strictEqual(r.output, "");
  assert.strictEqual(r.source, "none");
});

// ---------------------------------------------------------------- template
test("template: parse -> serialize is lossless on the bundled template", () => {
  const text = fs.readFileSync(TEMPLATE, "utf8");
  const doc = tpl.parseTemplate(text);
  assert.strictEqual(tpl.serializeTemplate(doc), text);
  const rs = doc.items.filter(i => i.kind === "ruleset");
  const gs = doc.items.filter(i => i.kind === "group");
  assert.ok(rs.length >= 30, "rulesets: " + rs.length);
  assert.ok(gs.length >= 30, "groups: " + gs.length);
  assert.ok(rs.some(r => !r.enabled), "commented rulesets become enabled=false");
  const leftovers = doc.items.filter(i => i.kind === "raw" && /^;?(surge_ruleset|custom_proxy_group)=/.test(i.raw));
  assert.deepStrictEqual(leftovers, []);
  assert.strictEqual(tpl.serializeTemplate(JSON.parse(JSON.stringify(doc))), text);
});

test("template: group fields", () => {
  const doc = tpl.parseTemplate(fs.readFileSync(TEMPLATE, "utf8"));
  const g = n => doc.items.find(i => i.kind === "group" && i.name === n);
  const us = g("🇺🇸 US Servers");
  assert.strictEqual(us.type, "url-test");
  assert.strictEqual(us.url, "http://www.gstatic.com/generate_204");
  assert.strictEqual(us.interval, "300,3,100");
  assert.deepStrictEqual(us.members, ["^(?!.*(IEPL)).*(\\sUS\\s|USA|美)"]);
  const main = g("🚀 Main Group");
  assert.strictEqual(main.type, "select");
  assert.ok(main.members.includes("[]DIRECT"));
  assert.strictEqual(main.trailing, true);
});

test("template: CRLF and BOM kept; edits produce the right line", () => {
  const text = "\ufeff[custom]\r\nsurge_ruleset=A,[]FINAL\r\ncustom_proxy_group=A`select`[]DIRECT\r\n";
  const doc = tpl.parseTemplate(text);
  assert.strictEqual(tpl.serializeTemplate(doc), text);
  doc.items[2].members.push(".*");
  doc.items[1].enabled = false;
  assert.strictEqual(tpl.serializeTemplate(doc), "\ufeff[custom]\r\n;surge_ruleset=A,[]FINAL\r\ncustom_proxy_group=A`select`[]DIRECT`.*\r\n");
});

test("template: reference validation", () => {
  const doc = tpl.parseTemplate([
    "surge_ruleset=G1,rules/a.list",
    "surge_ruleset=Ghost,rules/b.list",
    "surge_ruleset=DIRECT,[]GEOIP,CN",
    "surge_ruleset=G1,ftp://nope",
    "surge_ruleset=G1,[]FINAL",
    "custom_proxy_group=G1`select`[]G2`[]Missing`[]DIRECT",
    "custom_proxy_group=G2`url-test`.*`http://x/204`300",
    ";custom_proxy_group=Off`select`[]DIRECT"
  ].join("\n"));
  const v = tpl.validateTemplate(doc, { ruleFiles: new Set(["a.list", "B.list"]) });
  assert.ok(v.errors.some(e => e.includes('"Ghost"')));
  assert.ok(v.errors.some(e => e.includes("[]Missing")));
  assert.strictEqual(v.errors.length, 2);
  assert.ok(v.warnings.some(w => w.includes("b.list") && w.includes("B.list")));
  assert.ok(v.warnings.some(w => w.includes("ftp://nope")));
});

test("template: bundled template has no reference errors and only local lists", () => {
  const doc = tpl.parseTemplate(fs.readFileSync(TEMPLATE, "utf8"));
  const v = tpl.validateTemplate(doc, { ruleFiles: new Set(fs.readdirSync(RULES_DIR)) });
  assert.deepStrictEqual(v.errors, []);
  for (const r of doc.items.filter(i => i.kind === "ruleset")) assert.ok(r.source.startsWith("[]") || tpl.localListName(r.source), r.source);
});

test("template: local references", () => {
  assert.strictEqual(tpl.localListName("rules/korea.list"), "korea.list");
  assert.strictEqual(tpl.localListName("clash-classic:rules/x.list"), "x.list");
  assert.strictEqual(tpl.localListName("rules/../x.list"), null);
  assert.strictEqual(tpl.localListName("https://h/rules/x.list"), null);
});

require("./groups")({ test, tpl, TEMPLATE });

// ---------------------------------------------------------------- rule lists
test("lists: types, no-resolve, URL-REGEX, DOMAIN with *", () => {
  const text = "# c\nDOMAIN-SUFFIX,a.com\nIP-CIDR,1.2.3.0/24\nIP-CIDR,1.2.4.0/24,no-resolve\nGEOIP,KR\nURL-REGEX,^http://x\nDOMAIN,*.x.com\nFOO,bar\n";
  const v = rl.validateRuleList(text);
  assert.strictEqual(v.count, 7);
  assert.strictEqual(v.errors.length, 2);
  assert.ok(v.errors.some(e => e.includes("FOO")));
  assert.ok(v.errors.some(e => e.includes("Line 7") && e.includes("DOMAIN-WILDCARD")), "* in DOMAIN is an error with a hint");
  assert.ok(rl.validateRuleList("DOMAIN-SUFFIX,amazon.com*\n").errors[0].includes("DOMAIN-SUFFIX already covers subdomains"));
  assert.strictEqual(v.warnings.filter(w => w.includes("no-resolve")).length, 2);
  assert.ok(v.warnings.some(w => w.includes("URL-REGEX")));
  assert.strictEqual(rl.validateRuleList(text, { endOfOrder: true }).warnings.filter(w => w.includes("no-resolve")).length, 0);
});

test("lists: end-of-order detection in the bundled template", () => {
  const doc = tpl.parseTemplate(fs.readFileSync(TEMPLATE, "utf8"));
  const ends = rl.endOfOrderLists(doc, n => { try { return fs.readFileSync(path.join(RULES_DIR, n), "utf8"); } catch { return null; } });
  assert.ok(ends.has("korea-ip.list"));
  assert.ok(!ends.has("korea.list"));
  assert.ok(!ends.has("work.list"));
});

// ---------------------------------------------------------------- backup
test("backup: .bak-YYYYMMDD-HHMMSS in a separate dir, rotation, manual backups kept", () => {
  const dir = tmp();
  const bdir = path.join(dir, "backups");
  const f = path.join(dir, "x.list");
  fs.writeFileSync(f, "v0");
  fs.mkdirSync(bdir);
  fs.writeFileSync(path.join(bdir, "x.list.bak-20261127b"), "manual");
  const base = new Date(2026, 10, 27, 10, 0, 0);
  for (let i = 1; i <= 7; i++) {
    assert.ok(backup.saveWithBackup(f, "v" + i, { keep: 3, dir: bdir, now: new Date(base.getTime() + i * 1000) }).changed);
  }
  assert.strictEqual(fs.readFileSync(f, "utf8"), "v7");
  const list = backup.listBackups(f, { dir: bdir });
  assert.deepStrictEqual(list.filter(b => b.own).map(b => b.name).sort(), ["x.list.bak-20261127-100005", "x.list.bak-20261127-100006", "x.list.bak-20261127-100007"]);
  assert.strictEqual(fs.readFileSync(path.join(bdir, "x.list.bak-20261127-100007"), "utf8"), "v6");
  assert.ok(list.some(b => b.name === "x.list.bak-20261127b" && !b.own), "manual backup kept");
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ["backups", "x.list"], "nothing next to the file");
  assert.strictEqual(backup.saveWithBackup(f, "v7", { keep: 3, dir: bdir }).changed, false);
});

test("backup: same second gets a suffix and counts for rotation", () => {
  const dir = tmp();
  const f = path.join(dir, "a.txt");
  fs.writeFileSync(f, "0");
  const now = new Date(2026, 0, 2, 3, 4, 5);
  for (let i = 1; i <= 4; i++) backup.saveWithBackup(f, String(i), { keep: 2, now });
  assert.deepStrictEqual(backup.listBackups(f).filter(b => b.own).map(b => b.name).sort(), ["a.txt.bak-20260102-030405-2", "a.txt.bak-20260102-030405-3"]);
});

test("backup: restore backs up the current state first", () => {
  const dir = tmp();
  const f = path.join(dir, "t.toml");
  fs.writeFileSync(f, "A");
  backup.saveWithBackup(f, "B", { now: new Date(2026, 0, 1, 0, 0, 1) });
  backup.restoreBackup(f, backup.listBackups(f)[0].name, { now: new Date(2026, 0, 1, 0, 0, 2) });
  assert.strictEqual(fs.readFileSync(f, "utf8"), "A");
  assert.strictEqual(backup.listBackups(f).length, 2);
});

test("providers.yaml: comments and blank lines kept on save", () => {
  const store = require("../src/lib/store");
  const yaml = require("js-yaml");
  const old = [
    "# providers", "providers:", "  A:",
    '    url: "https://x/y?token=T#frag"', "    # comment above the UA", "    userAgent: v2rayNG/1.8.5  # end of line", "",
    "  B:", "    url: https://b/c", "# footer", ""
  ].join("\n");
  const cfg = yaml.load(old);
  cfg.providers.A.userAgent = "Surge/2800";
  cfg.providers.B.enabled = false;
  const out = store.preserveComments(old, yaml.dump(cfg, { lineWidth: -1, noRefs: true, quotingType: '"' }));
  assert.deepStrictEqual(yaml.load(out), cfg);
  for (const c of ["# providers", "    # comment above the UA", "userAgent: Surge/2800 # end of line", "# footer"]) assert.ok(out.includes(c), c + "\n" + out);
  assert.ok(out.includes("token=T#frag"), "# inside a string is not a comment");
  assert.ok(/\n\n {2}B:/.test(out), "blank line between providers kept");
});

require("./generator")({ test, TEMPLATE, RULES_DIR, fakeNode });
require("./autogroups")({ test });
require("./accountinfo")({ test, tmp });
require("./builtinlists")({ test, tmp });
require("./http")({ test, tmp, fakeNode, b64, RULES_TEXT });
require("./addresses")({ test, tmp });
require("./datapack")({ test, tmp, fakeNode, b64 });
require("./i18n")({ test, tmp });
require("./product")({ test, tmp, fakeNode, b64 });

// ---------------------------------------------------------------- runner
(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log("ok   -", t.name);
    } catch (e) {
      failed++;
      console.log("FAIL -", t.name);
      console.log("      ", e && e.stack ? e.stack.split("\n").slice(0, 8).join("\n       ") : e);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
