/* KarVault trips: rotation logic, trip list and logging. */
import { carLabel } from "./cars.js?v=202612182100";
import { groupCars, groupMembers, isDriverIn, ownerCarLabel } from "./groups.js?v=202612182100";
import { $, carRotationReady, data, esc, fmtDate, formPanel, groupTrips, mainMsg, me, nameOf, panelBody, panelBtn, refresh, sb, showView, todayISO, wireFormPanels } from "./shared.js?v=202612182100";

/* Fair rotation by distance: among the people going, whoever has driven
   fewest kilometres on shared trips drives next; ties go to fewest trips,
   then whoever drove longest ago. Trips without a distance count as 0 km
   but still count as a trip, so old records keep working. */
export function whoDrivesNext(gid, goingIds) {
  const trips = groupTrips(gid);
  const drivers = goingIds.filter((id) => isDriverIn(gid, id));
  if (!drivers.length) return null;
  const scored = drivers.map((id) => {
    const mine = trips.filter((t) => t.driver_id === id);
    const last = mine.length
      ? Math.max(...mine.map((t) => new Date(t.trip_date).getTime())) : 0;
    const km = mine.reduce((sum, t) => sum + Number(t.distance_km || 0), 0);
    return { id, count: mine.length, km, last };
  });
  scored.sort((a, b) => a.km - b.km || a.count - b.count || a.last - b.last);
  return scored[0];
}


export function carUsage(gid, carId) {
  const mine = groupTrips(gid).filter((t) => t.car_id === carId);
  const last = mine.length
    ? mine.map((t) => t.trip_date).sort().slice(-1)[0] : null;
  const km = mine.reduce((sum, t) => sum + Number(t.distance_km || 0), 0);
  return { count: mine.length, km, last };
}
export const fmtKm = (km) => (Math.round(Number(km || 0) * 10) / 10) + " km";

/* Fair car rotation by distance: among linked cars whose owner is going
   (all linked cars if nobody ticked), the car driven fewest kilometres on
   group trips is next; ties go to fewest uses, then longest ago. */
export function whichCarNext(gid, goingIds) {
  let cars = groupCars(gid);
  if (goingIds && goingIds.length) {
    const avail = cars.filter((r) => goingIds.includes(r.owner_id));
    if (avail.length) cars = avail;
  }
  if (!cars.length) return null;
  const scored = cars.map((r) => ({ ...r, ...carUsage(gid, r.car_id) }));
  scored.sort((a, b) => a.km - b.km || a.count - b.count ||
    String(a.last || "").localeCompare(String(b.last || "")));
  return scored[0];
}


export function memberChecks(gid, prefix, checkedAll, excludeId, checkedIds) {
  return groupMembers(gid)
    .filter((m) => m.user_id !== excludeId)
    .map((m) => `
    <label><input type="checkbox" name="${prefix}" value="${m.user_id}"
      ${(checkedIds ? checkedIds.includes(m.user_id) : checkedAll) ? "checked" : ""}> ${esc(nameOf(m.user_id))}${m.is_driver === false ? " (passenger only)" : ""}</label>`).join("");
}

export function renderTrips() {
  const groupOptions = data.groups.map((g) =>
    `<option value="${g.id}">${esc(g.name)}</option>`).join("");
  const firstGroup = data.groups[0];

  const tripRows = data.trips.slice(0, 30).map((t) => {
    const pax = data.passengers.filter((p) => p.trip_id === t.id)
      .map((p) => nameOf(p.user_id));
    const g = data.groups.find((x) => x.id === t.group_id);
    return `<div class="row"><div>
      <strong>${esc(t.destination)}</strong>
      <div class="sub">${fmtDate(t.trip_date)} · drove: ${esc(nameOf(t.driver_id))}
      ${pax.length ? " · with " + esc(pax.join(", ")) : ""}
      ${t.distance_km ? " · " + t.distance_km + " km" : ""}
      ${g ? " · " + esc(g.name) : " · personal"}
      ${t.car_id && data.linkedCars[t.car_id]
        ? " · car: " + esc(carLabel(data.linkedCars[t.car_id]))
        : " · Car not recorded"}
      ${t.note ? " · " + esc(t.note) : ""}</div></div>
      ${(t.created_by === me.id || t.driver_id === me.id)
        ? `<button class="small-btn danger" data-del-trip="${t.id}" type="button">Delete</button>` : ""}
    </div>`;
  }).join("");

  const usage = data.groups.map((g) => {
    const rows = groupMembers(g.id).map((m) => {
      const mine = groupTrips(g.id).filter((t) => t.driver_id === m.user_id);
      const droveKm = mine.reduce((sum, t) => sum + Number(t.distance_km || 0), 0);
      const rode = data.passengers.filter((p) => p.user_id === m.user_id &&
        groupTrips(g.id).some((t) => t.id === p.trip_id)).length;
      return `<div class="row"><span>${esc(nameOf(m.user_id))}${m.is_driver === false ? " (passenger only)" : ""}</span>
        <span class="sub">drove ${mine.length} · ${fmtKm(droveKm)} · passenger ${rode}</span></div>`;
    }).join("");
    const carRows = groupCars(g.id).map((r) => {
      const u = carUsage(g.id, r.car_id);
      return `<div class="row"><span>${esc(ownerCarLabel(r))}</span>
        <span class="sub">used ${u.count} time${u.count === 1 ? "" : "s"} · ${fmtKm(u.km)}${u.last
          ? " · last " + fmtDate(u.last) : " · never used"}</span></div>`;
    }).join("");
    return `<h3>${esc(g.name)}</h3>${rows}${carRows
      ? `<p class="muted small" style="margin:10px 0 2px">Cars</p>${carRows}` : ""}`;
  }).join("");

  const firstIds = firstGroup
    ? groupMembers(firstGroup.id).map((m) => m.user_id) : [];
  const summaryDriver = firstGroup ? whoDrivesNext(firstGroup.id, firstIds) : null;
  const summaryCar = firstGroup ? whichCarNext(firstGroup.id, firstIds) : null;

  // Data first: next-up summary, recent trips and usage lead; the
  // who's-going picker and the log-trip form sit behind panels.
  $("view-trips").innerHTML = `
    <div class="card"><div class="panel-head"><div><h2>Whose car next?</h2>
      ${firstGroup ? `<p class="next-summary">${summaryCar
        ? `Next car: <strong>${esc(ownerCarLabel(summaryCar))}</strong>` : "No cars linked yet"}${
        summaryDriver ? ` · <strong>${esc(nameOf(summaryDriver.id))}</strong> drives next` : ""}
        <span class="muted small">(${esc(firstGroup.name)}, whole group)</span></p>`
        : `<p class="muted small panel-sub">Join or create a group first (Groups tab).</p>`}
      </div>${firstGroup ? panelBtn("nextPicker", "Who's going?") : ""}</div>
      ${firstGroup ? panelBody("nextPicker", `
      <label>Group <select id="nextGroup">${groupOptions}</select></label>
      <p class="muted small">Tick who is going on this trip:</p>
      <div class="checks" id="nextGoing">${memberChecks(firstGroup.id, "going", true)}</div>
      <button class="primary" id="nextBtn" type="button">Tell me whose car</button>
      <p id="nextResult"></p>`) : ""}
    </div>

    <div class="card"><h2>Recent trips</h2>
      ${tripRows || `<p class="empty">No trips logged yet.</p>
        <button class="primary empty-cta" type="button" data-panel-open="logTrip">+ Log your first trip</button>`}</div>
    ${usage ? `<div class="card"><h2>Usage by person</h2>${usage}</div>` : ""}
    ${formPanel("logTrip", "Log a trip", "+ Log trip", `
      <form id="tripForm">
        <label>Group (or personal)
          <select name="group_id"><option value="">Just me / personal</option>${groupOptions}</select></label>
        <label>Who drove? <select name="driver_id" id="tripDriver"></select></label>
        <label>Car used <select name="car_id" id="tripCar" required></select></label>
        <div id="tripCarHint"></div>
        <div class="checks" id="tripPassengers"></div>
        <label>Where to? <input name="destination" required placeholder="e.g. Tesco, airport, Galway"></label>
        <label>Distance in km (optional)
          <input name="distance_km" type="number" step="0.1" min="0" inputmode="decimal"></label>
        <label>Date <input name="trip_date" type="date" value="${todayISO()}" max="${todayISO()}" required></label>
        <label>Note (optional) <input name="note" placeholder="e.g. city centre, parking split"></label>
        <button class="primary" type="submit">Save trip</button>
      </form>`)}`;
  wireFormPanels();

  const refreshTripPeople = () => {
    const gid = document.querySelector("#tripForm [name=group_id]").value;
    const allPeople = gid ? groupMembers(gid).map((m) => m.user_id) : [me.id];
    // Passenger-only members never appear as the driver.
    const people = gid ? allPeople.filter((id) => isDriverIn(gid, id)) : allPeople;
    const driverId = people.includes(me.id) ? me.id : (people[0] || "");
    $("tripDriver").innerHTML = people.length ? people.map((id) =>
      `<option value="${id}" ${id === driverId ? "selected" : ""}>${esc(nameOf(id))}</option>`).join("")
      : `<option value="">No drivers in this group yet</option>`;
    // The driver is never also a passenger.
    $("tripPassengers").innerHTML = gid
      ? `<p class="muted small">Passengers:</p>` +
        memberChecks(gid, "passengers", false, driverId) : "";
    const suggested = gid ? whichCarNext(gid, allPeople) : null;
    const carOpts = gid
      ? groupCars(gid).map((r) => ({ id: r.car_id, owner: r.owner_id,
          label: ownerCarLabel(r) + (r.car.reg ? " (" + r.car.reg + ")" : "") +
            (suggested && suggested.car_id === r.car_id ? " — next car" : "") }))
      : data.cars.map((c) => ({ id: c.id, owner: me.id,
          label: carLabel(c) + (c.reg ? " (" + c.reg + ")" : "") }));
    // A trip always uses a car: no "not recorded" choice. Personal
    // trips pick from your cars; group trips from cars linked to the
    // group. With none available, saving is blocked with a shortcut.
    // The selected driver's own car is pre-selected when they have
    // one here; the next-car suggestion is only the fallback (it
    // stays labelled above and in "Whose car next?").
    const driverCar = carOpts.find((o) => o.owner === driverId);
    const preselect = driverCar ? driverCar.id
      : suggested ? suggested.car_id
      : (carOpts.length === 1 ? carOpts[0].id : "");
    $("tripCar").innerHTML = carOpts.length
      ? (preselect ? "" : `<option value="" selected>Choose a car…</option>`) +
        carOpts.map((o) => `<option value="${o.id}" data-owner="${o.owner}"
          ${preselect === o.id ? "selected" : ""}>${esc(o.label)}</option>`).join("")
      : `<option value="" selected>${gid
          ? "No cars linked to this group yet"
          : "No car on your account yet"}</option>`;
    $("tripCarHint").innerHTML = carOpts.length ? "" : (gid
      ? `<p class="muted small">A trip needs a car. Link a car to this group first — members with a car can add it in the Groups tab.</p>
         <button class="small-btn" type="button" id="tripCarFix">Go to Groups</button>`
      : `<p class="muted small">A trip needs a car. Add your car first, then log the trip.</p>
         <button class="small-btn" type="button" id="tripCarFix">Add your car first</button>`);
    const fixBtn = $("tripCarFix");
    if (fixBtn) fixBtn.onclick = () => showView(gid ? "groups" : "car");
    // Driver -> car, one way only: choosing a driver auto-selects
    // their car (if they have one here) and removes them from the
    // passengers, keeping other passenger ticks. Changing the car
    // manually afterwards sticks and never changes the driver, so
    // driving someone else's car stays possible with no fight/loop.
    // A driver with no car here leaves the car choice untouched.
    $("tripDriver").onchange = () => {
      const id = $("tripDriver").value;
      if (gid) {
        const ticked = [...document.querySelectorAll("[name=passengers]:checked")]
          .map((c) => c.value);
        $("tripPassengers").innerHTML =
          `<p class="muted small">Passengers:</p>` +
          memberChecks(gid, "passengers", false, id, ticked);
      }
      const own = carOpts.find((o) => o.owner === id);
      if (own) $("tripCar").value = own.id;
    };
    $("tripCar").onchange = null;
  };
  document.querySelector("#tripForm [name=group_id]").onchange = refreshTripPeople;
  refreshTripPeople();
  $("tripForm").onsubmit = onAddTrip;

  if (firstGroup) {
    $("nextGroup").onchange = (e) => {
      $("nextGoing").innerHTML = memberChecks(e.target.value, "going", true);
      $("nextResult").textContent = "";
    };
    $("nextBtn").onclick = () => {
      const gid = $("nextGroup").value;
      const going = [...document.querySelectorAll("[name=going]:checked")]
        .map((c) => c.value);
      if (!going.length) return mainMsg("Tick at least one person who is going.", "error");
      const next = whoDrivesNext(gid, going);
      const nextCar = whichCarNext(gid, going);
      $("nextResult").innerHTML = (nextCar
        ? `<span class="next-driver">Next car: ${esc(ownerCarLabel(nextCar))}</span> ` +
          `<span class="muted">(${fmtKm(nextCar.km)} driven, used ${nextCar.count} time${nextCar.count === 1 ? "" : "s"}` +
          `${nextCar.last ? ", last " + fmtDate(nextCar.last) : ", never used yet"})</span><br>`
        : `<span class="muted">No cars linked to this group yet — members with a car can add it in the Groups tab. Members without one ride as passengers.</span><br>`) +
        (next
          ? `<span class="next-driver">${esc(nameOf(next.id))}</span> drives next ` +
            `<span class="muted">(driven ${fmtKm(next.km)} on ${next.count} shared trip${next.count === 1 ? "" : "s"} in this group)</span>`
          : `<span class="muted">Nobody going is marked as a driver in this group — a member can switch to driver in the Groups tab.</span>`);
      mainMsg("");
    };
  }
  document.querySelectorAll("[data-del-trip]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Delete this trip?")) return;
      const { error } = await sb.from("trips").delete().eq("id", b.dataset.delTrip);
      if (error) return mainMsg(error.message, "error");
      await refresh("Trip deleted.");
    };
  });
}

export async function onAddTrip(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  if (f.get("trip_date") > todayISO())
    return mainMsg("Trip date cannot be in the future.", "error");
  const gid = f.get("group_id") || null;
  const carId = f.get("car_id") || "";
  const allowedCars = gid
    ? groupCars(gid).map((r) => r.car_id)
    : data.cars.map((c) => c.id);
  if (!carId || !allowedCars.includes(carId))
    return mainMsg(!allowedCars.length
      ? (gid
        ? "A trip needs a car — link a car to this group first (Groups tab)."
        : "A trip needs a car — add your car first (My car tab).")
      : "Choose which car was used for this trip.", "error");
  const driver = f.get("driver_id");
  if (!driver || (gid && !isDriverIn(gid, driver)))
    return mainMsg(gid
      ? "Choose a driver — passenger-only members cannot be the driver."
      : "Choose who drove.", "error");
  const passengers = f.getAll("passengers").filter((id) => id !== driver);
  const row = {
    group_id: gid,
    driver_id: driver,
    destination: f.get("destination").trim(),
    distance_km: f.get("distance_km") ? Number(f.get("distance_km")) : null,
    trip_date: f.get("trip_date"),
    created_by: me.id
  };
  if (carRotationReady) {
    row.car_id = carId;
    row.note = (f.get("note") || "").trim() || null;
  }
  // One transaction (trip + passengers) via RPC. No two-step
  // fallback: it could save a trip without its passengers.
  const { error } = await sb.rpc("create_trip", {
    p_group_id: row.group_id, p_driver_id: row.driver_id,
    p_car_id: carRotationReady ? row.car_id : null,
    p_destination: row.destination, p_distance_km: row.distance_km,
    p_trip_date: row.trip_date,
    p_note: carRotationReady ? row.note : null,
    p_passengers: passengers });
  if (error) return mainMsg(error.message, "error");
  await refresh("Trip saved. 🚗");
}
