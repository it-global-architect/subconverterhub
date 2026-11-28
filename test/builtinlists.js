"use strict";
/* Tests for built-in (upstream) rule lists. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const builtin = require("../src/lib/builtinlists");

function request(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const h = { authorization: "Basic " + Buffer.from("admin:p").toString("base64") };
    let data;
    if (body !== undefined) { data = JSON.stringify(body); h["content-type"] = "application/json"; h["x-sch"] = "1"; }
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: h }, res => {
      let s = ""; res.setEncoding("utf8");
      res.on("data", c => (s += c));
      res.on("end", () => resolve({ status: res.statusCode, text: s, json: () => JSON.parse(s) }));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

module.exports = ({ test, tmp }) => {
  test("built-in lists: GitHub URLs fall back to jsDelivr mirrors", () => {
    assert.deepStrictEqual(builtin.mirrorsFor("https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/Bing.list"), [
      "https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/Bing.list",
      "https://cdn.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master/Clash/Bing.list",
      "https://testingcf.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master/Clash/Bing.list",
      "https://fastly.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master/Clash/Bing.list"
    ]);
    assert.deepStrictEqual(builtin.mirrorsFor("https://example.com/a.list"), ["https://example.com/a.list"]);
  });

  test("ruleset order: custom first, built-in next, inline last; problems and insertion", () => {
    const SH = require("../public/shared.js");
    const tpl = require("../src/lib/template");
    const doc = tpl.parseTemplate(["surge_ruleset=A,rules/b1.list", ";note", "surge_ruleset=A,rules/c1.list", "surge_ruleset=A,https://x.example/y.list",
      "surge_ruleset=B,[]GEOIP,CN", "surge_ruleset=B,rules/c2.list", "surge_ruleset=B,[]FINAL"].join("\n"));
    const kind = n => (n.startsWith("b") ? "builtin" : "custom");
    assert.deepStrictEqual([...SH.rulesetOrderProblems(doc, kind)].map(([r, why]) => `${r.source}: ${why}`),
      ["rules/c1.list: Custom list below built-in lists", "rules/c2.list: Custom list below inline rules"]);
    const held = tpl.parseTemplate(["surge_ruleset=A,rules/c1.list", "surge_ruleset=A,rules/b1.list", "surge_ruleset=A,rules/b2.list", "surge_ruleset=A,rules/c9.list", "surge_ruleset=A,[]FINAL"].join("\n"));
    assert.deepStrictEqual([...SH.rulesetOrderProblems(held, kind).values()], ["Custom list below built-in lists"], "only the one list to move is flagged");
    const fixed = SH.defaultRulesetOrder(doc, kind);
    assert.strictEqual(tpl.serializeTemplate(fixed), ["surge_ruleset=A,rules/c1.list", ";note", "surge_ruleset=B,rules/c2.list", "surge_ruleset=A,rules/b1.list",
      "surge_ruleset=A,https://x.example/y.list", "surge_ruleset=B,[]GEOIP,CN", "surge_ruleset=B,[]FINAL"].join("\n"));
    assert.strictEqual(SH.rulesetOrderProblems(fixed, kind).size, 0);
    assert.strictEqual(SH.rulesetInsertIndex(fixed, "custom", kind), 3, "end of the custom block");
    assert.strictEqual(SH.rulesetInsertIndex(fixed, "builtin", kind), 5, "end of the built-in block");
    assert.strictEqual(SH.rulesetInsertIndex(fixed, "inline", kind), 6, "inline rules go before []FINAL, never after it");
  });

  test("built-in lists: create, update with diff, failures keep the last copy, read-only, attach only pure copies", async () => {
    const log = [console.log, console.error];
    console.log = console.error = () => {};
    const { createApp } = require("../src/server");
    const data = tmp();
    let upstream = "# up\nDOMAIN-SUFFIX,a.com\nDOMAIN-SUFFIX,b.com\n";
    let mode = "github-down";
    const fetch = async url => {
      if (mode === "all-down") throw new Error("timeout");
      if (url.includes("raw.githubusercontent.com") && mode === "github-down") throw new Error("connect ETIMEDOUT");
      if (url.includes("html")) return "<html>blocked</html>";
      return upstream;
    };
    const { app } = createApp({ env: { DATA_DIR: data, ADMIN_PASS: "p" }, fetcher: async () => ({ status: 200, data: "" }), remoteFetch: fetch });
    require("./fixture")(data);
    const srv = app.listen(0);
    const port = srv.address().port;
    const URL_ = "https://raw.githubusercontent.com/o/r/master/X.list";
    try {
      const cat = (await request(port, "GET", "/admin/api/catalog")).json();
      assert.ok(cat.entries.length > 500 && cat.entries.some(e => e.id === "acl4ssr/ruleset/Netflix"));

      const pv = (await request(port, "POST", "/admin/api/catalog/preview", { url: URL_ })).json();
      assert.deepStrictEqual([pv.lines, pv.source.includes("jsdelivr")], [2, true], "mirror used when GitHub is down");
      assert.strictEqual((await request(port, "POST", "/admin/api/catalog/preview", { url: "https://x.example/html.list" })).status, 502, "HTML page rejected");

      const c = await request(port, "POST", "/admin/api/lists/builtin", { name: "mylist", url: URL_ });
      assert.strictEqual(c.status, 200, c.text);
      assert.strictEqual(c.json().name, "mylist.list");
      assert.strictEqual((await request(port, "GET", "/rules/mylist.list")).text, "DOMAIN-SUFFIX,a.com\nDOMAIN-SUFFIX,b.com\n");
      const lists = (await request(port, "GET", "/admin/api/lists")).json().files;
      assert.deepStrictEqual([lists.find(f => f.name === "mylist.list").kind, lists.find(f => f.name === "korea.list").kind], ["builtin", "custom"]);
      assert.strictEqual((await request(port, "PUT", "/admin/api/file/list/mylist.list", { content: "DOMAIN,x.com\n" })).status, 409, "read-only");

      // upstream changes: update records the diff
      upstream = "DOMAIN-SUFFIX,a.com\nDOMAIN-SUFFIX,c.com\nDOMAIN-SUFFIX,d.com\n";
      mode = "ok";
      const u = (await request(port, "POST", "/admin/api/lists/mylist.list/update", {})).json();
      assert.deepStrictEqual([u.changed, u.lastChange.added, u.lastChange.removed, u.error], [true, 2, 1, null]);
      assert.ok((await request(port, "GET", "/rules/mylist.list")).text.includes("d.com"));
      // everything down: keep the last good copy and record the error
      mode = "all-down";
      const u2 = (await request(port, "POST", "/admin/api/lists/mylist.list/update", {})).json();
      assert.ok(!u2.changed && /timeout/.test(u2.error));
      assert.ok((await request(port, "GET", "/rules/mylist.list")).text.includes("d.com"));
      mode = "ok";

      // attach: a custom list that is a subset of upstream becomes built-in; extra lines refuse
      fs.writeFileSync(path.join(data, "rules", "copy.list"), "# old copy\nDOMAIN-SUFFIX,a.com\n");
      fs.writeFileSync(path.join(data, "rules", "mine.list"), "DOMAIN-SUFFIX,a.com\nDOMAIN-SUFFIX,mine.example\n");
      const no = (await request(port, "POST", "/admin/api/lists/mine.list/attach", { url: URL_ })).json();
      assert.deepStrictEqual([no.attached, no.localOnly], [false, ["DOMAIN-SUFFIX,mine.example"]]);
      const dry = (await request(port, "POST", "/admin/api/lists/copy.list/attach", { url: URL_, dryRun: true })).json();
      assert.deepStrictEqual([dry.attached, dry.change.added, dry.change.removed], [false, 2, 0]);
      const yes = (await request(port, "POST", "/admin/api/lists/copy.list/attach", { url: URL_ })).json();
      assert.strictEqual(yes.attached, true);
      assert.strictEqual(builtin.loadMeta({ dataDir: data }).hasOwnProperty("copy.list"), true);
      assert.ok(fs.readdirSync(path.join(data, "backups", "rules")).some(n => n.startsWith("copy.list.bak-")), "backup before replacing");

      // the template moves rulesets into the right block on attach and detach
      const tfile = path.join(data, "template.toml");
      fs.writeFileSync(tfile, "surge_ruleset=DIRECT,rules/mylist.list\nsurge_ruleset=DIRECT,rules/mine.list\nsurge_ruleset=DIRECT,rules/two.list\nsurge_ruleset=DIRECT,[]FINAL\n");
      fs.writeFileSync(path.join(data, "rules", "two.list"), "DOMAIN-SUFFIX,a.com\n");
      const att = (await request(port, "POST", "/admin/api/lists/two.list/attach", { url: URL_ })).json();
      assert.deepStrictEqual([att.attached, att.templateMoved], [true, false], "built-in already after the custom lists");
      assert.strictEqual((await request(port, "POST", "/admin/api/lists/mylist.list/detach", {})).json().templateMoved, false);
      fs.writeFileSync(tfile, "surge_ruleset=DIRECT,rules/two.list\nsurge_ruleset=DIRECT,rules/mine.list\nsurge_ruleset=DIRECT,[]FINAL\n");
      await request(port, "POST", "/admin/api/lists/two.list/detach", {});
      const att2 = (await request(port, "POST", "/admin/api/lists/two.list/attach", { url: URL_ })).json();
      assert.strictEqual(att2.templateMoved, true);
      assert.strictEqual(fs.readFileSync(tfile, "utf8"), "surge_ruleset=DIRECT,rules/mine.list\nsurge_ruleset=DIRECT,rules/two.list\nsurge_ruleset=DIRECT,[]FINAL\n");
      await request(port, "POST", "/admin/api/lists/mylist.list/attach", { url: URL_ });

      // detach: editable again
      assert.strictEqual((await request(port, "POST", "/admin/api/lists/mylist.list/detach", {})).status, 200);
      assert.strictEqual((await request(port, "PUT", "/admin/api/file/list/mylist.list", { content: "DOMAIN,x.com\n" })).status, 200);

      // due updates: a list checked long ago is refreshed
      const meta = builtin.loadMeta({ dataDir: data });
      meta["copy.list"].checkedAt = 0;
      builtin.saveMeta({ dataDir: data }, meta);
      const done = await builtin.updateDue(require("../src/lib/store").resolvePaths({ DATA_DIR: data }), 24, { fetch });
      assert.deepStrictEqual(done.map(d => d.name), ["copy.list"]);
    } finally {
      srv.close();
      [console.log, console.error] = log;
    }
  });
};
