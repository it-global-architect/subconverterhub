"use strict";
/**
 * subconverterhub server.
 *   GET /sub                      Mihomo/Clash configuration for all active providers
 *   GET /provider/:name           one provider's nodes as a base64 subscription (debugging, other clients)
 *   GET /rules/:file              a local rule list as a Mihomo rule-provider (classical text)
 *   GET /rules/remote/:id.list    a cached remote ruleset as a rule-provider
 *   GET /healthz                  liveness
 *   /admin                        admin UI and API (Basic Auth)
 */
const express = require("express");
const store = require("./lib/store");
const settings = require("./lib/settings");
const remote = require("./lib/remote");
const sub = require("./lib/subscription");
const { seedDataDir } = require("./lib/seed");
const { buildAdmin } = require("./admin/routes");
const builtinLists = require("./lib/builtinlists");
const addresses = require("./lib/addresses");

/** Base URL clients should use for links back to this server. */
function baseUrlFor(req, p) {
  const configured = settings.load(p).publicBaseUrl;
  if (configured) return configured.replace(/\/+$/, "");
  return `${req.protocol}://${req.get("host")}`;
}

function tokenOk(req, p) {
  const token = settings.load(p).subToken;
  return !token || settings.safeEqual(String(req.query.token || ""), token);
}

function createApp({ env = process.env, fetcher, remoteFetch } = {}) {
  const paths = store.resolvePaths(env);
  const seeded = seedDataDir(paths);
  if (seeded.length) console.log(`[data] seeded ${seeded.length} default file(s) into ${paths.dataDir}`);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY === "1" ? 1 : false);

  const tracker = addresses.createTracker(paths);
  app.use(tracker.middleware);

  const hooks = { onSetupDone: null };
  app.use("/admin", buildAdmin({ paths, env, fetcher, remoteFetch, baseUrlFor, addresses: tracker, onSetupDone: () => hooks.onSetupDone && hooks.onSetupDone() }));

  app.get("/", (req, res) => res.redirect("/admin/"));
  app.get("/healthz", (req, res) => res.type("text/plain").send("ok"));

  app.get("/sub", async (req, res) => {
    if (!tokenOk(req, paths)) return res.status(403).type("text/plain").send("Invalid or missing token");
    try {
      const out = await sub.buildSubscription(paths, {
        fetcher,
        remoteFetch,
        ruleBaseUrl: baseUrlFor(req, paths),
        options: req.query.mode === "inline" ? { rules: "inline" } : {}
      });
      const sources = out.providers.map(x => `${x.name}=${x.source}:${x.nodes}`).join(" ");
      console.log(`[sub] ${out.stats.proxies} proxies, ${out.stats.groups} groups, ${out.stats.rules} rules (${sources}) in ${out.ms} ms`);
      for (const w of out.warnings) console.warn(`[sub] ${w}`);
      for (const s of out.skipped.filter(x => !x.name)) console.warn(`[sub] skipped a node from ${s.provider}: ${s.reason}`);
      res.set("content-type", "text/yaml; charset=utf-8");
      res.set("content-disposition", 'attachment; filename="subconverterhub.yaml"');
      res.set("profile-update-interval", "24");
      if (out.userinfo) res.set("subscription-userinfo", out.userinfo);
      res.send(out.yaml);
    } catch (e) {
      console.error("[sub]", e);
      res.status(500).type("text/plain").send("Could not build the subscription: " + e.message);
    }
  });

  app.get("/provider/:name", async (req, res) => {
    if (!tokenOk(req, paths)) return res.status(403).type("text/plain").send("Invalid or missing token");
    const name = req.params.name.toUpperCase();
    let cfg;
    try {
      cfg = store.loadProviders(paths); // read on every request: admin edits apply immediately
    } catch (e) {
      console.error("[providers]", e.message);
      return res.status(500).type("text/plain").send("providers.yaml could not be read");
    }
    const prov = cfg.providers[name];
    if (!prov) return res.status(404).type("text/plain").send("Unknown provider");
    const result = await sub.fetchProvider(paths, name, prov, fetcher);
    console.log(`[provider] ${name} source=${result.source} nodes=${result.nodes.length}`);
    res.set("content-type", "text/plain; charset=utf-8");
    res.set("x-sch-source", result.source);
    if (result.cacheTime) res.set("x-sch-cache-time", new Date(result.cacheTime).toISOString());
    if (result.userinfo) res.set("subscription-userinfo", result.userinfo);
    res.send(Buffer.from(result.output).toString("base64"));
  });

  app.get("/rules/remote/:id.list", (req, res) => {
    if (!/^[0-9a-f]{16}$/.test(req.params.id)) return res.status(404).type("text/plain").send("Not found");
    const content = remote.readContent(paths, req.params.id);
    if (content == null) return res.status(404).type("text/plain").send("Not cached");
    res.type("text/plain").send(sub.providerBody(content, req.query.type));
  });

  app.get("/rules/:file", (req, res) => {
    let full;
    try { full = store.safeJoin(paths.rulesDir, req.params.file, [".list"]); } catch { return res.status(404).type("text/plain").send("Not found"); }
    const content = builtinLists.servedContent(paths, req.params.file, store.readIfExists(full), !!settings.load(paths).keepIpAsn);
    if (content == null) return res.status(404).type("text/plain").send("Not found");
    res.type("text/plain").send(sub.providerBody(content, req.query.type));
  });

  return { app, paths, hooks };
}

if (require.main === module) {
  const { app, paths, hooks } = createApp();
  const scheduler = builtinLists.startScheduler(paths, () => settings.load(paths).ruleUpdateHours || 24);
  hooks.onSetupDone = () => scheduler.now(); // download the factory lists right away
  // stop quickly on docker stop (node is PID 1 in the container)
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => process.exit(0));
  app.listen(paths.port, () => {
    console.log(`[server] subconverterhub listening on ${paths.port}`);
    console.log(`[server] data directory: ${paths.dataDir}`);
    if (!settings.passwordConfigured(paths, process.env.ADMIN_PASS)) {
      console.warn("[server] no admin password: set ADMIN_PASS to enable /admin");
    }
  });
}

module.exports = { createApp, baseUrlFor };
