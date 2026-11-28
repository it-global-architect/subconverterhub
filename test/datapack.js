"use strict";
/* Backup & restore tests. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const zlib = require("zlib");
const crypto = require("crypto");

function raw(port, method, url, { body, auth = "admin:p", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const h = { authorization: "Basic " + Buffer.from(auth).toString("base64"), ...headers };
    if (body !== undefined && method !== "GET") h["x-sch"] = "1";
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: h }, res => {
      const parts = [];
      res.on("data", c => parts.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(parts);
        let json = null;
        try { json = JSON.parse(buf.toString("utf8")); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, buf, json, text: buf.toString("utf8") });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const jsonBody = o => ({ body: JSON.stringify(o), headers: { "content-type": "application/json" } });
const binBody = (b, pass) => ({ body: b, headers: Object.assign({ "content-type": "application/octet-stream" }, pass ? { "x-backup-passphrase": Buffer.from(pass).toString("base64") } : {}) });

function quiet(fn) {
  if (process.env.VERBOSE) return fn;
  return async () => {
    const saved = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    try { await fn(); } finally { [console.log, console.warn, console.error] = saved; }
  };
}

module.exports = ({ test, tmp, fakeNode, b64 }) => {
  const dp = require("../src/lib/datapack");
  const store = require("../src/lib/store");

  test("backup: tar round trip, whitelist, tampering, encryption", () => {
    const data = tmp();
    const p = store.resolvePaths({ DATA_DIR: data });
    require("../src/lib/seed").seedDataDir(p);
    fs.writeFileSync(path.join(data, "providers.yaml"), "providers:\n  A:\n    url: https://example.invalid/s?token=T\n");
    fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ subToken: "tok", adminPasswordHash: "x", language: "zh-CN", futureKey: { a: 1 } }));
    fs.mkdirSync(path.join(data, "cache", "rulesets"), { recursive: true });
    fs.writeFileSync(path.join(data, "cache", "A.json"), "{}");
    fs.writeFileSync(path.join(data, "cache", "rulesets", "0123456789abcdef.list"), "DOMAIN,a.com\n");
    fs.mkdirSync(path.join(data, "backups", "rules"), { recursive: true });
    fs.writeFileSync(path.join(data, "backups", "rules", "x.list.bak-20260101-000000"), "old");
    fs.writeFileSync(path.join(data, "stray.txt"), "not part of the setup");

    const full = dp.exportData(p, { cache: true, backups: true });
    const opened = dp.openBackup(full.buffer);
    assert.ok(opened.files.has("cache/rulesets/0123456789abcdef.list") && opened.files.has("backups/rules/x.list.bak-20260101-000000"));
    assert.ok(!opened.files.has("stray.txt"));
    assert.strictEqual(opened.manifest.counts.providers, 1);
    const lean = dp.openBackup(dp.exportData(p, { cache: false }).buffer);
    assert.ok(![...lean.files.keys()].some(f => f.startsWith("cache/") || f.startsWith("backups/")));
    assert.ok(/^subconverterhub-backup-\d{8}-\d{4}\.tar\.gz$/.test(full.filename));

    // whitelist
    for (const bad of ["../x", "rules/../../x.list", "rules/a/b.list", "/etc/passwd", "rules/x.txt", "backups/snapshots/pre-restore-1.tar.gz", "settings.json\0", "rename/.."])
      assert.strictEqual(dp.allowedPath(bad), false, bad);
    const evil = (name, data = Buffer.from("x"), manifestFiles) => {
      const files = manifestFiles || { [name.replace(/^data\//, "")]: crypto.createHash("sha256").update(data).digest("hex") };
      const man = { format: 1, app: "subconverterhub", includes: {}, files };
      return zlib.gzipSync(dp.tarPack([{ name: "manifest.json", data: Buffer.from(JSON.stringify(man)) }, { name, data }]));
    };
    assert.throws(() => dp.openBackup(evil("data/../../etc/cron.d/x")), /not allowed/);
    assert.throws(() => dp.openBackup(evil("data/rules/../../../x.list")), /not allowed/);
    assert.throws(() => dp.openBackup(evil("other/file")), /Unexpected file/);
    assert.throws(() => dp.openBackup(Buffer.from("hello")), /Not a SubconverterHub backup/);
    assert.throws(() => dp.openBackup(evil("data/rules/a.list")), /no providers.yaml/);

    // tampering: change one file inside the archive, keep the manifest
    const tar = zlib.gunzipSync(full.buffer);
    const i = tar.indexOf(Buffer.from("token=T"));
    assert.ok(i > 0);
    const t2 = Buffer.from(tar); t2[i + 6] = "X".charCodeAt(0);
    assert.throws(() => dp.openBackup(zlib.gzipSync(t2)), /checksum/);
    const cut = full.buffer.subarray(0, full.buffer.length - 40);
    assert.throws(() => dp.openBackup(cut), /Not a SubconverterHub backup|truncated|damaged/);

    // encryption
    const enc = dp.exportData(p, { passphrase: "correct horse" });
    assert.ok(dp.isEncrypted(enc.buffer) && enc.filename.endsWith(".tar.gz.enc"));
    assert.ok(!enc.buffer.includes(Buffer.from("token=T")));
    assert.throws(() => dp.openBackup(enc.buffer), e => e.code === "BACKUP_PASSPHRASE");
    assert.throws(() => dp.openBackup(enc.buffer, "wrong horse"), /Wrong passphrase/);
    const flipped = Buffer.from(enc.buffer); flipped[flipped.length - 5] ^= 1;
    assert.throws(() => dp.openBackup(flipped, "correct horse"), /Wrong passphrase|changed/);
    assert.strictEqual(dp.openBackup(enc.buffer, "correct horse").files.size, dp.openBackup(dp.exportData(p).buffer).files.size);
  });

  test("backup: every settings.json key and every file round-trips; restore replaces and snapshots", () => {
    const a = tmp(), b = tmp();
    const pa = store.resolvePaths({ DATA_DIR: a }), pb = store.resolvePaths({ DATA_DIR: b });
    const seed = require("../src/lib/seed").seedDataDir;
    seed(pa); seed(pb);
    const settings = require("../src/lib/settings");
    settings.setPassword(pa, "secret-1");
    settings.update(pa, { subToken: "T1", publicBaseUrl: "http://h:1", ruleUpdateHours: 6, language: "zh-CN", someFutureSetting: [1, 2] });
    fs.writeFileSync(path.join(a, "rules", "mine.list"), "DOMAIN,mine.com\n");
    fs.writeFileSync(path.join(b, "rules", "only-in-b.list"), "DOMAIN,b.com\n");
    const opened = dp.openBackup(dp.exportData(pa).buffer);
    const pv = dp.preview(pb, opened);
    assert.ok(pv.added.includes("rules/mine.list") && pv.removed.includes("rules/only-in-b.list") && pv.passwordChanges);
    const out = dp.restore(pb, opened, { now: new Date(2026, 0, 2, 3, 4, 5) });
    assert.strictEqual(out.snapshot, "pre-restore-20260102-030405.tar.gz");
    assert.deepStrictEqual(settings.load(pb), settings.load(pa), "settings.json is restored as a whole: every key, present and future");
    for (const rel of dp.collect(pa)) assert.ok(fs.readFileSync(path.join(a, rel)).equals(fs.readFileSync(path.join(b, rel))), rel);
    assert.ok(!fs.existsSync(path.join(b, "rules", "only-in-b.list")));
    assert.ok(settings.checkPassword(pb, "", "secret-1"));
    // the snapshot brings the old data back
    const snap = dp.openBackup(fs.readFileSync(path.join(dp.snapshotsDir(pb), out.snapshot)));
    assert.ok(snap.files.has("rules/only-in-b.list"));
    dp.restore(pb, snap, { snapshot: false });
    assert.ok(fs.existsSync(path.join(b, "rules", "only-in-b.list")));
    assert.deepStrictEqual(dp.listSnapshots(pb).map(s => s.name), [out.snapshot]);
  });

  test("backup: HTTP export, preview, restore into a fresh instance gives the same /sub", quiet(async () => {
    const { createApp } = require("../src/server");
    const live = [fakeNode("vless", "🇭🇰 香港 01"), fakeNode("trojan", "日本 02")];
    let up = true;
    const fetcher = async () => (up ? { status: 200, data: b64(live.join("\n")), headers: {} } : { status: 403, data: "", headers: {} });
    const a = tmp(), b = tmp();
    const A = createApp({ env: { DATA_DIR: a, ADMIN_PASS: "p" }, fetcher });
    fs.writeFileSync(path.join(a, "providers.yaml"), 'providers:\n  HOTEL:\n    url: "https://example.invalid/s?token=SECRET"\n    prefix: "HOTEL"\n');
    const B = createApp({ env: { DATA_DIR: b, ADMIN_PASS: "p" }, fetcher });
    fs.writeFileSync(path.join(b, "providers.yaml"), "providers: {}\n");
    const sa = A.app.listen(0), sb = B.app.listen(0);
    const port = s => s.address().port;
    try {
      // the same host name for both, so rule-provider links match
      const subOf = async s => (await raw(port(s), "GET", "/sub", { headers: { host: "router.lan:8080" } })).text;
      const ref = await subOf(sa);
      assert.ok(ref.includes("🇭🇰"));
      const pw = await raw(port(sa), "POST", "/admin/api/password", { ...jsonBody({ current: "p", next: "new-password" }) });
      assert.strictEqual(pw.status, 200, pw.text);

      const fresh = (await raw(port(sb), "GET", "/admin/api/backup")).json;
      assert.strictEqual(fresh.fresh, true);

      const ex = await raw(port(sa), "POST", "/admin/api/backup/export", { auth: "admin:new-password", ...jsonBody({ cache: true }) });
      assert.strictEqual(ex.status, 200, ex.text);
      assert.match(ex.headers["content-disposition"], /subconverterhub-backup-\d{8}-\d{4}\.tar\.gz/);
      assert.strictEqual((await raw(port(sa), "POST", "/admin/api/backup/export", { auth: "admin:new-password", ...jsonBody({ passphrase: "short" }) })).status, 400);

      const pv = await raw(port(sb), "POST", "/admin/api/backup/preview", binBody(ex.buf));
      assert.strictEqual(pv.status, 200, pv.text);
      assert.deepStrictEqual(pv.json.providers, ["HOTEL"]);
      assert.strictEqual(pv.json.passwordChanges, true);

      const bad = Buffer.from(ex.buf); bad[bad.length - 12] ^= 0xff;
      const rej = await raw(port(sb), "POST", "/admin/api/backup/restore", binBody(bad));
      assert.strictEqual(rej.status, 422, rej.text);
      assert.strictEqual(fs.readFileSync(path.join(b, "providers.yaml"), "utf8"), "providers: {}\n", "a rejected file changes nothing");

      // the provider is down for B: it serves the cache that came with the backup
      up = false;
      const rs = await raw(port(sb), "POST", "/admin/api/backup/restore", binBody(ex.buf));
      assert.strictEqual(rs.status, 200, rs.text);
      assert.strictEqual(await subOf(sb), ref, "/sub of the restored instance is byte-identical");
      assert.strictEqual((await raw(port(sb), "GET", "/admin/api/backup")).status, 401, "the restored password applies at once");
      assert.strictEqual((await raw(port(sb), "GET", "/admin/api/backup", { auth: "admin:new-password" })).json.snapshots.length, 1);

      // encrypted over HTTP
      up = true;
      const ee = await raw(port(sa), "POST", "/admin/api/backup/export", { auth: "admin:new-password", ...jsonBody({ passphrase: "pässphrase 中文" }) });
      const nopass = await raw(port(sb), "POST", "/admin/api/backup/preview", { auth: "admin:new-password", ...binBody(ee.buf) });
      assert.strictEqual(nopass.json.code, "BACKUP_PASSPHRASE");
      const okp = await raw(port(sb), "POST", "/admin/api/backup/preview", { auth: "admin:new-password", ...binBody(ee.buf, "pässphrase 中文") });
      assert.strictEqual(okp.status, 200, okp.text);
    } finally { sa.close(); sb.close(); }
  }));
};
