"use strict";
/* HTTP integration tests. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { execFileSync } = require("child_process");
const yaml = require("js-yaml");
const useFixture = require("./fixture");

function request(port, method, url, { body, auth, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (auth) h.authorization = "Basic " + Buffer.from(auth).toString("base64");
    let data;
    if (body !== undefined) { data = JSON.stringify(body); h["content-type"] = "application/json"; h["x-sch"] = "1"; }
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: h }, res => {
      let s = ""; res.setEncoding("utf8");
      res.on("data", c => (s += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: s }));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

function quiet(fn) {
  if (process.env.VERBOSE) return fn;
  return async () => {
    const saved = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    try { await fn(); } finally { [console.log, console.warn, console.error] = saved; }
  };
}

module.exports = ({ test, tmp, fakeNode, b64, RULES_TEXT }) => {
  test("http: seeding, /sub, /provider, /rules, admin auth, hot reload", quiet(async () => {
    const { createApp } = require("../src/server");
    const data = tmp();
    const live = [fakeNode("vless", "[Japan] 日本直连11"), fakeNode("vless", "🇭🇰 香港 01")];
    const { app } = createApp({
      env: { DATA_DIR: data, ADMIN_PASS: "p" },
      fetcher: async () => ({ status: 200, data: b64(live.join("\n")), headers: { "subscription-userinfo": "upload=1; download=2; total=30; expire=50" } })
    });
    for (const f of ["providers.yaml", "template.toml", "emoji.txt", "rules/ai-more.list", "rulelists.json", "rename/english.txt", "rename/中文.txt"]) assert.ok(fs.existsSync(path.join(data, f)), f);
    useFixture(data);
    fs.writeFileSync(path.join(data, "rename", "g.txt"), RULES_TEXT);
    fs.writeFileSync(path.join(data, "providers.yaml"),
      'providers:\n  HOTEL:\n    url: "https://example.invalid/api/v1/client/subscribe?token=SUPERSECRETTOKEN"\n    prefix: "HOTEL"\n    renameFile: "rename/g.txt"\n');
    const srv = app.listen(0);
    const port = srv.address().port;
    const A = { auth: "admin:p" };
    try {
      // public routes
      const s = await request(port, "GET", "/sub");
      assert.strictEqual(s.status, 200, s.text);
      assert.ok(s.headers["content-type"].startsWith("text/yaml"));
      assert.strictEqual(s.headers["subscription-userinfo"], "upload=1; download=2; total=30; expire=50");
      const doc = yaml.load(s.text);
      assert.deepStrictEqual(doc.proxies.map(p => p.name).sort(), ["🇭🇰 Hong Kong 01 [HOTEL]", "🇯🇵 [Japan] 11 [HOTEL]"]);
      const rp = doc["rule-providers"];
      const koreaUrl = rp.korea.url;
      assert.strictEqual(koreaUrl, `http://127.0.0.1:${port}/rules/korea.list`);
      const list = await request(port, "GET", "/rules/korea.list");
      assert.strictEqual(list.status, 200);
      assert.ok(list.text.includes("DOMAIN-SUFFIX,korea.example.com") && !list.text.includes("#"), "rule-provider body is clean classical text");
      assert.strictEqual((await request(port, "GET", "/rules/..%2Fproviders.yaml")).status, 404);
      const inline = yaml.load((await request(port, "GET", "/sub?mode=inline")).text);
      assert.ok(!inline["rule-providers"] && inline.rules.length > 60);

      const pr = await request(port, "GET", "/provider/hotel");
      assert.strictEqual(pr.status, 200);
      assert.ok(Buffer.from(pr.text, "base64").toString().endsWith("#" + encodeURIComponent("🇭🇰 Hong Kong 01") + " [HOTEL]"));
      assert.strictEqual((await request(port, "GET", "/provider/nope")).status, 404);

      // admin auth
      assert.strictEqual((await request(port, "GET", "/admin/api/providers")).status, 401);
      assert.strictEqual((await request(port, "GET", "/admin/api/providers", { auth: "admin:x" })).status, 401);
      const provs = await request(port, "GET", "/admin/api/providers", A);
      assert.strictEqual(provs.status, 200);
      assert.ok(!provs.text.includes("SUPERSECRETTOKEN"), "token never reaches the browser");
      assert.ok(!(await request(port, "GET", "/admin/api/file/providers/providers.yaml", A)).text.includes("SUPERSECRETTOKEN"));
      assert.strictEqual((await request(port, "DELETE", "/admin/api/providers/HOTEL", A)).status, 403, "mutation without X-Sch");
      assert.strictEqual((await request(port, "GET", "/admin/api/file/list/..%2F..%2Fproviders.yaml", A)).status, 400);

      // editing without a URL keeps the token; backups go to backups/
      const put = await request(port, "PUT", "/admin/api/providers/HOTEL", { ...A, body: { url: "", prefix: "HT", renameFile: "rename/g.txt" } });
      assert.strictEqual(put.status, 200, put.text);
      const yamlNow = fs.readFileSync(path.join(data, "providers.yaml"), "utf8");
      assert.ok(yamlNow.includes("SUPERSECRETTOKEN") && yamlNow.includes("HT"));
      assert.ok(fs.readdirSync(path.join(data, "backups")).some(n => /^providers\.yaml\.bak-\d{8}-\d{6}$/.test(n)));

      // subscription test summary (no YAML body in the response)
      const t = await request(port, "POST", "/admin/api/subscription/test", { ...A, body: {} });
      const tj = JSON.parse(t.text);
      assert.deepStrictEqual([tj.status, tj.proxies, tj.error], [200, 2, null]);
      assert.ok(tj.proxyGroups > 20 && tj.ruleProviders > 20 && tj.expandedRules > 60, t.text.slice(0, 300));
      assert.ok(!t.text.includes("00000000-0000"), "no credentials in the test response");

      // hot reload: rename file and rule list edits apply on the next /sub
      const names = async () => yaml.load((await request(port, "GET", "/sub")).text).proxies.map(p => p.name).sort();
      assert.deepStrictEqual(await names(), ["🇭🇰 Hong Kong 01 [HT]", "🇯🇵 [Japan] 11 [HT]"]);
      const ren = await request(port, "PUT", "/admin/api/file/rename/g.txt", { ...A, body: { content: RULES_TEXT.replace("\n[translate]\n", "\n[translate]\n11 => Eleven\n") } });
      assert.strictEqual(ren.status, 200, ren.text);
      assert.deepStrictEqual(await names(), ["🇭🇰 Hong Kong 01 [HT]", "🇯🇵 [Japan] Eleven [HT]"]);
      const lp = await request(port, "PUT", "/admin/api/file/list/korea.list", { ...A, body: { content: "DOMAIN-SUFFIX,example-test.br\n" } });
      assert.strictEqual(lp.status, 200, lp.text);
      assert.strictEqual((await request(port, "GET", "/rules/korea.list")).text, "DOMAIN-SUFFIX,example-test.br\n");

      // disabling a provider removes it from /sub, /provider keeps working
      await request(port, "PUT", "/admin/api/providers/HOTEL/enabled", { ...A, body: { enabled: false } });
      assert.deepStrictEqual(yaml.load((await request(port, "GET", "/sub")).text).proxies, []);
      assert.strictEqual((await request(port, "GET", "/provider/HOTEL")).status, 200);
      await request(port, "PUT", "/admin/api/providers/HOTEL/enabled", { ...A, body: { enabled: true } });

      // access token
      const st = JSON.parse((await request(port, "PUT", "/admin/api/settings", { ...A, body: { subToken: "generate" } })).text);
      assert.ok(st.subToken.length >= 20);
      assert.strictEqual((await request(port, "GET", "/sub")).status, 403);
      assert.strictEqual((await request(port, "GET", "/provider/HOTEL")).status, 403);
      assert.strictEqual((await request(port, "GET", "/sub?token=" + st.subToken)).status, 200);
      assert.strictEqual((await request(port, "GET", "/rules/korea.list")).status, 200, "rule lists stay public");
      await request(port, "PUT", "/admin/api/settings", { ...A, body: { subToken: "" } });
      assert.strictEqual((await request(port, "GET", "/sub")).status, 200);

      // password change: needs the current password; the stored hash replaces ADMIN_PASS
      const bad = await request(port, "POST", "/admin/api/password", { ...A, body: { current: "wrong", next: "newpass1" } });
      assert.strictEqual(bad.status, 400);
      const short = await request(port, "POST", "/admin/api/password", { ...A, body: { current: "p", next: "abc" } });
      assert.strictEqual(short.status, 400);
      const ok = await request(port, "POST", "/admin/api/password", { ...A, body: { current: "p", next: "newpass1" } });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.ok(/^scrypt\$/.test(JSON.parse(fs.readFileSync(path.join(data, "settings.json"), "utf8")).adminPasswordHash));
      assert.strictEqual((await request(port, "GET", "/admin/api/info", A)).status, 401, "old password rejected");
      assert.strictEqual((await request(port, "GET", "/admin/api/info", { auth: "admin:newpass1" })).status, 200);
    } finally { srv.close(); }

    // a restart keeps the hash and ignores ADMIN_PASS
    const { app: app2 } = createApp({ env: { DATA_DIR: data, ADMIN_PASS: "p" }, fetcher: async () => ({ status: 200, data: "" }) });
    const srv2 = app2.listen(0);
    try {
      const p2 = srv2.address().port;
      assert.strictEqual((await request(p2, "GET", "/admin/api/info", A)).status, 401);
      assert.strictEqual((await request(p2, "GET", "/admin/api/info", { auth: "admin:newpass1" })).status, 200);
      assert.strictEqual((await request(p2, "GET", "/healthz")).text, "ok");
    } finally { srv2.close(); }

    // no password at all: only the setup wizard is open, the rest works
    const { app: app3 } = createApp({ env: { DATA_DIR: tmp() }, fetcher: async () => ({ status: 200, data: "" }) });
    const srv3 = app3.listen(0);
    try {
      const r3 = await request(srv3.address().port, "GET", "/admin/");
      assert.deepStrictEqual([r3.status, r3.headers.location], [302, "/admin/setup.html"]);
      assert.strictEqual((await request(srv3.address().port, "GET", "/admin/setup.html")).status, 200);
      assert.strictEqual((await request(srv3.address().port, "GET", "/admin/api/providers")).status, 403);
      assert.strictEqual((await request(srv3.address().port, "GET", "/sub")).status, 200);
    } finally { srv3.close(); }
  }));

  test("http: provider groups follow add / deactivate / rename / delete", quiet(async () => {
    const { createApp } = require("../src/server");
    const data = tmp();
    const byHost = { a: "Alpha 01", b: "Bravo 01", c: "Charlie 01" };
    const { app } = createApp({
      env: { DATA_DIR: data, ADMIN_PASS: "p" },
      fetcher: async url => {
        const k = new URL(url).hostname[0];
        return { status: 200, data: b64(fakeNode("trojan", byHost[k] || "x")) };
      }
    });
    useFixture(data);
    fs.writeFileSync(path.join(data, "providers.yaml"),
      'providers:\n  ALPHA:\n    url: "https://a.invalid/s"\n    prefix: "A"\n  BRAVO:\n    url: "https://b.invalid/s"\n    prefix: "B"\n');
    const srv = app.listen(0);
    const port = srv.address().port;
    const A = { auth: "admin:p" };
    const groupsNow = async () => Object.fromEntries(yaml.load((await request(port, "GET", "/sub")).text)["proxy-groups"].map(g => [g.name, g.proxies]));
    const refsTo = (gs, name) => Object.entries(gs).filter(([, ps]) => ps.includes(name)).map(([n]) => n);
    try {
      let gs = await groupsNow();
      assert.deepStrictEqual(gs["✔️ ALPHA"], ["Alpha 01 [A]"]);
      assert.deepStrictEqual(gs["🍿 Video Group"].slice(0, 4), ["🚀 Main Group", "🌍 ALL Servers Auto", "✔️ ALPHA", "✔️ BRAVO"]);
      assert.ok(gs["🚀 Main Group"].includes("✔️ BRAVO"));
      const provs = JSON.parse((await request(port, "GET", "/admin/api/providers", A)).text).providers;
      assert.strictEqual(provs[0].group, "✔️ ALPHA");

      // add: the new provider's group appears in every rule group with the token
      assert.strictEqual((await request(port, "POST", "/admin/api/providers", { ...A, body: { name: "CHARLIE", url: "https://c.invalid/s", prefix: "C" } })).status, 200);
      gs = await groupsNow();
      assert.deepStrictEqual(gs["✔️ CHARLIE"], ["Charlie 01 [C]"]);
      assert.ok(refsTo(gs, "✔️ CHARLIE").length > 15, "offered by the rule groups");

      // deactivate: group and every reference disappear
      await request(port, "PUT", "/admin/api/providers/CHARLIE/enabled", { ...A, body: { enabled: false } });
      gs = await groupsNow();
      assert.ok(!gs["✔️ CHARLIE"]);
      assert.deepStrictEqual(refsTo(gs, "✔️ CHARLIE"), []);
      await request(port, "PUT", "/admin/api/providers/CHARLIE/enabled", { ...A, body: { enabled: true } });

      // explicit reference + except entry in the template, then rename and delete
      const tfile = path.join(data, "template.toml");
      let t = fs.readFileSync(tfile, "utf8")
        .replace("custom_proxy_group=🌐 Work`select`[]✔️ HOTEL`", "custom_proxy_group=🌐 Work`select`[]✔️ CHARLIE`")
        .replace("[]🇬 GOOGLE GROUP`", "[]🇬 GOOGLE GROUP`")
        .replace("custom_proxy_group=🍎 Apple Group`select`[]🚀 Main Group`[]🌍 ALL Servers Auto`[]@providers`", "custom_proxy_group=🍎 Apple Group`select`[]🚀 Main Group`[]🌍 ALL Servers Auto`[]@providers except BRAVO,CHARLIE`");
      fs.writeFileSync(tfile, t);
      gs = await groupsNow();
      assert.strictEqual(gs["🌐 Work"][0], "✔️ CHARLIE");
      assert.deepStrictEqual(gs["🍎 Apple Group"].slice(0, 3), ["🚀 Main Group", "🌍 ALL Servers Auto", "✔️ ALPHA"]);
      const ren = await request(port, "PUT", "/admin/api/providers/CHARLIE", { ...A, body: { url: "", prefix: "C", newName: "DELTA" } });
      assert.strictEqual(ren.status, 200, ren.text);
      t = fs.readFileSync(tfile, "utf8");
      assert.ok(t.includes("🌐 Work`select`[]✔️ DELTA`") && t.includes("except BRAVO,DELTA") && !t.includes("CHARLIE"));
      assert.strictEqual((await groupsNow())["🌐 Work"][0], "✔️ DELTA");
      const delr = await request(port, "DELETE", "/admin/api/providers/DELTA", { ...A, headers: { "x-sch": "1" } });
      const del = JSON.parse(delr.text);
      if (del.templateChanged !== true) console.error("DELETE RESPONSE", delr.status, delr.text);
      assert.strictEqual(del.templateChanged, true);
      t = fs.readFileSync(tfile, "utf8");
      assert.ok(!t.includes("DELTA") && t.includes("except BRAVO`"));
      assert.ok(fs.readdirSync(path.join(data, "backups")).filter(n => n.startsWith("template.toml.bak-")).length >= 2, "template backed up");
      gs = await groupsNow();
      assert.deepStrictEqual(refsTo(gs, "✔️ DELTA"), []);
      assert.ok(gs["🌐 Work"].length > 3);
      // validation in the admin: no errors for the auto template
      const v = JSON.parse((await request(port, "GET", "/admin/api/file/template/template.toml", A)).text).validation;
      assert.deepStrictEqual(v.errors, []);
    } finally { srv.close(); }
  }));

  test("http: rename preview shows exactly the names /sub sends; move and validation", quiet(async () => {
    const { createApp } = require("../src/server");
    const data = tmp();
    const names = ["🇭🇰 香港 01", "🇭🇰 香港 01", "[Japan] 日本直连11", "套餐到期日期：2030-01-01", "a=b test", "東京 02"];
    const { app } = createApp({ env: { DATA_DIR: data, ADMIN_PASS: "p" }, fetcher: async () => ({ status: 200, data: b64(names.map((n, i) => `trojan://pw@h${i}.example:443#${encodeURIComponent(n)}`).concat(["vless://broken"]).join("\n")) }) });
    fs.writeFileSync(path.join(data, "providers.yaml"), 'providers:\n  ONE:\n    url: "https://a.invalid/s"\n    prefix: "O"\n    renameFile: "rename/english.txt"\n');
    const srv = app.listen(0);
    const port = srv.address().port;
    const A = { auth: "admin:p" };
    try {
      const subNames = yaml.load((await request(port, "GET", "/sub")).text).proxies.map(p => p.name);
      const content = fs.readFileSync(path.join(data, "rename", "english.txt"), "utf8");
      const pv = JSON.parse((await request(port, "POST", "/admin/api/rename/preview", { ...A, body: { provider: "ONE", content } })).text);
      assert.deepStrictEqual(pv.errors, []);
      assert.strictEqual(pv.rows.length, names.length + 1);
      assert.deepStrictEqual(pv.rows.filter(r => r.final).map(r => r.final).sort(), subNames.slice().sort(), "preview == /sub");
      assert.deepStrictEqual(pv.rows.slice(0, 2).map(r => r.final), ["🇭🇰 Hong Kong 01 [O]", "🇭🇰 Hong Kong 01 [O] 2"]);
      assert.ok(pv.rows[3].reason.includes("exclude_remarks"), "info node not sent");
      assert.strictEqual(pv.rows[4].final, "a-b test [O]", "'=' replaced like /sub does");
      assert.ok(pv.rows[6].reason && !pv.rows[6].final, "broken link not sent");
      assert.deepStrictEqual(pv.leftovers.map(l => l.text), ["東京"]);
      // unsaved edits are previewed; saving with errors needs force
      const pv2 = JSON.parse((await request(port, "POST", "/admin/api/rename/preview", { ...A, body: { provider: "ONE", content: content.replace("\n[translate]\n", "\n[translate]\n東京 => Tokyo\n") } })).text);
      assert.strictEqual(pv2.rows[5].final, "🇯🇵 Tokyo 02 [O]");
      const bad = await request(port, "PUT", "/admin/api/file/rename/english.txt", { ...A, body: { content: "日本 => Japan\n" } });
      assert.strictEqual(bad.status, 422);
      assert.ok(JSON.parse(bad.text).validation.errors[0].startsWith("Line 1:"));
      // move updates providers.yaml
      const mv = JSON.parse((await request(port, "POST", "/admin/api/rename/english.txt/move", { ...A, body: { to: "en" } })).text);
      assert.deepStrictEqual(mv, { name: "en.txt", providers: ["ONE"] });
      assert.ok(fs.readFileSync(path.join(data, "providers.yaml"), "utf8").includes("rename/en.txt"));
      assert.deepStrictEqual(yaml.load((await request(port, "GET", "/sub")).text).proxies.map(p => p.name), subNames, "same names after the move");
      // non-ASCII file names work end to end
      const zh = JSON.parse((await request(port, "GET", "/admin/api/file/rename/" + encodeURIComponent("中文.txt"), A)).text);
      assert.deepStrictEqual(zh.validation.errors, []);
      const legacy = JSON.parse((await request(port, "POST", "/admin/api/rename/convert", { ...A, body: { content: "a|b=X\nc=\n" } })).text);
      assert.ok(legacy.content.includes("a | b => X"));
    } finally { srv.close(); }
  }));
};
