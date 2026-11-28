"use strict";
/* SubconverterHub admin: plain JavaScript, no framework.
 * Pages: subscription, providers, names (rename + emoji), lists, settings.
 * The template pages live in template.js and use the helpers defined here. */

const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "text") e.textContent = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
};
const enc = encodeURIComponent;
// null/false children are skipped (the DOM would print them as "null")
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const m of ["replaceChildren", "append", "prepend"]) {
    const orig = proto[m];
    proto[m] = function (...kids) { return orig.apply(this, kids.filter(k => k != null && k !== false)); };
  }
}
const { t, tx, tm } = I18N;

async function api(method, url, body) {
  const res = await fetch("api/" + url, {
    method,
    headers: { "content-type": "application/json", "x-sch": "1", "x-sch-lang": I18N.getLang() },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `${res.status} ${res.statusText}`), { data, status: res.status });
  return data;
}

/* ---------- toasts ---------- */
function toast(msg, kind) {
  const box = el("div", { class: "toast" + (kind ? " " + kind : ""), role: kind === "err" ? "alert" : "status", text: msg });
  $("#toasts").append(box);
  setTimeout(() => box.remove(), kind === "err" ? 7000 : 3200);
}
const fail = e => toast(tm(e.message), "err");

function savedMsg(r, what) {
  if (!r.changed) return t("No changes to save");
  if (what) return r.backup ? t("{what}. Previous version kept as a backup.", { what }) : what;
  return r.backup ? t("Saved. Previous version kept as a backup.") : t("Saved.");
}

/* ---------- formatting ---------- */
function fmtAge(ms) {
  if (ms == null) return t("never");
  const m = Math.round(ms / 60000);
  if (m < 1) return t("just now");
  if (m < 60) return t("{m} min ago", { m });
  const h = Math.round(m / 60);
  if (h < 48) return t("{h} h ago", { h });
  return t("{round} days ago", { round: Math.round(h / 24) });
}
const fmtDate = ms => (ms ? I18N.fmtDateTime(ms) : t("never"));
const fmtKB = b => (b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : (b / 1024).toFixed(1) + " KB");
const plural = (n, one, many) => I18N.tn(n, one, many);

/* ---------- dialogs ---------- */
function dialog(title, body, { okText = "OK", cancelText = t("Cancel"), hideOk = false, danger = false, wide = false } = {}) {
  const d = $("#dlg");
  $("#dlg-title").textContent = title;
  $("#dlg-body").replaceChildren(body);
  const ok = $("#dlg-ok");
  ok.textContent = okText;
  ok.hidden = hideOk;
  ok.className = "btn primary" + (danger ? " destructive" : "");
  $("#dlg-cancel").textContent = hideOk ? t("Close") : cancelText;
  d.classList.toggle("wide", wide);
  d.returnValue = "";
  d.showModal();
  const first = body.querySelector && body.querySelector("input, select, textarea");
  if (first) setTimeout(() => first.focus(), 0);
  return new Promise(resolve => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
}

function confirmBox(text, { title = t("Are you sure?"), okText = t("Confirm"), danger = false } = {}) {
  return dialog(title, el("p", { text }), { okText, danger });
}

async function promptBox(title, label, { value = "", placeholder = "", okText = t("Create"), hint } = {}) {
  const input = el("input", { type: "text", value, placeholder, required: true });
  const ok = await dialog(title, el("label", { class: "field" }, el("span", { text: label }), input, hint ? el("span", { class: "hint", text: hint }) : null), { okText });
  return ok ? input.value.trim() || null : null;
}

async function showHistory(kind, file, after) {
  let data;
  try { data = await api("GET", `history/${kind}/${enc(file)}`); } catch (e) { return fail(e); }
  const pre = el("pre", { hidden: true });
  const rows = data.backups.map(b =>
    el("tr", {},
      el("td", { class: "mono" }, b.name.replace(file + ".bak-", "")),
      el("td", { class: "nowrap" }, fmtDate(b.mtime)),
      el("td", {}, b.own ? "" : el("span", { class: "badge", text: t("manual") })),
      el("td", { class: "right" },
        el("span", { class: "actions" },
          el("button", { class: "btn ghost small", type: "button", onclick: async () => {
            const r = await api("GET", `history/${kind}/${enc(file)}/${enc(b.name)}`).catch(fail);
            if (r) { pre.textContent = r.content; pre.hidden = false; }
          } }, t("View")),
          el("button", { class: "btn ghost small", type: "button", onclick: async () => {
            $("#dlg").close();
            if (!(await confirmBox(t("Restore the version from {fmtDate}? The current version is backed up first.", { fmtDate: fmtDate(b.mtime) }), { okText: t("Restore") }))) return;
            try {
              toast(savedMsg(await api("POST", `history/${kind}/${enc(file)}/${enc(b.name)}/restore`), t("Restored")));
              after && after();
            } catch (e) { fail(e); }
          } }, t("Restore"))))));
  const body = el("div", {},
    rows.length
      ? el("div", { class: "table-wrap" }, el("table", { class: "table compact" },
          el("thead", {}, el("tr", {}, el("th", { text: t("Backup") }), el("th", { text: t("Saved") }), el("th", {}), el("th", {}))),
          el("tbody", {}, rows)))
      : el("div", { class: "empty" }, el("h3", { text: t("No backups yet") }), el("p", { text: t("A backup is made every time this file is saved.") })),
    pre);
  dialog(t("History of {file}", { file }), body, { hideOk: true, wide: true });
}

/** Line number of a validator message ("Line 12: ..."), or null. */
function lineOf(m) { const x = /^Line (\d+):/.exec(String(m)); return x ? Number(x[1]) : null; }
/** A validator message; with goto, one that names a line is a button that shows that line. */
function messageEl(cls, m, goto) {
  const n = goto ? lineOf(m) : null;
  if (!n) return el("div", { class: cls, text: tm(m) });
  const go = () => goto(n);
  return el("div", { class: cls + " jump", role: "button", tabindex: "0", title: t("Show line {line}", { line: n }),
    onclick: go, onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } } }, tm(m));
}
/** Selects line n of a textarea and scrolls it into view. */
function selectLine(ta, n) {
  const lines = ta.value.split("\n");
  let start = 0;
  for (let i = 0; i < n - 1 && i < lines.length; i++) start += lines[i].length + 1;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(start, start + (lines[n - 1] || "").length);
  const cs = getComputedStyle(ta);
  const lh = parseFloat(cs.lineHeight) || 20;
  ta.scrollTop = Math.max(0, (n - 1) * lh - ta.clientHeight / 2);
  // then bring that line to the middle of the window
  const lineY = ta.getBoundingClientRect().top + (parseFloat(cs.paddingTop) || 0) + (n - 1) * lh - ta.scrollTop;
  let sp = ta.parentElement;
  while (sp && !(/(auto|scroll)/.test(getComputedStyle(sp).overflowY) && sp.scrollHeight > sp.clientHeight)) sp = sp.parentElement;
  sp = sp || document.scrollingElement;
  const top = sp === document.scrollingElement ? 0 : sp.getBoundingClientRect().top;
  const view = sp === document.scrollingElement ? innerHeight : sp.clientHeight;
  sp.scrollTop += lineY - (top + view / 2);
}
function showValidation(box, v, goto) {
  const items = [
    ...v.errors.map(m => messageEl("err", m, goto)),
    ...v.warnings.map(m => messageEl("warn", m, goto))
  ];
  if (!items.length) items.push(el("div", { class: "ok", text: t("No problems found") }));
  box.replaceChildren(...items);
}

/* ---------- router ---------- */
const PAGES = {
  subscription: [t("Subscription"), t("One URL with every active provider, ready for OpenClash.")],
  providers: [t("Providers"), t("Subscriptions that SubconverterHub fetches, cleans up and tags with their prefix.")],
  names: [t("Node names"), t("How node names are cleaned up and flagged before they are grouped.")],
  servers: [t("Server groups"), t("Groups of servers picked by name.")],
  rules: [t("Rule groups"), t("The menus you see in OpenClash.")],
  rulesets: [t("Rulesets"), t("Which traffic goes to which rule group, in order.")],
  lists: [t("Rule lists"), t("Lists served to the router as rule-providers.")],
  raw: [t("Template file"), t("The template as plain text.")],
  settings: [t("Settings"), t("Password, access token and server details.")],
  backup: [t("Backup & restore"), t("Move the whole setup to another machine, or bring it back after a reinstall.")]
};
const TEMPLATE_PAGES = new Set(["servers", "rules", "rulesets", "raw"]);
const loaders = {};
const leavers = {};
let currentPage = null;

/** Query of the current route, e.g. #/rules?group=NAME opens that group. */
let routeQuery = new URLSearchParams();
/** Item selected in a master/detail page: #/servers/<name>, #/rules/<name>, #/lists/<file>, #/names/<file>. */
let routeParam = null;

async function go(route) {
  const [path, query] = String(route || "").split("?");
  const slash = path.indexOf("/");
  let page = slash === -1 ? path : path.slice(0, slash);
  const param = slash === -1 ? null : safeParam(path.slice(slash + 1));
  routeQuery = new URLSearchParams(query || "");
  if (!PAGES[page]) page = "subscription";
  if (currentPage && currentPage !== page && leavers[currentPage]) {
    const ok = await leavers[currentPage](page);
    if (ok === false) { history.replaceState(null, "", "#/" + currentPage + (routeParam ? "/" + enc(routeParam) : "")); return; }
  }
  const samePage = currentPage === page;
  if (!param || !samePage) detailFromList = detailFromList && !!param && samePage;
  routeParam = param;
  currentPage = page;
  document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("on", a.dataset.page === page));
  document.querySelectorAll(".page").forEach(sec => { sec.hidden = sec.id !== "page-" + page; });
  $("#page-title").textContent = PAGES[page][0];
  $("#page-sub").textContent = PAGES[page][1];
  $("#tpl-bar").hidden = !TEMPLATE_PAGES.has(page);
  if (!TEMPLATE_PAGES.has(page)) $("#tpl-valid-panel").hidden = true;
  $("#side").classList.remove("open");
  if (!samePage || param) window.scrollTo(0, 0);
  if (loaders[page]) await loaders[page]();
}
function safeParam(t) { try { return decodeURIComponent(t); } catch { return t; } }

/** Go to a page or a page item; pushes a history entry so browser Back works. */
let detailFromList = false;
function navigate(page, item) {
  const hash = "#/" + page + (item ? "/" + enc(item) : "");
  if (item) detailFromList = currentPage === page && !routeParam;
  if (location.hash === hash) go(hash.slice(2));
  else location.hash = hash;
}
/** Same item under a new name (after a rename): replaces the history entry. */
function replaceRoute(page, item) {
  routeParam = item;
  history.replaceState(null, "", "#/" + page + (item ? "/" + enc(item) : ""));
}

/** Leave a detail view: like the browser Back button when we came from the list. */
function closeDetail(page) {
  if (detailFromList) { detailFromList = false; history.back(); }
  else navigate(page);
}

/** Breadcrumb for a detail view: "<Page> / <item>" with a back button. */
function crumb(page, label, item) {
  return el("nav", { class: "crumb", "aria-label": t("Breadcrumb") },
    el("button", { class: "btn ghost small", type: "button", onclick: () => closeDetail(page), title: t("Back (Esc)") }, icon("back"), t("All {label}", { label: t(label).toLowerCase() })),
    el("span", { class: "crumb-path" }, el("a", { href: "#/" + page, text: t(label) }), el("span", { class: "muted", text: " / " }), el("b", { text: item })));
}

window.addEventListener("hashchange", () => go(location.hash.replace(/^#\//, "")));
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || $("#dlg").open || openMenuEl) return;
  const tgt = e.target;
  if (tgt && (tgt.tagName === "TEXTAREA" || (tgt.tagName === "INPUT" && tgt.type !== "checkbox"))) { tgt.blur(); return; }
  if (routeParam && ["servers", "rules", "lists"].includes(currentPage)) closeDetail(currentPage);
});
$("#menu-btn").onclick = () => $("#side").classList.toggle("open");

/* =========================================================
 * SUBSCRIPTION
 * ======================================================= */
function subUrl(token, origin = location.origin) {
  return `${origin}/sub` + (token ? `?token=${token}` : "");
}

async function copyText(text, node) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const r = document.createRange(); r.selectNodeContents(node);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand("copy");
  }
  toast(t("Subscription URL copied"));
}

/** Other addresses the server was reached on (LAN ip:port, reverse-proxy domain...). */
function drawAltUrls(list, token) {
  const here = location.origin.toLowerCase();
  const route = a => el("span", { class: `badge ${a.via === "proxy" ? "accent" : "ok"}`, text: a.via === "proxy" ? t("Reverse proxy") : t("Direct") });
  const mine = list.find(a => a.origin === here);
  const others = list.filter(a => a.origin !== here);
  const box = $("#sub-alt");
  box.hidden = !others.length;
  if (!others.length) return box.replaceChildren();
  box.replaceChildren(
    el("div", { class: "alt-head" }, el("span", { text: t("Also reachable at") }), mine ? el("span", { class: "muted", text: t("(this page: {route})", { route: mine.via === "proxy" ? t("Reverse proxy") : t("Direct") }) }) : null),
    ...others.map(a => {
      const code = el("code", { text: subUrl(token, a.origin) });
      return el("div", { class: "alt-url" }, route(a), code,
        el("button", { class: "btn ghost small", type: "button", text: t("Copy"), onclick: () => copyText(code.textContent, code) }));
    }),
    el("p", { class: "muted", text: t("Rule lists in the config are downloaded from the same address the router used for /sub.") }));
}

loaders.subscription = async () => {
  try {
    const [s, p] = await Promise.all([api("GET", "subscription"), api("GET", "providers")]);
    $("#sub-url").textContent = subUrl(s.token);
    drawAltUrls(s.addresses || [], s.token);
    freshRestoreCard().then(c => $("#sub-fresh").replaceChildren(c || ""));
    drawFlow(p.providers, null);
    $("#sub-access").replaceChildren(
      s.tokenRequired
        ? el("p", {}, el("span", { class: "badge accent", text: t("Token required") }), (" " + t("The URL above already contains it. Anyone without the token gets 403.")))
        : el("p", {}, el("span", { class: "badge", text: t("Open on your network") }), (" " + t("Anyone who can reach this server can download the config, including your provider credentials."))),
      el("p", { class: "muted" }, tx("Manage the token in {settings}. Single providers are also available as base64 subscriptions at {route} for other clients and debugging.",
        { settings: el("a", { href: "#/settings", text: t("Settings") }), route: el("code", { text: "/provider/NAME" }) })));
  } catch (e) { fail(e); }
};

function drawFlow(providers, test) {
  const live = new Map((test && test.providers || []).map(x => [x.name, x]));
  const nodes = providers.map(p => {
    const lt = live.get(p.name);
    const st = lt ? (lt.source === "live" ? "ok" : lt.source === "cache" ? "warn" : "err")
      : p.status ? (p.status.source === "live" ? "ok" : p.status.source === "cache" ? "warn" : "err") : "";
    const count = lt ? lt.nodes : p.status ? p.status.servedCount : null;
    return el("span", { class: `node ${p.enabled ? st : "off"}`, title: p.enabled ? (lt ? `${t(lt.source === "live" ? "Live" : "Serving cache")} · ${plural(lt.nodes, "node")}` : "") : t("Inactive: not in /sub") },
      el("span", { class: "dot" }), p.name, count != null && p.enabled ? el("span", { class: "muted", text: String(count) }) : null);
  });
  $("#sub-flow").replaceChildren(
    el("span", { class: "stack" }, nodes.length ? nodes : el("span", { class: "muted", text: t("No providers yet") })),
    el("span", { class: "wire" }),
    el("span", { class: "node" }, "template.toml"),
    el("span", { class: "wire" }),
    el("span", { class: "node end" }, "/sub", test && !test.error ? el("span", { text: (" " + t("{proxies} proxies", { proxies: test.proxies })) }) : null));
}

$("#sub-copy").onclick = () => copyText($("#sub-url").textContent, $("#sub-url"));

$("#sub-test").onclick = async () => {
  const btn = $("#sub-test");
  const out = $("#sub-test-out");
  btn.disabled = true;
  btn.textContent = t("Testing…");
  out.hidden = false;
  out.replaceChildren(el("p", { class: "muted", text: t("Fetching every active provider and building the config. This can take a few seconds.") }));
  try {
    const [r, p] = await Promise.all([api("POST", "subscription/test"), api("GET", "providers")]);
    drawFlow(p.providers, r);
    const stat = (n, label) => el("div", { class: "stat" }, el("b", { text: n ?? "–" }), el("span", { text: label }));
    out.replaceChildren(
      r.error ? el("div", { class: "messages" }, el("div", { class: "err", text: tm(r.error) })) : null,
      el("div", { class: "stats" },
        stat(r.proxies, t("proxies")), stat(r.proxyGroups, t("proxy groups")), stat(r.rules, t("rule lines")),
        stat(r.ruleProviders, t("rule-providers")), stat(r.expandedRules, t("rules after expanding")),
        stat(fmtKB(r.bytes), t("config size")), stat((r.ms / 1000).toFixed(1) + " s", t("build time"))),
      r.skippedNodes ? el("p", { class: "muted", style: "margin-top:12px" },
        t("{plural} left out: {brokenNodes} with links SubconverterHub cannot use, the rest by include/exclude_remarks or deprecated ciphers.", { plural: plural(r.skippedNodes, "node"), brokenNodes: r.brokenNodes })) : null,
      r.warnings && r.warnings.length ? el("div", { class: "messages", style: "margin-top:8px" }, r.warnings.map(w => el("div", { class: "warn", text: tm(w) }))) : null);
  } catch (e) {
    out.replaceChildren(el("div", { class: "messages" }, el("div", { class: "err", text: e.message })));
  } finally {
    btn.disabled = false;
    btn.textContent = t("Test");
  }
};

/* =========================================================
 * PROVIDERS
 * ======================================================= */
let provState = { providers: [], renameFiles: [] };

/* ---------- inline icons ---------- */
const ICONS = {
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3.9M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.9 3.9M20 20v-4h-4"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  plan: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5h8v2"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><path d="M7.5 7.5h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>'
};
function icon(name) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("class", "ico");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = ICONS[name] || "";
  return s;
}

/* ---------- overflow menu ---------- */
let openMenuEl = null, openMenuBtn = null;
function closeMenu() { if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; openMenuBtn = null; } }
document.addEventListener("click", e => { if (openMenuEl && !openMenuEl.contains(e.target) && !openMenuBtn.contains(e.target)) closeMenu(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });
addEventListener("resize", closeMenu);
document.addEventListener("scroll", e => { if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu(); }, true);
/** Puts the menu next to its button, inside the window: below if it fits, else above; right-aligned. */
function placeMenu(menu, btn) {
  const r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect(), gap = 6, pad = 8;
  const below = innerHeight - r.bottom - gap - pad, above = r.top - gap - pad;
  const down = m.height <= below || below >= above;
  const max = Math.max(120, down ? below : above);
  menu.style.maxHeight = max + "px";
  const h = Math.min(m.height, max);
  menu.style.top = (down ? r.bottom + gap : r.top - gap - h) + "px";
  menu.style.left = Math.max(pad, Math.min(r.right - m.width, innerWidth - m.width - pad)) + "px";
}
function menuButton(items, label = t("More actions")) {
  const wrap = el("div", { class: "menu-wrap" });
  const btn = el("button", { class: "btn ghost icon", type: "button", title: label, "aria-label": label, "aria-haspopup": "menu", onclick: e => {
    e.stopPropagation();
    const wasOpen = openMenuBtn === btn;
    closeMenu();
    if (wasOpen) return;
    openMenuEl = el("div", { class: "menu", role: "menu" }, items.map(it => it === "-" ? el("hr") :
      el("button", { type: "button", role: "menuitem", class: it.danger ? "danger" : "", disabled: !!it.disabled, onclick: () => { closeMenu(); it.run(); } }, icon(it.icon), it.label)));
    openMenuBtn = btn;
    document.body.append(openMenuEl);
    placeMenu(openMenuEl, btn);
    const first = openMenuEl.querySelector("button:not(:disabled)"); if (first) first.focus({ preventScroll: true });
  } }, icon("more"));
  wrap.append(btn);
  return wrap;
}

/* ---------- formatting for account info ---------- */
function fmtBytes(b) {
  if (b == null) return "–";
  const gb = b / 1024 ** 3;
  if (gb >= 1024) return (gb / 1024).toFixed(2) + " TB";
  if (gb >= 100) return gb.toFixed(0) + " GB";
  if (gb >= 10) return gb.toFixed(1) + " GB";
  if (gb >= 1) return gb.toFixed(2) + " GB";
  return (b / 1024 ** 2).toFixed(0) + " MB";
}
const fmtDay = ms => I18N.fmtDay(ms);
const inDays = n => (n === 0 ? t("today") : n === 1 ? t("tomorrow") : n > 0 ? t("in {n} days", { n }) : t("{x} days ago", { x: -n }));
function linkFor(v) {
  if (/^[^\s@]+@[^\s@]+$/.test(v)) return el("a", { href: "mailto:" + v, text: v });
  if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(v)) return el("a", { href: /^https?:/i.test(v) ? v : "https://" + v, target: "_blank", rel: "noopener noreferrer", text: v });
  return el("b", { text: v });
}

function accountBlock(a) {
  if (!a || a.source === "none") {
    return el("div", { class: "account none" }, t("No account details from this provider: it sends no traffic or expiry information."));
  }
  const parts = [];
  const tr = a.traffic;
  if (tr && tr.total) {
    const pct = Math.min(100, (tr.used / tr.total) * 100);
    const cls = pct > 90 ? "err" : pct > 75 ? "warn" : "";
    parts.push(el("div", {},
      el("div", { class: "meter-head" },
        el("span", {}, ...tx("{used} of {total} used", { used: el("b", { text: fmtBytes(tr.used) }), total: fmtBytes(tr.total) })),
        el("span", { class: cls ? "rowwarn" + (cls === "err" ? " err" : "") : "muted", text: t("{pct}% · {left} left", { pct: pct.toFixed(1), left: fmtBytes(tr.remaining) }) })),
      el("div", { class: "meter " + cls, role: "meter", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": pct.toFixed(1), "aria-label": t("Traffic used") },
        el("i", { style: `width:${Math.max(pct, 1.5)}%` }))));
  } else if (tr && tr.remaining != null) {
    parts.push(el("div", { class: "meter-head" }, el("span", {}, ...tx("{left} traffic left", { left: el("b", { text: fmtBytes(tr.remaining) }) }))));
  }
  const facts = [];
  if (a.expire) {
    const d = a.daysLeft;
    const cls = d < 7 ? "err" : d < 30 ? "warn" : "";
    facts.push(el("span", { class: "fact " + cls, title: t("Plan expires {fmtDay}", { fmtDay: fmtDay(a.expire) }) }, icon("calendar"),
      d < 0 ? el("b", { text: t("Expired") }) : el("span", {}, ...tx("Expires {when}", { when: el("b", { text: inDays(d) }) })), el("span", { class: "muted", text: fmtDay(a.expire) })));
  }
  if (a.reset || a.resetDaysLeft != null || a.resetText) {
    facts.push(el("span", { class: "fact", title: a.reset ? t("Traffic resets {fmtDay}", { fmtDay: fmtDay(a.reset) }) : "" }, icon("reset"),
      a.resetDaysLeft != null ? el("span", {}, ...tx("Traffic resets {when}", { when: el("b", { text: inDays(a.resetDaysLeft) }) })) : el("span", {}, ...tx("Resets {when}", { when: el("b", { text: a.resetText }) }))));
  }
  if (a.plan) facts.push(el("span", { class: "fact" }, icon("plan"), ...tx("Plan {plan}", { plan: el("b", { text: a.plan }) })));
  if (a.website) facts.push(el("span", { class: "fact" }, icon("globe"), linkFor(a.website)));
  if (a.support) facts.push(el("span", { class: "fact" }, icon("mail"), linkFor(a.support)));
  if (facts.length) parts.push(el("div", { class: "facts-row" }, facts));
  const src = a.source === "header" ? t("subscription header") : a.source === "nodes" ? t("provider notes") : t("subscription header and provider notes");
  parts.push(el("details", { class: "notes" },
    el("summary", {}, t("From the {src}, as of {fmtAge}", { src, fmtAge: fmtAge(Date.now() - a.at) })),
    (a.items || []).length
      ? el("ul", {}, a.items.map(x => el("li", { title: x.original }, el("span", { text: x.label }), el("span", {}, x.value, " ", el("span", { class: "muted", text: t("({original})", { original: x.original }) })))))
      : el("ul", {}, el("li", {}, el("span", { text: t("Header") }), el("span", { class: "muted", text: t("upload, download, total and expiry") })))));
  return el("div", { class: "account" }, parts);
}

function providerCard(p, i, names) {
  const st = p.status;
  const c = p.cache;
  const kind = !p.enabled ? "" : !st ? "" : st.source === "live" ? "ok" : st.source === "cache" ? "warn" : "err";
  const label = !p.enabled ? t("Inactive") : !st ? t("Not fetched yet") : st.source === "live" ? t("Live") : st.source === "cache" ? t("Serving cache") : t("Failed");
  const nodes = st ? st.servedCount : c ? c.count : null;
  const err = st && st.error ? (st.httpStatus ? (t("HTTP {httpStatus}:", { httpStatus: st.httpStatus }) + " ") : "") + st.error : null;
  const fetchBtn = el("button", { class: "btn primary", type: "button", onclick: async () => {
    fetchBtn.disabled = true;
    fetchBtn.replaceChildren(icon("refresh"), t("Fetching…"));
    await fetchNow(p.name);
    fetchBtn.disabled = false;
    fetchBtn.replaceChildren(icon("refresh"), t("Fetch now"));
  } }, icon("refresh"), t("Fetch now"));
  return el("article", { class: "prov-card" + (p.enabled ? "" : " off"), "aria-label": p.name },
    el("div", { class: "prov-head" },
      el("input", { type: "checkbox", class: "switch", checked: p.enabled, title: p.enabled ? t("Included in /sub") : t("Left out of /sub"), "aria-label": t("Include {name} in /sub", { name: p.name }), onchange: async e => {
        try {
          await api("PUT", `providers/${enc(p.name)}/enabled`, { enabled: e.target.checked });
          toast(e.target.checked ? t("{name} is in /sub again, with its group", { name: p.name }) : t("{name} and its group left out of /sub", { name: p.name }));
          loaders.providers();
        } catch (err2) { fail(err2); e.target.checked = !e.target.checked; }
      } }),
      el("div", { class: "prov-title" },
        el("h3", {}, p.name, el("span", { class: "badge mono", text: t("[{prefix}]", { prefix: p.prefix }) })),
        el("div", { class: "prov-sub", title: p.urlMasked }, p.urlMasked)),
      el("span", { class: "badge dot " + kind, text: label })),
    el("div", { class: "tiles" },
      el("div", { class: "tile" }, el("div", { class: "k", text: t("Servers") }), el("div", { class: "v", text: nodes ?? "–" }),
        el("div", { class: "s", text: st && st.source === "live" ? t("live") : c ? t("cached") : t("none yet") })),
      el("div", { class: "tile" + (kind === "err" ? " err" : kind === "warn" ? " warn" : "") }, el("div", { class: "k", text: t("Last fetch") }),
        el("div", { class: "v", text: st ? fmtAge(Date.now() - st.at) : t("never") }), el("div", { class: "s", title: err || "", text: err ? (st.httpStatus ? t("failed, HTTP {status}", { status: st.httpStatus }) : t("failed")) : st ? t("ok") : "" })),
      el("div", { class: "tile" + (c && c.stale ? " warn" : "") }, el("div", { class: "k", text: t("Cache") }),
        el("div", { class: "v", text: c ? fmtAge(c.ageMs) : t("none") }), el("div", { class: "s", text: c ? (c.stale ? t("stale") : t("fresh")) : t("fetch to create it") }))),
    accountBlock(p.account),
    el("div", { class: "prov-meta" },
      p.group ? el("span", { class: "badge accent", title: t("Url-test group this provider adds to your rule groups") }, icon("layers"), p.enabled ? p.group : `${p.group} ${t("(off)")}`) : null,
      el("span", { class: "badge", title: t("App the provider is fetched as") }, p.userAgent || t("Default User-Agent")),
      el("span", { class: "badge" }, icon("tag"), p.renameFile || t("No rename file"))),
    el("div", { class: "prov-foot" },
      fetchBtn,
      el("button", { class: "btn ghost", type: "button", onclick: () => editProvider(p) }, icon("edit"), t("Edit")),
      el("span", { class: "spacer" }),
      menuButton([
        { icon: "list", label: t("View cached servers"), run: () => viewCache(p.name) },
        { icon: "up", label: t("Move up"), disabled: i === 0, run: () => moveProvider(names, i, -1) },
        { icon: "down", label: t("Move down"), disabled: i === names.length - 1, run: () => moveProvider(names, i, 1) },
        "-",
        { icon: "trash", label: t("Delete provider"), danger: true, run: () => deleteProvider(p.name) }
      ], t("More actions for {name}", { name: p.name }))));
}

loaders.providers = async () => {
  try { provState = await api("GET", "providers"); } catch (e) { return fail(e); }
  const grid = $("#prov-grid");
  const names = provState.providers.map(p => p.name);
  const add = el("button", { class: "add-card", type: "button", onclick: () => editProvider(null) },
    el("div", {}, el("div", { class: "plus" }, icon("plus")), el("b", { text: t("Add a provider") }),
      el("span", { text: names.length ? t("Paste another subscription URL") : t("Paste the subscription URL from your VPN provider") })));
  grid.replaceChildren(...provState.providers.map((p, i) => providerCard(p, i, names)), add);
  $("#prov-fresh").replaceChildren(names.length ? "" : (await freshRestoreCard()) || "");
};

async function moveProvider(names, i, dir) {
  const order = names.slice();
  [order[i], order[i + dir]] = [order[i + dir], order[i]];
  try { await api("PUT", "providers-order", { order }); loaders.providers(); } catch (e) { fail(e); }
}

async function fetchNow(name) {
  try {
    const r = await api("POST", `providers/${enc(name)}/fetch`);
    loaders.providers();
    const kind = r.source === "live" ? "ok" : r.source === "cache" ? "warn" : "err";
    dialog(`${name}: ` + (r.source === "live" ? t("{liveCount} servers live", { liveCount: r.liveCount }) : r.source === "cache" ? t("fetch failed, serving the cache") : t("fetch failed, no cache")), el("div", {},
      r.error ? el("div", { class: "messages" }, el("div", { class: kind, text: (r.httpStatus ? (t("HTTP {httpStatus}:", { httpStatus: r.httpStatus }) + " ") : "") + tm(r.error) })) : null,
      el("p", { class: "muted", text: t("Cache saved {fmtDate}. Names as they leave SubconverterHub:", { fmtDate: fmtDate(r.cacheTime) }) }),
      el("div", { class: "output" }, el("ol", {}, r.nodes.map(n => el("li", {}, n.name, " ", el("span", { class: "muted", text: n.proto })))))), { hideOk: true, wide: true });
  } catch (e) { fail(e); }
}

async function viewCache(name) {
  try {
    const r = await api("GET", `providers/${enc(name)}/cache`);
    dialog(t("{name}: cached servers", { name }), el("div", {},
      el("p", { class: "muted", text: r.time ? t("Saved {fmtDate}, {plural}.", { fmtDate: fmtDate(r.time), plural: plural(r.nodes.length, "server") }) : t("Nothing cached yet. Fetch the provider first.") }),
      r.nodes.length ? el("div", { class: "table-wrap", style: "max-height:60vh" }, el("table", { class: "table compact" },
        el("thead", {}, el("tr", {}, el("th", { class: "num", text: "#" }), el("th", { text: t("Original name") }), el("th", { text: t("Served as") }), el("th", { text: t("Type") }))),
        el("tbody", {}, r.nodes.map((n, i) => el("tr", {}, el("td", { class: "num", text: i + 1 }), el("td", { class: "mono", text: n.original }), el("td", { class: "mono", text: n.served }), el("td", { text: n.proto })))))) : null),
      { hideOk: true, wide: true });
  } catch (e) { fail(e); }
}

const UA_PRESETS = [
  ["v2rayNG", "v2rayNG/1.8.5"],
  ["Shadowrocket", "Shadowrocket/1869"],
  ["Clash Meta / Mihomo", "ClashMeta/1.18.0"],
  ["Clash Verge", "clash-verge/v2.4.5"],
  ["Clash for Windows", "ClashforWindows/0.20.39"],
  ["sing-box", "sing-box 1.10.0"],
  ["Quantumult X", "Quantumult%20X/1.4.1"],
  ["Stash", "Stash/2.4.0"],
  ["Surge", "Surge/2800"],
  ["Hiddify", "HiddifyNext/2.5.7"]
];

/** User-Agent dropdown with an "Other" free-text option. The returned element has `.value`. */
function uaPicker(current) {
  current = current || "";
  const preset = current === "" || UA_PRESETS.some(([, v]) => v === current);
  const other = el("input", { type: "text", value: preset ? "" : current, placeholder: t("Exact User-Agent"), style: "margin-top:6px" });
  const sel = el("select", {},
    el("option", { value: "", text: t("Default (ClashMeta/1.18.0)"), selected: current === "" }),
    UA_PRESETS.map(([label, v]) => el("option", { value: v, text: t("{label}: {v}", { label, v }), selected: v === current })),
    el("option", { value: "__other__", text: t("Other…"), selected: !preset }));
  const sync = () => { other.hidden = sel.value !== "__other__"; };
  sel.onchange = () => { sync(); if (sel.value === "__other__") other.focus(); };
  sync();
  const box = el("div", {}, sel, other);
  Object.defineProperty(box, "value", { get: () => (sel.value === "__other__" ? other.value.trim() : sel.value) });
  return box;
}

const field = (label, input, hint) => el("label", { class: "field" }, el("span", { text: label }), input, hint ? el("span", { class: "hint", text: hint }) : null);

async function editProvider(p) {
  const f = {
    name: el("input", { type: "text", value: p ? p.name : "", placeholder: "ALPHA", required: true }),
    url: el("input", { type: "url", value: "", placeholder: p ? t("Current: {urlMasked}", { urlMasked: p.urlMasked }) : "https://…", required: !p }),
    prefix: el("input", { type: "text", value: p ? p.prefix : "", placeholder: "AL", required: true }),
    userAgent: uaPicker(p ? p.userAgent : ""),
    renameFile: el("select", {}, el("option", { value: "", text: t("None (clean-up only)") }),
      provState.renameFiles.map(r => el("option", { value: r, text: r, selected: p && p.renameFile === r }))),
    testUrl: el("input", { type: "url", value: p ? p.testUrl : "", placeholder: t("Template default") }),
    testInterval: el("input", { type: "text", value: p ? p.testInterval : "", placeholder: t("Template default, e.g. 300,5,50") })
  };
  if (p && p.renameFile && !provState.renameFiles.includes(p.renameFile)) {
    f.renameFile.append(el("option", { value: p.renameFile, text: p.renameFile + " " + t("(missing)"), selected: true }));
  }
  const body = el("div", {},
    field(t("Name"), f.name, t("Capital letters, digits, _ and -. Also the debug route /provider/NAME.")),
    field(t("Subscription URL"), f.url, p ? t("Leave empty to keep the current URL. It holds your token and is never shown in full.") : t("Holds your token. It is never shown in full again.")),
    field(t("Prefix"), f.prefix, t("Every node name gets [PREFIX] at the end; groups in the template filter on it.")),
    field(t("User-Agent"), f.userAgent, t("Some providers send different servers depending on the app, for example only VLESS-Reality servers to v2rayNG.")),
    field(t("Rename file"), f.renameFile),
    el("details", { style: "margin-top:4px" },
      el("summary", { class: "muted", style: "cursor:pointer", text: t("Provider group health check (optional)") }),
      el("p", { class: "muted", style: "margin:8px 0", text: t("Every active provider gets its own url-test group. Leave these empty to use the defaults from Server groups.") }),
      field(t("Test URL"), f.testUrl),
      field(t("Interval, timeout, tolerance"), f.testInterval, t("Seconds, seconds, milliseconds. Example: 300,5,50"))));
  if (!(await dialog(p ? t("Edit {name}", { name: p.name }) : t("Add provider"), body, { okText: p ? t("Save provider") : t("Add provider") }))) return;
  const data = { url: f.url.value, prefix: f.prefix.value, userAgent: f.userAgent.value, renameFile: f.renameFile.value,
    testUrl: f.testUrl.value, testInterval: f.testInterval.value };
  try {
    if (p) await api("PUT", `providers/${enc(p.name)}`, { ...data, newName: f.name.value });
    else await api("POST", "providers", { ...data, name: f.name.value });
    toast(p ? t("Provider saved") : t("Provider added"));
    if (p && p.prefix !== f.prefix.value.trim()) toast(t("Prefix changed: check the template groups that filter on [{prefix}]", { prefix: p.prefix }), "warn");
    loaders.providers();
  } catch (e) { fail(e); }
}
$("#prov-add").onclick = () => editProvider(null);
$("#prov-history").onclick = () => showHistory("providers", "providers.yaml", loaders.providers);

async function deleteProvider(name) {
  if (!(await confirmBox(t("Delete {name}? Its group disappears and every rule group stops offering it. The cache stays on disk; providers.yaml and the template are backed up first.", { name }), { title: t("Delete provider"), okText: t("Delete"), danger: true }))) return;
  try {
    const r = await api("DELETE", `providers/${enc(name)}`);
    toast(`${name} deleted` + (r.templateChanged ? t("; template references removed") : ""));
    loaders.providers();
  } catch (e) { fail(e); }
}

/* =========================================================
 * NODE NAMES: rename files + flag emoji
 * ======================================================= */
let renLoaded = null;
let renState = { files: [], providers: [], starters: [] };
let namesSeg = "rename";

$("#names-seg").addEventListener("click", e => {
  const s = e.target.dataset.seg;
  if (!s) return;
  namesSeg = s;
  document.querySelectorAll("#names-seg button").forEach(b => b.classList.toggle("on", b.dataset.seg === s));
  $("#names-rename").hidden = s !== "rename";
  $("#names-emoji").hidden = s !== "emoji";
  if (s === "emoji") loadEmoji();
});

loaders.names = async () => {
  if (namesSeg === "emoji") return loadEmoji();
  try { renState = await api("GET", "rename"); } catch (e) { return fail(e); }
  const sel = $("#ren-file");
  // the URL decides: #/names/<file>, or the first file
  const want = (routeParam && renState.files.some(f => f.name === routeParam) && routeParam) || (renState.files[0] && renState.files[0].name);
  sel.replaceChildren(...renState.files.map(f => el("option", { value: f.name, selected: f.name === want, text: f.name + (f.usedBy.length ? `  (${f.usedBy.join(", ")})` : ("  " + t("(not used)"))) })));
  for (const id of ["#ren-save", "#ren-history", "#ren-delete", "#ren-move"]) $(id).disabled = !renState.files.length;
  if (!renState.files.length) {
    $("#ren-text").value = "";
    $("#ren-preview").replaceChildren(el("div", { class: "empty", style: "margin:16px;display:block" }, el("h3", { text: t("No rename files") }), el("p", { text: t("Create one with New file.") })));
    return;
  }
  if (sel.value !== renLoaded) await loadRename(sel.value);
  else preview();
};

function fillProviderPicker() {
  const f = renState.files.find(x => x.name === renLoaded);
  const using = f ? f.usedBy : [];
  const sel = $("#ren-provider");
  const prev = sel.value;
  const ordered = [...renState.providers].sort((a, b) => (using.includes(b.name) - using.includes(a.name)));
  sel.replaceChildren(...ordered.map(p => el("option", { value: p.name, text: p.name + (using.includes(p.name) ? "" : ("  " + t("(uses another file)"))) + (p.enabled ? "" : " · " + t("inactive")) })));
  if (prev && ordered.some(p => p.name === prev) && using.includes(prev)) sel.value = prev;
  $("#ren-usedby").textContent = using.length
    ? t("Used by {join}. The preview runs the same steps as /sub on the cached servers of the provider you pick.", { join: using.join(", ") })
    : t("No provider uses this file yet; assign it on the Providers page. The preview shows what it would do.");
}

async function loadRename(file) {
  try {
    const r = await api("GET", `file/rename/${enc(file)}`);
    $("#ren-text").value = r.content;
    renLoaded = file;
    fillProviderPicker();
    showRenameValidation(r.validation);
    preview();
  } catch (e) { fail(e); }
}
$("#ren-file").onchange = e => navigate("names", e.target.value);
$("#ren-provider").onchange = () => preview();

function showRenameValidation(v) {
  const box = $("#ren-valid");
  const items = [...v.errors.map(m => el("div", { class: "err", text: tm(m) })), ...v.warnings.filter(m => !/Old format/.test(m)).map(m => el("div", { class: "warn", text: tm(m) }))];
  box.replaceChildren(...items);
  const lg = $("#ren-legacy");
  lg.hidden = !v.legacy;
  if (v.legacy) {
    lg.replaceChildren(el("div", { class: "warn" }, (t("This file uses the old format. It still works; convert it to the new format to get sections, quoting and line-level checks.") + " "),
      el("button", { class: "btn ghost small", type: "button", onclick: async () => {
        try { $("#ren-text").value = (await api("POST", "rename/convert", { content: $("#ren-text").value })).content; toast(t("Converted. Review it, then Save.")); preview(); }
        catch (e) { fail(e); }
      } }, t("Convert now"))));
  }
}

let pvTimer;
function preview() {
  clearTimeout(pvTimer);
  pvTimer = setTimeout(async () => {
    const provider = $("#ren-provider").value;
    if (!provider) return;
    try {
      const r = await api("POST", "rename/preview", { provider, content: $("#ren-text").value });
      showRenameValidation({ errors: r.errors.map(x => (x.line ? t("Line {line}: {message}", { line: x.line, message: tm(x.message) }) : tm(x.message))), warnings: r.warnings.filter(x => x.line != null || !/^Old format/.test(x.message)).map(x => (x.line ? t("Line {line}: {message}", { line: x.line, message: tm(x.message) }) : tm(x.message))), legacy: r.legacy });
      drawLeftovers(r.leftovers);
      const onlyChanged = $("#ren-changed").checked;
      const showDropped = $("#ren-dropped").checked;
      const q = $("#ren-filter").value.toLowerCase();
      const sent = r.rows.filter(x => x.final).length;
      const rows = r.rows.filter(x => (showDropped || x.final) && (!onlyChanged || x.original !== (x.final || x.renamed)) &&
        (!q || (x.original + " " + (x.final || x.renamed)).toLowerCase().includes(q)));
      $("#ren-preview").replaceChildren(
        el("div", { class: "head" }, el("span", { text: t("Original ({n})", { n: r.rows.length }) }), el("span", { text: t("Name in /sub ({sent} sent{x})", { sent, x: r.inactive ? t(", provider inactive") : "" }) })),
        ...rows.map(x => x.final
          ? el("div", { class: x.original !== x.final ? "changed" : "" }, el("span", { text: x.original }), el("span", { text: x.final }))
          : el("div", { class: "dropped" }, el("span", { text: x.original }), el("span", {}, el("span", { class: "badge", text: t("not sent") }), " ", el("span", { class: "muted", text: x.reason })))),
        rows.length ? null : el("div", { class: "muted", style: "display:block;padding:14px 18px", text: r.rows.length ? t("Nothing matches the filters.") : t("No cached servers for this provider yet. Fetch it on the Providers page.") }));
    } catch (e) { fail(e); }
  }, 250);
}
["#ren-text", "#ren-filter"].forEach(s => $(s).addEventListener("input", preview));
$("#ren-changed").onchange = preview;
$("#ren-dropped").onchange = preview;

/** Untranslated Chinese words left in names, with a one-click rule stub. */
function drawLeftovers(list) {
  const box = $("#ren-left");
  box.hidden = !list.length;
  if (!list.length) return;
  box.replaceChildren(el("div", { class: "ren-left-head" }, el("b", { text: t("{plural} left untranslated", { plural: plural(list.length, "word") }) }), el("span", { class: "muted", text: (" " + t("Add a rule, then type the translation after =>.")) })),
    el("div", { class: "row" }, list.slice(0, 30).map(w => el("button", { class: "chip-btn", type: "button", title: t("Add \"{text} => \" to [translate]", { text: w.text }), onclick: () => addTranslate(w.text) },
      w.text, el("span", { class: "muted", text: (" " + t("×{count}", { count: w.count })) }), icon("plus")))));
}

function addTranslate(word) {
  const ta = $("#ren-text");
  let text = ta.value;
  const line = `${word} => `;
  let pos;
  const m = /^\[translate\][^\n]*\n/m.exec(text);
  if (m) { pos = m.index + m[0].length; text = text.slice(0, pos) + line + "\n" + text.slice(pos); }
  else { text = `[translate]\n${line}\n\n` + text; pos = "[translate]\n".length; }
  ta.value = text;
  ta.focus();
  ta.setSelectionRange(pos + line.length, pos + line.length);
  toast(t("Added \"{word} =>\". Type the translation and save.", { word }));
}

$("#ren-save").onclick = async () => {
  if (!renLoaded) return;
  const save = async force => {
    try {
      toast(savedMsg(await api("PUT", `file/rename/${enc(renLoaded)}`, { content: $("#ren-text").value, force })));
    } catch (e) {
      if (e.status === 422) {
        showRenameValidation(e.data.validation);
        if (await confirmBox(t("The file has errors; lines with errors are ignored. Save anyway?"), { okText: t("Save anyway") })) return save(true);
      } else fail(e);
    }
  };
  save(false);
};
$("#ren-history").onclick = () => renLoaded && showHistory("rename", renLoaded, () => { const f = renLoaded; renLoaded = null; loadRename(f); });

/** Text input with a fixed suffix (the extension is added by SubconverterHub). */
function suffixInput(suffix, attrs) {
  const input = el("input", { type: "text", ...attrs });
  const box = el("div", { class: "suffix-field" }, input, el("span", { text: suffix }));
  Object.defineProperty(box, "value", { get: () => input.value.trim().replace(new RegExp(suffix.replace(".", "\\.") + "$", "i"), "") });
  return box;
}

$("#ren-new").onclick = async () => {
  const name = suffixInput(".txt", { placeholder: "my_rules", required: true });
  const from = el("select", {}, renState.starters.map(s => el("option", { value: s, text: s === "blank" ? t("Blank, with comments that explain the format") : t("Copy of {s}", { s }) })));
  if (!(await dialog(t("New rename file"), el("div", {}, field(t("File name"), name), field(t("Start from"), from)), { okText: t("Create file") }))) return;
  if (!name.value) return;
  const file = name.value + ".txt";
  try {
    const { content } = await api("GET", `rename/starter/${enc(from.value)}`);
    await api("PUT", `file/rename/${enc(file)}`, { content, createOnly: true, force: true });
    renLoaded = file;
    await loaders.names();
    toast(`${file} created`);
  } catch (e) { fail(e); }
};

$("#ren-move").onclick = async () => {
  if (!renLoaded) return;
  const name = suffixInput(".txt", { value: renLoaded.replace(/\.txt$/, ""), required: true });
  if (!(await dialog(t("Rename {renLoaded}", { renLoaded }), el("div", {}, field(t("New name"), name, t("Providers that use this file are updated.")), null), { okText: t("Rename") }))) return;
  try {
    const r = await api("POST", `rename/${enc(renLoaded)}/move`, { to: name.value });
    renLoaded = r.name;
    toast(t("Renamed to {name}", { name: r.name }) + (r.providers.length ? t("; updated {join}", { join: r.providers.join(", ") }) : ""));
    loaders.names();
  } catch (e) { fail(e); }
};

$("#ren-delete").onclick = async () => {
  if (!renLoaded || !(await confirmBox(t("Delete {renLoaded}? A backup is kept.", { renLoaded }), { title: t("Delete rename file"), okText: t("Delete"), danger: true }))) return;
  try { await api("DELETE", `file/rename/${enc(renLoaded)}`); toast(`${renLoaded} deleted`); renLoaded = null; loaders.names(); } catch (e) { fail(e); }
};

$("#ren-howto").onclick = () => {
  const ex = (code, text) => el("div", { class: "howto-ex" }, el("pre", { text: code }), el("p", { class: "muted", text }));
  dialog(t("How to write rename rules"), el("div", { class: "howto" },
    el("p", {}, ...tx("A rename file has sections. Each line is one rule; {hash} starts a comment. Rules run in this order: translate and remove together, then replace, then clean-up.", { hash: el("code", { text: "#" }) })),
    el("h3", { text: t("[translate]  turn aliases into one name") }),
    ex("[translate]\n日本 | 东京 | JP => Japan\nUnited States | 美国 => USA", t("One pass over the name; the longest alias wins, so 印度尼西亚 is never cut into 印度. The order of lines does not matter, and a translation is never translated again.")),
    el("h3", { text: t("[remove]  delete words and tags") }),
    ex("[remove]\nIEPL | BGP | 专线\n\"[PRO]\" | \"(Recommended)\"", t("Put tags with brackets or spaces in quotes.")),
    el("h3", { text: t("[replace]  anything else, in order") }),
    ex("[replace]\n\"Hong Kong\" => \"HK\"\n/(\\d+)x$/i => \"$1 x\"", t("Literal text, or a regular expression between slashes with $1 for groups.")),
    el("h3", { text: t("[options]") }),
    ex("[options]\nseparators = \"_|\"\ndedupe = tags", t("separators become spaces. dedupe = tags drops words that only repeat a [tag]: \"[Japan] Japan 01\" becomes \"[Japan] 01\". Use dedupe = off to keep them.")),
    el("h3", { text: t("How matching works") }),
    el("ul", {},
      el("li", {}, t("Chinese text matches anywhere in a name.")),
      el("li", {}, ...tx("Latin text matches whole words only and ignores case: {example} changes \"US 01\" but not \"USB\" or \"Russia\".", { example: el("code", { text: "US => USA" }) })),
      el("li", {}, ...tx("Translations get spaces where they touch letters or digits: {example} becomes \"9 Los Angeles 1\".", { example: el("code", { text: "中转9洛杉矶1" }) })),
      el("li", {}, t("After renaming, SubconverterHub adds [PREFIX], the flag emoji and numbers duplicates. The preview shows that final name, exactly as /sub sends it.")))
  ), { hideOk: true, wide: true });
};

async function loadEmoji() {
  try { $("#emoji-text").value = (await api("GET", "file/emoji/emoji.txt")).content; } catch (e) { fail(e); }
}
$("#emoji-save").onclick = async () => {
  try { toast(savedMsg(await api("PUT", "file/emoji/emoji.txt", { content: $("#emoji-text").value }))); } catch (e) { fail(e); }
};
$("#emoji-history").onclick = () => showHistory("emoji", "emoji.txt", loadEmoji);

/* =========================================================
 * RULE LISTS
 * ======================================================= */
let listFiles = [];
let listOpen = null;
let listMode = "assisted";
let listText = "";
const ASSISTED_LIMIT = 600;

loaders.lists = async () => {
  try { listFiles = (await api("GET", "lists")).files; } catch (e) { return fail(e); }
  renderLists();
  loadRemote();
  const want = routeParam || routeQuery.get("list");
  if (want && listFiles.some(f => f.name === want)) await openList(want, want === listOpen);
  else closeListEditor();
};
function renderLists() {
  const q = $("#list-filter").value.toLowerCase();
  const kind = $("#list-kind").value;
  const shown = listFiles.filter(f => (!q || f.name.toLowerCase().includes(q)) && (!kind || f.kind === kind));
  $("#list-body").replaceChildren(...(shown.length ? shown.map(f =>
    el("tr", { class: f.name === listOpen ? "sel" : "", tabindex: 0, onclick: () => navigate("lists", f.name), onkeydown: e => { if (e.key === "Enter") navigate("lists", f.name); } },
      el("td", {},
        el("div", { class: "mono" }, f.name),
        el("div", { class: "row", style: "gap:6px;margin-top:4px" },
          f.kind === "builtin" ? el("span", { class: "badge accent", title: f.builtin.url, text: t("Built-in") }) : el("span", { class: "badge", text: t("Custom") }),
          f.kind === "builtin" && f.builtin.error ? el("span", { class: "badge warn", title: f.builtin.error, text: t("update failed") }) : null,
          f.endOfOrder ? el("span", { class: "badge", title: t("At the end of the order: IP rules without no-resolve are fine here"), text: t("end") }) : null)),
      el("td", { class: "num", text: f.rules }),
      el("td", { class: "nowrap" },
        f.errors ? el("span", { class: "badge err", text: plural(f.errors, "error") }) : null, " ",
        f.warnings ? el("span", { class: "badge warn", text: plural(f.warnings, "warning") }) : null,
        !f.errors && !f.warnings ? el("span", { class: "badge ok", text: t("OK") }) : null),
      el("td", { class: "used-by", text: f.usedBy.join(", ") || t("Not used") })))
    : [el("tr", {}, el("td", { colspan: 4, class: "muted", text: listFiles.length ? t("No list matches the filter.") : t("No rule lists yet.") }))]));
}
$("#list-filter").oninput = renderLists;
$("#list-kind").onchange = renderLists;

async function openList(name, keepMode) {
  try {
    const r = await api("GET", `file/list/${enc(name)}`);
    const f = listFiles.find(x => x.name === name) || {};
    listOpen = name;
    listText = r.content;
    $("#list-editor").hidden = false;
    $("#list-empty").hidden = true;
    if (f.kind === "builtin") renderBuiltinEditor(f, r);
    else {
      if (!keepMode) listMode = (r.content.split("\n").length > ASSISTED_LIMIT) ? "raw" : "assisted";
      renderCustomEditor(f, r.validation);
    }
    renderLists();
  } catch (e) { fail(e); }
}

function closeListEditor() {
  listOpen = null;
  $("#list-editor").hidden = true;
  $("#list-empty").hidden = false;
  renderLists();
}
const closeListBtn = () => el("button", { class: "btn quiet small icon", type: "button", title: t("Close (Esc)"), "aria-label": t("Close the list"), onclick: () => closeDetail("lists") }, icon("close"));

/* ---------- built-in (upstream) list ---------- */
function renderBuiltinEditor(f, r) {
  const m = f.builtin;
  const ch = m.lastChange;
  const box = $("#list-editor");
  box.replaceChildren(
    el("div", { class: "card-head" },
      el("h2", { class: "mono", text: f.name }), el("span", { class: "badge accent", text: t("Built-in") }),
      el("span", { class: "spacer" }),
      el("button", { class: "btn primary", type: "button", onclick: async e => {
        const b = e.currentTarget; b.disabled = true; b.replaceChildren(icon("refresh"), t("Updating…"));
        try {
          const u = await api("POST", `lists/${enc(f.name)}/update`, {});
          toast(u.error ? t("Update failed, the last copy is kept: {error}", { error: u.error }) : u.changed ? t("Updated: +{added} / −{removed} rules", { added: u.lastChange.added, removed: u.lastChange.removed }) : t("Already up to date"), u.error ? "warn" : undefined);
          loaders.lists();
        } catch (err) { fail(err); } finally { b.disabled = false; }
      } }, icon("refresh"), t("Update now")),
      menuButton([
        { icon: "list", label: t("History"), run: () => showHistory("list", f.name, () => openList(f.name)) },
        { icon: "edit", label: t("Detach and edit as custom"), run: async () => {
          if (!(await confirmBox(t("{name} stops updating from its source and becomes a custom list you can edit.", { name: f.name }), { title: t("Detach list"), okText: t("Detach") }))) return;
          try { await api("POST", `lists/${enc(f.name)}/detach`, {}); toast(t("{name} is now a custom list", { name: f.name })); listMode = "assisted"; await loaders.lists(); openList(f.name); } catch (e) { fail(e); }
        } },
        "-",
        { icon: "trash", label: t("Delete list"), danger: true, run: () => deleteList(f.name) }
      ], t("More actions for {name}", { name: f.name })), closeListBtn()),
    el("div", { class: "list-meta" },
      el("dl", { class: "facts" },
        el("dt", { text: t("Source") }), el("dd", {}, el("a", { href: m.url, target: "_blank", rel: "noopener noreferrer", text: m.url })),
        el("dt", { text: t("Rules") }), el("dd", { text: String(f.rules) }),
        el("dt", { text: t("Content updated") }), el("dd", { text: m.updatedAt ? `${fmtAge(Date.now() - m.updatedAt)} (${fmtDate(m.updatedAt)})` : t("never") }),
        el("dt", { text: t("Last check") }), el("dd", {}, m.checkedAt ? fmtAge(Date.now() - m.checkedAt) : t("never"),
          m.error ? el("div", { class: "rowwarn err", text: tm(m.error) }) : m.source && m.source !== m.url ? el("div", { class: "muted", text: t("via {host}", { host: new URL(m.source).host }) }) : null),
        el("dt", { text: t("Used by") }), el("dd", { text: f.usedBy.join(", ") || t("No ruleset yet") })),
      ch ? el("details", { class: "notes", style: "margin-top:12px" },
        el("summary", {}, t("Last change {fmtAge}: +{added} added, −{removed} removed", { fmtAge: fmtAge(Date.now() - ch.at), added: ch.added, removed: ch.removed })),
        el("ul", {}, ch.addedSample.map(x => el("li", {}, el("span", { class: "badge ok", text: "+" }), el("span", { class: "mono", text: x }))),
          ch.removedSample.map(x => el("li", {}, el("span", { class: "badge err", text: "−" }), el("span", { class: "mono", text: x }))))) : null),
    el("textarea", { id: "list-ro", class: "code tall bare", readonly: true, spellcheck: "false", "aria-label": t("List content (read-only)") }, r.content),
    el("div", { class: "messages pad" }, r.validation.errors.map(x => messageEl("err", x, n => selectLine($("#list-ro"), n))),
      r.validation.warnings.slice(0, 50).map(x => messageEl("warn", x, n => selectLine($("#list-ro"), n))),
      r.validation.warnings.length > 50 ? el("p", { class: "muted", text: t("{n} more warnings not shown", { n: r.validation.warnings.length - 50 }) }) : null));
}

/* ---------- custom list: assisted table or raw text ---------- */
const TYPE_NAMES = HubShared.LIST_TYPES.map(([t]) => t);

function parseListRows(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").map(line => {
    const t = line.trim();
    if (!t || /^(#|;|\/\/)/.test(t)) return { kind: "text", text: line };
    const parts = t.split(",").map(s => s.trim());
    return { kind: "rule", type: parts[0].toUpperCase(), value: parts[1] || "", opts: parts.slice(2) };
  });
}
function serializeRows(rows) {
  return rows.map(r => (r.kind === "text" ? r.text : [r.type, r.value.trim(), ...r.opts].filter((x, i) => i < 2 || x).join(","))).join("\n") + "\n";
}

function renderCustomEditor(f, validation) {
  const box = $("#list-editor");
  const seg = el("div", { class: "seg small-seg", role: "tablist" },
    ["assisted", "raw"].map(m => el("button", { type: "button", class: listMode === m ? "on" : "", onclick: () => switchMode(m) }, m === "assisted" ? t("Assisted") : t("Raw text"))));
  const body = el("div", { id: "list-body-editor" });
  box.replaceChildren(
    el("div", { class: "card-head" },
      el("h2", { class: "mono", text: f.name }), el("span", { class: "badge", text: t("Custom") }), seg,
      el("span", { class: "spacer" }),
      el("button", { class: "btn primary", type: "button", onclick: () => saveList(false) }, t("Save")),
      menuButton([
        { icon: "list", label: t("History"), run: () => showHistory("list", f.name, () => openList(f.name)) },
        { icon: "layers", label: t("Make it built-in (from a source)"), run: () => attachDialog(f.name) },
        "-",
        { icon: "trash", label: t("Delete list"), danger: true, run: () => deleteList(f.name) }
      ], t("More actions for {name}", { name: f.name })), closeListBtn()),
    body,
    el("div", { id: "list-valid", class: "messages pad" }));
  lastListValidation = null;
  drawCustomBody();
  if (validation) showListValidation(validation);
}

let lastListValidation = null;
/** Validator messages under the custom list editor, and a mark on each table row they name. */
function showListValidation(v) {
  lastListValidation = v;
  showValidation($("#list-valid"), v, gotoListLine);
  markListRows();
}
function markListRows() {
  for (const tr of document.querySelectorAll("#list-body-editor tr.flagged")) {
    tr.classList.remove("flagged", "flagged-err");
    if (tr._recheck) tr._recheck();
  }
  const v = lastListValidation;
  if (!v || listMode !== "assisted") return;
  const msgs = [...v.errors.map(m => [m, true]), ...v.warnings.map(m => [m, false])];
  for (const [m, err] of msgs) {
    const n = lineOf(m);
    const tr = n && document.querySelector(`#list-body-editor tr[data-line="${n}"]`);
    if (!tr || (tr.classList.contains("flagged-err") && !err)) continue;
    tr.classList.add("flagged");
    if (err) tr.classList.add("flagged-err");
    const cell = tr.querySelector(".row-msg");
    if (cell) cell.replaceChildren(el("span", { class: "rowwarn" + (err ? " err" : ""), title: tm(m), text: err ? t("Error") : t("Warning") }));
  }
}

/** Shows line n of the open custom list: the table row in Assisted mode, else the line in Raw text. */
function gotoListLine(n) {
  if (listMode === "assisted") {
    const tr = document.querySelector(`#list-body-editor tr[data-line="${n}"]`);
    if (tr) {
      tr.scrollIntoView({ block: "center", behavior: "smooth" });
      tr.classList.remove("flash"); void tr.offsetWidth; tr.classList.add("flash");
      const inp = tr.querySelector("input[type=text]"); if (inp) inp.focus({ preventScroll: true });
      return;
    }
    switchMode("raw");
  }
  const ta = $("#list-raw"); if (ta) selectLine(ta, n);
}

function switchMode(m) {
  if (m === listMode) return;
  if (listMode === "raw") listText = $("#list-raw").value;
  listMode = m;
  renderCustomEditor(listFiles.find(x => x.name === listOpen) || { name: listOpen }, null);
  validateNow();
}

function drawCustomBody() {
  const body = $("#list-body-editor");
  if (listMode === "raw") {
    const ta = el("textarea", { id: "list-raw", class: "code tall bare", spellcheck: "false", "aria-label": t("List content") });
    ta.value = listText;
    ta.addEventListener("input", () => { listText = ta.value; validateSoon(); });
    body.replaceChildren(ta);
    return;
  }
  const rows = parseListRows(listText);
  const ruleCount = rows.filter(r => r.kind === "rule").length;
  const seen = new Map();
  rows.forEach((r, i) => { if (r.kind === "rule") { const k = r.type + "," + r.value.toLowerCase(); seen.set(k, (seen.get(k) || []).concat(i)); } });
  const commit = () => { listText = serializeRows(rows); validateSoon(); };
  const tbody = el("tbody");
  const limit = Math.min(rows.length, ASSISTED_LIMIT);
  for (let i = 0; i < limit; i++) {
    const r = rows[i];
    if (r.kind === "text") {
      tbody.append(el("tr", { class: "note-row", "data-line": i + 1 }, el("td", { colspan: 4 },
        el("input", { type: "text", class: "mono note-input", value: r.text, placeholder: t("(empty line)"), "aria-label": t("Comment"), oninput: e => { r.text = e.target.value; commit(); } }))));
      continue;
    }
    const dup = (seen.get(r.type + "," + r.value.toLowerCase()) || []).length > 1;
    const problemCell = el("td", { class: "row-msg" });
    const showProblem = () => {
      const known = TYPE_NAMES.includes(r.type);
      const p = !known ? t("{type} is not a Mihomo list rule; it is left out of the config", { type: r.type }) : HubShared.ruleValueProblem(r.type, r.value);
      problemCell.replaceChildren(p ? el("span", { class: "rowwarn err", text: p }) : dup ? el("span", { class: "rowwarn", text: t("Duplicate") }) : el("span", { class: "ok-dot", title: t("Valid") }));
    };
    const typeSel = el("select", { "aria-label": t("Rule type"), onchange: e => { r.type = e.target.value; if (!HubShared.NO_RESOLVE_TYPES.includes(r.type)) r.opts = r.opts.filter(o => o !== "no-resolve"); commit(); drawCustomBody(); } },
      (TYPE_NAMES.includes(r.type) ? [] : [el("option", { value: r.type, text: r.type + (" " + t("(not supported)")), selected: true })]),
      HubShared.LIST_TYPES.map(([t, d]) => el("option", { value: t, text: t, title: d, selected: t === r.type })));
    const nr = HubShared.NO_RESOLVE_TYPES.includes(r.type)
      ? el("label", { class: "check", title: t("Match without resolving the domain first") }, el("input", { type: "checkbox", checked: r.opts.includes("no-resolve"), onchange: e => { r.opts = r.opts.filter(o => o !== "no-resolve"); if (e.target.checked) r.opts.push("no-resolve"); commit(); } }), "no-resolve")
      : el("span");
    const value = el("input", { type: "text", class: "mono", value: r.value, placeholder: (HubShared.LIST_TYPES.find(([t]) => t === r.type) || [, ""])[1], "aria-label": t("Value"),
      oninput: e => { r.value = e.target.value; commit(); showProblem(); } });
    tbody.append(el("tr", { class: dup ? "dup" : "", "data-line": i + 1 },
      el("td", {}, typeSel),
      el("td", {}, el("div", { class: "row", style: "flex-wrap:nowrap" }, value, nr)),
      problemCell,
      el("td", { class: "right" }, el("button", { class: "btn quiet small icon", type: "button", title: t("Remove rule"), "aria-label": t("Remove rule"), onclick: () => { rows.splice(i, 1); commit(); drawCustomBody(); } }, icon("trash")))));
    showProblem();
    tbody.lastChild._recheck = showProblem;
  }
  const addRow = () => { rows.push({ kind: "rule", type: "DOMAIN-SUFFIX", value: "", opts: [] }); commit(); drawCustomBody(); const inputs = body.querySelectorAll("tbody tr:last-child input[type=text]"); if (inputs.length) inputs[inputs.length - 1].focus(); };
  body.replaceChildren(
    el("div", { class: "assist-bar" },
      el("span", { class: "muted", text: plural(ruleCount, "rule") + (rows.length > limit ? " · " + t("Showing the first {limit} lines; use Raw text for the rest.", { limit }) : "") }),
      el("span", { class: "spacer" }),
      el("button", { class: "btn ghost small", type: "button", onclick: () => { rows.push({ kind: "text", text: "# " }); commit(); drawCustomBody(); } }, t("Add comment")),
      el("button", { class: "btn ghost small", type: "button", onclick: addRow }, icon("plus"), t("Add rule"))),
    el("div", { class: "assist-wrap" }, el("table", { class: "table compact assist" },
      el("thead", {}, el("tr", {}, el("th", { text: t("Type") }), el("th", { text: t("Value") }), el("th", { text: t("Check") }), el("th", {}))), tbody)));
  markListRows();
}

let lvTimer;
function validateSoon() { clearTimeout(lvTimer); lvTimer = setTimeout(validateNow, 400); }
async function validateNow() {
  const v = await api("POST", "lists/validate", { name: listOpen, content: listMode === "raw" ? $("#list-raw").value : listText }).catch(fail);
  if (v && $("#list-valid")) showListValidation(v);
}

async function saveList(force) {
  if (listMode === "raw") listText = $("#list-raw").value;
  try {
    const r = await api("PUT", `file/list/${enc(listOpen)}`, { content: listText, force });
    toast(savedMsg(r)); showListValidation(r.validation);
    listFiles = (await api("GET", "lists")).files; renderLists();
  } catch (e) {
    if (e.status === 422) {
      showListValidation(e.data.validation);
      if (await confirmBox(t("The list has errors; those lines are left out of the config. Save anyway?"), { okText: t("Save anyway") })) return saveList(true);
    } else fail(e);
  }
}

async function deleteList(name) {
  if (!(await confirmBox(t("Delete {name}? A backup is kept.", { name }), { title: t("Delete rule list"), okText: t("Delete"), danger: true }))) return;
  try {
    await api("DELETE", `file/list/${enc(name)}`);
    toast(`${name} deleted`);
    navigate("lists");
  } catch (e) { fail(e); }
}

/* ---------- catalog picker ---------- */
let catalog = null;
async function catalogPicker(onPick) {
  if (!catalog) catalog = await api("GET", "catalog");
  const search = el("input", { type: "search", placeholder: t("Search 800+ lists: Netflix, Telegram, OpenAI…"), "aria-label": t("Search the catalog") });
  const results = el("div", { class: "catalog-results", role: "listbox" });
  const preview = el("div", { class: "catalog-preview muted", text: t("Pick a list to preview it, or paste a raw list URL below.") });
  const urlInput = el("input", { type: "url", placeholder: t("https://… raw list URL"), "aria-label": t("Raw list URL") });
  let picked = null;
  const pick = async (entry, url) => {
    picked = { url, entry };
    onPick(picked);
    [...results.children].forEach(c => c.classList.toggle("on", entry && c.dataset.id === entry.id));
    preview.replaceChildren(el("span", { class: "muted", text: t("Downloading a preview…") }));
    try {
      const pv = await api("POST", "catalog/preview", { url });
      if (!picked || picked.url !== url) return;
      preview.replaceChildren(el("div", { class: "row", style: "margin-bottom:6px" }, el("b", { text: t("{lines} rules", { lines: pv.lines }) }), el("span", { class: "muted", text: t("via {host}", { host: new URL(pv.source).host }) })),
        el("pre", { text: pv.sample.join("\n") + (pv.lines > pv.sample.length ? "\n… " + t("{n} more", { n: pv.lines - pv.sample.length }) : "") }));
    } catch (e) { preview.replaceChildren(el("div", { class: "rowwarn err", text: e.message })); }
  };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const hits = catalog.entries.filter(e => !q || e.name.toLowerCase().includes(q) || e.group.toLowerCase().includes(q)).slice(0, 60);
    results.replaceChildren(...hits.map(e => el("button", { type: "button", class: "catalog-item" + (picked && picked.entry && picked.entry.id === e.id ? " on" : ""), "data-id": e.id, onclick: () => pick(e, e.url) },
      el("b", { text: e.name }), el("span", { class: "muted", text: t("{group} · {lines} rules", { group: e.group, lines: e.lines }) }))));
    if (!hits.length) results.append(el("div", { class: "muted", style: "padding:10px", text: t("No list matches. Paste a raw URL below instead.") }));
  };
  search.oninput = draw;
  urlInput.onchange = () => { if (urlInput.value.trim()) pick(null, urlInput.value.trim()); };
  draw();
  return el("div", { class: "catalog" }, search, el("div", { class: "catalog-cols" }, results, preview), field(t("Or a raw list URL"), urlInput));
}

$("#list-new").onclick = async () => {
  let kind = "catalog";
  let picked = null;
  const name = suffixInput(".list", { placeholder: "streaming", required: true });
  const segBox = el("div", { class: "seg", role: "tablist" });
  const body = el("div");
  const picker = await catalogPicker(pk => { picked = pk; if (pk.entry && !name.querySelector("input").value) name.querySelector("input").value = pk.entry.name; });
  const custom = el("p", { class: "muted", text: t("An empty list you write yourself, in the assisted table or as text.") });
  const drawSeg = () => {
    segBox.replaceChildren(...[["catalog", t("From a source (built-in)")], ["custom", t("Custom")]].map(([k, label]) => el("button", { type: "button", class: kind === k ? "on" : "", onclick: () => { kind = k; drawSeg(); } }, label)));
    body.replaceChildren(kind === "catalog" ? picker : custom);
  };
  drawSeg();
  const ok = await dialog(t("New rule list"), el("div", {}, segBox, field(t("Name"), name, t("Used as the rule-provider name; .list is added for you.")), body), { okText: t("Create list"), wide: true });
  if (!ok || !name.value) return;
  const file = name.value + ".list";
  try {
    if (kind === "catalog") {
      if (!picked) return toast(t("Pick a list from the catalog or paste a URL"), "err");
      await api("POST", "lists/builtin", { name: name.value, url: picked.url });
      toast(t("{file} created; it updates itself from its source", { file }));
    } else {
      await api("PUT", `file/list/${enc(file)}`, { content: `# ${name.value}\n`, createOnly: true });
      listMode = "assisted";
      toast(`${file} created`);
    }
    await loaders.lists();
    navigate("lists", file);
  } catch (e) { fail(e); }
};

async function attachDialog(file) {
  let picked = null;
  const picker = await catalogPicker(pk => { picked = pk; });
  if (!(await dialog(t("Make {file} built-in", { file }), el("div", {},
    el("p", { class: "muted", text: t("Pick the source this list was copied from. It is converted only if every rule in it is also in the source; otherwise you get the list of extra rules and nothing changes.") }), picker),
    { okText: t("Check and convert"), wide: true }))) return;
  if (!picked) return toast(t("Pick a source first"), "err");
  try {
    const r = await api("POST", `lists/${enc(file)}/attach`, { url: picked.url });
    if (r.attached) { toast(t("{file} is now built-in (+{added} / −{removed} rules from the source)", { file, added: r.change.added, removed: r.change.removed })); await loaders.lists(); openList(file); }
    else dialog(t("{file} has its own rules", { file }), el("div", {}, el("p", { text: t("{plural} in this list are not in the source, so it stays custom:", { plural: plural(r.localOnly.length, "rule") }) }), el("pre", { text: r.localOnly.slice(0, 50).join("\n") })), { hideOk: true });
  } catch (e) { fail(e); }
}

async function loadRemote() {
  const box = $("#remote-box");
  try {
    const { rulesets } = await api("GET", "remote");
    if (!rulesets.length) { box.replaceChildren(); return; }
    box.replaceChildren(el("div", { class: "card", style: "margin-top:16px" },
      el("div", { class: "row", style: "margin-bottom:8px" }, el("h2", { style: "margin:0", text: t("Remote rulesets in the template") }), el("span", { class: "spacer" }),
        el("button", { class: "btn ghost small", type: "button", onclick: async e => {
          e.target.disabled = true;
          try { const r = await api("POST", "remote/refresh"); const bad = r.results.filter(x => x.error).length; toast(bad ? t("{bad} could not be downloaded; the cached copies are kept", { bad }) : t("Remote rulesets refreshed"), bad ? "warn" : undefined); loadRemote(); }
          catch (err) { fail(err); } finally { e.target.disabled = false; }
        } }, t("Refresh now"))),
      el("p", { class: "muted", text: t("URLs used directly in the template. Downloaded by SubconverterHub once a day and served to the router from here.") }),
      rulesets.map(r => el("div", { style: "margin:6px 0" },
        el("span", { class: "badge " + (r.status === "error" ? "warn" : r.cached ? "ok" : "err"), text: r.status === "error" ? t("Stale") : r.cached ? t("Cached") : t("Missing") }), " ",
        el("span", { class: "mono", text: r.url }),
        el("span", { class: "cell-sub", text: r.time ? t("Downloaded {age}", { age: fmtAge(Date.now() - r.time) }) : t("Not downloaded yet") })))));
  } catch (e) { box.replaceChildren(); }
}

/* =========================================================
 * SETTINGS
 * ======================================================= */
loaders.settings = async () => {
  try {
    const [info, s] = await Promise.all([api("GET", "info"), api("GET", "settings")]);
    window.INFO = info;
    $("#pw-note").textContent = info.passwordFromEnv
      ? t("You are using the initial password from the ADMIN_PASS variable. Once you change it here, the new one is stored (hashed) in the data directory and ADMIN_PASS is ignored.")
      : t("The password is stored as a scrypt hash in settings.json. You will be asked to sign in again after changing it.");
    drawToken(s.subToken);
    $("#base-url").value = s.publicBaseUrl;
    $("#upd-hours").value = s.ruleUpdateHours;
    $("#lang-pick").value = s.language;
    $("#cfg-lang-pick").value = s.configLanguage;
    $("#keep-asn").checked = !!s.keepIpAsn;
    $("#cfg-lang-pick").dataset.current = s.configLanguage;
    window.GROUP_NAMES = s.groupNames;
    $("#base-url").placeholder = s.detectedBaseUrl;
    $("#about").replaceChildren(
      el("dt", { text: t("Version") }), el("dd", { text: info.version }),
      el("dt", { text: t("User") }), el("dd", { text: info.user }),
      el("dt", { text: t("Data directory") }), el("dd", { class: "mono", text: info.dataDir }),
      el("dt", { text: t("Backups kept") }), el("dd", { text: t("{backupKeep} per file", { backupKeep: info.backupKeep }) }),
      el("dt", { text: t("Cache is stale after") }), el("dd", { text: plural(info.staleDays, "day") }));
  } catch (e) { fail(e); }
};

function drawToken(token) {
  const set = async value => {
    try { const r = await api("PUT", "settings", { subToken: value }); drawToken(r.subToken); toast(r.subToken ? t("Token saved. Update the URL on the router.") : t("Token removed")); }
    catch (e) { fail(e); }
  };
  $("#token-box").replaceChildren(token
    ? el("div", {},
        el("p", {}, el("span", { class: "badge accent", text: t("Token required") })),
        el("div", { class: "url-strip", style: "margin-bottom:10px" }, el("code", { style: "font-size:13px;padding:8px 12px", text: token })),
        el("div", { class: "row" },
          el("button", { class: "btn ghost", type: "button", onclick: async () => { if (await confirmBox(t("The current URL stops working until you update it on the router."), { title: t("Generate a new token"), okText: t("Generate") })) set("generate"); } }, t("Generate new token")),
          el("button", { class: "btn ghost danger", type: "button", onclick: async () => { if (await confirmBox(t("Anyone on your network can then download the config."), { title: t("Remove the token"), okText: t("Remove"), danger: true })) set(""); } }, t("Remove token"))))
    : el("div", {},
        el("p", {}, el("span", { class: "badge", text: t("No token") })),
        el("button", { class: "btn ghost", type: "button", onclick: () => set("generate") }, t("Generate token"))));
}

$("#base-form").onsubmit = async e => {
  e.preventDefault();
  try { const r = await api("PUT", "settings", { publicBaseUrl: $("#base-url").value }); $("#base-url").value = r.publicBaseUrl; toast(r.publicBaseUrl ? t("Public address saved") : t("Using the request address again")); }
  catch (err) { fail(err); }
};

$("#upd-form").onsubmit = async e => {
  e.preventDefault();
  try { const r = await api("PUT", "settings", { ruleUpdateHours: $("#upd-hours").value }); $("#upd-hours").value = r.ruleUpdateHours; toast(t("Built-in lists are checked every {plural}", { plural: plural(r.ruleUpdateHours, "hour") })); }
  catch (err) { fail(err); }
};

$("#pw-form").onsubmit = async e => {
  e.preventDefault();
  const current = $("#pw-current").value, next = $("#pw-next").value;
  if (next !== $("#pw-repeat").value) return toast(t("The new passwords do not match"), "err");
  try {
    await api("POST", "password", { current, next });
    e.target.reset();
    toast(t("Password changed. Sign in again with the new password."));
    setTimeout(() => location.reload(), 1500);
  } catch (err) { fail(err); }
};

/* ---------- start ---------- */
window.INFO = null;
api("GET", "info").then(i => {
  window.INFO = i;
  $("#side-foot").textContent = t("SubconverterHub {version}", { version: i.version });
}).catch(() => {});
// template.js registers its loaders after this file runs
/* =========================================================
 * BACKUP & RESTORE
 * ======================================================= */
const b64utf8 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
async function backupCall(url, body, passphrase) {
  const res = await fetch("api/" + url, {
    method: "POST",
    headers: Object.assign({ "content-type": "application/octet-stream", "x-sch": "1", "x-sch-lang": I18N.getLang() }, passphrase ? { "x-backup-passphrase": b64utf8(passphrase) } : {}),
    body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `${res.status} ${res.statusText}`), { data, status: res.status });
  return data;
}
function saveBlob(blob, name) {
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function isEncryptedFile(file) {
  const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  return new TextDecoder().decode(head) === "SCHUBENC01";
}

/** Preview a backup, confirm, restore. `source` is a File, or { snapshot: name }. */
async function restoreFlow(source, passphrase) {
  const isSnap = !!(source && source.snapshot);
  let pv = null;
  if (!isSnap) {
    try { pv = await backupCall("backup/preview", source, passphrase); } catch (e) {
      if (e.data && e.data.code === "BACKUP_PASSPHRASE") { $("#bk-rpass-wrap").hidden = false; $("#bk-rpass").focus(); }
      return fail(e);
    }
  }
  let body;
  if (isSnap) {
    body = el("div", {}, el("p", {}, ...tx("Replace the current setup with the snapshot {name}? The current data is saved as a new snapshot first.", { name: el("b", { text: source.snapshot }) })),
      el("p", { class: "muted", text: t("The admin password becomes the one in the snapshot.") }));
  } else {
    const m = pv.manifest;
    const fileList = (label, arr) => (arr.length ? el("details", {}, el("summary", { text: t("{label}: {n}", { label, n: arr.length }) }), el("pre", { class: "mono-list", text: arr.join("\n") })) : null);
    const fact = (k, v) => el("div", { class: "fact" }, el("span", { text: k }), el("b", { text: v }));
    body = el("div", {},
      el("dl", { class: "facts" },
        fact(t("Made"), t("{toLocaleString} · SubconverterHub {version}{x}", { toLocaleString: fmtDate(Date.parse(m.createdAt)), version: m.version, x: m.encrypted ? " · " + t("encrypted") : "" })),
        fact(t("Providers in the backup"), pv.providers.join(", ") || "none"),
        fact(t("Providers now"), pv.currentProviders.join(", ") || "none"),
        fact(t("Rule lists"), String(pv.lists.length)),
        fact(t("Node name files"), pv.renameFiles.join(", ") || "none"),
        fact(t("Files"), `${pv.added.length} added, ${pv.changed.length} changed, ${pv.removed.length} removed, ${pv.unchanged} unchanged`)),
      fileList(t("Changed"), pv.changed), fileList(t("Added"), pv.added), fileList(t("Removed"), pv.removed),
      el("div", { class: "messages" },
        pv.passwordChanges ? el("div", { class: "warn", text: t("After the restore, sign in with the admin password stored in the backup. Your current password stops working.") }) : null,
        pv.tokenChanges ? el("div", { class: "warn", text: t("The /sub access token changes: update the subscription URL on the router.") }) : null,
        pv.keepsCache ? el("div", { class: "info", text: t("The backup has no provider caches: the current caches are kept.") }) : null,
        el("div", { class: "info", text: t("The current data is saved as a snapshot first, so this can be undone.") })));
  }
  const ok = await dialog(isSnap ? t("Restore this snapshot?") : t("Restore this backup?"), body, { okText: t("Replace and restore"), danger: true, wide: true });
  if (!ok) return;
  try {
    const out = isSnap
      ? await api("POST", `backup/snapshots/${enc(source.snapshot)}/restore`)
      : await backupCall("backup/restore", source, passphrase);
    toast(t("Restored {restored} files. Previous data saved as {snapshot}.", { restored: out.restored, snapshot: out.snapshot }));
    if (isSnap || pv.passwordChanges) {
      await dialog(t("Restored"), el("p", { text: t("The admin password may have changed. The page reloads now; if asked, sign in with the password from the backup.") }), { okText: t("Reload"), hideOk: false });
      location.hash = "#/subscription";
      location.reload();
      return;
    }
    $("#bk-file").value = "";
    $("#bk-check").disabled = true;
    location.hash = "#/subscription";
  } catch (e) {
    if (e.status === 401) { location.reload(); return; }
    fail(e);
  }
}

loaders.backup = async () => {
  let info;
  try { info = await api("GET", "backup"); } catch (e) { return fail(e); }
  $("#bk-history-hint").textContent = t("The automatic backups of every saved file ({plural}).", { plural: plural(info.sizes.backups, "file") });
  $("#bk-snaps").replaceChildren(info.snapshots.length
    ? el("div", { class: "table-wrap" }, el("table", { class: "table compact" }, el("tbody", {}, ...info.snapshots.map(s =>
      el("tr", {}, el("td", { text: fmtDate(s.time) }), el("td", { class: "muted", text: fmtBytes(s.size) }),
        el("td", { class: "num" },
          el("a", { class: "btn ghost small", href: `api/backup/snapshots/${enc(s.name)}`, download: s.name, text: t("Download") }), " ",
          el("button", { class: "btn ghost small", type: "button", onclick: () => restoreFlow({ snapshot: s.name }) }, t("Restore"))))))))
    : el("p", { class: "muted", text: t("No snapshots yet.") }));
};
$("#bk-encrypt").onchange = e => { $("#bk-pass").hidden = !e.target.checked; if (e.target.checked) $("#bk-pass1").focus(); };
$("#bk-export").onclick = async () => {
  const encrypt = $("#bk-encrypt").checked;
  const passphrase = encrypt ? $("#bk-pass1").value : "";
  if (encrypt && passphrase.length < 8) return toast(t("Use a passphrase of at least 8 characters"), "err");
  if (encrypt && passphrase !== $("#bk-pass2").value) return toast(t("The passphrases do not match"), "err");
  const btn = $("#bk-export");
  btn.disabled = true;
  try {
    const res = await fetch("api/backup/export", { method: "POST", headers: { "content-type": "application/json", "x-sch": "1", "x-sch-lang": I18N.getLang() },
      body: JSON.stringify({ cache: $("#bk-cache").checked, backups: $("#bk-history").checked, passphrase }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText); // already translated by the server
    const name = (/filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "") || [])[1] || "subconverterhub-backup.tar.gz";
    saveBlob(await res.blob(), name);
    toast(t("Downloaded {name}", { name }));
  } catch (e) { fail(e); } finally { btn.disabled = false; }
};
$("#bk-file").onchange = async e => {
  const f = e.target.files[0];
  $("#bk-fname").textContent = f ? f.name : t("No file chosen");
  $("#bk-check").disabled = !f;
  $("#bk-rpass").value = "";
  $("#bk-rpass-wrap").hidden = !(f && await isEncryptedFile(f));
};
$("#bk-check").onclick = () => {
  const f = $("#bk-file").files[0];
  if (!f) return;
  if (!$("#bk-rpass-wrap").hidden && !$("#bk-rpass").value) { $("#bk-rpass").focus(); return toast(t("Enter the passphrase of this backup"), "err"); }
  restoreFlow(f, $("#bk-rpass").value);
};

/** Fresh install: offer a restore where the user starts. */
async function freshRestoreCard() {
  try {
    const info = await api("GET", "backup");
    if (!info.fresh) return null;
  } catch { return null; }
  return el("div", { class: "card fresh-card" },
    el("div", {}, el("h2", { text: t("Starting fresh?") }),
      el("p", { class: "muted", text: t("Bring back a setup from a backup file: providers, node names, template, rule lists and settings, in one step.") })),
    el("a", { class: "btn primary", href: "#/backup" }, t("Restore from a backup file")));
}

/* =========================================================
 * LANGUAGE
 * ======================================================= */
/** Choice from settings.json ("auto" follows the browser), then the catalog, then the static page text. */
async function initLanguage() {
  let choice = "auto";
  try { choice = (await api("GET", "settings")).language || "auto"; } catch {}
  const lang = I18N.resolve(choice, navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]);
  if (lang !== "en") {
    try { I18N.setCatalog(lang, await (await fetch(`i18n/${lang}.json`, { cache: "no-cache" })).json()); } catch {}
  }
  I18N.setLang(lang);
  document.documentElement.lang = lang;
  for (const [k, v] of Object.entries(PAGES)) PAGES[k] = v.map(x => t(x));
  translateStatic(document.body);
}
/** Static HTML: text nodes and title/placeholder/aria-label; [data-i18n-html] elements as a whole. */
function translateStatic(root) {
  if (I18N.getLang() === "en") return;
  const norm = s => s.replace(/\s+/g, " ").trim();
  root.querySelectorAll("[data-i18n-html]").forEach(e => { e.innerHTML = t(norm(e.innerHTML)); });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement.closest("[data-i18n-html], script, style, code, pre, textarea, [translate=no]") || !n.nodeValue.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(n.nodeValue);
    const tr = t(norm(m[2]));
    if (tr !== norm(m[2])) n.nodeValue = m[1] + tr + m[3];
  }
  for (const a of ["title", "placeholder", "aria-label"]) root.querySelectorAll(`[${a}]`).forEach(e => { e.setAttribute(a, t(e.getAttribute(a))); });
}
$("#keep-asn").onchange = async e => {
  try {
    const r = await api("PUT", "settings", { keepIpAsn: e.target.checked });
    toast(r.keepIpAsn ? t("IP-ASN rules are served again") : t("IP-ASN rules are left out of built-in lists"));
  } catch (err) { e.target.checked = !e.target.checked; fail(err); }
};
$("#cfg-lang-pick").onchange = async e => {
  const sel = e.target, from = sel.dataset.current, to = sel.value;
  const pairs = Object.values(window.GROUP_NAMES || {}).map(v => `${v[from]}  →  ${v[to]}`);
  const ok = await dialog(t("Change the config language?"), el("div", {},
    el("p", { text: t("The built-in groups are renamed everywhere in the template:") }),
    el("pre", { class: "mono-list", text: pairs.join("\n") }),
    el("div", { class: "messages" }, el("div", { class: "warn", text: t("After the router updates the subscription, the options you picked in these groups reset to their defaults.") }))),
    { okText: t("Rename the groups") });
  if (!ok) { sel.value = from; return; }
  try {
    const r = await api("PUT", "settings", { configLanguage: to });
    sel.dataset.current = to;
    toast(t("{n} groups renamed", { n: r.renamed.length }));
  } catch (err) { sel.value = from; fail(err); }
};
$("#lang-pick").onchange = async e => {
  try {
    await api("PUT", "settings", { language: e.target.value });
    location.reload();
  } catch (err) { fail(err); }
};

window.addEventListener("DOMContentLoaded", async () => {
  await initLanguage();
  go(location.hash.replace(/^#\//, "") || "subscription");
});
