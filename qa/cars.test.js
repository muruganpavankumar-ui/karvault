"use strict";
const { test, assert, eq, includes } = require("./framework");
const { makeApp } = require("./harness");

const iso = (offsetDays) => {
  const d = new Date(); d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

test("cars: add a car from My car", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.$("carForm");
  app.setField(form, "make", "Toyota");
  app.setField(form, "model", "Corolla");
  app.setField(form, "reg", "221d12345");
  await app.submit(form);
  assert(app.db.tables.cars.some((c) => c.reg === "221D12345"), "car inserted");
  includes(app.toastText(), "Car added");
});

test("cars: duplicate registration on own account is rejected (spaces/case ignored)", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.$("carForm");
  app.setField(form, "make", "Audi");
  app.setField(form, "model", "Q2");
  app.setField(form, "reg", "182 d31396");
  await app.submit(form);
  includes(app.toastText(), "This car is already added");
  eq(app.db.tables.cars.filter((c) => c.owner_id === "u1").length, 1, "no duplicate row");
});

test("cars: no-car account sees Add your car empty state", async () => {
  const app = await makeApp({ tables: { cars: [], group_cars: [] } });
  app.kv.showView("car", { skipRefresh: true });
  includes(app.$("view-car").textContent, "No car on your account");
  includes(app.$("view-car").textContent, "use groups, trips and expenses as a passenger");
});

test("dates: per-item Edit opens only that item, pre-filled", async () => {
  const app = await makeApp({ tables: { car_dates: [
    { id: "d1", car_id: "car1", owner_id: "u1", kind: "nct", due_date: iso(60), reminder_date: iso(30) }
  ] } });
  app.kv.showView("car", { skipRefresh: true });
  const btn = app.q('.edit-date-btn[data-kind="nct"]');
  eq(btn.textContent, "Edit");
  btn.click();
  const open = app.qa(".dateForm:not(.hidden)");
  eq(open.length, 1, "exactly one date form open");
  eq(open[0].querySelector('[name="due_date"]').value, iso(60), "due pre-filled");
  eq(open[0].querySelector('[name="reminder_date"]').value, iso(30), "reminder pre-filled");
  eq(app.q('.edit-date-btn[data-kind="tax"]').textContent, "Add", "unset item says Add");
});

test("dates: reminder after due date is rejected", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.q('.dateForm[data-kind="nct"]');
  app.setField(form, "due_date", iso(30));
  app.setField(form, "reminder_date", iso(31));
  await app.submit(form);
  includes(app.toastText(), "Reminder date cannot be after the due date");
  eq(app.db.tables.car_dates.length, 0, "nothing saved");
});

test("dates: reminder in the past is rejected", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.q('.dateForm[data-kind="nct"]');
  app.setField(form, "due_date", iso(30));
  app.setField(form, "reminder_date", iso(-1));
  await app.submit(form);
  includes(app.toastText(), "Reminder date cannot be in the past");
  eq(app.db.tables.car_dates.length, 0, "nothing saved");
});

test("dates: valid due + reminder saves", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.q('.dateForm[data-kind="insurance"]');
  app.setField(form, "due_date", iso(90));
  app.setField(form, "reminder_date", iso(10));
  await app.submit(form);
  eq(app.db.tables.car_dates.length, 1);
  eq(app.db.tables.car_dates[0].kind, "insurance");
  includes(app.toastText(), "Date saved");
});

test("documents: upload saves file + row, toast shows", async () => {
  const app = await makeApp();
  app.kv.showView("car", { skipRefresh: true });
  const form = app.$("docForm");
  app.setField(form, "name", "Insurance certificate 2026");
  const fileInput = form.querySelector('[name="file"]');
  const file = new app.window.File(["pdf"], "insurance cert.pdf", { type: "application/pdf" });
  Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
  await app.submit(form);
  eq(app.db.tables.documents.length, 1, "document row saved");
  assert(app.storageCalls.some((c) => c[0] === "upload"), "file uploaded");
  includes(app.toastText(), "Document uploaded");
});

test("documents: delete removes row + storage, toast floats", async () => {
  const app = await makeApp({ tables: { documents: [
    { id: "doc1", owner_id: "u1", car_id: "car1", name: "NCT record",
      storage_path: "u1/nct.pdf", created_at: "2026-12-01T10:00:00Z" }
  ] } });
  app.kv.showView("car", { skipRefresh: true });
  app.q("[data-del-doc]").click();
  await app.settle();
  eq(app.db.tables.documents.length, 0, "row deleted");
  assert(app.storageCalls.some((c) => c[0] === "remove"), "storage removed");
  includes(app.toastText(), "Document deleted");
  assert(app.q("#toastStack .toast"), "message is a floating toast");
});
