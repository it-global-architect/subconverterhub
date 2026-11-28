"use strict";
/* Tests for provider account info. Registered by run.js. */
const assert = require("assert");
const { extractAccountInfo, parseBytes, parseDate, infoItem } = require("../src/lib/accountinfo");
const providers = require("../src/lib/providers");

const node = name => `trojan://p@h.example:443#${encodeURIComponent(name)}`;

module.exports = ({ test, tmp }) => {
  test("account info: header wins for traffic and expiry; info nodes add reset, website, support", () => {
    const now = new Date(2026, 10, 28, 12, 0, 0).getTime();
    const info = extractAccountInfo([
      node("🇭🇰 套餐到期日期：2027-02-11"),
      node("🇭🇰 套餐重置日期：2026-12-14"),
      node("🇭🇰 订阅获取时间：2026-11-28 11:12"),
      node("客服邮箱：help@example.com"),
      node("备用官网：example.me"),
      node("🇭🇰 Hong Kong 01"),
      node("[TEST][IPV6] US Los Angeles")
    ], "upload=100; download=900; total=10000; expire=1802357514", now);
    assert.strictEqual(info.source, "header+nodes");
    assert.deepStrictEqual(info.traffic, { used: 1000, total: 10000, remaining: 9000, upload: 100, download: 900 });
    assert.strictEqual(info.expire, 1802357514000);
    assert.strictEqual(info.reset, new Date(2026, 11, 14).getTime());
    assert.strictEqual(info.resetDaysLeft, 16);
    assert.deepStrictEqual([info.website, info.support], ["example.me", "help@example.com"]);
    assert.deepStrictEqual(info.items.map(i => i.label), ["Plan expires", "Traffic resets", "Subscription fetched", "Support", "Backup website"]);
    assert.strictEqual(info.items[0].original, "🇭🇰 套餐到期日期：2027-02-11");
  });

  test("account info: from info nodes only (remaining traffic, expiry)", () => {
    const now = new Date(2026, 0, 1).getTime();
    const info = extractAccountInfo([node("剩余流量：98.5 GB"), node("总流量：100 GB"), node("到期时间：2026-01-08")], null, now);
    assert.strictEqual(info.source, "nodes");
    assert.strictEqual(info.traffic.remaining, Math.round(98.5 * 1024 ** 3));
    assert.strictEqual(info.traffic.used, 100 * 1024 ** 3 - Math.round(98.5 * 1024 ** 3));
    assert.strictEqual(info.daysLeft, 7);
    assert.strictEqual(extractAccountInfo([node("Japan 01"), node("Reset Server 2")], null).source, "none");
    assert.strictEqual(infoItem("Plan B Tokyo"), null);
    assert.strictEqual(parseBytes("1.5 TB"), Math.round(1.5 * 1024 ** 4));
    assert.strictEqual(parseDate("2027年2月11日"), new Date(2027, 1, 11).getTime());
  });

  test("account info: stored with the cache and kept on fallback", async () => {
    const cacheDir = tmp();
    const live = [node("套餐到期日期：2030-01-01"), node("Server 1")];
    await providers.getProvider("P", { url: "https://x.invalid/s", prefix: "P" }, {
      cacheDir, rules: [],
      fetcher: async () => ({ status: 200, data: Buffer.from(live.join("\n")).toString("base64"), headers: { "subscription-userinfo": "download=5; total=50" } })
    });
    const c = providers.loadCache(cacheDir, "P");
    assert.strictEqual(c.info.traffic.total, 50);
    assert.ok(c.info.expire > Date.now());
    const log = console.error; console.error = () => {};
    const r = await providers.getProvider("P", { url: "https://x.invalid/s", prefix: "P" }, { cacheDir, rules: [], fetcher: async () => { throw new Error("down"); } });
    console.error = log;
    assert.strictEqual(r.source, "cache");
    assert.strictEqual(r.info.traffic.total, 50);
    assert.strictEqual(r.info.at, c.time, "as of the cached fetch");
  });
};
