"use strict";
/* Tests for the group logic in public/shared.js. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const SH = require("../public/shared.js");

module.exports = ({ test, tpl, TEMPLATE }) => {
  const realDoc = () => tpl.parseTemplate(fs.readFileSync(TEMPLATE, "utf8"));

  test("match: include/exclude compile to the template format", () => {
    assert.strictEqual(SH.compileMatch([], []), ".*");
    assert.strictEqual(SH.compileMatch(["[EC]"], []), String.raw`.*(\[EC\])`);
    assert.strictEqual(SH.compileMatch(["PREMIUM", "Premium"], ["IEPL", "Australia", "USA"]), "^(?!.*(IEPL|Australia|USA)).*(PREMIUM|Premium)");
    assert.strictEqual(SH.compileMatch([], ["Whatsapp"]), "^(?!.*(Whatsapp)).*");
    assert.strictEqual(SH.compileMatch(["a.b|c"], []), String.raw`.*(a\.b\|c)`);
  });

  test("match: decompile is exact or null", () => {
    assert.deepStrictEqual(SH.decompileMatch(String.raw`.*(\[HOTEL\]|\[FOX\])`), { include: ["[HOTEL]", "[FOX]"], exclude: [] });
    assert.deepStrictEqual(SH.decompileMatch("^(?!.*(IEPL|USA)).*(🇸🇬|singapore|SG)"), { include: ["🇸🇬", "singapore", "SG"], exclude: ["IEPL", "USA"] });
    assert.deepStrictEqual(SH.decompileMatch(".*"), { include: [], exclude: [] });
    assert.strictEqual(SH.decompileMatch(String.raw`^(?!.*(IEPL)).*(\sUS\s|USA|美)`), null); // \s is not a literal -> advanced regex
    assert.strictEqual(SH.decompileMatch("(?i)hk"), null);
    assert.strictEqual(SH.decompileMatch(".*(a(b)c)"), null);
    let n = 0;
    for (const g of realDoc().items.filter(i => i.kind === "group")) for (const m of g.members) {
      const d = SH.decompileMatch(m);
      if (d) { assert.strictEqual(SH.compileMatch(d.include, d.exclude), m); n++; }
    }
    assert.ok(n > 30, "representable members: " + n);
  });

  test("match: single server ^name$", () => {
    const name = "🇭🇰 Hong Kong 01 [GLF]";
    const m = SH.serverMember(name);
    assert.strictEqual(m, String.raw`^🇭🇰 Hong Kong 01 \[GLF\]$`);
    assert.strictEqual(SH.exactServer(m), name);
    assert.strictEqual(SH.memberInfo(m).kind, "server");
    assert.strictEqual(SH.matchNodes(m, [{ name }, { name: name + "x" }]).nodes.length, 1);
    assert.strictEqual(SH.memberInfo("[]DIRECT").kind, "builtin");
    assert.strictEqual(SH.memberInfo("[]🚀 Main Group").kind, "group");
    assert.strictEqual(SH.memberInfo(String.raw`^(?!.*(IEPL)).*(\sUS\s)`).kind, "advanced");
  });

  test("classification: rule groups vs server groups in the bundled template", () => {
    const doc = realDoc();
    const c = SH.classifyGroups(doc);
    for (const n of ["🚀 Main Group", "🍿 Video Group", "🌐 Work", "📦 Share Group"]) assert.ok(c.rule.has(n), n);
    for (const n of ["☀️ Every Server", "🇺🇸 US Servers", "⚡ Work Auto"]) assert.ok(c.server.has(n), n);
    for (const n of ["✔️ {provider}", "🌍 ALL Servers Auto"]) assert.ok(c.auto.has(n), n);
    assert.strictEqual(c.rule.size + c.server.size + c.auto.size, doc.items.filter(i => i.kind === "group").length);
    doc.items.push({ kind: "group", enabled: true, name: "New", type: "select", members: ["[]DIRECT"], trailing: true });
    assert.ok(SH.classifyGroups(doc).server.has("New"));
    assert.ok(SH.classifyGroups(doc, new Set(["New"])).rule.has("New"), "sticky");
    doc.items.push({ kind: "group", enabled: true, name: "Menu", type: "select", members: ["[]✔️ ECHO", "[]DIRECT"], trailing: true });
    assert.ok(SH.classifyGroups(doc).rule.has("Menu"), "a select group listing groups is a rule group");
  });

  test("pool: exclude_remarks drops notice nodes; regex members match the pool", () => {
    const doc = realDoc();
    const pool = SH.nodePool([{ name: "🇭🇰 套餐到期日期：2027-02-11 [EC]" }, { name: "🇭🇰 Hong Kong 01 [EC]" }, { name: "x [HOTEL]" }], doc);
    assert.deepStrictEqual(pool.map(n => n.name), ["🇭🇰 Hong Kong 01 [EC]", "x [HOTEL]"]);
    const hk = doc.items.find(i => i.kind === "group" && i.name === "🇭🇰 HK Servers");
    assert.deepStrictEqual(SH.matchNodes(hk.members[0], pool).nodes.map(n => n.name), ["🇭🇰 Hong Kong 01 [EC]"]);
  });

  test("interval: parse/join", () => {
    assert.deepStrictEqual(SH.parseInterval("300,5,50"), { interval: "300", timeout: "5", tolerance: "50" });
    assert.strictEqual(SH.joinInterval({ interval: "300", timeout: "", tolerance: "" }), "300");
    assert.strictEqual(SH.joinInterval(SH.parseInterval("600,2,50")), "600,2,50");
  });

  test("template: editing a group from the UI changes only that line", () => {
    const text = fs.readFileSync(TEMPLATE, "utf8");
    const doc = tpl.parseTemplate(text);
    const g = doc.items.find(i => i.kind === "group" && i.name === "✔️PREMIUM+HK");
    g.members = [SH.compileMatch(["[EC]", "ECHO"], ["IEPL"])];
    const a = text.split("\n");
    const b = tpl.serializeTemplate(doc).split("\n");
    const diff = a.map((l, i) => (l !== b[i] ? i : -1)).filter(i => i >= 0);
    assert.strictEqual(diff.length, 1);
    assert.ok(b[diff[0]].includes(String.raw`^(?!.*(IEPL)).*(\[EC\]|ECHO)`));
  });

  test("shared: local list references", () => {
    assert.strictEqual(SH.localListName("rules/korea.list"), "korea.list");
    assert.strictEqual(SH.localListName("https://example.com/rules/korea.list"), null);
    assert.strictEqual(SH.localListName("rules/sub/x.list"), null);
  });
};
