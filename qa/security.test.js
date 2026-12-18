"use strict";
/* Security hardening (2026-12-18 external review): DB rules live in the
   migration SQL (asserted statically here); app behaviour + RPC
   validation are exercised through the harness fake, which mirrors
   the migration's checks. */
const fs = require("fs");
const path = require("path");
const { test, assert, eq, includes, notIncludes } = require("./framework");
const { makeApp, ROOT } = require("./harness");

const MIG = fs.readFileSync(path.join(ROOT, "supabase", "migrations",
  "20261218170000_karvault_security_hardening.sql"), "utf8");
const today = () => new Date().toISOString().slice(0, 10);

test("security: migration validates trips/expenses/passengers at DB level", () => {
  for (const needle of [
    "trip_record_ok(group_id, driver_id, car_id)",
    "expense_record_ok(group_id, paid_by, car_id)",
    "passenger_ok(trip_id, user_id)",
    '"trips update"', '"expenses update"',
    '"passengers insert"', '"passengers update"', '"passengers delete"',
    "is_driver_of(gid, driver)", "is_member_of(gid, payer)",
    "uid <> t.driver_id",
    "file_size_limit = 10485760", "allowed_mime_types",
    "create table if not exists public.expense_participants",
    "function public.create_expense", "function public.create_trip",
    "function public.create_group"
  ]) includes(MIG, needle, "migration contains: " + needle);
  // group_cars was already enforced by the rotation migration.
  const rot = fs.readFileSync(path.join(ROOT, "supabase", "migrations",
    "20261217193000_karvault_group_car_rotation.sql"), "utf8");
  includes(rot, "owner_id = auth.uid()", "group_cars owner check");
  includes(rot, "is_group_member(group_id)", "group_cars member check");
  includes(rot, "primary key (group_id, car_id)", "group_cars unique link");
});

test("security: group expense snapshots participants at creation", async () => {
  const app = await makeApp();
  app.kv.showView("expenses", { skipRefresh: true });
  const sel = app.$("expGroup"); sel.value = "g1"; await app.change(sel);
  const form = app.$("expenseForm");
  app.setField(form, "amount", "90");
  app.setField(form, "car_id", ""); // No car / general
  await app.submit(form);
  eq(app.db.tables.expenses.length, 1, "expense saved via RPC");
  const snap = app.db.tables.expense_participants;
  eq(snap.length, 3, "all 3 current members snapshotted");
  assert(snap.every((r) => r.share === 30), "equal shares frozen");
  assert(app.db.calls.some((c) => c[0] === "rpc" && c[1] === "create_expense"),
    "transactional RPC used");
});

test("security: settle-up uses snapshot, leaving does not re-split history", async () => {
  const app = await makeApp({ tables: {
    expenses: [{ id: "x1", group_id: "g1", car_id: null, paid_by: "u1",
      created_by: "u1", category: "fuel", amount: 90, note: null,
      expense_date: today(), created_at: "2026-12-17T10:00:00Z" }],
    expense_participants: [
      { expense_id: "x1", user_id: "u1", share: 30 },
      { expense_id: "x1", user_id: "u2", share: 30 },
      { expense_id: "x1", user_id: "u3", share: 30 } ],
    // u3 has since left: only u1+u2 are current members.
    group_members: [
      { id: "m1", group_id: "g1", user_id: "u1", role: "owner", is_driver: true },
      { id: "m2", group_id: "g1", user_id: "u2", role: "member", is_driver: true } ]
  } });
  const bal = app.kv.groupBalances("g1");
  eq(bal.u1, 60, "payer owed the other two frozen shares");
  eq(bal.u2, -30, "share unchanged after member left (not 45)");
  eq(bal.u3, -30, "departed member still owes their frozen share");
});

test("security: old expense without snapshot falls back to current members", async () => {
  const app = await makeApp({ tables: {
    expenses: [{ id: "x1", group_id: "g1", car_id: null, paid_by: "u1",
      created_by: "u1", category: "fuel", amount: 90, note: null,
      expense_date: today(), created_at: "2026-12-17T10:00:00Z" }]
  } });
  const bal = app.kv.groupBalances("g1");
  eq(bal.u1, 60); eq(bal.u2, -30); eq(bal.u3, -30);
});

test("security: trip created via one RPC with passengers", async () => {
  const app = await makeApp();
  app.kv.showView("trips", { skipRefresh: true });
  const form = app.$("tripForm");
  const gsel = form.querySelector('[name="group_id"]');
  gsel.value = "g1"; await app.change(gsel);
  app.setField(form, "destination", "Galway");
  const pax = form.querySelector('[name="passengers"][value="u2"]');
  if (pax) pax.checked = true;
  await app.submit(form);
  eq(app.db.tables.trips.length, 1, "trip saved");
  assert(app.db.calls.some((c) => c[0] === "rpc" && c[1] === "create_trip"),
    "transactional RPC used, not two-step insert");
});

test("security: documents reject oversize and wrong-type files", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.$("docForm");
  app.setField(form, "name", "Big scan");
  const input = form.querySelector('[name="file"]');
  const big = new app.window.File(["x"], "big.pdf", { type: "application/pdf" });
  Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
  Object.defineProperty(input, "files", { value: [big], configurable: true });
  await app.submit(form);
  includes(app.toastText(), "over 10 MB");
  eq(app.db.tables.documents.length, 0, "oversize not saved");

  const exe = new app.window.File(["x"], "evil.exe",
    { type: "application/x-msdownload" });
  Object.defineProperty(input, "files", { value: [exe], configurable: true });
  await app.submit(form);
  includes(app.toastText(), "Only photos");
  eq(app.db.tables.documents.length, 0, "wrong type not saved");
  assert(!app.storageCalls.some((c) => c[0] === "upload"),
    "nothing reached storage");
});

test("security: document delete keeps row if storage removal fails", async () => {
  const app = await makeApp({
    storageRemoveError: "storage unavailable",
    tables: { documents: [
      { id: "doc1", owner_id: "u1", car_id: "car1", name: "NCT record",
        storage_path: "u1/nct.pdf", created_at: "2026-12-01T10:00:00Z" } ] }
  });
  app.kv.showView("car", { skipRefresh: true });
  app.q("[data-del-doc]").click();
  await app.settle();
  eq(app.db.tables.documents.length, 1, "row kept when file delete fails");
  includes(app.toastText(), "document was kept");
});

test("security: pen-test hardening migration blocks rotation gaming", () => {
  const mig = fs.readFileSync(path.join(ROOT, "supabase", "migrations",
    "20261218193000_karvault_pentest_hardening.sql"), "utf8");
  includes(mig, "trips_distance_nonnegative");
  includes(mig, "distance_km >= 0");
  includes(mig, "trips_date_not_future");
  includes(mig, "expenses_date_not_future");
});


/* ---- second external review (2026-12-18) ---- */
const MIG2 = fs.readFileSync(path.join(ROOT, "supabase", "migrations",
  "20261218200000_karvault_review2_fixes.sql"), "utf8");

test("security2: helper functions revoked from public/anon", () => {
  for (const fn of ["is_group_member(uuid)", "shares_group_with(uuid)",
      "can_see_trip(uuid)", "car_shared_with_me(uuid)",
      "is_group_car(uuid, uuid)", "expense_car_ok(uuid, uuid)",
      "car_in_my_group_history(uuid)", "profile_in_my_group_history(uuid)",
      "is_member_of(uuid, uuid)", "is_driver_of(uuid, uuid)",
      "is_group_owner(uuid)", "trip_record_ok(uuid, uuid, uuid)",
      "expense_record_ok(uuid, uuid, uuid)", "passenger_ok(uuid, uuid)",
      "can_see_expense(uuid)", "on_group_member_removed()"]) {
    includes(MIG2, "revoke all on function public." + fn + " from public, anon",
      "revoked: " + fn);
    includes(MIG2, "grant execute on function public." + fn + " to authenticated",
      "authenticated keeps: " + fn);
  }
  includes(MIG2, "alter default privileges in schema public");
  includes(MIG2, "revoke execute on functions from public");
  // email_exists is the accepted submit-only trade-off: untouched.
  notIncludes(MIG2, "revoke all on function public.email_exists");
});

test("security2: migration has cents rounding + join rate limit", () => {
  for (const needle of ["total_cents", "extra_cents", "base_cents",
      "join_request_log", "attempts >= 10", "pending_count >= 5",
      "'rate_limited'", "'invalid'",
      "revoke all on table public.join_request_log from public, anon, authenticated"])
    includes(MIG2, needle, "migration contains: " + needle);
});

test("security2: expense shares are whole cents summing to amount", async () => {
  const app = await makeApp();
  app.kv.showView("expenses", { skipRefresh: true });
  const sel = app.$("expGroup"); sel.value = "g1"; await app.change(sel);
  const form = app.$("expenseForm");
  app.setField(form, "amount", "100");
  app.setField(form, "car_id", "");
  await app.submit(form);
  const shares = app.db.tables.expense_participants
    .map((r) => r.share).sort((a, b) => b - a);
  eq(JSON.stringify(shares), JSON.stringify([33.34, 33.33, 33.33]),
    "100 split 3 ways in whole cents");
  eq(Math.round(shares.reduce((a, b) => a + b, 0) * 100), 10000,
    "shares sum exactly to the amount");
});

test("security2: account deletion aborts if document files fail", async () => {
  const app = await makeApp({
    storageRemoveError: "storage unavailable",
    tables: { documents: [
      { id: "d1", owner_id: "u1", car_id: "car1", name: "Insurance",
        storage_path: "u1/ins.pdf", created_at: "2026-12-12T10:00:00Z" } ] }
  });
  app.kv.showView("account", { skipRefresh: true });
  const form = app.$("deleteAccountForm");
  app.setField(form, "password", "secret1");
  app.setField(form, "confirm", "DELETE");
  await app.submit(form);
  assert(app.db.tables.cars.some((c) => c.owner_id === "u1"),
    "cars kept: deletion aborted");
  assert(!app.db.calls.some((c) => c[0] === "rpc" && c[1] === "delete_my_account"),
    "delete RPC never called");
  includes(app.toastText(), "account not deleted");
});

test("security2: no non-transactional fallbacks remain", async () => {
  for (const f of ["auth", "cars", "documents", "expenses", "groups",
                   "shared", "trips"]) {
    const src = fs.readFileSync(path.join(ROOT, "js", f + ".js"), "utf8");
    notIncludes(src, "PGRST202", f + ".js has no RPC-missing fallback");
  }
  const app = await makeApp({ missingRpc: ["create_expense", "create_group"] });
  app.kv.showView("expenses", { skipRefresh: true });
  const form = app.$("expenseForm");
  app.setField(form, "amount", "50");
  await app.submit(form);
  eq(app.db.tables.expenses.length, 0,
    "expense not saved by direct insert when RPC fails");
  app.kv.showView("groups", { skipRefresh: true });
  const gform = app.$("groupForm");
  app.setField(gform, "name", "Nope");
  app.setField(gform, "car_id", "car1");
  await app.submit(gform);
  eq(app.db.tables.groups.length, 1,
    "group not created by direct inserts when RPC fails");
});

test("security2: join attempts are rate-limited", async () => {
  const now = new Date().toISOString();
  const app = await makeApp({ tables: {
    groups: [{ id: "g9", name: "Friends", owner_id: "u2",
      invite_code: "FRIEND", created_at: "2026-12-12T10:00:00Z" }],
    group_members: [{ id: "m9", group_id: "g9", user_id: "u2",
      role: "owner", is_driver: true }],
    group_cars: [],
    join_request_log: Array.from({ length: 10 }, (_, i) =>
      ({ id: "jl" + i, user_id: "u1", created_at: now }))
  } });
  app.kv.showView("groups", { skipRefresh: true });
  const form = app.$("joinForm");
  app.setField(form, "code", "FRIEND");
  await app.submit(form);
  includes(app.toastText(), "Too many join attempts");
  assert(!app.db.tables.group_members.some((m) => m.user_id === "u1"),
    "no request recorded while rate-limited");
});

test("security2: schema snapshot matches final state", () => {
  const snap = fs.readFileSync(path.join(ROOT, "supabase-schema.sql"), "utf8");
  for (const needle of ["expense_participants", "public.settlements",
      "request_join_group", "trip_record_ok", "join_request_log",
      "trips_distance_nonnegative", "delete_my_account",
      "20261218200000_karvault_review2_fixes.sql",
      "migrations are the source of truth"])
    includes(snap, needle, "snapshot contains: " + needle);
});
