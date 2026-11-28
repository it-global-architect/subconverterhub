"use strict";
/* Tests for auto-managed provider groups. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const SH = require("../public/shared.js");
const tpl = require("../src/lib/template");
const gen = require("../src/lib/generator/clash");
const { migrateTemplate, renameProvider } = require("../src/lib/autogroups");

const ROOT = path.join(__dirname, "..");
const BEFORE = fs.readFileSync(path.join(__dirname, "fixtures", "template_before_auto.toml"), "utf8");
const PROVIDERS = ["FOXTROT", "GOLF", "HOTEL", "ECHO"];
const node = (name, i) => `trojan://p${i}@198.51.100.${i}:443?sni=t.example#${encodeURIComponent(name)}`;

/** Synthetic providers: names chosen to hit regex groups of the bundled template. */
function providers(only) {
  const spec = {
    FOXTROT: ["🇭🇰 Hong Kong 01 [FOX]", "🇰🇷 Korea [FOX]", "🇫🇷 P2P SERVER (France) [FOX]"],
    GOLF: ["🇯🇵 Japan 22 [Premium] [GLF]", "🇺🇸 USA Seattle 04 [GLF]"],
    HOTEL: ["[Japan] 11 [HOTEL]", "[USA] IEPL 02 [HOTEL]"],
    ECHO: ["🇸🇬 Singapore 01 [EC]", "🇭🇰 Hong Kong 02 [EC]"]
  };
  let i = 0;
  return (only || PROVIDERS).map(name => ({ name, nodes: spec[name].map(n => node(n, ++i)) }));
}

function build(templateText, provs) {
  return gen.generate({
    providers: provs || providers(),
    template: templateText,
    emojiRules: [],
    readList: n => { try { return fs.readFileSync(path.join(ROOT, "test", "fixtures", "rules", n), "utf8"); } catch { return null; } },
    ruleBaseUrl: "http://x",
    options: { emoji: false }
  });
}

function migrated() {
  const doc = tpl.parseTemplate(BEFORE);
  const r = migrateTemplate(doc, PROVIDERS);
  return { doc, text: tpl.serializeTemplate(doc), ...r };
}

module.exports = ({ test }) => {
  test("auto: token expands to provider groups not listed yet, at its position", () => {
    const doc = tpl.parseTemplate([
      "custom_proxy_group=Menu`select`[]✔️ B`[]Other`[]@providers except D`[]DIRECT",
      "custom_proxy_group=Other`select`.*",
      "custom_proxy_group=✔️ {provider}`url-test`@provider`http://t/204`300,5,50",
      "custom_proxy_group=All`url-test`@all`http://t/204`300,2,5",
      "surge_ruleset=Menu,[]FINAL"
    ].join("\n"));
    const inf = SH.autoInfo(doc);
    assert.deepStrictEqual([inf.pattern, inf.allName, inf.mainName], ["✔️ {provider}", "All", "Menu"]);
    const menu = doc.items[0];
    assert.deepStrictEqual(SH.expandAutoMembers(menu.members, inf, ["A", "B", "C", "D"]),
      ["[]✔️ B", "[]Other", "[]✔️ A", "[]✔️ C", "[]DIRECT"]);
    // B inactive: its explicit reference disappears; nothing points at a missing group
    assert.deepStrictEqual(SH.expandAutoMembers(menu.members, inf, ["A", "C"]), ["[]Other", "[]✔️ A", "[]✔️ C", "[]DIRECT"]);
    assert.strictEqual(SH.memberProvider("[]Other", inf), null);
    assert.strictEqual(SH.memberProvider("[]✔️ X", inf), "X");
  });

  test("auto: generator makes one url-test group per provider with servers, drops the rest", () => {
    const template = [
      "custom_proxy_group=Main`select`[]All`[]✔️ HOTEL`[]DIRECT",
      "custom_proxy_group=Pick`select`[]Main`[]✔️ ECHO`[]@providers`[]DIRECT",
      "custom_proxy_group=Mine`select`[]✔️ GOLF`.*Japan",
      "custom_proxy_group=All`url-test`@all`http://t/204`300,2,5",
      "custom_proxy_group=✔️ {provider}`url-test`@provider`http://t/204`300,5,50",
      "surge_ruleset=Pick,[]GEOIP,CN",
      "surge_ruleset=Main,[]FINAL"
    ].join("\n");
    const provs = providers();
    provs.find(p => p.name === "GOLF").nodes = []; // provider without servers
    provs.find(p => p.name === "ECHO").testInterval = "600,2,20";
    const out = build(template, provs);
    const g = Object.fromEntries(out.config["proxy-groups"].map(x => [x.name, x]));
    assert.deepStrictEqual(out.config["proxy-groups"].map(x => x.name), ["Main", "Pick", "Mine", "All", "✔️ FOXTROT", "✔️ HOTEL", "✔️ ECHO"]);
    assert.deepStrictEqual(g["✔️ HOTEL"].proxies, ["[Japan] 11 [HOTEL]", "[USA] IEPL 02 [HOTEL]"]);
    assert.deepStrictEqual([g["✔️ HOTEL"].type, g["✔️ HOTEL"].interval, g["✔️ HOTEL"].tolerance], ["url-test", 300, 50]);
    assert.deepStrictEqual([g["✔️ ECHO"].interval, g["✔️ ECHO"].tolerance], [600, 20], "per-provider override");
    assert.strictEqual(g.All.proxies.length, 7, "every server of providers that have servers");
    // main group always offers every provider group, explicit ones keep their place
    assert.deepStrictEqual(g.Main.proxies, ["All", "✔️ HOTEL", "✔️ FOXTROT", "✔️ ECHO", "DIRECT"]);
    assert.deepStrictEqual(g.Pick.proxies, ["Main", "✔️ ECHO", "✔️ FOXTROT", "✔️ HOTEL", "DIRECT"]);
    assert.deepStrictEqual(g.Mine.proxies, ["[Japan] 11 [HOTEL]"], "reference to the empty provider dropped, regex kept");
    for (const grp of out.config["proxy-groups"]) for (const m of grp.proxies) {
      assert.ok(m === "DIRECT" || g[m] || out.config.proxies.some(p => p.name === m), `${grp.name} -> ${m} exists`);
    }
    assert.ok(out.warnings.some(w => w.includes("GOLF") && w.includes("no servers")));
  });

  test("auto: migration of the bundled template keeps proxies, rules and every first option", () => {
    const m = migrated();
    assert.ok(m.changes.length > 10);
    assert.deepStrictEqual(m.overrides, {});
    assert.strictEqual(m.doc.items.filter(i => i.kind === "group" && SH.isProviderTemplate(i)).length, 1);
    const a = build(BEFORE);
    const b = build(m.text);
    assert.deepStrictEqual(b.config.proxies, a.config.proxies);
    assert.deepStrictEqual(b.config.rules, a.config.rules);
    const before = new Map(a.config["proxy-groups"].map(g => [g.name, g]));
    assert.deepStrictEqual([...before.keys()].sort(), b.config["proxy-groups"].map(g => g.name).sort(), "same group names");
    for (const g of b.config["proxy-groups"]) {
      const o = before.get(g.name);
      assert.strictEqual(g.proxies[0], o.proxies[0], `first option of ${g.name}`);
      assert.strictEqual(g.type, o.type, g.name);
      for (const x of o.proxies) assert.ok(g.proxies.includes(x), `${g.name} still offers ${x}`);
    }
    // migrating twice changes nothing
    assert.deepStrictEqual(migrateTemplate(tpl.parseTemplate(m.text), PROVIDERS).changes, []);
  });

  test("auto: a new provider shows up where the token is; opted-out groups stay as they are", () => {
    const m = migrated();
    const out = build(m.text, providers().concat([{ name: "NEWVPN", nodes: [node("Fresh 01 [NEW]", 90)] }]));
    const g = Object.fromEntries(out.config["proxy-groups"].map(x => [x.name, x]));
    assert.ok(g["✔️ NEWVPN"] && g["✔️ NEWVPN"].proxies.length === 1);
    const streaming = g["🍿 Video Group"].proxies;
    assert.deepStrictEqual(streaming.slice(0, 7), ["🚀 Main Group", "🌍 ALL Servers Auto", "✔️ FOXTROT", "✔️ GOLF", "✔️ HOTEL", "✔️ ECHO", "✔️ NEWVPN"]);
    assert.ok(g["🚀 Main Group"].proxies.includes("✔️ NEWVPN"));
    // opt out: remove the token from one group
    const doc = tpl.parseTemplate(m.text);
    const st = doc.items.find(i => i.kind === "group" && i.name === "🍿 Video Group");
    st.members = SH.expandAutoMembers(st.members, SH.autoInfo(doc), PROVIDERS);
    const out2 = build(tpl.serializeTemplate(doc), providers().concat([{ name: "NEWVPN", nodes: [node("Fresh 01 [NEW]", 90)] }]));
    assert.ok(!out2.config["proxy-groups"].find(x => x.name === "🍿 Video Group").proxies.includes("✔️ NEWVPN"));
  });

  test("auto: deactivating a provider removes its group and every reference to it", () => {
    const m = migrated();
    const out = build(m.text, providers(["FOXTROT", "GOLF", "ECHO"]));
    const names = new Set(out.config["proxy-groups"].map(g => g.name));
    assert.ok(!names.has("✔️ HOTEL"));
    for (const g of out.config["proxy-groups"]) assert.ok(!g.proxies.includes("✔️ HOTEL"), g.name);
    const work = out.config["proxy-groups"].find(g => g.name === "🌐 Work");
    assert.ok(work.proxies.length > 3 && work.proxies[0] !== "DIRECT");
  });

  test("auto: renaming and deleting a provider rewrites explicit references", () => {
    const doc = tpl.parseTemplate(migrated().text);
    assert.ok(renameProvider(doc, "HOTEL", "INDIA"));
    const work = doc.items.find(i => i.kind === "group" && i.name === "🌐 Work");
    assert.strictEqual(work.members[0], "[]✔️ INDIA");
    const main = doc.items.find(i => i.kind === "group" && i.name === "🚀 Main Group");
    main.members = main.members.map(x => (SH.parseProvidersToken(x) ? SH.providersToken(["INDIA", "ECHO"]) : x));
    assert.ok(renameProvider(doc, "INDIA", null));
    assert.ok(!tpl.serializeTemplate(doc).includes("INDIA"));
    assert.ok(main.members.includes("[]@providers except ECHO"));
    assert.ok(!renameProvider(doc, "NOPE", null));
  });

  test("auto: validation knows provider groups and inactive providers", () => {
    const doc = tpl.parseTemplate(migrated().text);
    const files = new Set(fs.readdirSync(path.join(ROOT, "test", "fixtures", "rules")));
    const ok = tpl.validateTemplate(doc, { ruleFiles: files, providers: PROVIDERS.map(name => ({ name, enabled: true })) });
    assert.deepStrictEqual(ok.errors, []);
    const v = tpl.validateTemplate(doc, { ruleFiles: files, providers: [{ name: "FOXTROT", enabled: true }, { name: "HOTEL", enabled: false }] });
    assert.deepStrictEqual(v.errors, []);
    assert.ok(v.warnings.some(w => w.includes("✔️ HOTEL") && w.includes("inactive")));
    assert.ok(v.warnings.some(w => w.includes("✔️ ECHO") && w.includes("no provider")));
  });
};
