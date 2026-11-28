"use strict";
/* Template pages: server groups, rule groups, rulesets and the raw file.
 * Uses the helpers from app.js ($, el, api, toast, fail, dialog, confirmBox, promptBox,
 * showValidation, showHistory, savedMsg, enc, loaders, leavers, go) and HubShared.
 * All state is `tpl.doc` (the list of template lines from the server); lines that
 * are not edited are written back exactly as they were. */

const SH = window.HubShared;
const TEMPLATE_FILE = "template.toml";
const tpl = {
  doc: null, loaded: false, dirty: false, rawDirty: false,
  nodes: [], lists: [], providers: [], sticky: new Set(),
  selServer: null, selRule: null, rsFilter: ""
};

/* ---------------- doc helpers ---------------- */
const groups = () => tpl.doc.items.filter(i => i.kind === "group");
const rulesets = () => tpl.doc.items.filter(i => i.kind === "ruleset");
const findGroup = n => groups().find(g => g.name === n);
const classes = () => SH.classifyGroups(tpl.doc, tpl.sticky);
const activeNodes = () => tpl.nodes.filter(n => n.enabled !== false);
const pool = () => SH.nodePool(activeNodes(), tpl.doc);
const listName = src => SH.localListName(src);
const listRef = name => "rules/" + name;
const listInfo = n => tpl.lists.find(l => l.name === n);

const info = () => SH.autoInfo(tpl.doc);
const providerNames = () => tpl.providers.map(p => p.name);
/** Providers that get a group right now: active and with servers, in providers.yaml order. */
const activeProviders = () => {
  const withNodes = new Set(pool().map(n => n.provider));
  return tpl.providers.filter(p => p.enabled && withNodes.has(p.name)).map(p => p.name);
};
const providerNodes = name => pool().filter(n => n.provider === name);
const isMain = g => !!g && g.name === info().mainName;
const isFinalGroup = g => !!g && g.name === info().finalName;
const kindOfList = n => (listInfo(n) && listInfo(n).kind === "builtin" ? "builtin" : "custom");
/** Index for a new ruleset with this source: end of its block (custom, built-in or inline). */
const insertAt = source => SH.rulesetInsertIndex(tpl.doc, SH.rulesetKind(source, kindOfList), kindOfList);
const isAuto = g => !!g && SH.isAutoGroup(g);

/** Servers a group reaches (resolves []refs, provider groups and tokens recursively). */
function groupNodes(g, seen = new Set()) {
  if (!g || seen.has(g.name)) return [];
  seen.add(g.name);
  if (SH.isAllServers(g)) return pool();
  if (SH.isProviderTemplate(g)) return pool().filter(n => activeProviders().includes(n.provider));
  const out = new Map();
  const p = pool();
  const inf = info();
  for (const m of SH.expandAutoMembers(g.members, inf, activeProviders(), isMain(g))) {
    if (m.startsWith("[]")) {
      const prov = SH.memberProvider(m, inf);
      const list = prov != null ? providerNodes(prov) : groupNodes(findGroup(m.slice(2)), seen);
      for (const n of list) out.set(n.provider + "\u0000" + n.name, n);
    } else if (!m.startsWith("!!") && !m.startsWith("@")) {
      for (const n of SH.matchNodes(m, p).nodes) out.set(n.provider + "\u0000" + n.name, n);
    }
  }
  return [...out.values()];
}

const usedByGroups = name => groups().filter(g => g.members.includes("[]" + name)).map(g => g.name);
const usedByRulesets = name => rulesets().filter(r => r.group === name);

let valTimer;
function changed(rerender = true) {
  if (tpl.doc) SH.pinFinal(tpl.doc); // []FINAL always stays last
  setDirty(true);
  if (rerender) render();
  clearTimeout(valTimer);
  valTimer = setTimeout(async () => {
    const r = await api("POST", "template/serialize", { doc: cleanDoc() }).catch(fail);
    if (r) { showTplValidation(r.validation); $("#tpl-raw").value = r.text.replace(/\r\n/g, "\n"); }
  }, 300);
}
function setDirty(d) {
  tpl.dirty = d;
  $("#tpl-dirty").hidden = !d;
}
function showTplValidation(v) {
  showValidation($("#tpl-valid"), v);
  const e = v.errors.length, w = v.warnings.length;
  const b = $("#tpl-valid-btn");
  b.textContent = e ? `${e} error${e > 1 ? "s" : ""}, ${w} warning${w === 1 ? "" : "s"}` : w ? `${w} warning${w > 1 ? "s" : ""}` : t("No problems");
  b.className = "btn ghost status-btn " + (e ? "err" : w ? "warn" : "ok");
  if (e) $("#tpl-valid-panel").hidden = false;
}
$("#tpl-valid-btn").onclick = () => { $("#tpl-valid-panel").hidden = !$("#tpl-valid-panel").hidden; };

/** Rename a group and every reference to it. */
function renameGroup(g, newName) {
  newName = newName.trim();
  if (!newName || newName === g.name) return false;
  if (findGroup(newName)) { toast(t("A group with that name already exists"), "err"); return false; }
  const old = g.name;
  g.name = newName;
  for (const o of groups()) o.members = o.members.map(m => (m === "[]" + old ? "[]" + newName : m));
  for (const r of rulesets()) if (r.group === old) r.group = newName;
  if (tpl.sticky.delete(old)) tpl.sticky.add(newName);
  if (tpl.selServer === old) tpl.selServer = newName;
  if (tpl.selRule === old) tpl.selRule = newName;
  if (routeParam === old) replaceRoute(currentPage, newName);
  toast(t("Group renamed; references updated"));
  return true;
}

function insertGroup(g) {
  const gs = groups();
  const items = tpl.doc.items;
  items.splice(gs.length ? items.indexOf(gs[gs.length - 1]) + 1 : items.length, 0, g);
}

/* ---------------- components ---------------- */
function chipInput(values, onChange, { placeholder = t("Type and press Enter"), exc = false, label } = {}) {
  const box = el("div", { class: "chips" });
  const input = el("input", { placeholder, "aria-label": label || placeholder });
  const draw = () => {
    box.replaceChildren(
      ...values.map((v, i) => el("span", { class: "chip" + (exc ? " exc" : "") }, v,
        el("button", { type: "button", title: t("Remove"), "aria-label": t("Remove {v}", { v }), onclick: () => { values.splice(i, 1); onChange(); draw(); input.focus(); } }, "×"))),
      input);
  };
  const add = () => {
    const v = input.value;
    if (v.trim() === "") return;
    if (!values.includes(v)) values.push(v);
    input.value = "";
    onChange(); draw(); input.focus();
  };
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); add(); }
    else if (e.key === "Backspace" && !input.value && values.length) { values.pop(); onChange(); draw(); input.focus(); }
  });
  input.addEventListener("blur", add);
  draw();
  return box;
}

function matchPreview(nodes, { title = t("Matching servers") } = {}) {
  const byProv = new Map();
  for (const n of nodes) (byProv.get(n.provider) || byProv.set(n.provider, []).get(n.provider)).push(n);
  return el("div", {},
    el("h2", {}, `${title}: ${nodes.length}`, el("span", { class: "muted", style: "font-weight:400", text: (" " + t("of {n} available", { n: pool().length })) })),
    nodes.length ? el("div", { class: "matchlist" },
      [...byProv].map(([prov, ns]) => el("details", { open: byProv.size <= 2 },
        el("summary", {}, `${prov} (${ns.length})`),
        ns.map(n => el("div", { class: "n", text: n.name })))))
      : el("p", { class: "muted", text: tpl.nodes.length ? t("No server matches.") : t("No cached servers yet. Fetch your providers first.") }));
}

function fillPicker(sel, filterInput, names, current) {
  const q = filterInput.value.toLowerCase();
  const shown = names.filter(n => !q || n.toLowerCase().includes(q) || n === current);
  sel.replaceChildren(
    el("option", { value: "", text: t("All ({n})", { n: names.length }) }),
    ...shown.map(n => {
      const g = findGroup(n);
      return el("option", { value: n, selected: n === current, text: n + (g && !g.enabled ? " " + t("(off)") : "") });
    }));
}

const enabledToggle = g => el("label", { class: "check" },
  el("input", { type: "checkbox", checked: g.enabled, onchange: e => { g.enabled = e.target.checked; changed(); } }),
  t("Active (when off, the line is kept but commented out)"));

const nameInput = g => el("input", { type: "text", value: g.name, "aria-label": t("Group name"),
  onchange: e => { if (renameGroup(g, e.target.value)) changed(); else e.target.value = g.name; } });

function timingFields(g) {
  if (!SH.TIMED.includes(g.type)) return [];
  const iv = SH.parseInterval(g.interval);
  const upd = () => { g.interval = SH.joinInterval(iv); changed(false); };
  const num = (k, label) => el("label", {}, label,
    el("input", { type: "text", inputmode: "numeric", value: iv[k], oninput: e => { iv[k] = e.target.value.trim(); upd(); } }));
  return [
    el("label", { text: t("Test URL") }),
    el("input", { type: "text", class: "mono", value: g.url || "", placeholder: "http://www.gstatic.com/generate_204", oninput: e => { g.url = e.target.value; changed(false); } }),
    el("label", { text: t("Health check") }),
    el("div", { class: "row3" }, num("interval", t("Interval (s)")), num("timeout", t("Timeout (s)")), num("tolerance", t("Tolerance (ms)")))
  ];
}

function groupTable(names, cols, row, onPick) {
  if (!names.length) return el("div", { class: "empty" }, el("h3", { text: t("No groups here yet") }), el("p", { text: t("Create one with the button above.") }));
  return el("div", { class: "table-wrap" }, el("table", { class: "table hover group-list" },
    el("thead", {}, el("tr", {}, cols.map(([t, c]) => el("th", { class: c || "", text: t })))),
    el("tbody", {}, names.map(n => {
      const g = findGroup(n);
      return el("tr", { class: g.enabled ? "" : "off", tabindex: 0, onclick: () => onPick(n), onkeydown: e => { if (e.key === "Enter") onPick(n); } }, row(g));
    }))));
}

/* ================= SERVER GROUPS ================= */
function offeredBy(names) {
  if (!names.length) return el("span", { class: "badge warn", text: t("Not offered") });
  const shown = names.slice(0, 3).join(", ");
  return el("span", { title: names.join(", "), text: names.length > 3 ? t("{shown} and {x} more", { shown, x: names.length - 3 }) : shown });
}

/** Rule groups that offer provider P (explicitly or through their []@providers token). */
function groupsOfferingProvider(p) {
  const inf = info();
  return groups().filter(g => g.enabled && !isAuto(g) && SH.offeredProviders(g.members, inf, providerNames(), isMain(g)).includes(p)).map(g => g.name);
}

/** The built-in groups: ALL servers and one group per provider (read-only; health check editable). */
function autoSection() {
  const inf = info();
  const all = groups().find(g => g.enabled && SH.isAllServers(g));
  const ptpl = inf.providerTemplate;
  const rows = [];
  const open = name => navigate("servers", name);
  if (all) rows.push(el("tr", { tabindex: 0, onclick: () => open(all.name), onkeydown: e => { if (e.key === "Enter") open(all.name); } },
    el("td", {}, all.name, " ", el("span", { class: "badge accent", text: t("Built-in") })), el("td", { text: t("Every server") }),
    el("td", { class: "num", text: pool().length }), el("td", { class: "used-by" }, offeredBy(usedByGroups(all.name)))));
  if (ptpl) for (const prov of tpl.providers) {
    const name = SH.providerGroupName(ptpl.name, prov.name);
    const count = providerNodes(prov.name).length;
    const live = prov.enabled && count > 0;
    rows.push(el("tr", { class: live ? "" : "off", tabindex: 0, onclick: () => open(ptpl.name), onkeydown: e => { if (e.key === "Enter") open(ptpl.name); } },
      el("td", {}, name, " ", el("span", { class: "badge accent", text: t("Auto") })),
      el("td", { text: prov.enabled ? t("Servers tagged [{prefix}]", { prefix: prov.prefix }) : t("Provider inactive: group not generated") }),
      el("td", { class: "num", text: live ? count : "–" }),
      el("td", { class: "used-by" }, offeredBy(groupsOfferingProvider(prov.name)))));
  }
  if (!rows.length) return null;
  return el("div", { style: "margin-bottom:18px" },
    el("h2", { text: t("Built-in groups") }),
    el("p", { class: "muted", text: t("Managed by SubconverterHub. Every active provider gets its own url-test group; adding, deactivating or deleting a provider updates every group that offers it.") }),
    el("div", { class: "table-wrap" }, el("table", { class: "table hover group-list" },
      el("thead", {}, el("tr", {}, el("th", { text: t("Group") }), el("th", { text: t("Servers from") }), el("th", { class: "num", text: t("Servers") }), el("th", { text: t("Offered by") }))),
      el("tbody", {}, rows))));
}

function renderAutoGroup(g, box) {
  const isAll = SH.isAllServers(g);
  const preview = isAll ? matchPreview(pool(), { title: t("Servers") })
    : el("div", {}, el("h2", { text: t("Generated groups") }), ...tpl.providers.map(prov => {
        const n = SH.providerGroupName(g.name, prov.name);
        const nodes = prov.enabled ? providerNodes(prov.name) : [];
        return el("details", { open: false, class: "matchlist" },
          el("summary", {}, `${n} `, el("span", { class: "muted", text: prov.enabled ? (nodes.length ? plural(nodes.length, "server") : t("no servers: not generated")) : t("inactive: not generated") })),
          nodes.map(x => el("div", { class: "n", text: x.name })));
      }));
  box.replaceChildren(crumb("servers", "Server groups", isAll ? g.name : g.name.replace("{provider}", "<provider>")), el("div", { class: "split" },
    el("div", { class: "card" },
      el("div", { class: "form" },
        el("label", { text: t("Name") }), el("div", { style: "padding-top:6px" }, el("strong", { text: isAll ? g.name : g.name.replace("{provider}", "<provider>") }), " ", el("span", { class: "badge accent", text: t("Built-in") })),
        el("label", { text: t("Servers") }), el("p", { class: "muted", style: "padding-top:6px;margin:0", text: isAll
          ? t("Every server of every active provider (after include_remarks / exclude_remarks). Nothing to configure.")
          : t("One url-test group per active provider with its servers. Health checks below are the default; a provider can override them on the Providers page.") }),
        ...timingFields(g),
        el("label", { text: t("Offered by") }),
        el("div", { style: "padding-top:6px" }, isAll ? offeredBy(usedByGroups(g.name)) : el("span", { class: "muted", text: t("See each provider group in the list.") })))),
    el("div", { class: "card" }, preview)));
}

function renderServers() {
  const names = [...classes().server];
  const autoNames = groups().filter(g => g.enabled && isAuto(g)).map(g => g.name);
  if (tpl.selServer && !names.includes(tpl.selServer) && !autoNames.includes(tpl.selServer)) tpl.selServer = null;
  fillPicker($("#sg-pick"), $("#sg-filter"), names, autoNames.includes(tpl.selServer) ? null : tpl.selServer);
  $("#sg-delete").hidden = !tpl.selServer || autoNames.includes(tpl.selServer);
  const box = $("#sg-editor");
  const g = findGroup(tpl.selServer);
  if (g && isAuto(g)) return renderAutoGroup(g, box);
  if (!g) {
    const q = $("#sg-filter").value.toLowerCase();
    box.replaceChildren(
      autoSection() || "",
      el("h2", { text: t("Your server groups") }),
      groupTable(names.filter(n => !q || n.toLowerCase().includes(q)),
        [[t("Group")], [t("Type")], [t("Servers"), "num"], [t("Offered by")]],
        gg => [el("td", { text: gg.name }), el("td", { text: gg.type }), el("td", { class: "num", text: groupNodes(gg).length }), el("td", { class: "used-by" }, offeredBy(usedByGroups(gg.name)))],
        n => navigate("servers", n)));
    return;
  }

  const single = g.members.length === 1 ? SH.memberInfo(g.members[0]) : null;
  const tagMode = g._mode ? g._mode === "tags" : !!(single && single.kind === "match") || g.members.length === 0;
  const matchState = tagMode ? (single && single.kind === "match" ? { include: [...single.include], exclude: [...single.exclude] } : { include: [], exclude: [] }) : null;

  const regexOut = el("div", { class: "regex-out" });
  const previewBox = el("div");
  const refresh = apply => {
    if (tagMode) {
      const rx = SH.compileMatch(matchState.include, matchState.exclude);
      if (apply) g.members = [rx];
      regexOut.textContent = (t("Regex:") + " ") + rx;
    }
    previewBox.replaceChildren(matchPreview(groupNodes(g)));
  };

  let serversField;
  if (tagMode) {
    serversField = el("div", {},
      el("div", { class: "sub-label", text: t("Include: the server name contains any of these (case-sensitive). Empty means every server.") }),
      chipInput(matchState.include, () => { refresh(true); changed(false); }, { placeholder: t("e.g. [ALPHA] or Hong Kong, then Enter"), label: t("Include") }),
      el("div", { class: "sub-label", text: t("Exclude: drop the server if its name contains any of these.") }),
      chipInput(matchState.exclude, () => { refresh(true); changed(false); }, { placeholder: "e.g. IEPL, USA", exc: true, label: t("Exclude") }),
      regexOut,
      el("button", { class: "linkish", type: "button", onclick: () => { g._mode = "advanced"; render(); } }, t("Edit as a regex")));
  } else {
    const ta = el("textarea", { class: "code", rows: Math.max(2, g.members.length), style: "min-height:0", "aria-label": t("Members"),
      oninput: e => { g.members = e.target.value.split("\n").map(s => s.trim()).filter(Boolean); refresh(); changed(false); } });
    ta.value = g.members.join("\n");
    const canTags = g.members.length <= 1 && (g.members.length === 0 || SH.decompileMatch(g.members[0]));
    serversField = el("div", {},
      el("div", { class: "sub-label", text: t("Regex, one per line (also accepts []Group). This one cannot be shown as include/exclude terms.") }),
      ta,
      el("button", { class: "linkish", type: "button", onclick: async () => {
        if (!canTags && !(await confirmBox(t("This regex cannot be converted without changing what it matches. Start over with empty include/exclude terms (matches every server)?"), { okText: t("Start over") }))) return;
        if (!canTags) g.members = [".*"];
        g._mode = "tags"; changed();
      } }, t("Use include/exclude terms")));
  }

  const used = usedByGroups(g.name);
  box.replaceChildren(crumb("servers", "Server groups", g.name), el("div", { class: "split" },
    el("div", { class: "card" },
      el("div", { class: "form" },
        el("label", { text: t("Name") }), nameInput(g),
        el("label", { text: "" }), enabledToggle(g),
        el("label", { text: t("Type") }),
        el("select", { onchange: e => {
          g.type = e.target.value;
          if (SH.TIMED.includes(g.type) && !g.url) { g.url = "http://www.gstatic.com/generate_204"; g.interval = g.interval || "300,5,50"; }
          if (!SH.TIMED.includes(g.type)) { g.url = null; g.interval = null; }
          changed();
        } }, [["url-test", t("url-test: the fastest server")], ["fallback", t("fallback: the first server that answers")], ["load-balance", t("load-balance: spread the load")], ["select", t("select: chosen by hand")]]
          .map(([v, t]) => el("option", { value: v, text: t, selected: g.type === v }))),
        el("label", { text: t("Servers") }), serversField,
        ...timingFields(g),
        el("label", { text: t("Offered by") }),
        el("div", { style: "padding-top:6px" }, used.length ? used.map(n => el("button", { class: "linkish", type: "button", style: "margin-right:12px", onclick: () => goRule(n) }, n))
          : el("span", { class: "muted", text: t("No rule group yet. Add it as an option on the Rule groups page.") })))),
    el("div", { class: "card" }, previewBox)));
  refresh();
}

$("#sg-pick").onchange = e => navigate("servers", e.target.value || null);
$("#sg-filter").oninput = () => renderServers();
$("#sg-new").onclick = async () => {
  const name = el("input", { type: "text", placeholder: "🇭🇰 HK ALPHA", required: true });
  const type = el("select", {}, ["url-test", "fallback", "load-balance", "select"].map(t => el("option", { value: t, text: t })));
  const ok = await dialog(t("New server group"), el("div", {}, field(t("Name"), name), field(t("Type"), type)), { okText: t("Create group") });
  const n = name.value.trim();
  if (!ok || !n) return;
  if (findGroup(n)) return toast(t("A group with that name already exists"), "err");
  const timed = SH.TIMED.includes(type.value);
  insertGroup({ kind: "group", enabled: true, name: n, type: type.value, members: [".*"],
    url: timed ? "http://www.gstatic.com/generate_204" : null, interval: timed ? "300,5,50" : null, trailing: false, _mode: "tags" });
  changed(false);
  navigate("servers", n);
  toast(t("Group created. Fill in include/exclude, then offer it in a rule group."));
};
$("#sg-delete").onclick = () => deleteGroup(tpl.selServer);

async function deleteGroup(name) {
  const g = findGroup(name);
  if (!g) return;
  if (isAuto(g)) return toast(t("Built-in groups cannot be deleted"), "err");
  if (isMain(g) || isFinalGroup(g)) return toast(t("\"{name}\" is a built-in group and cannot be deleted", { name }), "err");
  const rs = usedByRulesets(name);
  if (rs.length) return toast(t("{n} ruleset(s) send traffic to \"{name}\". Point them at another group first (Rulesets page).", { n: rs.length, name }), "err");
  const used = usedByGroups(name);
  const ok = await confirmBox(used.length ? t("\"{name}\" is an option in {join}. It will be removed from there too.", { name, join: used.join(", ") }) : t("Delete the group \"{name}\"?", { name }),
    { title: t("Delete group"), okText: t("Delete"), danger: true });
  if (!ok) return;
  for (const o of groups()) o.members = o.members.filter(m => m !== "[]" + name);
  tpl.doc.items.splice(tpl.doc.items.indexOf(g), 1);
  tpl.sticky.delete(name);
  if (tpl.selServer === name) tpl.selServer = null;
  if (tpl.selRule === name) tpl.selRule = null;
  changed();
  if (routeParam === name) navigate(currentPage);
}

/* ================= RULE GROUPS ================= */
function goRule(name) { navigate("rules", name); }
function goServer(name) { navigate("servers", name); }

function optionLabel(m, cls, g) {
  const inf = info();
  if (SH.parseProvidersToken(m)) {
    const explicit = new Set(g.members.map(x => SH.memberProvider(x, inf)).filter(x => x != null));
    const tok = SH.parseProvidersToken(m);
    const now = activeProviders().filter(p => !explicit.has(p) && !tok.except.includes(p));
    return { kind: "Auto", node: el("span", {}, el("strong", { text: t("Other provider groups") }),
      el("span", { class: "cell-sub", text: (now.length ? (t("Now: {join}.", { join: now.map(p => SH.providerGroupName(inf.pattern || "{provider}", p)).join(", ") }) + " ") : (t("None right now.") + " ")) + t("New providers appear here.") })) };
  }
  const prov = SH.memberProvider(m, inf);
  if (prov != null) {
    const st = tpl.providers.find(p => p.name === prov);
    const note = !st ? t("no such provider: left out") : !st.enabled ? t("provider inactive: left out") : !providerNodes(prov).length ? t("no servers: left out") : null;
    return { kind: "Provider group", node: el("span", {},
      el("button", { class: "linkish", type: "button", onclick: () => goServer(inf.pattern) }, m.slice(2)),
      note ? el("span", { class: "rowwarn", text: "  " + note }) : null) };
  }
  if (inf.allName && m === "[]" + inf.allName) return { kind: "Built-in", node: el("button", { class: "linkish", type: "button", onclick: () => goServer(inf.allName) }, inf.allName) };
  const mi = SH.memberInfo(m);
  if (mi.kind === "group") {
    const isRule = cls.rule.has(mi.ref);
    const exists = !!findGroup(mi.ref);
    return { kind: exists ? (isRule ? t("Rule group") : t("Server group")) : t("Missing group"),
      node: el("button", { class: "linkish", type: "button", onclick: () => (isRule ? goRule(mi.ref) : goServer(mi.ref)) }, mi.ref) };
  }
  if (mi.kind === "builtin") return { kind: "Built-in", node: el("strong", { text: mi.ref }) };
  if (mi.kind === "server") return { kind: "Server", node: el("span", { class: "mono", text: mi.name }) };
  return { kind: mi.kind === "match" ? t("Matching servers") : t("Regex"), node: null, info: mi };
}

/** Check boxes for the main group, all servers and every provider group, plus the auto-add toggle. */
function builtinOptions(g, inf, cb) {
  const items = [];
  const main = isMain(g);
  if (inf.mainName && !main) items.push(cb("[]" + inf.mainName, inf.mainName, t("the main group")));
  if (inf.allName) items.push(cb("[]" + inf.allName, inf.allName, `${pool().length} servers`));
  if (inf.pattern) {
    const all = providerNames();
    const offered = new Set(SH.offeredProviders(g.members, inf, all, main));
    const auto = main || g.members.some(m => SH.parseProvidersToken(m));
    const tokenIndex = () => g.members.findIndex(m => SH.parseProvidersToken(m));
    const setProvider = (p, on) => {
      const ref = "[]" + SH.providerGroupName(inf.pattern, p);
      const ti = tokenIndex();
      const tok = ti === -1 ? null : SH.parseProvidersToken(g.members[ti]);
      if (on) {
        if (tok && tok.except.includes(p)) g.members[ti] = SH.providersToken(tok.except.filter(x => x !== p));
        else if (!g.members.includes(ref) && !tok && !main) g.members.splice(SH.insertionIndex(g.members, inf), 0, ref);
      } else {
        g.members = g.members.filter(m => m !== ref);
        const t2 = tokenIndex();
        if (t2 !== -1) g.members[t2] = SH.providersToken([...SH.parseProvidersToken(g.members[t2]).except.filter(x => x !== p), p]);
        else if (main) g.members.splice(SH.insertionIndex(g.members, inf), 0, SH.providersToken([p]));
      }
      changed();
    };
    const setAuto = on => {
      if (on) {
        const except = all.filter(p => !offered.has(p));
        g.members.splice(SH.insertionIndex(g.members, inf), 0, SH.providersToken(except));
      } else {
        // keep today's options as explicit ones; new providers stop showing up here
        const ti = tokenIndex();
        const explicit = new Set(g.members.map(m => SH.memberProvider(m, inf)).filter(x => x != null));
        const refs = all.filter(p => offered.has(p) && !explicit.has(p)).map(p => "[]" + SH.providerGroupName(inf.pattern, p));
        g.members.splice(ti, 1, ...refs);
      }
      changed();
    };
    for (const p of all) {
      const st = tpl.providers.find(x => x.name === p);
      items.push(el("label", {},
        el("input", { type: "checkbox", checked: offered.has(p), onchange: e => setProvider(p, e.target.checked) }), " " + SH.providerGroupName(inf.pattern, p),
        el("span", { class: "muted", text: st.enabled ? plural(providerNodes(p).length, "server") : t("provider inactive") })));
    }
    items.push(el("label", { style: "margin-top:6px" },
      el("input", { type: "checkbox", checked: auto, disabled: main, onchange: e => setAuto(e.target.checked) }),
      (" " + t("Add new providers automatically")),
      el("span", { class: "muted", text: main ? t("always on for the main group") : "" })));
  }
  if (!items.length) return null;
  return el("details", { open: true }, el("summary", { text: t("Built-in options") }), items);
}

function renderRules() {
  const cls = classes();
  const names = [...cls.rule];
  if (tpl.selRule && !names.includes(tpl.selRule)) tpl.selRule = null;
  fillPicker($("#rg-pick"), $("#rg-filter"), names, tpl.selRule);
  $("#rg-delete").hidden = !tpl.selRule || tpl.selRule === info().mainName || tpl.selRule === info().finalName;
  const box = $("#rg-editor");
  const g = findGroup(tpl.selRule);
  if (!g) {
    const q = $("#rg-filter").value.toLowerCase();
    box.replaceChildren(groupTable(names.filter(n => !q || n.toLowerCase().includes(q)),
      [[t("Group")], [t("Default option")], [t("Options"), "num"], [t("Rulesets"), "num"]],
      gg => {
        const first = gg.members[0] ? SH.memberInfo(gg.members[0]) : null;
        const rs = usedByRulesets(gg.name).length;
        return [el("td", { text: gg.name }), el("td", { text: first ? first.ref || first.name || first.raw : t("None") }),
          el("td", { class: "num", text: gg.members.length }), el("td", { class: "num" }, rs || isMain(gg) ? String(rs) : el("span", { class: "badge warn", text: "0" }))];
      },
      n => navigate("rules", n)));
    return;
  }

  /* --- options in order --- */
  const ol = el("ul", { class: "opts" });
  let dragFrom = null;
  g.members.forEach((m, i) => {
    const lab = optionLabel(m, cls, g);
    let body = lab.node;
    if (!body) {
      if (lab.info.kind === "match") {
        const st = { include: [...lab.info.include], exclude: [...lab.info.exclude] };
        const cnt = el("span", { class: "muted" });
        const upd = () => {
          g.members[i] = SH.compileMatch(st.include, st.exclude);
          cnt.textContent = `${SH.matchNodes(g.members[i], pool()).nodes.length} servers`;
          changed(false);
        };
        body = el("div", {},
          el("div", { class: "row3" },
            el("div", {}, el("div", { class: "sub-label", text: t("Include") }), chipInput(st.include, upd, { label: t("Include") })),
            el("div", {}, el("div", { class: "sub-label", text: t("Exclude") }), chipInput(st.exclude, upd, { exc: true, label: t("Exclude") }))),
          cnt);
        cnt.textContent = `${SH.matchNodes(m, pool()).nodes.length} servers`;
      } else {
        body = el("input", { type: "text", class: "mono", value: m, style: "width:100%", "aria-label": t("Regex"), onchange: e => { g.members[i] = e.target.value.trim(); changed(); } });
      }
    }
    const li = el("li", { draggable: "true", class: i === 0 ? "default" : "" },
      el("span", { class: "handle", title: t("Drag to reorder"), text: "⋮⋮" }),
      el("span", { class: "kind", text: (i === 0 ? (t("Default ·") + " ") : "") + lab.kind }),
      el("span", { class: "lbl" }, body),
      el("button", { class: "btn ghost small icon", type: "button", "aria-label": t("Move up"), disabled: i === 0, onclick: () => { [g.members[i - 1], g.members[i]] = [g.members[i], g.members[i - 1]]; changed(); } }, "↑"),
      el("button", { class: "btn ghost small icon", type: "button", "aria-label": t("Move down"), disabled: i === g.members.length - 1, onclick: () => { [g.members[i + 1], g.members[i]] = [g.members[i], g.members[i + 1]]; changed(); } }, "↓"),
      el("button", { class: "btn ghost small icon danger", type: "button", title: t("Remove"), "aria-label": t("Remove option"), onclick: () => { g.members.splice(i, 1); changed(); } }, "×"));
    li.addEventListener("dragstart", e => { dragFrom = i; e.dataTransfer.effectAllowed = "move"; });
    li.addEventListener("dragover", e => { e.preventDefault(); li.classList.add("drag-over"); });
    li.addEventListener("dragleave", () => li.classList.remove("drag-over"));
    li.addEventListener("drop", e => {
      e.preventDefault();
      if (dragFrom == null || dragFrom === i) return;
      const [mv] = g.members.splice(dragFrom, 1);
      g.members.splice(dragFrom < i ? i - 1 : i, 0, mv);
      changed();
    });
    ol.append(li);
  });
  if (!g.members.length) ol.append(el("li", {}, el("span", { class: "muted", text: t("No options yet. Tick some on the right.") })));

  /* --- checkboxes --- */
  const has = m => g.members.includes(m);
  const toggle = (m, on) => {
    if (on && !has(m)) g.members.push(m);
    if (!on) g.members = g.members.filter(x => x !== m);
    changed();
  };
  const cb = (m, text, extra) => el("label", {},
    el("input", { type: "checkbox", checked: has(m), onchange: e => toggle(m, e.target.checked) }), " " + text,
    extra ? el("span", { class: "muted", text: extra }) : null);

  const inf = info();
  const serverGroups = [...cls.server].map(n => cb("[]" + n, n, `${groupNodes(findGroup(n)).length} servers`));
  const ruleGroups = [...cls.rule].filter(n => n !== g.name && n !== inf.mainName).map(n => cb("[]" + n, n));
  const autoBox = builtinOptions(g, inf, cb);
  const specials = ["DIRECT", "REJECT"].map(n => cb("[]" + n, n, n === "DIRECT" ? t("no VPN") : t("block")));

  const srvSearch = el("input", { type: "search", placeholder: t("Find a server"), style: "width:100%;margin:4px 0", "aria-label": t("Find a server") });
  const srvBox = el("div");
  const drawServers = () => {
    const q = srvSearch.value.toLowerCase();
    const byProv = new Map();
    for (const n of pool()) {
      if (q && !n.name.toLowerCase().includes(q)) continue;
      (byProv.get(n.provider) || byProv.set(n.provider, []).get(n.provider)).push(n);
    }
    srvBox.replaceChildren(...[...byProv].map(([prov, ns]) => el("details", { open: !!q },
      el("summary", {}, `${prov} (${ns.length})`),
      ns.slice(0, 400).map(n => cb(SH.serverMember(n.name), n.name)))));
    if (!byProv.size) srvBox.append(el("div", { class: "muted", text: tpl.nodes.length ? t("Nothing found") : t("No cached servers yet") }));
  };
  srvSearch.oninput = drawServers;
  drawServers();

  const addMatch = { include: [], exclude: [] };
  const addCnt = el("span", { class: "muted" });
  const updAdd = () => { addCnt.textContent = t("Matches {n} servers", { n: SH.matchNodes(SH.compileMatch(addMatch.include, addMatch.exclude), pool()).nodes.length }); };
  updAdd();

  const rs = usedByRulesets(g.name);
  box.replaceChildren(
    crumb("rules", "Rule groups", g.name),
    el("div", { class: "card" },
      el("div", { class: "form" },
        el("label", { text: t("Name") }), nameInput(g),
        el("label", { text: "" }), enabledToggle(g),
        el("label", { text: t("Type") }),
        el("select", { onchange: e => { g.type = e.target.value; changed(); } },
          ["select", "url-test", "fallback", "load-balance"].map(ty => el("option", { value: ty, text: ty === "select" ? t("select: you pick in OpenClash") : ty, selected: g.type === ty }))),
        ...timingFields(g),
        el("label", { text: t("Traffic from") }),
        el("div", {},
          rs.length ? el("ul", { style: "margin:6px 0;padding-left:18px" }, rs.map(r =>
            el("li", { class: r.enabled ? "" : "muted" }, `#${rulesets().indexOf(r) + 1} `, el("span", { class: "mono", text: listName(r.source) || r.source }), r.enabled ? "" : " " + t("(off)"))))
            : isMain(g) ? el("p", { class: "muted", style: "margin:6px 0", text: t("Traffic reaches it through the groups that offer it, such as {final}.", { final: info().finalName || "[]FINAL" }) })
            : el("p", { class: "rowwarn", style: "margin:6px 0", text: t("No ruleset sends traffic here yet.") }),
          el("div", { class: "row" },
            el("button", { class: "btn ghost small", type: "button", onclick: () => addRulesetFor(g.name) }, t("Add a ruleset for this group")),
            el("button", { class: "linkish", type: "button", onclick: () => { tpl.rsFilter = g.name; location.hash = "#/rulesets"; } }, t("Show on the Rulesets page")))))),
    el("div", { class: "split", style: "margin-top:16px" },
      el("div", { class: "card" },
        el("h2", { text: t("Options, in order (the first is the default)") }), ol,
        el("div", { style: "margin-top:14px" }, matchPreview(groupNodes(g), { title: t("Servers reachable") }))),
      el("div", { class: "card" },
        el("h2", { text: t("Choose options") }),
        el("div", { class: "checks" },
          autoBox,
          el("details", { open: true }, el("summary", { text: t("Server groups") }), serverGroups),
          el("details", { open: true }, el("summary", { text: t("Rule groups") }), ruleGroups),
          el("details", { open: true }, el("summary", { text: t("DIRECT and REJECT") }), specials),
          el("details", {}, el("summary", { text: t("Single servers") }), srvSearch, srvBox)),
        el("h2", { class: "sep", text: t("Also add servers that match") }),
        el("div", { class: "sub-label", text: t("Include") }), chipInput(addMatch.include, updAdd, { placeholder: t("e.g. Hong Kong"), label: t("Include") }),
        el("div", { class: "sub-label", text: t("Exclude") }), chipInput(addMatch.exclude, updAdd, { exc: true, label: t("Exclude") }),
        el("div", { class: "row", style: "margin-top:8px" }, addCnt, el("span", { class: "spacer" }),
          el("button", { class: "btn ghost small", type: "button", onclick: () => {
            if (!addMatch.include.length && !addMatch.exclude.length) return toast(t("Fill in include or exclude first"), "err");
            g.members.push(SH.compileMatch(addMatch.include, addMatch.exclude)); changed();
          } }, t("Add as option"))))));
}

$("#rg-pick").onchange = e => navigate("rules", e.target.value || null);
$("#rg-filter").oninput = () => renderRules();
$("#rg-delete").onclick = () => deleteGroup(tpl.selRule);
$("#rg-new").onclick = async () => {
  const name = el("input", { type: "text", placeholder: "🎵 Spotify Group", required: true });
  const mk = el("input", { type: "checkbox", checked: true });
  const listSel = listSelect("");
  const ok = await dialog(t("New rule group"), el("div", {},
    field(t("Name"), name),
    el("label", { class: "check", style: "margin-bottom:10px" }, mk, t("Also add a ruleset that sends traffic to it")),
    field(t("Rule list for the ruleset"), listSel),
    el("p", { class: "muted", text: t("It starts with the main group (default), all servers, every provider group and DIRECT as options. Adjust them afterwards.") })), { okText: t("Create group") });
  const n = name.value.trim();
  if (!ok || !n) return;
  if (findGroup(n)) return toast(t("A group with that name already exists"), "err");
  const inf = info();
  const members = [];
  if (inf.mainName) members.push("[]" + inf.mainName);
  if (inf.allName) members.push("[]" + inf.allName);
  if (inf.failoverName) members.push("[]" + inf.failoverName);
  if (inf.pattern) members.push(SH.PROVIDERS_TOKEN);
  members.push("[]DIRECT");
  insertGroup({ kind: "group", enabled: true, name: n, type: "select", members, url: null, interval: null, trailing: true });
  tpl.sticky.add(n);
  if (mk.checked) {
    const src = listSel.value ? listRef(listSel.value) : "rules/";
    tpl.doc.items.splice(insertAt(src), 0, { kind: "ruleset", enabled: true, group: n, source: src });
    toast(t("Group and ruleset created. The ruleset went to the end of its block (custom lists first, then built-in)."));
  }
  changed(false);
  navigate("rules", n);
};

async function addRulesetFor(groupName) {
  const listSel = listSelect("");
  const ok = await dialog(t("New ruleset for {groupName}", { groupName }), el("div", {},
    field(t("Rule list"), listSel),
    el("p", { class: "muted", text: t("A custom list goes to the end of the custom block, a built-in list to the end of the built-in block. Adjust the order on the Rulesets page.") })), { okText: t("Add ruleset") });
  if (!ok) return;
  const src = listSel.value ? listRef(listSel.value) : "rules/";
  tpl.doc.items.splice(insertAt(src), 0, { kind: "ruleset", enabled: true, group: groupName, source: src });
  changed();
}

function listSelect(current) {
  const names = tpl.lists.map(l => l.name);
  const s = el("select", {}, el("option", { value: "", text: t("Choose a list") }),
    names.map(n => el("option", { value: n, selected: n === current, text: n + (listInfo(n).usedBy.length ? "" : " " + t("(unused)")) })));
  if (current && !names.includes(current)) s.append(el("option", { value: current, selected: true, text: current + " " + t("(missing)") }));
  return s;
}

/* ================= RULESETS ================= */
function sourceKind(src) {
  if (listName(src) != null || src === "rules/") return "list";
  if (src.startsWith("[]")) return "inline";
  return "url";
}

/** Per-row checks on the current (unsaved) order. */
function rulesetWarnings() {
  const rs = rulesets();
  const enabled = rs.filter(r => r.enabled);
  const warn = new Map(rs.map(r => [r, []]));
  // end of the order: from the end backwards while IP-only lists / GEOIP / FINAL; includes the first one that is not
  const end = new Set();
  for (let i = enabled.length - 1; i >= 0; i--) {
    const r = enabled[i];
    if (/^\[\](GEOIP|FINAL|MATCH)\b/.test(r.source)) continue;
    end.add(r);
    const li = listInfo(listName(r.source) || "");
    if (!li || !li.ipOnly) break;
  }
  const finalIdx = enabled.findIndex(r => /^\[\](FINAL|MATCH)\b/.test(r.source));
  enabled.forEach((r, i) => {
    const w = warn.get(r);
    if (!findGroup(r.group) && !SH.BUILTINS.includes(r.group)) w.push({ err: true, t: t("Group \"{group}\" does not exist", { group: r.group }) });
    if (finalIdx !== -1 && i > finalIdx) w.push({ t: t("After []FINAL: never used") });
    const n = listName(r.source);
    if (n != null) {
      const li = listInfo(n);
      if (!li) w.push({ err: true, t: t("List does not exist") });
      else if (li.ipNoResolve > 0 && !end.has(r) && !li.endMarker) {
        w.push({ t: t("{ipNoResolve} IP rule(s) without no-resolve before domain rulesets force early DNS lookups. Move it down or add no-resolve.", { ipNoResolve: li.ipNoResolve }) });
      }
    } else if (r.source === "" || r.source === "rules/") w.push({ err: true, t: t("No source") });
  });
  if (enabled.length && finalIdx !== enabled.length - 1) {
    warn.get(enabled[enabled.length - 1]).push({ t: finalIdx === -1 ? t("No []FINAL at the end: leftover traffic has no group") : t("[]FINAL is not the last ruleset") });
  }
  return warn;
}

function renderRulesets() {
  const cls = classes();
  const ruleNames = [...cls.rule];
  $("#rs-filter").replaceChildren(el("option", { value: "", text: t("All") }),
    ...ruleNames.concat(["DIRECT", "REJECT"]).map(n => el("option", { value: n, text: n, selected: n === tpl.rsFilter })));
  const warns = rulesetWarnings();
  const rs = rulesets();
  const visible = r => !tpl.rsFilter || r.group === tpl.rsFilter;
  const enabled = rs.filter(r => r.enabled);
  const finalIdx = enabled.findIndex(r => /^\[\](FINAL|MATCH)\b/.test(r.source));
  let dragItem = null;

  const move = (r, dir) => {
    const vis = rs.filter(visible);
    const j = vis.indexOf(r) + dir;
    if (j < 0 || j >= vis.length) return;
    const items = tpl.doc.items;
    const a = items.indexOf(r), b = items.indexOf(vis[j]);
    [items[a], items[b]] = [items[b], items[a]];
    changed();
  };

  const problems = SH.rulesetOrderProblems(tpl.doc, kindOfList);
  $("#rs-order").replaceChildren(problems.size ? el("div", { class: "messages" }, el("div", { class: "warn" },
    (t("{plural} out of the default order. Custom lists normally come before built-in lists, so your own rules win; inline rules ([]GEOIP, []FINAL) come last.", { plural: plural(problems.size, "ruleset") }) + " "),
    el("button", { class: "btn ghost small", type: "button", onclick: () => { tpl.doc = SH.defaultRulesetOrder(tpl.doc, kindOfList); changed(); toast(t("Default order restored. Save the template to apply it.")); } }, t("Restore default order (custom first)")))) : "");
  const BLOCKS = { custom: [t("Custom lists"), t("checked first: your own rules win")], builtin: [t("Built-in lists"), t("from public sources")], inline: [t("Inline rules"), t("checked last")] };
  let prevKind = null;
  const rows = [];
  rs.forEach((r, n) => {
    const k = SH.rulesetKind(r.source, kindOfList);
    if (k !== prevKind) {
      rows.push(el("tr", { class: "block-head" + (rs.slice(0, n).some(o => SH.rulesetKind(o.source, kindOfList) === k) ? " repeat" : "") },
        el("td", { colspan: 7 }, el("b", { text: BLOCKS[k][0] }), el("span", { class: "muted", text: " · " + BLOCKS[k][1] }))));
      prevKind = k;
    }
    rows.push(rulesetRow(r, n));
  });
  $("#rs-body").replaceChildren(...rows, el("datalist", { id: "inline-rules" }, ["[]GEOIP,CN", "[]GEOIP,HK", "[]GEOIP,LAN"].map(v => el("option", { value: v }))));

  /** []FINAL: fixed as the last rule, always on, always the same group. */
  function finalRow(r, n, w) {
    return el("tr", { class: "final-row" + (visible(r) ? "" : " filtered-out") },
      el("td", { class: "num muted", text: n + 1 }),
      el("td", { class: "nowrap muted", title: t("Always the last rule") }, icon("lock")),
      el("td", {}, el("input", { type: "checkbox", checked: true, disabled: true, "aria-label": t("Active") })),
      el("td", {}, el("b", { text: r.group })),
      el("td", {}, el("code", { text: "[]FINAL" }), " ", el("span", { class: "muted", text: t("everything no rule above matched") })),
      el("td", {}, w.map(x => el("div", { class: "rowwarn" + (x.err ? " err" : ""), text: x.t }))),
      el("td", {}));
  }

  function rulesetRow(r, n) {
    const kind = sourceKind(r.source);
    const groupSel = el("select", { "aria-label": t("Rule group"), onchange: e => { r.group = e.target.value; changed(); } },
      [...ruleNames, "DIRECT", "REJECT"].map(g => el("option", { value: g, text: g, selected: g === r.group })));
    if (!ruleNames.includes(r.group) && !["DIRECT", "REJECT"].includes(r.group)) {
      groupSel.prepend(el("option", { value: r.group, selected: true, text: r.group + (findGroup(r.group) ? (" " + t("(server group)")) : " " + t("(missing)")) }));
    }
    const kindSel = el("select", { "aria-label": t("Source type"), onchange: e => {
      const k = e.target.value;
      r.source = k === "list" ? "rules/" : k === "inline" ? "[]GEOIP,HK" : "https://";
      changed();
    } }, [["list", t("Rule list")], ["inline", t("Inline rule")], ["url", t("Remote URL")]].map(([v, t]) => el("option", { value: v, text: t, selected: v === kind })));
    let valueField;
    if (kind === "list") {
      valueField = listSelect(listName(r.source) || "");
      valueField.onchange = e => { r.source = listRef(e.target.value); changed(); };
    } else {
      valueField = el("input", { type: "text", class: "mono", value: r.source, list: kind === "inline" ? "inline-rules" : null, style: "min-width:220px;flex:1",
        placeholder: kind === "inline" ? t("e.g. []GEOIP,HK") : "https://…", onchange: e => { r.source = e.target.value.trim(); changed(); } });
    }
    const w = (warns.get(r) || []).slice();
    if (problems.has(r)) w.unshift({ t: problems.get(r) });
    const ei = enabled.indexOf(r);
    if (SH.isFinalSource(r.source)) return finalRow(r, n, w);
    const tr = el("tr", { class: [!r.enabled ? "off" : "", finalIdx !== -1 && ei > finalIdx ? "after-final" : "", visible(r) ? "" : "filtered-out"].join(" "), draggable: "true" },
      el("td", { class: "num muted", text: n + 1 }),
      el("td", { class: "nowrap" },
        el("span", { class: "handle", title: t("Drag to reorder"), text: "⋮⋮" }),
        el("button", { class: "btn ghost small icon", type: "button", "aria-label": t("Move up"), onclick: () => move(r, -1) }, "↑"),
        el("button", { class: "btn ghost small icon", type: "button", "aria-label": t("Move down"), onclick: () => move(r, 1) }, "↓")),
      el("td", {}, el("input", { type: "checkbox", checked: r.enabled, "aria-label": t("Active"), onchange: e => { r.enabled = e.target.checked; changed(); } })),
      el("td", {}, groupSel),
      el("td", {}, el("div", { class: "row" }, kindSel, valueField)),
      el("td", {}, w.map(x => el("div", { class: "rowwarn" + (x.err ? " err" : ""), text: x.t }))),
      el("td", { class: "nowrap" },
        el("button", { class: "btn ghost small icon", type: "button", title: t("Insert below"), "aria-label": t("Insert below"), onclick: () => { tpl.doc.items.splice(tpl.doc.items.indexOf(r) + 1, 0, { kind: "ruleset", enabled: true, group: r.group, source: "rules/" }); changed(); } }, "+"),
        el("button", { class: "btn ghost small icon danger", type: "button", title: t("Remove"), "aria-label": t("Remove ruleset"), onclick: () => { tpl.doc.items.splice(tpl.doc.items.indexOf(r), 1); changed(); } }, "×")));
    tr.addEventListener("dragstart", e => { dragItem = r; e.dataTransfer.effectAllowed = "move"; });
    tr.addEventListener("dragover", e => { e.preventDefault(); tr.classList.add("drag-over"); });
    tr.addEventListener("dragleave", () => tr.classList.remove("drag-over"));
    tr.addEventListener("drop", e => {
      e.preventDefault();
      if (!dragItem || dragItem === r) return;
      const items = tpl.doc.items;
      items.splice(items.indexOf(dragItem), 1);
      items.splice(items.indexOf(r), 0, dragItem); // lands above the target row
      dragItem = null;
      changed();
    });
    return tr;
  }
}

$("#rs-filter").onchange = e => { tpl.rsFilter = e.target.value; renderRulesets(); };
$("#rs-add").onclick = () => {
  const g = tpl.rsFilter || info().mainName || "DIRECT";
  tpl.doc.items.splice(insertAt("rules/"), 0, { kind: "ruleset", enabled: true, group: g, source: "rules/" });
  changed();
  toast(t("Ruleset added at the end of the custom lists"));
};

/* ================= loading / saving ================= */
function render() {
  if (!tpl.doc) return;
  if (currentPage === "servers") renderServers();
  else if (currentPage === "rules") renderRules();
  else if (currentPage === "rulesets") renderRulesets();
}

async function ensureTemplate() {
  if (tpl.loaded) {
    // refresh node names and lists (cheap), keep the edited doc
    const [n, l, pr] = await Promise.all([api("GET", "nodes"), api("GET", "lists"), api("GET", "providers")]).catch(e => (fail(e), [null, null, null]));
    if (n) tpl.nodes = n.nodes;
    if (l) tpl.lists = l.files;
    if (pr) tpl.providers = pr.providers;
    return;
  }
  try {
    const [n, l, pr] = await Promise.all([api("GET", "nodes"), api("GET", "lists"), api("GET", "providers")]);
    tpl.nodes = n.nodes;
    tpl.lists = l.files;
    tpl.providers = pr.providers;
    await loadTemplate();
    tpl.loaded = true;
  } catch (e) { fail(e); }
}

async function loadTemplate() {
  const r = await api("GET", `file/template/${TEMPLATE_FILE}`);
  tpl.doc = r.doc;
  setDirty(false);
  tpl.rawDirty = false;
  $("#tpl-raw").value = r.content;
  showTplValidation(r.validation);
}

for (const page of ["servers", "rules", "rulesets"]) loaders[page] = async () => {
  await ensureTemplate();
  const want = routeParam || routeQuery.get("group") || null;
  if (page === "servers") tpl.selServer = want;
  if (page === "rules") tpl.selRule = want;
  render();
};
loaders.raw = async () => { await ensureTemplate(); };

/** Leaving the raw editor: re-read the text into the structured doc. */
leavers.raw = async () => {
  if (!tpl.rawDirty) return true;
  try {
    const r = await api("POST", "template/parse", { text: $("#tpl-raw").value });
    tpl.doc = { ...r.doc, eol: tpl.doc.eol, bom: tpl.doc.bom };
    tpl.rawDirty = false;
    showTplValidation(r.validation);
    return true;
  } catch (e) { fail(e); return false; }
};
$("#tpl-raw").addEventListener("input", () => { tpl.rawDirty = true; setDirty(true); });

/** Drop UI-only fields (_mode) before sending to the server. */
function cleanDoc() {
  return { ...tpl.doc, items: tpl.doc.items.map(i => { if (i.kind !== "group" || !("_mode" in i)) return i; const { _mode, ...rest } = i; return rest; }) };
}

async function saveTemplate(force) {
  const body = currentPage === "raw" ? { content: $("#tpl-raw").value, force } : { doc: cleanDoc(), force };
  try {
    const r = await api("PUT", `file/template/${TEMPLATE_FILE}`, body);
    toast(savedMsg(r, t("Template saved")));
    showTplValidation(r.validation);
    tpl.sticky.clear();
    const keepS = tpl.selServer, keepR = tpl.selRule;
    await loadTemplate();
    tpl.selServer = keepS; tpl.selRule = keepR;
    render();
  } catch (e) {
    if (e.status === 422) {
      showTplValidation(e.data.validation);
      if (await confirmBox(t("The template has reference errors. Groups or rulesets with errors may be left out of the config. Save anyway?"), { okText: t("Save anyway") })) return saveTemplate(true);
    } else fail(e);
  }
}
$("#tpl-save").onclick = () => tpl.doc && saveTemplate(false);
$("#tpl-history").onclick = () => showHistory("template", TEMPLATE_FILE, async () => { await loadTemplate(); render(); });
window.addEventListener("beforeunload", e => { if (tpl.dirty) { e.preventDefault(); e.returnValue = ""; } });
