"use strict";
/* First-run setup wizard. Reachable without a password only while no password exists. */
const $ = s => document.querySelector(s);
const { t } = I18N;
const browserLangs = () => (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]);
const b64utf8 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
let state = null;

async function call(method, url, body, headers = {}) {
  const res = await fetch("api/" + url, {
    method,
    headers: Object.assign({ "x-sch": "1", "x-sch-lang": I18N.getLang() }, body instanceof Blob ? { "content-type": "application/octet-stream" } : body ? { "content-type": "application/json" } : {}, headers),
    body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { data });
  return data;
}

/** UI language: the wizard's own choice, else the browser. */
async function applyLanguage(choice) {
  const lang = I18N.resolve(choice, browserLangs());
  if (lang !== "en" && !Object.keys(I18N.catalogs[lang] || {}).length) {
    try { I18N.setCatalog(lang, await (await fetch(`i18n/${lang}.json`, { cache: "no-cache" })).json()); } catch {}
  }
  I18N.setLang(lang);
  document.documentElement.lang = lang;
  translatePage();
  return lang;
}
const originals = new Map();
function translatePage() {
  const norm = s => s.replace(/\s+/g, " ").trim();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement.closest("script, style, code, [translate=no]") || !n.nodeValue.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    if (!originals.has(n)) originals.set(n, n.nodeValue);
    const orig = originals.get(n);
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(orig);
    n.nodeValue = m[1] + t(norm(m[2])) + m[3];
  }
  document.title = t("SubconverterHub setup");
}

function msg(text, kind = "err") { $("#s-msg").replaceChildren(Object.assign(document.createElement("div"), { className: kind, textContent: text })); }

async function init() {
  try { state = await call("GET", "setup"); } catch { state = { needed: true, passwordConfigured: false, language: "auto" }; }
  if (!state.needed) { location.href = "./"; return; }
  const lang = await applyLanguage(state.language);
  $("#s-ui").value = state.language || "auto";
  $("#s-cl").value = state.configLanguage || lang;
  $("#s-pw-block").hidden = !!state.passwordConfigured;
  $("#s-pw-env").hidden = !state.passwordConfigured;
  $("#s-user-note").textContent = t("You sign in with the user name {user} and this password.", { user: state.user || "admin" });
}

$("#s-ui").onchange = async e => {
  const lang = await applyLanguage(e.target.value);
  $("#s-cl").value = lang;
  $("#s-user-note").textContent = t("You sign in with the user name {user} and this password.", { user: (state && state.user) || "admin" });
};
document.querySelectorAll("input[name=s-mode]").forEach(r => { r.onchange = () => { $("#s-restore").hidden = mode() !== "restore"; }; });
const mode = () => document.querySelector("input[name=s-mode]:checked").value;
$("#s-file").onchange = async e => {
  const f = e.target.files[0];
  $("#s-fname").textContent = f ? f.name : t("No file chosen");
  const head = f ? new TextDecoder().decode(new Uint8Array(await f.slice(0, 10).arrayBuffer())) : "";
  $("#s-pass-wrap").hidden = head !== "SCHUBENC01";
};

$("#setup-form").onsubmit = async e => {
  e.preventDefault();
  $("#s-msg").replaceChildren();
  const needPw = !state.passwordConfigured;
  const pw = $("#s-pw1").value;
  const restoring = mode() === "restore";
  if (needPw && !restoring && pw.length < 6) return msg(t("The new password needs at least {MIN_PASSWORD} characters", { MIN_PASSWORD: 6 }));
  if (needPw && pw && pw !== $("#s-pw2").value) return msg(t("The new passwords do not match"));
  $("#s-go").disabled = true;
  try {
    let text;
    if (restoring) {
      const f = $("#s-file").files[0];
      if (!f) throw new Error(t("Pick a backup file first"));
      const headers = {};
      if ($("#s-pass").value) headers["x-backup-passphrase"] = b64utf8($("#s-pass").value);
      if (pw) headers["x-sch-password"] = b64utf8(pw);
      const r = await call("POST", "setup/restore", f, headers);
      text = r.passwordFromBackup
        ? t("Restored {restored} files. Sign in with the user name and password stored in the backup.", { restored: r.restored })
        : t("Restored {restored} files. Sign in with the user name {user} and the password you chose.", { restored: r.restored, user: r.user });
    } else {
      const r = await call("POST", "setup", { language: $("#s-ui").value, configLanguage: $("#s-cl").value, password: pw, subToken: $("#s-token").checked, fresh: true });
      text = t("Factory defaults are ready; the rule lists are downloading now. Sign in with the user name {user}, then add your first provider.", { user: r.user });
    }
    $("#setup-form").hidden = true;
    $("#s-done-text").textContent = text;
    $("#s-done").hidden = false;
  } catch (err) {
    msg(I18N.tm(err.message));
  } finally { $("#s-go").disabled = false; }
};

init();
