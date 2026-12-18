"use strict";
/* KarVault QA — run before EVERY code change is pushed/reported done.
   Usage: npm test   (or: node qa/run.js)
   Exit code 0 = all green, 1 = failures. */
const { runAll } = require("./framework");
require("./auth.test");
require("./cars.test");
require("./groups.test");
require("./trips.test");
require("./expenses.test");
require("./ui.test");
require("./security.test");
require("./features.test");

runAll().then((code) => process.exit(code));
