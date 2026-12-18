"use strict";
const fs = require("fs");
const path = require("path");
const { test, assert, eq, includes, notIncludes } = require("./framework");
const { makeApp, INDEX, APP, CSS, ROOT, MODULES, MODULE_FILES, ENTRY } =
  require("./harness");

const visibleViews = (app) => ["home", "trips", "car", "expenses", "groups", "account"]
  .filter((v) => !app.$("view-" + v).classList.contains("hidden"));

test("ui: splash first — no landing/auth flash for logged-in user", async () => {
  // Initial HTML: splash visible, everything else hidden.
  assert(/id="splashScreen" class="splash"/.test(INDEX), "splash visible in initial HTML");
  for (const id of ["homeScreen", "authScreen", "mainScreen"])
    assert(new RegExp(`id="${id}" class="hidden"`).test(INDEX), id + " hidden initially");
  const app = await makeApp();
  assert(app.$("splashScreen").classList.contains("hidden"), "splash hidden after load");
  assert(!app.$("mainScreen").classList.contains("hidden"), "app shown");
  assert(app.$("homeScreen").classList.contains("hidden"), "landing never shown");
});

test("ui: exactly one tab panel visible on every switch (no ghosting)", async () => {
  const app = await makeApp();
  for (const view of ["trips", "car", "expenses", "groups", "account", "home"]) {
    app.q(`#bottomNav button[data-view="${view}"]`)?.click() ||
      app.kv.showView(view);
    await app.settle();
    eq(visibleViews(app).join(","), view, "only " + view + " visible");
    for (const v of ["home", "trips", "car", "expenses", "groups", "account"])
      if (v !== view) eq(app.$("view-" + v).style.display, "none", v + " display none");
  }
});

test("ui: tab switch refetches data (change elsewhere appears, no reload)", async () => {
  const app = await makeApp();
  app.kv.showView("home", { skipRefresh: true });
  // A trip appears "on another device".
  app.db.tables.trips.push({ id: "tX", group_id: "g1", driver_id: "u2",
    car_id: "car2", destination: "Airport run", distance_km: 20,
    trip_date: new Date().toISOString().slice(0, 10), created_by: "u2",
    note: null, created_at: "2026-12-17T11:00:00Z" });
  app.q('#bottomNav button[data-view="trips"]').click();
  await app.settle();
  includes(app.$("view-trips").textContent, "Airport run");
});

test("ui: toast floats, auto-dismisses after 4s, clears on tab switch", async () => {
  const app = await makeApp();
  app.kv.mainMsg("Document deleted.", "ok");
  assert(app.q("#toastStack .toast"), "toast in floating stack");
  app.kv.showView("trips");
  await app.settle();
  eq(app.qa("#toastStack .toast").length, 0, "cleared on tab switch");
  app.kv.mainMsg("Saved.", "ok");
  eq(app.qa("#toastStack .toast").length, 1);
  await app.fireTimers(4000);
  eq(app.qa("#toastStack .toast").length, 0, "auto-dismissed at 4s");
});

test("ui: same-view refresh does not scroll the page", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const before = app.scrolls.length;
  await app.kv.refresh("Document deleted.");
  await app.settle();
  eq(app.scrolls.length, before, "no scroll on same-view refresh");
  includes(app.toastText(), "Document deleted");
  app.kv.showView("home");
  assert(app.scrolls.length > before, "tab change scrolls to top once");
});

test("ui: no 'Hi <name>' greeting anywhere", async () => {
  const app = await makeApp();
  for (const v of ["home", "trips", "car", "expenses", "groups", "account"]) {
    app.kv.showView(v, { skipRefresh: true });
    notIncludes(app.$("view-" + v).textContent, "Hi Pavan");
  }
  assert(!/hello/i.test(APP), "no greeting code left in app.js");
});

test("ui: inputs are >=16px (no iOS auto-zoom), no backdrop-filter", () => {
  notIncludes(CSS, "backdrop-filter", "blur caused iOS tab ghosting");
  const inputRule = CSS.match(/input,select,textarea\{[^}]*\}/) ||
    CSS.match(/input[^{]*\{[^}]*font-size:16px[^}]*\}/);
  assert(inputRule, "input font-size rule present");
  includes(CSS, "font-size:16px");
  assert(!/maximum-scale|user-scalable=no/.test(INDEX), "no zoom-disabling hack");
  includes(INDEX, "width=device-width, initial-scale=1");
});

test("ui: desktop layout rules present (two-column app views, nav pill)", () => {
  includes(CSS, "@media (min-width:900px)");
  assert(/#mainScreen \.view[^{]*\{[^}]*grid/.test(CSS) ||
         /\.view[^{]*\{[^}]*grid-template-columns/.test(CSS),
    "desktop view grid present");
  includes(CSS, "@media (min-width:1400px)", "wide-desktop cap present");
});

test("ui: people-picker chips are compact (small checkbox)", () => {
  assert(/input\[type="checkbox"\][^{]*\{[^}]*width:16px/.test(CSS) ||
         /checkbox[^{]*\{[^}]*16px/.test(CSS), "16px checkbox rule");
});

test("static: every migration the app depends on exists in repo", () => {
  const mig = fs.readdirSync(path.join(ROOT, "supabase", "migrations")).join("\n");
  for (const needle of ["group_car_rotation", "expense_car", "join_options",
                        "leave_group", "reminder_date", "unique_car_reg",
                        "email_exists"])
    includes(mig, needle, "migration present: " + needle);
  const leave = fs.readFileSync(path.join(ROOT, "supabase", "migrations",
    fs.readdirSync(path.join(ROOT, "supabase", "migrations"))
      .find((f) => f.includes("leave_group"))), "utf8");
  includes(leave, "group_cars", "leave migration unlinks cars");
});

test("static: app.js parses and cache-bust versions are in index.html", () => {
  new Function(APP.replace(/boot\(\);\s*$/, "")); // syntax check only
  assert(/app\.js\?v=\d+/.test(INDEX), "app.js cache-busted");
  assert(/styles\.css\?v=\d+/.test(INDEX), "styles.css cache-busted");
});

test("static: ES modules wired — entry boots auth, imports cache-busted", () => {
  assert(/<script type="module" src="app\.js\?v=\d+"><\/script>/.test(INDEX),
    "index loads app.js as a module");
  includes(ENTRY, 'from "./js/auth.js?v=', "entry imports boot from auth module");
  includes(ENTRY, "boot();");
  for (const name of MODULE_FILES) {
    const src = MODULES[name];
    assert(src.length > 200, name + " module has real content");
    for (const m of src.matchAll(/^import \{[^}]*\} from "([^"]*)";$/gm))
      assert(/^\.\/[a-z]+\.js\?v=\d+$/.test(m[1]),
        name + " import cache-busted: " + m[1]);
    assert(!/^export default/m.test(src), name + ": no default exports");
  }
});
