"use strict";
/**
 * Provider account info: traffic, expiry, reset date, plan, website, support.
 *
 * Sources:
 *   - the `subscription-userinfo` HTTP header (upload=..; download=..; total=..; expire=..),
 *     preferred when present;
 *   - "info nodes": fake servers whose name is a notice such as
 *     "套餐到期日期：2027-02-11" or "剩余流量：98.5 GB". They never become proxies
 *     (the template's exclude_remarks drops them); here they are only read.
 *
 * The result is stored with the provider cache, so it is still shown when the
 * provider falls back to its cache.
 */
const { safeDecode } = require("./renamer");

/** Chinese (and common English) labels -> field + English label. Longest first. */
const LABELS = [
  [/套餐到期(日期|时间)?|到期(日期|时间)|过期时间|有效期至?|expire(s|d)?( date| at)?|expiry/i, "expire", "Plan expires"],
  [/(套餐|流量)?重置(日期|时间)?|下次重置|reset(s)?( date| on)?/i, "reset", "Traffic resets"],
  [/距离?下次重置剩余|重置剩余/i, "resetDays", "Days until reset"],
  [/剩余流量|流量剩余|remaining( traffic)?|traffic left|left/i, "remaining", "Remaining traffic"],
  [/已用流量|已使用|used( traffic)?/i, "used", "Used traffic"],
  [/总流量|套餐流量|total( traffic)?/i, "total", "Total traffic"],
  [/订阅获取时间|更新时间|获取时间|updated?/i, "fetched", "Subscription fetched"],
  [/客服(邮箱|邮件)?|邮箱|email|e-mail|support|telegram|tg群|群组|交流群/i, "support", "Support"],
  [/备用官网|备用网址|备用地址/i, "website", "Backup website"],
  [/官网|官方网站|网址|website|site/i, "website", "Website"],
  [/套餐|plan/i, "plan", "Plan"]
];

const UNITS = { B: 1, K: 1024, KB: 1024, M: 1024 ** 2, MB: 1024 ** 2, G: 1024 ** 3, GB: 1024 ** 3, T: 1024 ** 4, TB: 1024 ** 4, P: 1024 ** 5, PB: 1024 ** 5 };

function parseBytes(text) {
  const m = /([\d.]+)\s*([KMGTP]?B|[KMGTP])\b/i.exec(String(text).replace(/,/g, ""));
  if (!m) return null;
  const v = parseFloat(m[1]) * (UNITS[m[2].toUpperCase()] || 1);
  return Number.isFinite(v) ? Math.round(v) : null;
}

/** "2027-02-11", "2027/02/11 12:00", "2027.02.11" -> epoch ms (local midnight) or null */
function parseDate(text) {
  const m = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(text));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** Parse a `subscription-userinfo` header value. */
function parseUserinfo(value) {
  if (!value) return null;
  const out = {};
  for (const part of String(value).split(";")) {
    const m = /^\s*(upload|download|total|expire)\s*=\s*(\d+)/i.exec(part);
    if (m) out[m[1].toLowerCase()] = parseInt(m[2], 10);
  }
  return Object.keys(out).length ? out : null;
}

const stripDecor = s => String(s).replace(/^[\s\p{Extended_Pictographic}\p{Regional_Indicator}️‍]+/u, "").trim();

/** Classify one node name; returns an item or null when it is not an info node. */
function infoItem(name) {
  const clean = stripDecor(name);
  const sep = clean.search(/[：:]/);
  const key = sep === -1 ? clean : clean.slice(0, sep);
  const value = sep === -1 ? "" : clean.slice(sep + 1).trim();
  for (const [re, field, label] of LABELS) {
    if (!re.test(key)) continue;
    // a real server name can contain "Reset" or "Plan"; info nodes carry a value after ":" or a date/size
    if (sep === -1 && !parseDate(clean) && parseBytes(clean) == null) continue;
    return { field, label, value: value || clean, original: name };
  }
  return null;
}

/**
 * @param {string[]} rawLines provider share links (before renaming)
 * @param {string|null} userinfo `subscription-userinfo` header
 * @param {number} [now]
 */
function extractAccountInfo(rawLines, userinfo, now = Date.now()) {
  const items = [];
  for (const line of rawLines || []) {
    const i = String(line).indexOf("#");
    if (i === -1) continue;
    const item = infoItem(safeDecode(line.slice(i + 1)));
    if (item) items.push(item);
  }
  const header = parseUserinfo(userinfo);
  const info = { at: now, source: header ? (items.length ? "header+nodes" : "header") : items.length ? "nodes" : "none", items };
  const pick = f => items.find(x => x.field === f);

  // traffic
  if (header && (header.total || header.download || header.upload)) {
    const used = (header.upload || 0) + (header.download || 0);
    info.traffic = { used, total: header.total || null, remaining: header.total ? Math.max(0, header.total - used) : null, upload: header.upload || 0, download: header.download || 0 };
  } else {
    const rem = pick("remaining"), used = pick("used"), tot = pick("total");
    if (rem || used || tot) {
      const t = { remaining: rem ? parseBytes(rem.value) : null, used: used ? parseBytes(used.value) : null, total: tot ? parseBytes(tot.value) : null };
      if (t.total != null && t.remaining != null && t.used == null) t.used = Math.max(0, t.total - t.remaining);
      if (t.total != null && t.used != null && t.remaining == null) t.remaining = Math.max(0, t.total - t.used);
      info.traffic = t;
    }
  }
  // expiry
  if (header && header.expire) info.expire = header.expire * 1000;
  else if (pick("expire")) info.expire = parseDate(pick("expire").value) || undefined;
  if (info.expire) info.daysLeft = Math.floor((info.expire - now) / 86400000);
  // reset
  const reset = pick("reset");
  if (reset) {
    const d = parseDate(reset.value);
    if (d) { info.reset = d; info.resetDaysLeft = Math.ceil((d - now) / 86400000); }
    else info.resetText = reset.value;
  }
  const rd = pick("resetDays");
  if (rd && !info.reset) { const n = parseInt(rd.value, 10); if (Number.isFinite(n)) info.resetDaysLeft = n; }
  for (const f of ["plan", "website", "support"]) { const x = pick(f); if (x) info[f] = x.value; }
  return info;
}

module.exports = { extractAccountInfo, parseUserinfo, parseBytes, parseDate, infoItem };
