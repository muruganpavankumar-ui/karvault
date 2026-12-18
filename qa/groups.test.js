"use strict";
const { test, assert, eq, includes, notIncludes } = require("./framework");
const { makeApp } = require("./harness");

test("groups: create requires a car on the account", async () => {
  const app = await makeApp({ tables: { cars: [], group_cars: [], groups: [], group_members: [] } });
  app.kv.showView("groups", { skipRefresh: true });
  assert(!app.$("groupForm"), "no create form without a car");
  includes(app.$("view-groups").textContent, "first add at least one car");
  assert(app.q('[data-goto-view="car"]'), "shortcut to add car");
});

test("groups: create asks which car to connect and links it", async () => {
  const app = await makeApp({ tables: { groups: [], group_members: [], group_cars: [] } });
  app.kv.showView("groups", { skipRefresh: true });
  const form = app.$("groupForm");
  assert(form.querySelector('[name="car_id"]'), "car picker present");
  app.setField(form, "name", "House");
  app.setField(form, "car_id", "car1");
  await app.submit(form);
  eq(app.db.tables.groups.length, 1, "group created");
  const g = app.db.tables.groups[0];
  assert(app.db.tables.group_cars.some((r) => r.group_id === g.id && r.car_id === "car1"),
    "creator car linked");
  assert(app.db.tables.group_members.some((m) => m.group_id === g.id && m.role === "owner"),
    "creator is owner");
});

test("groups: join by code requests approval with car + passenger-only choices", async () => {
  const app = await makeApp({ tables: {
    groups: [{ id: "g9", name: "Friends", owner_id: "u2", invite_code: "FRIEND", created_at: "2026-12-12T10:00:00Z" }],
    group_members: [{ id: "m9", group_id: "g9", user_id: "u2", role: "owner", is_driver: true }],
    group_cars: [{ id: "gc9", group_id: "g9", car_id: "car2", owner_id: "u2" }]
  } });
  app.kv.showView("groups", { skipRefresh: true });
  const form = app.$("joinForm");
  app.setField(form, "code", "friend");
  app.setField(form, "car_id", "car1");
  app.setField(form, "is_driver", "false");
  await app.submit(form);
  const m = app.db.tables.group_members.find((x) => x.group_id === "g9" && x.user_id === "u1");
  assert(m, "request recorded");
  eq(m.status, "pending", "waiting for owner approval");
  eq(m.is_driver, false, "passenger only stored");
  eq(m.pending_car_id, "car1", "car choice saved for approval");
  assert(!app.db.tables.group_cars.some((r) => r.group_id === "g9" && r.car_id === "car1"),
    "car not connected until approved");
  includes(app.toastText(), "owner needs to approve");
  includes(app.$("view-groups").textContent, "Waiting for approval");
});

test("groups: join by code skipping car, as driver", async () => {
  const app = await makeApp({ tables: {
    groups: [{ id: "g9", name: "Friends", owner_id: "u2", invite_code: "FRIEND", created_at: "2026-12-12T10:00:00Z" }],
    group_members: [{ id: "m9", group_id: "g9", user_id: "u2", role: "owner", is_driver: true }],
    group_cars: []
  } });
  app.kv.showView("groups", { skipRefresh: true });
  const form = app.$("joinForm");
  app.setField(form, "code", "FRIEND");
  app.setField(form, "car_id", "");
  app.setField(form, "is_driver", "true");
  await app.submit(form);
  const m = app.db.tables.group_members.find((x) => x.group_id === "g9" && x.user_id === "u1");
  assert(m && m.is_driver === true && m.status === "pending", "request as driver, pending");
  eq(app.db.tables.group_cars.length, 0, "no car linked");
});

test("groups: no-car member can join (passenger, no car picker)", async () => {
  const app = await makeApp({ tables: {
    cars: [], group_cars: [],
    groups: [{ id: "g9", name: "Friends", owner_id: "u2", invite_code: "FRIEND", created_at: "2026-12-12T10:00:00Z" }],
    group_members: [{ id: "m9", group_id: "g9", user_id: "u2", role: "owner", is_driver: true }]
  } });
  app.kv.showView("groups", { skipRefresh: true });
  includes(app.$("joinForm").textContent, "You have no car on your account");
  const form = app.$("joinForm");
  app.setField(form, "code", "FRIEND");
  app.setField(form, "is_driver", "false");
  await app.submit(form);
  assert(app.db.tables.group_members.some((m) => m.group_id === "g9" && m.user_id === "u1" && m.status === "pending"),
    "requested without a car");
});

test("groups: bad join code shows an error and does not join", async () => {
  const app = await makeApp();
  app.kv.showView("groups", { skipRefresh: true });
  const form = app.$("joinForm");
  app.setField(form, "code", "NOPE99");
  await app.submit(form);
  includes(app.toastText(), "No group found");
});

test("groups: invite link shows optional-questions prompt before joining", async () => {
  const app = await makeApp({ tables: {
    groups: [{ id: "g9", name: "Friends", owner_id: "u2", invite_code: "FRIEND", created_at: "2026-12-12T10:00:00Z" }],
    group_members: [{ id: "m9", group_id: "g9", user_id: "u2", role: "owner", is_driver: true }],
    group_cars: []
  } }, "https://karvault.online/?join=FRIEND");
  assert(app.$("pendingJoinForm"), "invite prompt shown, not auto-joined");
  eq(app.db.tables.group_members.filter((m) => m.user_id === "u1").length, 0, "not joined yet");
  const form = app.$("pendingJoinForm");
  app.setField(form, "car_id", "car1");
  app.setField(form, "is_driver", "true");
  await app.submit(form);
  assert(app.db.tables.group_members.some((m) => m.group_id === "g9" && m.user_id === "u1" && m.status === "pending"),
    "requested via invite prompt");
});

test("groups: invite link for a group already joined shows no prompt", async () => {
  const app = await makeApp({}, "https://karvault.online/?join=HOUSE1");
  assert(!app.$("pendingJoinForm"), "no prompt for existing member");
});

test("groups: leaving removes my car from the group rotation", async () => {
  const app = await makeApp();
  app.kv.showView("groups", { skipRefresh: true });
  app.q("[data-leave-group]").click();
  await app.settle();
  assert(!app.db.tables.group_members.some((m) => m.user_id === "u1"), "membership removed");
  assert(!app.db.tables.group_cars.some((r) => r.owner_id === "u1"), "car unlinked");
  assert(app.db.tables.group_cars.some((r) => r.owner_id === "u2"), "other car stays");
  includes(app.toastText(), "You left the group");
});

test("groups: owner leaving passes ownership to next member", async () => {
  const app = await makeApp();
  app.kv.showView("groups", { skipRefresh: true });
  app.q("[data-leave-group]").click();
  await app.settle();
  const g = app.db.tables.groups.find((x) => x.id === "g1");
  assert(g, "group survives");
  eq(g.owner_id, "u2", "ownership passed");
});

test("groups: sole owner leaving deletes the group", async () => {
  const app = await makeApp({ tables: {
    group_members: [{ id: "m1", group_id: "g1", user_id: "u1", role: "owner", is_driver: true }],
    group_cars: [{ id: "gc1", group_id: "g1", car_id: "car1", owner_id: "u1" }]
  } });
  app.kv.showView("groups", { skipRefresh: true });
  app.q("[data-leave-group]").click();
  await app.settle();
  eq(app.db.tables.groups.length, 0, "group deleted");
});

test("groups: owner can delete group; member sees no delete button", async () => {
  const app = await makeApp();
  app.kv.showView("groups", { skipRefresh: true });
  assert(app.q("[data-del-group]"), "owner sees delete");
  app.q("[data-del-group]").click();
  await app.settle();
  eq(app.db.tables.groups.length, 0, "group deleted");

  const app2 = await makeApp({ sessionEmail: "nithishh@example.com" });
  app2.kv.showView("groups", { skipRefresh: true });
  assert(!app2.q("[data-del-group]"), "member has no delete button");
  assert(app2.q("[data-leave-group]"), "member can leave");
});

test("groups: stale car of a departed member is hidden from rotation", async () => {
  const app = await makeApp({ tables: {
    group_members: [
      { id: "m2", group_id: "g1", user_id: "u2", role: "owner", is_driver: true }
    ],
    groups: [{ id: "g1", name: "House", owner_id: "u2", invite_code: "HOUSE1", created_at: "2026-12-12T10:00:00Z" }]
  }, sessionEmail: "nithishh@example.com" });
  // car1/gc1 belong to u1, who is no longer a member.
  const cars = app.kv.groupCars("g1");
  eq(cars.length, 1, "only current members' cars in rotation");
  eq(cars[0].car_id, "car2");
  app.kv.showView("groups", { skipRefresh: true });
  notIncludes(app.$("view-groups").textContent, "Someone's Audi");
});

test("groups: driver toggle switches me to passenger only and back", async () => {
  const app = await makeApp();
  app.kv.showView("groups", { skipRefresh: true });
  app.q("[data-toggle-driver]").click();
  await app.settle();
  eq(app.db.tables.group_members.find((m) => m.user_id === "u1").is_driver, false);
  app.q("[data-toggle-driver]").click();
  await app.settle();
  eq(app.db.tables.group_members.find((m) => m.user_id === "u1").is_driver, true);
});

test("groups: reset invite link is owner-only and kills the old code", async () => {
  const app = await makeApp({ tables: {
    trips: [{ id: "t1", group_id: "g1", driver_id: "u1", car_id: "car1",
      destination: "City", distance_km: 10, trip_date: "2026-12-17",
      created_by: "u1", note: null, created_at: "2026-12-17T10:00:00Z" }],
    expenses: [{ id: "x1", group_id: "g1", car_id: "car1", paid_by: "u1",
      created_by: "u1", category: "fuel", amount: 50, note: null,
      expense_date: "2026-12-17", created_at: "2026-12-17T10:00:00Z" }]
  } });
  app.kv.showView("groups", { skipRefresh: true });
  const btn = app.q("[data-reset-invite]");
  assert(btn, "owner sees reset button");
  const membersBefore = JSON.stringify(app.db.tables.group_members);
  btn.click();
  await app.settle();
  const g = app.db.tables.groups.find((x) => x.id === "g1");
  assert(g.invite_code !== "HOUSE1", "code changed");
  eq(g.invite_code.length, 6, "new code is 6 chars");
  includes(app.$("view-groups").textContent, g.invite_code, "new code shown");
  notIncludes(app.$("view-groups").textContent, "HOUSE1", "old code gone from UI");
  includes(app.toastText(), "old link and code no longer work");
  eq(JSON.stringify(app.db.tables.group_members), membersBefore, "members unchanged");
  eq(app.db.tables.trips.length, 1, "trips unchanged");
  eq(app.db.tables.expenses.length, 1, "expenses unchanged");

  // Old code no longer joins; new code does (as a fresh user, Cara is
  // already a member here so use the RPC the way joinGroup does).
  const oldTry = await app.sb.rpc("join_group_by_code",
    { code: "HOUSE1", p_is_driver: true, p_car_id: null });
  assert(!oldTry.error && oldTry.data === null,
    "old code fails (null, so the attempt log is not rolled back)");
  const newTry = await app.sb.rpc("join_group_by_code",
    { code: g.invite_code, p_is_driver: true, p_car_id: null });
  assert(!newTry.error && newTry.data.id === "g1", "new code requests to join");

  const app2 = await makeApp({ sessionEmail: "nithishh@example.com" });
  app2.kv.showView("groups", { skipRefresh: true });
  assert(!app2.q("[data-reset-invite]"), "non-owner member has no reset button");
});

test("groups: reset invite link retries on a code clash", async () => {
  const app = await makeApp({ tables: {
    groups: [
      { id: "g1", name: "House", owner_id: "u1", invite_code: "HOUSE1", created_at: "2026-12-12T10:00:00Z" },
      { id: "g2", name: "Other", owner_id: "u2", invite_code: "TAKEN2", created_at: "2026-12-12T10:00:00Z" }
    ]
  } });
  // Force makeInviteCode() to first generate the taken code, then a free one.
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const codes = ["TAKEN2", "FREE22"];
  let call = 0;
  app.window.crypto.getRandomValues = (buf) => {
    const code = codes[Math.min(call++, codes.length - 1)];
    for (let i = 0; i < buf.length; i++) buf[i] = chars.indexOf(code[i]);
    return buf;
  };
  app.kv.showView("groups", { skipRefresh: true });
  app.q("[data-reset-invite]").click();
  await app.settle();
  eq(app.db.tables.groups.find((x) => x.id === "g1").invite_code, "FREE22",
    "clash retried, free code saved");
  eq(app.db.tables.groups.find((x) => x.id === "g2").invite_code, "TAKEN2",
    "other group untouched");
  includes(app.toastText(), "old link and code no longer work");
});
