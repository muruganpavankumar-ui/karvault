"use strict";
const { test, assert, eq, includes, notIncludes } = require("./framework");
const { makeApp } = require("./harness");

const trip = (id, driver, car, date) => ({
  id, group_id: "g1", driver_id: driver, car_id: car, destination: "City",
  distance_km: 10, trip_date: date, created_by: driver, note: null,
  created_at: date + "T10:00:00Z"
});
const iso = (offsetDays) => {
  const d = new Date(); d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};
const openTrips = async (app, gid) => {
  app.kv.showView("trips", { skipRefresh: true });
  if (gid !== undefined) {
    const sel = app.q('#tripForm [name="group_id"]');
    sel.value = gid;
    await app.change(sel);
  }
};

test("trips: car is required — no 'Not recorded' option", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  const opts = [...app.$("tripCar").options].map((o) => o.textContent);
  assert(!opts.some((t) => /not recorded/i.test(t)), "no not-recorded option: " + opts);
  assert(app.$("tripCar").required, "car select is required");
});

test("trips: driver auto-selects their car; driver excluded from passengers", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  eq(app.$("tripDriver").value, "u1", "me as default driver");
  eq(app.$("tripCar").value, "car1", "my car auto-selected");
  const pax = [...app.document.querySelectorAll('[name="passengers"]')].map((c) => c.value);
  assert(!pax.includes("u1"), "driver not in passengers");
  assert(pax.includes("u2") && pax.includes("u3"), "others are passengers");
});

test("trips: changing driver swaps car + passenger list, keeps ticks", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  const cara = app.q('[name="passengers"][value="u3"]');
  cara.checked = true;
  const driver = app.$("tripDriver");
  driver.value = "u2";
  await app.change(driver);
  eq(app.$("tripCar").value, "car2", "new driver's car selected");
  const pax = [...app.document.querySelectorAll('[name="passengers"]')];
  assert(!pax.some((c) => c.value === "u2"), "new driver excluded");
  assert(pax.find((c) => c.value === "u3").checked, "passenger tick kept");
});

test("trips: manual car change sticks and does not change driver", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  const car = app.$("tripCar");
  car.value = "car2";
  await app.change(car);
  eq(app.$("tripDriver").value, "u1", "driver unchanged");
  eq(app.$("tripCar").value, "car2", "manual car kept (driving someone else's car)");
});

test("trips: passenger-only member is not in driver picker", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  const drivers = [...app.$("tripDriver").options].map((o) => o.value);
  assert(!drivers.includes("u3"), "Cara (passenger only) cannot be driver");
  includes(app.$("tripPassengers").textContent, "passenger only");
});

test("trips: saving a group trip stores car, driver, passengers", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  app.q('[name="passengers"][value="u2"]').checked = true;
  const form = app.$("tripForm");
  app.setField(form, "destination", "City centre");
  await app.submit(form);
  eq(app.db.tables.trips.length, 1);
  eq(app.db.tables.trips[0].car_id, "car1");
  eq(app.db.tables.trip_passengers.length, 1);
  eq(app.db.tables.trip_passengers[0].user_id, "u2");
  includes(app.toastText(), "Trip saved");
});

test("trips: future trip date is blocked", async () => {
  const app = await makeApp();
  await openTrips(app, "g1");
  const form = app.$("tripForm");
  app.setField(form, "destination", "Tomorrow");
  app.setField(form, "trip_date", iso(1));
  await app.submit(form);
  includes(app.toastText(), "cannot be in the future");
  eq(app.db.tables.trips.length, 0);
});

test("trips: personal trip with no car is blocked with shortcut", async () => {
  const app = await makeApp({ tables: { cars: [], group_cars: [] } });
  await openTrips(app, "");
  includes(app.$("tripCar").textContent, "No car on your account yet");
  assert(app.$("tripCarFix"), "add-car shortcut shown");
  const form = app.$("tripForm");
  app.setField(form, "destination", "Tesco");
  await app.submit(form);
  includes(app.toastText(), "A trip needs a car");
  eq(app.db.tables.trips.length, 0);
});

test("rotation: next car = fewest uses, tie broken by longest ago", async () => {
  const app = await makeApp({ tables: { trips: [
    trip("t1", "u1", "car1", iso(-2)),
    trip("t2", "u2", "car2", iso(-9)),
    trip("t3", "u1", "car1", iso(-5))
  ] } });
  const next = app.kv.whichCarNext("g1", ["u1", "u2", "u3"]);
  eq(next.car_id, "car2", "BMW used once vs Audi twice");
  const app2 = await makeApp({ tables: { trips: [
    trip("t1", "u1", "car1", iso(-2)),
    trip("t2", "u2", "car2", iso(-9))
  ] } });
  eq(app2.kv.whichCarNext("g1", ["u1", "u2"]).car_id, "car2",
    "equal uses: longest-ago car next");
});

test("rotation: absent owner's car is excluded from next-car pick", async () => {
  const app = await makeApp({ tables: { trips: [
    trip("t1", "u1", "car1", iso(-2)),
    trip("t2", "u1", "car1", iso(-5))
  ] } });
  // BMW never used, but Nithishh is not going.
  eq(app.kv.whichCarNext("g1", ["u1", "u3"]).car_id, "car1");
});

test("rotation: who drives next skips passenger-only members", async () => {
  const app = await makeApp({ tables: { trips: [
    trip("t1", "u1", "car1", iso(-2)),
    trip("t2", "u2", "car2", iso(-9)),
    trip("t3", "u1", "car1", iso(-5))
  ] } });
  eq(app.kv.whoDrivesNext("g1", ["u1", "u2", "u3"]).id, "u2",
    "fewest drives among drivers; Cara excluded");
  eq(app.kv.whoDrivesNext("g1", ["u3"]), null, "no drivers going -> null");
});

test("rotation: Whose car next? button answers car + driver", async () => {
  const app = await makeApp();
  app.kv.showView("trips", { skipRefresh: true });
  app.$("nextBtn").click();
  await app.settle();
  includes(app.$("nextResult").textContent, "Next car:");
  includes(app.$("nextResult").textContent, "drives next");
});
