"use strict";
/* Subscription addresses learned from requests. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");

function get(port, url, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: url, headers }, res => {
      let s = ""; res.setEncoding("utf8"); res.on("data", c => (s += c)); res.on("end", () => resolve({ status: res.statusCode, text: s }));
    });
    req.on("error", reject); req.end();
  });
}

module.exports = ({ test, tmp }) => {
  test("addresses: direct and reverse-proxy origins, loopback and junk ignored", () => {
    const A = require("../src/lib/addresses");
    const req = (h, protocol = "http") => ({ protocol, get: k => h[k.toLowerCase()] });
    assert.deepStrictEqual(A.fromRequest(req({ host: "192.168.1.5:8888" })), { origin: "http://192.168.1.5:8888", via: "direct" });
    assert.deepStrictEqual(A.fromRequest(req({ host: "Hub.Example.com", "x-forwarded-for": "10.0.0.2", "x-forwarded-proto": "https" })),
      { origin: "https://hub.example.com", via: "proxy" });
    assert.strictEqual(A.fromRequest(req({ host: "hub.example.com", "x-forwarded-proto": "https" })).origin, "http://hub.example.com", "proto header alone is not trusted");
    for (const host of ["127.0.0.1:8080", "localhost", "[::1]:80", "evil.com/x", "a b", "x@y", ""]) assert.strictEqual(A.fromRequest(req({ host })), null, host);
    assert.ok(A.fromRequest(req({ host: "[fd00::5]:8888" })));
  });

  test("addresses: listed by the admin API, newest first, persisted in cache", async () => {
    const { createApp } = require("../src/server");
    const data = tmp();
    const { app } = createApp({ env: { DATA_DIR: data, ADMIN_PASS: "p" }, fetcher: async () => ({ status: 200, data: "" }) });
    const srv = app.listen(0);
    const port = srv.address().port;
    const auth = "Basic " + Buffer.from("admin:p").toString("base64");
    try {
      await get(port, "/healthz", { host: `127.0.0.1:${port}` });
      await get(port, "/healthz", { host: "192.168.1.5:8888" });
      await get(port, "/healthz", { host: "hub.example.com", "x-real-ip": "10.0.0.2", "x-forwarded-proto": "https" });
      const r = await get(port, "/admin/api/subscription", { host: "hub.example.com", "x-real-ip": "10.0.0.2", "x-forwarded-proto": "https", authorization: auth });
      assert.strictEqual(r.status, 200, r.text);
      const list = JSON.parse(r.text).addresses.map(a => `${a.via} ${a.origin}`);
      assert.deepStrictEqual(list, ["proxy https://hub.example.com", "direct http://192.168.1.5:8888"]);
      const saved = JSON.parse(fs.readFileSync(path.join(data, "cache", "addresses.json"), "utf8"));
      assert.strictEqual(saved.length, 2);
    } finally { srv.close(); }
  });
};
