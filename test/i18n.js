"use strict";
/* i18n and settings coverage tests. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");

const ROOT = path.join(__dirname, "..");

module.exports = ({ test, tmp }) => {
  test("i18n: catalogs complete, same keys, no untranslated UI text", () => {
    const r = require("../scripts/i18n.js").check();
    assert.deepStrictEqual(r.untranslated, [], "UI text not wrapped in t()");
    assert.deepStrictEqual(r.missing, [], "keys without a Chinese translation");
    assert.deepStrictEqual(r.stale, [], "zh-CN.json keys no longer used");
    assert.deepStrictEqual(r.placeholderMismatch, [], "a translation must keep every {placeholder}");
    assert.strictEqual(r.enStale, false, "en.json is out of date: run node scripts/i18n.js --write");
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, "public/i18n/en.json"), "utf8"));
    const zh = JSON.parse(fs.readFileSync(path.join(ROOT, "public/i18n/zh-CN.json"), "utf8"));
    assert.deepStrictEqual(Object.keys(en).sort(), Object.keys(zh).sort(), "both catalogs have the same keys");
    for (const [k, v] of Object.entries(en)) assert.strictEqual(v, k);
  });

  test("i18n: language choice, formatting, translating finished messages", () => {
    delete require.cache[require.resolve("../public/i18n.js")];
    const I = require("../public/i18n.js");
    I.setCatalog("en", JSON.parse(fs.readFileSync(path.join(ROOT, "public/i18n/en.json"), "utf8")));
    I.setCatalog("zh-CN", JSON.parse(fs.readFileSync(path.join(ROOT, "public/i18n/zh-CN.json"), "utf8")));
    assert.strictEqual(I.resolve("auto", ["pt-BR", "zh-TW"]), "en", "only the primary browser language counts");
    assert.strictEqual(I.resolve("auto", ["zh-TW", "en-US"]), "zh-CN");
    assert.strictEqual(I.resolve("auto", ["en-US", "en", "zh-CN"]), "en");
    assert.strictEqual(I.resolve("auto", ["en-US", "pt"]), "en");
    assert.strictEqual(I.resolve(undefined, ["zh"]), "zh-CN");
    assert.strictEqual(I.resolve("en", ["zh-CN"]), "en", "a forced choice wins over the browser");
    assert.strictEqual(I.resolve("zh-CN", ["en-US"]), "zh-CN");
    I.setLang("zh-CN");
    assert.strictEqual(I.t("Save"), "保存");
    assert.strictEqual(I.t("Matches {n} servers", { n: 3 }), "匹配 3 个节点");
    assert.strictEqual(I.tn(2, "server"), "2 个节点");
    assert.deepStrictEqual(I.tx("Plan {plan}", { plan: "X" }), ["套餐：", "X"]);
    // server and validation messages, including nested ones
    assert.strictEqual(I.tm("The current password is wrong"), "当前密码不正确");
    assert.strictEqual(I.tm("Line 7: DOMAIN: Not a valid domain"), "第 7 行：DOMAIN：不是有效域名");
    assert.strictEqual(I.tm("A provider named HOTEL already exists"), "已存在名为 HOTEL 的订阅源");
    assert.strictEqual(I.tm("something the catalog does not know"), "something the catalog does not know");
    I.setLang("en");
    assert.strictEqual(I.t("Save"), "Save");
    assert.strictEqual(I.tm("The current password is wrong"), "The current password is wrong");
  });

  test("i18n: API errors follow X-Sch-Lang; language is a server-side setting", async () => {
    const saved = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    const { createApp } = require("../src/server");
    const data = tmp();
    const { app } = createApp({ env: { DATA_DIR: data, ADMIN_PASS: "p" }, fetcher: async () => ({ status: 200, data: "", headers: {} }) });
    const srv = app.listen(0);
    const call = (method, url, body, lang) => new Promise((resolve, reject) => {
      const h = { authorization: "Basic " + Buffer.from("admin:p").toString("base64"), "x-sch": "1", "content-type": "application/json" };
      if (lang) h["x-sch-lang"] = lang;
      const req = http.request({ host: "127.0.0.1", port: srv.address().port, method, path: url, headers: h }, res => {
        let s = ""; res.setEncoding("utf8"); res.on("data", c => (s += c)); res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(s || "{}") }));
      });
      req.on("error", reject);
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
    try {
      assert.strictEqual((await call("POST", "/admin/api/password", { current: "x", next: "yyyyyyy" }, "zh-CN")).json.error, "当前密码不正确");
      assert.strictEqual((await call("POST", "/admin/api/password", { current: "x", next: "yyyyyyy" }, "en")).json.error, "The current password is wrong");
      assert.strictEqual((await call("GET", "/admin/api/settings")).json.language, "auto");
      assert.strictEqual((await call("PUT", "/admin/api/settings", { language: "zh-CN" })).json.language, "zh-CN");
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8")).language, "zh-CN");
      assert.strictEqual((await call("PUT", "/admin/api/settings", { language: "fr" })).status, 400);
      assert.strictEqual((await call("PUT", "/admin/api/settings", { language: "auto" })).json.language, "auto");
      assert.ok(!("language" in JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8"))), "auto is the absence of the key");
    } finally { srv.close(); [console.log, console.warn, console.error] = saved; }
  });

  test("settings: every key the code writes is known, and every known key survives backup & restore", () => {
    const settings = require("../src/lib/settings");
    const written = new Set();
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
      const f = path.join(d, e.name);
      if (e.isDirectory()) return walk(f);
      if (!f.endsWith(".js")) return;
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/\bpatch\.(\w+)\s*=/g)) written.add(m[1]);
      for (const m of src.matchAll(/\bupdate\(p, \{([^}]*)\}/g)) for (const k of m[1].matchAll(/(\w+)\s*:/g)) written.add(k[1]);
    });
    walk(path.join(ROOT, "src"));
    assert.ok(written.has("language") && written.has("adminPasswordHash"), [...written].join(","));
    for (const k of written) assert.ok(settings.KNOWN_KEYS.includes(k), `settings key "${k}" is written by the code but not in settings.KNOWN_KEYS (and not covered by the backup test)`);

    const dp = require("../src/lib/datapack");
    const store = require("../src/lib/store");
    const seed = require("../src/lib/seed").seedDataDir;
    const a = tmp(), b = tmp();
    const pa = store.resolvePaths({ DATA_DIR: a }), pb = store.resolvePaths({ DATA_DIR: b });
    seed(pa); seed(pb);
    const sample = { adminPasswordHash: settings.hashPassword("x"), subToken: "tok-123456", publicBaseUrl: "http://h:1", ruleUpdateHours: 12, language: "zh-CN", configLanguage: "zh-CN", setupDone: true, keepIpAsn: true };
    for (const k of settings.KNOWN_KEYS) assert.ok(k in sample, `add a sample value for "${k}" in this test`);
    settings.save(pa, sample);
    dp.restore(pb, dp.openBackup(dp.exportData(pa).buffer), { snapshot: false });
    assert.deepStrictEqual(settings.load(pb), sample);
    const enc = dp.exportData(pa, { passphrase: "a long passphrase" });
    dp.restore(pb, dp.openBackup(enc.buffer, "a long passphrase"), { snapshot: false });
    assert.strictEqual(settings.load(pb).language, "zh-CN", "the language option survives an encrypted backup too");
  });
};
