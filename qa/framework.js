"use strict";
/* Tiny QA framework: test(name, fn) + assertions. No extra deps. */
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}
function eq(actual, expected, msg) {
  if (actual !== expected)
    throw new Error((msg || "not equal") +
      ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function includes(hay, needle, msg) {
  if (!String(hay).includes(needle))
    throw new Error((msg || "missing text") +
      ` — expected ${JSON.stringify(needle)} in ${JSON.stringify(String(hay).slice(0, 300))}`);
}
function notIncludes(hay, needle, msg) {
  if (String(hay).includes(needle))
    throw new Error((msg || "unexpected text") +
      ` — did not expect ${JSON.stringify(needle)}`);
}

async function runAll() {
  let pass = 0;
  const failures = [];
  for (const t of tests) {
    try {
      await t.fn();
      pass++;
      console.log("  ok   " + t.name);
    } catch (err) {
      failures.push({ name: t.name, err });
      console.log("  FAIL " + t.name + "\n       " + err.message);
    }
  }
  console.log(`\nKarVault QA: ${pass}/${tests.length} passed` +
    (failures.length ? `, ${failures.length} FAILED` : " — all green ✅"));
  return failures.length ? 1 : 0;
}

module.exports = { test, assert, eq, includes, notIncludes, runAll, tests };
