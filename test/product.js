"use strict";
/* Factory defaults, config language, []FINAL pinning, first-run setup. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const yaml = require("js-yaml");

function request(port, method, url, { body, auth, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (auth) h.authorization = "Basic " + Buffer.from(auth).toString("base64");
    let data;
    if (body !== undefined) { data = JSON.stringify(body); h["content-type"] = "application/json"; h["x-sch"] = "1"; }
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: h }, res => {
      let s = ""; res.setEncoding("utf8");
      res.on("data", c => (s += c));
      res.on("end", () => { let json = null; try { json = JSON.parse(s); } catch {} resolve({ status: res.statusCode, headers: res.headers, text: s, json }); });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}
const quiet = fn => async () => {
  const saved = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  try { await fn(); } finally { [console.log, console.warn, console.error] = saved; }
};

module.exports = ({ test, tmp, fakeNode, b64 }) => {
  const store = require("../src/lib/store");
  const tpl = require("../src/lib/template");
  const factory = require("../src/lib/factory");
  const gen = require("../src/lib/generator/clash");
  const SH = require("../public/shared.js");

  test("factory: template is valid in both config languages; main, other and failover groups", () => {
    const p = store.resolvePaths({ DATA_DIR: tmp() });
    const lists = Object.keys(factory.factoryLists(p).lists).concat(fs.readdirSync(path.join(p.defaultsDir, "factory-rules")));
    for (const lang of factory.CONFIG_LANGS) {
      const text = factory.factoryTemplate(p, lang);
      assert.ok(!/\{\{\w+\}\}/.test(text), "every placeholder filled");
      const doc = tpl.parseTemplate(text);
      const v = tpl.validateTemplate(doc, { ruleFiles: new Set(lists) });
      assert.deepStrictEqual(v.errors, [], lang);
      const n = factory.names(lang);
      const inf = SH.autoInfo(doc);
      assert.deepStrictEqual([inf.finalName, inf.mainName, inf.allName], [n.other, n.main, n.all], lang);
      const rs = doc.items.filter(i => i.kind === "ruleset");
      assert.strictEqual(rs[rs.length - 1].source, "[]FINAL");
      // custom lists first, then built-in, then inline rules
      const kind = name => (name in factory.factoryLists(p).lists ? "builtin" : "custom");
      assert.strictEqual(SH.rulesetOrderProblems(doc, kind).size, 0);
      // generator: failover is a fallback over the provider groups, offered (not first) by the menus
      const out = gen.generate({
        providers: [{ name: "ALPHA", nodes: [fakeNode("trojan", "Hong Kong 01")] }, { name: "BRAVO", nodes: [fakeNode("trojan", "日本 02")] }],
        template: text, emojiRules: gen.parseEmojiRules(fs.readFileSync(path.join(p.defaultsDir, "emoji.txt"), "utf8")),
        readList: () => "DOMAIN-SUFFIX,example.com\n", ruleBaseUrl: "http://hub.test:8080"
      });
      const g = Object.fromEntries(out.config["proxy-groups"].map(x => [x.name, x]));
      assert.deepStrictEqual([g[n.failover].type, g[n.failover].proxies, g[n.failover].interval], ["fallback", ["✔️ ALPHA", "✔️ BRAVO"], 60]);
      for (const menu of [n.main, n.other, n.ai, n.media]) {
        assert.ok(g[menu].proxies.includes(n.failover) && g[menu].proxies[0] !== n.failover, menu);
      }
      assert.deepStrictEqual(g[n.hk].proxies, ["🇭🇰 Hong Kong 01"]);
      assert.deepStrictEqual(g[n.jp].proxies, ["🇯🇵 日本 02"]);
      assert.strictEqual(out.config.rules[out.config.rules.length - 1], `MATCH,${n.other}`);
    }
  });

  test("factory: switching the config language renames built-in groups only", () => {
    const p = store.resolvePaths({ DATA_DIR: tmp() });
    require("../src/lib/seed").seedDataDir(p);
    fs.appendFileSync(p.templateFile, "custom_proxy_group=My Group`select`[]🚀 Main Group`[]DIRECT\nsurge_ruleset=My Group,rules/mine.list\n");
    const renamed = factory.switchLanguage(p, "en", "zh-CN");
    assert.ok(renamed.some(r => r.from === "🚀 Main Group" && r.to === "🚀 节点选择"));
    const text = fs.readFileSync(p.templateFile, "utf8");
    assert.ok(text.includes("custom_proxy_group=My Group`select`[]🚀 节点选择`[]DIRECT"), "references in user groups follow");
    assert.ok(!text.includes("🚀 Main Group") && text.includes("surge_ruleset=🐟 漏网之鱼,[]FINAL"));
    factory.switchLanguage(p, "zh-CN", "en");
    assert.ok(fs.readFileSync(p.templateFile, "utf8").includes("custom_proxy_group=My Group`select`[]🚀 Main Group`[]DIRECT"));
  });

  test("lists: IP-ASN rules of built-in lists are left out unless keepIpAsn is on", quiet(async () => {
    const { createApp } = require("../src/server");
    const data = tmp();
    const { app } = createApp({ env: { DATA_DIR: data, ADMIN_PASS: "p" }, fetcher: async () => ({ status: 200, data: "" }) });
    const body = "DOMAIN-SUFFIX,openai.com\nIP-ASN,20473,no-resolve\nIP-CIDR,192.0.2.0/24,no-resolve\n";
    fs.writeFileSync(path.join(data, "rules", "OpenAI.list"), body);
    fs.writeFileSync(path.join(data, "rules", "mine.list"), body);
    const srv = app.listen(0);
    const port = srv.address().port;
    try {
      const get = async n => (await request(port, "GET", "/rules/" + n)).text;
      assert.ok(!(await get("OpenAI.list")).includes("IP-ASN"), "built-in list: stripped by default");
      assert.ok((await get("OpenAI.list")).includes("DOMAIN-SUFFIX,openai.com"));
      assert.ok((await get("mine.list")).includes("IP-ASN,20473"), "custom lists are served as written");
      const r = await request(port, "PUT", "/admin/api/settings", { auth: "admin:p", body: { keepIpAsn: true } });
      assert.strictEqual(r.json.keepIpAsn, true);
      assert.ok((await get("OpenAI.list")).includes("IP-ASN,20473"), "kept when the setting is on");
      await request(port, "PUT", "/admin/api/settings", { auth: "admin:p", body: { keepIpAsn: false } });
      assert.ok(!("keepIpAsn" in JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8"))));
    } finally { srv.close(); }
  }));

  test("final: []FINAL stays the last rule and stays on", () => {
    const doc = tpl.parseTemplate(["surge_ruleset=A,rules/a.list", ";surge_ruleset=O,[]FINAL", "surge_ruleset=A,rules/b.list", "surge_ruleset=O,[]MATCH", "x=1"].join("\n"));
    assert.strictEqual(SH.pinFinal(doc), true);
    assert.strictEqual(tpl.serializeTemplate(doc), ["surge_ruleset=A,rules/a.list", "surge_ruleset=A,rules/b.list", "surge_ruleset=O,[]MATCH", "x=1"].join("\n"));
    assert.strictEqual(SH.pinFinal(doc), false);
    const out = gen.generate({ providers: [], template: "custom_proxy_group=O`select`[]DIRECT\nsurge_ruleset=O,[]FINAL\nsurge_ruleset=O,[]GEOIP,CN", emojiRules: [], ruleBaseUrl: "http://x" });
    assert.deepStrictEqual(out.config.rules, ["GEOIP,CN,O", "MATCH,O"]);
  });

  test("setup: first run without a password, factory or restore, then closed", quiet(async () => {
    const { createApp } = require("../src/server");
    const data = tmp();
    const { app } = createApp({ env: { DATA_DIR: data }, fetcher: async () => ({ status: 200, data: b64(fakeNode("trojan", "香港 01")) }) });
    const srv = app.listen(0);
    const port = srv.address().port;
    try {
      const st = (await request(port, "GET", "/admin/api/setup")).json;
      assert.deepStrictEqual([st.needed, st.passwordConfigured], [true, false]);
      assert.strictEqual((await request(port, "POST", "/admin/api/setup", { body: { password: "123", configLanguage: "zh-CN" } })).status, 400);
      const ok = await request(port, "POST", "/admin/api/setup", { body: { password: "first-pass", language: "zh-CN", configLanguage: "zh-CN", subToken: true } });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.ok(ok.json.subToken.length >= 8);
      const s = JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8"));
      assert.deepStrictEqual([s.language, s.configLanguage, s.setupDone, !!s.adminPasswordHash], ["zh-CN", "zh-CN", true, true]);
      assert.ok(fs.readFileSync(path.join(data, "template.toml"), "utf8").includes("🚀 节点选择"));
      // closed now: needs the password, and cannot run twice
      assert.strictEqual((await request(port, "GET", "/admin/api/setup")).status, 401);
      assert.strictEqual((await request(port, "POST", "/admin/api/setup", { auth: "admin:first-pass", body: { password: "x" } })).status, 409);
      // the factory /sub works once a provider is added
      fs.writeFileSync(path.join(data, "providers.yaml"), 'providers:\n  ALPHA:\n    url: "https://a.invalid/s"\n    prefix: "AL"\n');
      const sub = await request(port, "GET", "/sub?token=" + ok.json.subToken);
      assert.strictEqual(sub.status, 200);
      const doc = yaml.load(sub.text);
      assert.ok(doc["proxy-groups"].some(g => g.name === "🇭🇰 香港节点" && g.proxies.includes("🇭🇰 香港 01 [AL]")));
      assert.strictEqual(doc.rules[doc.rules.length - 1], "MATCH,🐟 漏网之鱼");
    } finally { srv.close(); }

    // restore during setup brings the password and everything else
    const dp = require("../src/lib/datapack");
    const backup = dp.exportData(store.resolvePaths({ DATA_DIR: data }), { passphrase: "a long passphrase" });
    const data2 = tmp();
    const { app: app2 } = createApp({ env: { DATA_DIR: data2 }, fetcher: async () => ({ status: 200, data: "" }) });
    const srv2 = app2.listen(0);
    try {
      const port2 = srv2.address().port;
      const r = await new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: port2, method: "POST", path: "/admin/api/setup/restore",
          headers: { "x-sch": "1", "content-type": "application/octet-stream", "x-backup-passphrase": Buffer.from("a long passphrase").toString("base64") } }, res => {
          let s = ""; res.on("data", c => (s += c)); res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(s) }));
        });
        req.on("error", reject); req.end(backup.buffer);
      });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual(r.json.passwordFromBackup, true);
      assert.strictEqual((await request(port2, "GET", "/admin/api/providers", { auth: "admin:first-pass" })).status, 200);
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(data2, "settings.json"), "utf8")).configLanguage, "zh-CN");
    } finally { srv2.close(); }
  }));
};
