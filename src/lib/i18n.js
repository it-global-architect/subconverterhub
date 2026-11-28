"use strict";
/** Server side of the admin's i18n: translate finished English messages (errors) for the admin's language. */
const fs = require("fs");
const path = require("path");
const I18N = require("../../public/i18n.js");

const DIR = path.join(__dirname, "..", "..", "public", "i18n");
for (const lang of I18N.LANGS) {
  try { I18N.setCatalog(lang, JSON.parse(fs.readFileSync(path.join(DIR, `${lang}.json`), "utf8"))); } catch {}
}

/** `lang` is the X-Sch-Lang header the admin sends ("en" or "zh-CN"). */
function translate(message, lang) {
  if (!lang || lang === "en" || !I18N.LANGS.includes(lang)) return message;
  return I18N.tm(message, lang);
}

module.exports = { translate, I18N };
