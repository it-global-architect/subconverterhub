"use strict";
/* Put the synthetic test template and its rule lists into a data directory (after seeding). */
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "fixtures");
module.exports = function useFixture(dataDir) {
  fs.copyFileSync(path.join(DIR, "template.toml"), path.join(dataDir, "template.toml"));
  fs.mkdirSync(path.join(dataDir, "rules"), { recursive: true });
  for (const f of fs.readdirSync(path.join(DIR, "rules"))) fs.copyFileSync(path.join(DIR, "rules", f), path.join(dataDir, "rules", f));
  try { fs.unlinkSync(path.join(dataDir, "rulelists.json")); } catch {}
};
