"use strict";
/* Tests for the Mihomo config generator. Registered by run.js. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const yaml = require("js-yaml");
const { parseUri } = require("../src/lib/generator/uri");
const gen = require("../src/lib/generator/clash");
const rules = require("../src/lib/generator/rules");
const pcre = require("../src/lib/generator/pcre");

const ROOT = path.join(__dirname, "..");
const EMOJI = gen.parseEmojiRules(fs.readFileSync(path.join(ROOT, "templates", "emoji.txt"), "utf8"));
const U = "11111111-2222-3333-4444-555555555555";

/** Synthetic subscription used by the snapshot test (no real servers or credentials). */
function syntheticProviders() {
  const mk = (proto, i, name) => {
    const host = `198.51.100.${i}`;
    const n = encodeURIComponent(name);
    if (proto === "reality") return `vless://${U}@${host}:443?encryption=none&type=tcp&security=reality&sni=www.example.com&pbk=PUBKEY${i}&sid=ab${i}&fp=chrome&flow=xtls-rprx-vision#${n}`;
    if (proto === "ws") return `vless://${U}@${host}:443?encryption=none&type=ws&security=tls&fp=chrome&sni=cdn${i}.example.com&path=%2Fp${i}&host=cdn${i}.example.com#${n}`;
    if (proto === "trojan") return `trojan://pass${i}@${host}:443?peer=t${i}.example.com&sni=t${i}.example.com&allowInsecure=1#${n}`;
    if (proto === "ss") return `ss://${Buffer.from("aes-128-gcm:pw" + i).toString("base64")}@${host}:8388?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dobfs${i}.example.com#${n}`;
    return `anytls://pw${i}@${host}:8443?insecure=0&sni=a${i}.example.com#${n}`;
  };
  const spec = {
    FOXTROT: ["reality:🇭🇰 Hong Kong 01 [FOX]", "reality:🇺🇸 USA Los Angeles [FOX]", "reality:🇰🇷 Korea [FOX]", "reality:🇰🇷 Korea [FOX]", "trojan:🇫🇷 P2P SERVER (France) [FOX]", "reality:Basic Plan 1 [FOX]"],
    GOLF: ["ss:🇭🇰 Hong Kong 20 [Premium] [GLF]", "ss:🇯🇵 Japan 22 [Premium] [GLF]", "ss:🇸🇬 Singapore 03 [GLF]", "ss:United Arab Emirates 01 [GLF]", "ss:🇰🇷 Korea 01 [GLF]", "ss:🇺🇸 USA Seattle 04 [GLF]"],
    HOTEL: ["ws:[Japan] 11 [HOTEL]", "ws:[USA] IEPL 02 [HOTEL]", "ws:[Hong Kong] 05 [HOTEL]", "anytls:[Korea] [HOTEL]", "ws:客服邮箱：help@example.com [HOTEL]"],
    ECHO: ["trojan:🇭🇰 Hong Kong 01 [EC]", "trojan:🇭🇰 套餐到期日期：2027 - 02 11 [EC]", "trojan:🇯🇵 Japan 02 [EC]", "trojan:🇸🇬 Singapore 01 [EC]"]
  };
  let i = 0;
  return Object.entries(spec).map(([name, list]) => ({
    name,
    nodes: list.map(s => { const k = s.indexOf(":"); return mk(s.slice(0, k), ++i, s.slice(k + 1)); }).concat(name === "HOTEL" ? ["vless://broken-link"] : [])
  }));
}

function generateBundled(options) {
  return gen.generate({
    providers: syntheticProviders(),
    template: fs.readFileSync(path.join(ROOT, "test", "fixtures", "template.toml"), "utf8"),
    emojiRules: EMOJI,
    readList: n => { try { return fs.readFileSync(path.join(ROOT, "test", "fixtures", "rules", n), "utf8"); } catch { return null; } },
    ruleBaseUrl: "http://hub.test:8080",
    options
  });
}

module.exports = ({ test, fakeNode }) => {
  // ---------------------------------------------------------------- URIs
  test("uri: vless reality / ws / grpc / httpupgrade", () => {
    const r = parseUri(`vless://${U}@1.2.3.4:443?encryption=none&type=tcp&security=reality&sni=a.com&pbk=KEY&sid=0123&fp=chrome&flow=xtls-rprx-vision#R%201`);
    assert.deepStrictEqual(
      { ...r, _insecure: undefined, _scvCapable: undefined },
      { name: "R 1", type: "vless", server: "1.2.3.4", port: 443, uuid: U, tls: true, servername: "a.com", flow: "xtls-rprx-vision",
        "client-fingerprint": "chrome", "reality-opts": { "public-key": "KEY", "short-id": "0123" }, network: "tcp", _insecure: undefined, _scvCapable: undefined });
    const ws = parseUri(`vless://${U}@h.com:443?type=ws&security=tls&path=%2Fws%3Fed%3D2048&host=cdn.com&sni=cdn.com&flow=#W`);
    assert.deepStrictEqual([ws.network, ws["ws-opts"], ws.flow, ws.tls], ["ws", { path: "/ws?ed=2048", headers: { Host: "cdn.com" } }, undefined, true]);
    const g = parseUri(`vless://${U}@h.com:443?type=grpc&security=tls&serviceName=svc#G`);
    assert.deepStrictEqual([g.network, g["grpc-opts"]], ["grpc", { "grpc-service-name": "svc" }]);
    const hu = parseUri(`vless://${U}@h.com:80?type=httpupgrade&path=%2Fu&host=x.com#H`);
    assert.deepStrictEqual([hu.network, hu["ws-opts"]["v2ray-http-upgrade"], hu.tls], ["ws", true, false]);
    const xh = parseUri(`vless://${U}@[2001:db8::1]:443?type=xhttp&security=tls&path=%2Fx&mode=auto#X`);
    assert.deepStrictEqual([xh.server, xh.network, xh["xhttp-opts"]], ["2001:db8::1", "xhttp", { path: "/x", mode: "auto" }]);
  });

  test("uri: trojan, ss (SIP002, legacy, 2022 plain), vmess, anytls, hysteria2, tuic", () => {
    const t = parseUri("trojan://p%40ss@h.com:443?peer=s.com&type=ws&path=%2Ft&host=c.com#T");
    assert.deepStrictEqual([t.password, t.sni, t.network, t["ws-opts"].path], ["p@ss", "s.com", "ws", "/t"]);
    const ss = parseUri(`ss://${Buffer.from("aes-128-gcm:secret").toString("base64")}@h.com:8388/?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dx.com&group=${Buffer.from("Glf").toString("base64")}#S`);
    assert.deepStrictEqual([ss.cipher, ss.password, ss.plugin, ss["plugin-opts"], ss._group], ["aes-128-gcm", "secret", "obfs", { mode: "http", host: "x.com" }, "Glf"]);
    const legacy = parseUri(`ss://${Buffer.from("chacha20-ietf-poly1305:pw@1.2.3.4:443").toString("base64")}#L`);
    assert.deepStrictEqual([legacy.cipher, legacy.password, legacy.server, legacy.port], ["chacha20-ietf-poly1305", "pw", "1.2.3.4", 443]);
    const s22 = parseUri("ss://2022-blake3-aes-128-gcm:a2V5MQ%3D%3D@h.com:443#P");
    assert.deepStrictEqual([s22.cipher, s22.password], ["2022-blake3-aes-128-gcm", "a2V5MQ=="]);
    const vm = parseUri("vmess://" + Buffer.from(JSON.stringify({ v: "2", ps: "VM", add: "h.com", port: "443", id: U, aid: "0", net: "ws", path: "/v", host: "c.com", tls: "tls", sni: "c.com" })).toString("base64"));
    assert.deepStrictEqual([vm.name, vm.cipher, vm.tls, vm.servername, vm.network, vm["ws-opts"]], ["VM", "auto", true, "c.com", "ws", { path: "/v", headers: { Host: "c.com" } }]);
    const a = parseUri("anytls://pw@h.com:8443?insecure=1&sni=s.com#A");
    assert.deepStrictEqual([a.type, a.password, a.sni, a._insecure], ["anytls", "pw", "s.com", true]);
    const hy = parseUri("hy2://pw@h.com:443?sni=s.com&obfs=salamander&obfs-password=o&mport=1000-2000#H");
    assert.deepStrictEqual([hy.type, hy.obfs, hy["obfs-password"], hy.ports], ["hysteria2", "salamander", "o", "1000-2000"]);
    const tu = parseUri(`tuic://${U}:pw@h.com:443?congestion_control=bbr&udp_relay_mode=native&alpn=h3&sni=s.com#T`);
    assert.deepStrictEqual([tu.uuid, tu.password, tu.alpn, tu["congestion-controller"]], [U, "pw", ["h3"], "bbr"]);
  });

  test("uri: broken or unknown links return an error instead of throwing", () => {
    for (const u of ["vless://", "vless://nohost#x", "ss://###", "vmess://notbase64", "trojan://@:0", "foo://bar", "", "ss://YWJj@h.com:0#x"]) {
      const r = parseUri(u);
      assert.ok(r.error, u);
    }
    assert.ok(parseUri(fakeNode("vless", "x")).error === undefined);
  });

  // ---------------------------------------------------------------- names
  test("names: emoji removal / flag rules / byte-order sort / duplicates / '='", () => {
    assert.strictEqual(gen.removeEmoji("🇭🇰 Hong Kong"), " Hong Kong");
    assert.strictEqual(gen.removeEmoji("🇭🇰"), "🇭🇰");
    assert.strictEqual(gen.removeEmoji("✔️ x"), "✔️ x");
    const nodes = ["Hong Kong 01 [A]", "🇺🇸 US=1 [A]", "中 [A]", "ｘ [A]", "Hong Kong 01 [A]", "A [A]"].map((n, i) => `trojan://p@h${i}.com:443#${encodeURIComponent(n)}`);
    const out = gen.generate({ providers: [{ name: "A", nodes }], template: "custom_proxy_group=G`select`.*", emojiRules: EMOJI, ruleBaseUrl: "http://x" });
    assert.deepStrictEqual(out.config.proxies.map(p => p.name), ["A [A]", "中 [A]", "ｘ [A]", "🇭🇰 Hong Kong 01 [A]", "🇭🇰 Hong Kong 01 [A] 2", "🇺🇸 US-1 [A]"]);
    assert.deepStrictEqual(out.config["proxy-groups"][0].proxies, out.config.proxies.map(p => p.name));
  });

  test("regex: PCRE-style flags", () => {
    assert.ok(pcre.find("hk 01", "(?i)HK"));
    assert.ok(pcre.find("Hong Kong", "(?i:hong.*?kong)"));
    assert.ok(!pcre.find("abc", "(?<=x"), "invalid regex never matches");
    assert.ok(pcre.find("a\nb", "^b$"), "multiline");
  });

  // ---------------------------------------------------------------- groups
  test("groups: [] refs, regex members, matchers, empty -> DIRECT, health-check fields", () => {
    const nodes = ["HK 1 [A]", "US 1 [A]"].map((n, i) => `trojan://p@h${i}.com:44${i}#${encodeURIComponent(n)}`)
      .concat([`trojan://p@b.com:443#${encodeURIComponent("HK 9 [B]")}`]);
    const template = [
      "custom_proxy_group=Menu`select`[]Auto`[]DIRECT`.*US",
      "custom_proxy_group=Auto`url-test`HK`http://t/204`300,5,50",
      "custom_proxy_group=None`fallback`nomatch`http://t/204`600",
      "custom_proxy_group=Second`select`!!GROUPID=1",
      "custom_proxy_group=Port`select`!!PORT=441",
      "custom_proxy_group=LB`load-balance`.*`http://t/204`300",
      ";custom_proxy_group=Off`select`[]DIRECT"
    ].join("\n");
    const out = gen.generate({ providers: [{ name: "A", nodes: nodes.slice(0, 2) }, { name: "B", nodes: nodes.slice(2) }], template, emojiRules: [], ruleBaseUrl: "http://x", options: { emoji: false } });
    const g = Object.fromEntries(out.config["proxy-groups"].map(x => [x.name, x]));
    assert.deepStrictEqual(Object.keys(g), ["Menu", "Auto", "None", "Second", "Port", "LB"]);
    assert.deepStrictEqual(g.Menu.proxies, ["Auto", "DIRECT", "US 1 [A]"]);
    assert.deepStrictEqual(g.Auto, { name: "Auto", type: "url-test", lazy: true, url: "http://t/204", interval: 300, tolerance: 50, proxies: ["HK 1 [A]", "HK 9 [B]"] });
    assert.deepStrictEqual(g.None.proxies, ["DIRECT"]);
    assert.deepStrictEqual(g.Second.proxies, ["HK 9 [B]"]);
    assert.deepStrictEqual(g.Port.proxies, ["US 1 [A]"]);
    assert.strictEqual(g.LB.strategy, "consistent-hashing");
  });

  // ---------------------------------------------------------------- rules
  test("rules: list conversion keeps only Mihomo list types, strips comments, keeps 3 fields", () => {
    const c = rules.convertList([
      "# comment", "  DOMAIN-SUFFIX,a.com  ", "DOMAIN-REGEX,^x", "IP-CIDR,1.2.3.0/24,no-resolve,extra", "USER-AGENT,foo*",
      "URL-REGEX,^http", "IP-ASN,123", "domain,lower.com", "DOMAIN,b.com // note", "// c2", "; c3", "AND,((DOMAIN,x))", "FINAL"
    ].join("\r\n"));
    assert.deepStrictEqual(c.rules, ["DOMAIN-SUFFIX,a.com", "DOMAIN-REGEX,^x", "IP-CIDR,1.2.3.0/24,no-resolve", "IP-ASN,123", "DOMAIN,b.com"]);
    assert.deepStrictEqual(c.terminal, ["FINAL"]);
    assert.strictEqual(rules.inlineRule("[]FINAL", "G"), "MATCH,G");
    assert.strictEqual(rules.inlineRule("[]GEOIP,CN", "G"), "GEOIP,CN,G");
    assert.strictEqual(rules.inlineRule("[]GEOIP,CN,no-resolve", "G"), "GEOIP,CN,G,no-resolve");
    assert.deepStrictEqual(rules.convertList("payload:\n  - '+.a.com'\n  - '1.2.3.0/24'\n  - 'b.com'\n", "clash-domain").rules,
      ["DOMAIN-SUFFIX,a.com", "IP-CIDR,1.2.3.0/24", "DOMAIN,b.com"]);
  });

  test("rules: rule-providers expand to exactly the inline rules, in template order", () => {
    const a = generateBundled({ rules: "providers" });
    const b = generateBundled({ rules: "inline" });
    assert.deepStrictEqual(a.expandedRules, b.config.rules);
    assert.ok(a.config.rules.length < 60 && b.config.rules.length > a.config.rules.length * 2);
    const rp = a.config["rule-providers"];
    for (const [name, p] of Object.entries(rp)) {
      assert.deepStrictEqual(Object.keys(p), ["type", "behavior", "format", "url", "interval", "proxy"], name);
      assert.ok(p.url.startsWith("http://hub.test:8080/rules/"), p.url);
    }
    assert.ok(a.config.rules.every(r => /^(RULE-SET|GEOIP|MATCH),/.test(r)));
    assert.strictEqual(a.config.rules[a.config.rules.length - 1], "MATCH,🚀 Main Group");
  });

  test("rules: remote rulesets come from the local cache and are served by the hub", () => {
    const template = "surge_ruleset=G,https://example.com/lists/Netflix.list\nsurge_ruleset=G,clash-domain:https://example.com/d.yaml\nsurge_ruleset=G,[]FINAL\ncustom_proxy_group=G`select`[]DIRECT";
    const contents = { "https://example.com/lists/Netflix.list": "DOMAIN-SUFFIX,netflix.com\nUSER-AGENT,x", "https://example.com/d.yaml": "payload:\n  - '+.d.com'\n" };
    const out = gen.generate({ providers: [], template, emojiRules: [], ruleBaseUrl: "http://lan:8080",
      readRemote: url => (contents[url] ? { id: "0123456789abcdef", content: contents[url] } : null) });
    assert.deepStrictEqual(out.expandedRules, ["DOMAIN-SUFFIX,netflix.com,G", "DOMAIN-SUFFIX,d.com,G", "MATCH,G"]);
    const urls = Object.values(out.config["rule-providers"]).map(p => p.url);
    assert.deepStrictEqual(urls, ["http://lan:8080/rules/remote/0123456789abcdef.list", "http://lan:8080/rules/remote/0123456789abcdef.list?type=clash-domain"]);
  });

  // ---------------------------------------------------------------- output
  test("output: valid YAML, flow-style proxies, header keys, skip-cert-verify and udp", () => {
    const out = generateBundled();
    const doc = yaml.load(out.yaml);
    assert.deepStrictEqual(Object.keys(doc), ["port", "socks-port", "allow-lan", "mode", "log-level", "external-controller", "proxies", "proxy-groups", "rule-providers", "rules"]);
    assert.ok(/^ {2}- \{name: /m.test(out.yaml));
    for (const p of doc.proxies) {
      assert.strictEqual(p.udp, true, p.name);
      if (p.type === "ss") assert.ok(!("skip-cert-verify" in p));
      else assert.strictEqual(p["skip-cert-verify"], true, p.name);
    }
    assert.ok(out.skipped.some(s => s.reason.includes("vless")), "broken link skipped and reported");
    assert.ok(out.skipped.some(s => /套餐|客服/.test(s.name || "")), "notice nodes filtered by exclude_remarks");
  });

  test("snapshot: bundled template + synthetic nodes match fixtures/sub_snapshot.json", () => {
    const out = generateBundled();
    const snap = {
      proxies: out.config.proxies.map(p => p.name),
      groups: out.config["proxy-groups"].map(g => ({ name: g.name, type: g.type, proxies: g.proxies })),
      rules: out.config.rules,
      ruleProviders: Object.keys(out.config["rule-providers"]),
      expandedRules: out.expandedRules.length,
      expandedSha256: crypto.createHash("sha256").update(out.expandedRules.join("\n")).digest("hex")
    };
    const file = path.join(__dirname, "fixtures", "sub_snapshot.json");
    if (process.env.UPDATE_SNAPSHOT === "1") fs.writeFileSync(file, JSON.stringify(snap, null, 1) + "\n");
    assert.deepStrictEqual(snap, JSON.parse(fs.readFileSync(file, "utf8")));
  });
};
