"use strict";
const { test, assert, eq, includes } = require("./framework");
const { makeApp } = require("./harness");

const thisMonth = () => new Date().toISOString().slice(0, 10);
const expense = (id, over) => ({
  id, group_id: null, car_id: "car1", paid_by: "u1", created_by: "u1",
  category: "fuel", amount: 50, note: null, expense_date: thisMonth(),
  created_at: "2026-12-17T10:00:00Z", ...over
});
const openExpenses = async (app, gid) => {
  app.kv.showView("expenses", { skipRefresh: true });
  if (gid !== undefined) {
    const sel = app.$("expGroup");
    sel.value = gid;
    await app.change(sel);
  }
};

test("expenses: personal car picker lists my cars + general, sole car pre-selected", async () => {
  const app = await makeApp();
  await openExpenses(app, "");
  const opts = [...app.$("expCar").options];
  eq(app.$("expCar").value, "car1", "sole car pre-selected");
  assert(opts.some((o) => o.value === "" && /general/i.test(o.textContent)), "general option");
  assert(!opts.some((o) => o.value === "car2"), "other people's cars not listed");
});

test("expenses: group car picker lists group-linked cars with owners", async () => {
  const app = await makeApp();
  await openExpenses(app, "g1");
  const labels = [...app.$("expCar").options].map((o) => o.textContent);
  assert(labels.some((t) => t.includes("Pavan's Audi Q2")), "my car labelled: " + labels);
  assert(labels.some((t) => t.includes("Nithishh's BMW C2")), "housemate car labelled");
});

test("expenses: multiple cars force an explicit choice", async () => {
  const app = await makeApp({ tables: { cars: [
    { id: "car1", owner_id: "u1", make: "Audi", model: "Q2", reg: "182D31396", year: 2018, created_at: "2026-12-12T10:00:00Z" },
    { id: "car9", owner_id: "u1", make: "Toyota", model: "Corolla", reg: "221D12345", year: 2022, created_at: "2026-12-12T10:00:00Z" }
  ] } });
  await openExpenses(app, "");
  eq(app.$("expCar").value, "__choose", "choose-a-car placeholder");
  const form = app.$("expenseForm");
  app.setField(form, "amount", "40");
  await app.submit(form);
  includes(app.toastText(), "Choose which car this expense is for");
  eq(app.db.tables.expenses.length, 0, "not saved without a choice");
  app.setField(form, "car_id", "car9");
  await app.submit(form);
  eq(app.db.tables.expenses.length, 1);
  eq(app.db.tables.expenses[0].car_id, "car9", "chosen car saved, not first car");
});

test("expenses: general expense saves with no car", async () => {
  const app = await makeApp();
  await openExpenses(app, "");
  const form = app.$("expenseForm");
  app.setField(form, "car_id", "");
  app.setField(form, "amount", "12.50");
  await app.submit(form);
  eq(app.db.tables.expenses.length, 1);
  eq(app.db.tables.expenses[0].car_id, null);
});

test("expenses: group expense splits equally in settle-up", async () => {
  const app = await makeApp({ tables: { expenses: [
    expense("x1", { group_id: "g1", amount: 90 })
  ] } });
  const bal = app.kv.groupBalances("g1");
  eq(Math.round(bal.u1), 60, "payer is owed 2 shares");
  eq(Math.round(bal.u2), -30);
  eq(Math.round(bal.u3), -30);
  app.kv.showView("expenses", { skipRefresh: true });
  includes(app.$("view-expenses").textContent, "Settle up");
  includes(app.$("view-expenses").textContent, "is owed €60.00");
});

test("expenses: by-car summary and filter chips", async () => {
  const app = await makeApp({ tables: { expenses: [
    expense("x1", { amount: 50 }),
    expense("x2", { amount: 20, car_id: null, category: "parking" })
  ] } });
  app.kv.showView("expenses", { skipRefresh: true });
  includes(app.$("view-expenses").textContent, "By car this month");
  includes(app.$("view-expenses").textContent, "€50.00");
  const generalChip = app.q('[data-exp-filter=""]');
  assert(generalChip, "general filter chip present");
  generalChip.click();
  await app.settle();
  const rows = app.$("view-expenses").textContent;
  includes(rows, "€20.00");
  // Recent list filtered: fuel row gone from list (summary still shows totals).
  // Scope to the Recent expenses card itself: data-first order puts
  // the by-car summary (with its €50 total) after it in the DOM.
  const recentCard = [...app.qa("#view-expenses .card")]
    .find((c) => c.querySelector("h2")?.textContent === "Recent expenses");
  assert(recentCard && !recentCard.textContent.includes("€50.00"),
    "car expense filtered out of recent list");
});

test("expenses: date picker caps at today (no future expenses)", async () => {
  const app = await makeApp();
  await openExpenses(app, "");
  const date = app.q('#expenseForm [name="expense_date"]');
  eq(date.max, thisMonth(), "max = today");
  const tripApp = app;
  tripApp.kv.showView("trips", { skipRefresh: true });
  eq(app.q('#tripForm [name="trip_date"]').max, thisMonth(), "trip date max = today");
});
