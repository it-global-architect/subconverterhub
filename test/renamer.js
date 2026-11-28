"use strict";
/* Tests for the rename engine. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const R = require("../src/lib/renamer");

const ROOT = path.join(__dirname, "..");
const EN = fs.readFileSync(path.join(ROOT, "templates", "rename", "english.txt"), "utf8");
const ZH = fs.readFileSync(path.join(ROOT, "templates", "rename", "中文.txt"), "utf8");
const run = (rules, name) => R.normalizeNodeName(name, R.parseRenameRules(rules));

module.exports = ({ test }) => {
  test("rename: translate is one pass, longest alias first, file order irrelevant", () => {
    const a = "[translate]\n印度 => India\n印度尼西亚 | 印尼 => Indonesia\n";
    const b = "[translate]\n印度尼西亚 | 印尼 => Indonesia\n印度 => India\n";
    for (const rules of [a, b]) {
      assert.strictEqual(run(rules, "印度尼西亚 01"), "Indonesia 01");
      assert.strictEqual(run(rules, "印度 02"), "India 02");
    }
    // output of one rule is never fed to another
    assert.strictEqual(run("[translate]\nAlpha => Beta\nBeta => Gamma\n", "Alpha Beta"), "Beta Gamma");
  });

  test("rename: Latin matches whole words, ignoring case; CJK matches anywhere", () => {
    const rules = "[translate]\nUS => USA\nUnited States => USA\n香港 => Hong Kong\n[remove]\nBGP | IEPL\n";
    assert.strictEqual(run(rules, "US 01"), "USA 01");
    assert.strictEqual(run(rules, "USB Russia BGPlus"), "USB Russia BGPlus");
    assert.strictEqual(run(rules, "united states 03"), "USA 03");
    assert.strictEqual(run(rules, "香港01"), "Hong Kong 01");
    assert.strictEqual(run(rules, "SG_IEPL_01"), "SG 01");
    assert.strictEqual(run(rules, "HK-BGP-02"), "HK-02", "BGP removed between hyphens");
  });

  test("rename: translations are padded so words and numbers stay apart", () => {
    assert.strictEqual(run(EN, "[United States] 中转9洛杉矶1"), "[USA] 9 Los Angeles 1");
    assert.strictEqual(run(EN, "[Japan] 日本精品直连试用1"), "[Japan] Trial 1");
    assert.strictEqual(run(EN, "🇭🇰 香港 01"), "🇭🇰 Hong Kong 01");
  });

  test("rename: quoting, '=' and '=>' inside values, regex replace with groups", () => {
    const rules = [
      "[replace]",
      '"a=b" => "x = y"',
      '"=>" => "->"',
      "/(\\d+)x$/i => \"$1 x\"",
      '" Optimized" => ""',
      "[remove]",
      '"(Recommended)"'
    ].join("\n");
    const p = R.parseRenameFile(rules);
    assert.deepStrictEqual(p.errors, []);
    assert.strictEqual(run(rules, "Node a=b"), "Node x = y");
    assert.strictEqual(run(rules, "A=>B"), "A->B");
    assert.strictEqual(run(rules, "Tokyo 2X"), "Tokyo 2 x");
    assert.strictEqual(run(rules, "HK [Mobile Optimized] (Recommended)"), "HK [Mobile]");
  });

  test("rename: line-level errors and warnings", () => {
    const p = R.parseRenameFile([
      "日本 => Japan",                 // 1 outside a section
      "[translat]",                    // 2 unknown section
      "[translate]",
      "香港 Hong Kong",                // 4 missing =>
      "新加坡 =>",                      // 5 empty translation
      '"unterminated => X',            // 6 unclosed quote
      "日本 => Japan",
      "日本 => Nippon",                // 8 duplicate (warning)
      "[replace]",
      "/(/ => x",                      // 10 invalid regex
      "[options]",
      "dedupe = maybe",               // 12 bad value
      "colour = red"                   // 13 unknown option
    ].join("\n"));
    const lines = p.errors.map(e => e.line);
    assert.deepStrictEqual(lines, [1, 2, 4, 5, 6, 10, 12, 13]);
    assert.deepStrictEqual(p.warnings.map(w => w.line), [8]);
    assert.ok(p.errors.every(e => typeof e.message === "string" && e.message.length > 10));
  });

  test("rename: old format is still read and converts cleanly", () => {
    const legacy = "# comment\n新加坡|狮城=Singapore\n试用=_Trial\nIEPL=\n[PRO]=\n";
    assert.ok(R.isLegacy(legacy));
    const p = R.parseRenameFile(legacy);
    assert.deepStrictEqual(p.errors, []);
    assert.ok(p.legacy && p.warnings.some(w => w.message.includes("Old format")));
    assert.strictEqual(run(legacy, "[PRO] 狮城IEPL试用3"), "Singapore Trial 3");
    const converted = R.convertLegacy(legacy);
    const q = R.parseRenameFile(converted);
    assert.deepStrictEqual([q.errors, q.legacy], [[], false]);
    assert.ok(converted.includes("新加坡 | 狮城 => Singapore") && converted.includes('"[PRO]"'));
    assert.strictEqual(run(converted, "[PRO] 狮城IEPL试用3"), "Singapore Trial 3");
  });

  test("rename: cleanup keeps IPv6, versions, multipliers and hyphenated words", () => {
    for (const name of ["[TEST][IPV6] US Los Angeles", "V2 Tokyo x1.5", "Best effort", "JP-Tokyo-01", "support@example.com", "Russia St. Petersburg", "2027-02-11"]) {
      const out = run(EN, name);
      assert.strictEqual(out.replace("[TEST] [IPV6]", "[TEST][IPV6]"), name, `${name} -> ${out}`);
    }
    assert.strictEqual(run(EN, "【香港】 01"), "[Hong Kong] 01");
    assert.strictEqual(run(EN, "（日本） 02"), "(Japan) 02");
    assert.strictEqual(run(EN, "Tokyo__01||x"), "Tokyo 01 x");
  });

  test("rename: dedupe only drops words that repeat a [tag]", () => {
    assert.strictEqual(run(EN, "[Japan] Japan 01"), "[Japan] 01");
    assert.strictEqual(run(EN, "[Czech Republic] 捷克共和国中转"), "[Czech Republic]");
    assert.strictEqual(run(EN, "[TW] 台湾直连11"), "[TW] Taiwan 11");
    assert.strictEqual(run(EN, "Los Angeles 01 Los Angeles"), "Los Angeles 01 Los Angeles", "repeated words are kept");
    assert.strictEqual(run(EN + "\n[options]\ndedupe = off\n", "[Japan] 日本 01"), "[Japan] Japan 01");
  });

  test("rename: real provider names", () => {
    const cases = [
      ["[CN] Basic Plan 1 (Recommended)", "Basic Plan 1"],
      ["[CN] US Los Angeles 2 [Telecom/Unicom/Mobile Optimized]", "US Los Angeles 2 [Telecom/Unicom/Mobile Optimized]"],
      ["China Mainland [BETA] (Best effort: No guarantee)", "China Mainland [BETA] (Best effort: No guarantee)"],
      ["[United States] 美国直连11", "[USA] 11"],
      ["[Hong Kong] 香港中转1", "[Hong Kong] 1"],
      ["[China] 中国澳门中转", "[China] Macau"],
      ["[UAE] 迪拜中转", "[UAE]"],
      ["[Malaysia] 马来西亚中转2", "[Malaysia] 2"],
      ["[United States] 中转12圣荷西", "[USA] 12 San Jose"],
      ["🇺🇲 美国 01", "🇺🇲 USA 01"],
      ["🇮🇩 印尼 01", "🇮🇩 Indonesia 01"],
      ["🇺🇸 USA Los Angeles 05 Direct Google", "🇺🇸 USA Los Angeles 05 Direct Google"],
      ["🇦🇺 Australia Sydney 01 [Premium]", "🇦🇺 Australia Sydney 01 [Premium]"]
    ];
    for (const [a, b] of cases) assert.strictEqual(run(EN, a), b, a);
  });

  test("rename: names from providers nobody planned for", () => {
    const cases = [
      ["🇯🇵 日本 东京 01 | 2x", "🇯🇵 Japan 东京 01 2x"],
      ["香港 HKT 01 [x1.5]", "Hong Kong HKT 01 [x1.5]"],
      ["【美国】洛杉矶 Premium 02", "[USA] Los Angeles Premium 02"],
      ["新加坡-IEPL-03", "Singapore-03"],
      ["德国 法兰克福 BGP 04", "Germany 法兰克福 04"],
      ["韩国_首尔_原生_05", "Korea 首尔 05"],
      ["Trial-JP-06", "Trial-JP-06"],
      ["", ""]
    ];
    for (const [a, b] of cases) assert.strictEqual(run(EN, a), b, a);
    assert.deepStrictEqual(R.leftovers(cases.map(([a]) => run(EN, a))).map(x => x.text), ["东京", "法兰克福", "首尔"]);
  });

  test("rename: the bundled files parse without errors; Chinese file turns names into Chinese", () => {
    for (const t of [EN, ZH]) {
      const p = R.parseRenameFile(t);
      assert.deepStrictEqual([p.errors, p.warnings], [[], []]);
    }
    assert.strictEqual(run(ZH, "🇭🇰 Hong Kong 01"), "🇭🇰 香港 01");
    assert.strictEqual(run(ZH, "🇺🇸 USA Los Angeles 05"), "🇺🇸 美国 洛杉矶 05");
    assert.strictEqual(run(ZH, "🇯🇵 Japan 22 [Premium]"), "🇯🇵 日本 22 [高级]");
    assert.strictEqual(run(ZH, "[United States] 美国精品直连试用1"), "[美国] 试用1");
    assert.strictEqual(run(ZH, "USB Russia"), "USB 俄罗斯", "US inside USB untouched");
  });

  test("rename: renameNodes keeps URIs and encodes names", () => {
    const rules = R.parseRenameRules(EN);
    const out = R.renameNodes(["vless://u@h:1?x=1#" + encodeURIComponent("🇭🇰 香港 01"), "ss://abc", "trojan://x@h:1#%E0%A4%A"], rules);
    assert.strictEqual(out[0], "vless://u@h:1?x=1#" + encodeURIComponent("🇭🇰 Hong Kong 01"));
    assert.strictEqual(out[1], "ss://abc");
    assert.ok(out[2].startsWith("trojan://x@h:1#"));
  });
};
