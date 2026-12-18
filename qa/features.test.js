"use strict";
const fs = require("fs");
const path = require("path");
const { test, assert, eq, includes, notIncludes } = require("./framework");
const { makeApp, ROOT } = require("./harness");

const pendingSeed = {
  tables: {
    group_members: [
      { id: "m1", group_id: "g1", user_id: "u1", role: "owner", is_driver: true, status: "approved" },
      { id: "m2", group_id: "g1", user_id: "u2", role: "member", is_driver: true, status: "approved" },
      { id: "m3", group_id: "g1", user_id: "u3", role: "member", is_driver: false, status: "pending", pending_car_id: null }
    ]
  }
};

test("approval: owner approves a pending request", async () => {
  const app = await makeApp(pendingSeed);
  app.kv.showView("groups", { skipRefresh: true });
  includes(app.$("view-groups").textContent, "Join requests (1)");
  assert(app.q("[data-approve-join]"), "approve button for owner");
  app.q("[data-approve-join]").click();
  await app.settle();
  eq(app.db.tables.group_members.find((m) => m.user_id === "u3").status,
    "approved", "member approved");
  includes(app.toastText(), "is in the group now");
});

test("approval: owner declines; non-owner sees no request controls", async () => {
  const app = await makeApp(pendingSeed);
  app.kv.showView("groups", { skipRefresh: true });
  app.q("[data-decline-join]").click();
  await app.settle();
  assert(!app.db.tables.group_members.some((m) => m.user_id === "u3"),
    "pending row removed on decline");

  const app2 = await makeApp({ ...pendingSeed, sessionEmail: "nithishh@example.com" });
  app2.kv.showView("groups", { skipRefresh: true });
  assert(!app2.q("[data-approve-join]"), "member cannot approve");
  notIncludes(app2.$("view-groups").textContent, "Join requests");
});

test("approval: pending user sees waiting state, can cancel, no group data", async () => {
  const app = await makeApp({
    sessionEmail: "cara@example.com",
    tables: {
      groups: [{ id: "g9", name: "Friends", owner_id: "u2", invite_code: "FRIEND", created_at: "2026-12-12T10:00:00Z" }],
      group_members: [
        { id: "m9", group_id: "g9", user_id: "u2", role: "owner", is_driver: true, status: "approved" },
        { id: "m10", group_id: "g9", user_id: "u3", role: "member", is_driver: true, status: "pending" }
      ],
      group_cars: []
    }
  });
  eq(app.kv.data.groups.length, 0, "pending group not in approved groups");
  app.kv.showView("groups", { skipRefresh: true });
  includes(app.$("view-groups").textContent, "Waiting for approval");
  includes(app.$("view-groups").textContent, "Friends");
  app.q("[data-cancel-join]").click();
  await app.settle();
  assert(!app.db.tables.group_members.some((m) => m.user_id === "u3"),
    "request cancelled");
});

test("rotation: kilometres decide next car and driver, count breaks ties", async () => {
  const trip = (id, driver, car, km, date) => ({
    id, group_id: "g1", driver_id: driver, car_id: car, destination: "City",
    distance_km: km, trip_date: date, created_by: driver, note: null,
    created_at: date + "T10:00:00Z" });
  // Audi: 1 trip but 200 km. BMW: 3 trips but only 30 km total.
  const app = await makeApp({ tables: { trips: [
    trip("t1", "u1", "car1", 200, "2026-12-10"),
    trip("t2", "u2", "car2", 10, "2026-12-11"),
    trip("t3", "u2", "car2", 10, "2026-12-12"),
    trip("t4", "u2", "car2", 10, "2026-12-13")
  ] } });
  eq(app.kv.whichCarNext("g1", ["u1", "u2"]).car_id, "car2",
    "fewest km car next despite more uses");
  eq(app.kv.whoDrivesNext("g1", ["u1", "u2"]).id, "u2",
    "fewest km driver next despite more trips");
  app.kv.showView("trips", { skipRefresh: true });
  includes(app.$("view-trips").textContent, "200 km", "km shown in usage");
});

test("settlements: recorded payment moves balances and shows in history", async () => {
  const app = await makeApp({ tables: {
    expenses: [{ id: "x1", group_id: "g1", car_id: null, paid_by: "u1",
      created_by: "u1", category: "fuel", amount: 90, note: null,
      expense_date: "2026-12-17", created_at: "2026-12-17T10:00:00Z" }],
    expense_participants: [
      { expense_id: "x1", user_id: "u1", share: 30 },
      { expense_id: "x1", user_id: "u2", share: 30 },
      { expense_id: "x1", user_id: "u3", share: 30 }
    ]
  } });
  let bal = app.kv.groupBalances("g1");
  eq(Math.round(bal.u2), -30, "u2 owes 30 before settlement");
  app.kv.showView("expenses", { skipRefresh: true });
  const form = app.$("settlementForm");
  assert(form, "settlement form present");
  app.setField(form, "from_user", "u2");
  app.setField(form, "to_user", "u1");
  app.setField(form, "amount", "30");
  await app.submit(form);
  eq(app.db.tables.settlements.length, 1, "settlement recorded");
  bal = app.kv.groupBalances("g1");
  eq(Math.round(bal.u2), 0, "u2 settled after payment");
  eq(Math.round(bal.u1), 30, "u1 now only owed Cara's share");
  includes(app.$("view-expenses").textContent, "Settlement history");
  includes(app.$("view-expenses").textContent, "paid Pavan");
});

test("account: delete requires password + DELETE, anonymises history", async () => {
  const app = await makeApp({ tables: {
    documents: [{ id: "d1", owner_id: "u1", car_id: "car1", name: "Insurance",
      storage_path: "u1/ins.pdf", created_at: "2026-12-12T10:00:00Z" }],
    trips: [{ id: "t1", group_id: "g1", driver_id: "u1", car_id: "car1",
      destination: "City", distance_km: 10, trip_date: "2026-12-17",
      created_by: "u1", note: null, created_at: "2026-12-17T10:00:00Z" }]
  } });
  app.kv.showView("account", { skipRefresh: true });
  const form = app.$("deleteAccountForm");
  assert(form, "delete form present");
  app.setField(form, "password", "wrong");
  app.setField(form, "confirm", "DELETE");
  await app.submit(form);
  assert(app.db.tables.cars.some((c) => c.owner_id === "u1"),
    "wrong password: nothing deleted");
  app.setField(form, "password", "secret1");
  app.setField(form, "confirm", "delete");
  await app.submit(form);
  assert(!app.db.tables.cars.some((c) => c.owner_id === "u1"), "cars deleted");
  assert(!app.db.tables.documents.length, "documents deleted");
  assert(app.storageCalls.some((c) => c[0] === "remove"), "storage files removed");
  assert(!app.db.tables.group_members.some((m) => m.user_id === "u1"),
    "left groups");
  eq(app.db.tables.groups[0].owner_id, "u2", "ownership transferred");
  eq(app.db.tables.profiles.find((p) => p.id === "u1").name, "Former member",
    "history anonymised");
  eq(app.db.tables.trips.length, 1, "group trip history kept");
});

test("legal: privacy and terms pages exist and are linked", async () => {
  const privacy = fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8");
  const terms = fs.readFileSync(path.join(ROOT, "terms.html"), "utf8");
  includes(privacy, "Supabase");
  includes(privacy, "Resend");
  includes(privacy, "Former member");
  includes(terms, "not an official record");
  const app = await makeApp();
  assert(app.q('a[href="privacy.html"]'), "privacy linked");
  assert(app.q('a[href="terms.html"]'), "terms linked");
});

test("static: remaining-features migration covers approval/settlements/deletion", async () => {
  const mig = fs.readFileSync(path.join(ROOT, "supabase", "migrations",
    "20261218180000_karvault_remaining_features.sql"), "utf8");
  for (const needle of ["status = 'approved'", "request_join_group",
      "approve_join_request", "decline_join_request", "my_pending_groups",
      "create table if not exists public.settlements",
      "delete_my_account", "Former member", "delete from auth.users"])
    includes(mig, needle, "migration has " + needle);
});
