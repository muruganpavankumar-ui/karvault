/* KarVault cars: car list, NCT/tax/insurance/service dates. */
import { onUploadDoc } from "./documents.js?v=202612182100";
import { $, DATE_KINDS, data, esc, eur, fmtDate, formPanel, mainMsg, me, refresh, sb, todayISO, wireFormPanels } from "./shared.js?v=202612182100";

export const carLabel = (car) => car ? (car.make + " " + car.model).trim() : "";

export const carFullLabel = (car) => car
  ? carLabel(car) + (car.reg ? " · " + car.reg : "") : "";

export function dueBadge(dueDate) {
  const days = Math.ceil((new Date(dueDate) - new Date(todayISO())) / 86400000);
  if (days < 0) return `<span class="badge over">Overdue by ${-days}d</span>`;
  if (days === 0) return `<span class="badge over">Due today</span>`;
  if (days <= 30) return `<span class="badge warn">Due in ${days}d</span>`;
  return `<span class="badge">Due in ${days}d</span>`;
}

export function renderCar() {
  const carBlocks = data.cars.map((car) => {
    const dates = Object.keys(DATE_KINDS).map((kind) => {
      const d = data.dates.find((x) => x.car_id === car.id && x.kind === kind);
      return `<div class="date-item">
        <div class="row"><div><strong>${DATE_KINDS[kind]}</strong>
          <div class="sub">${d ? fmtDate(d.due_date) + (d.reminder_date ? " · remind " + fmtDate(d.reminder_date) : "") : "Not set"}</div></div>
          <span class="date-actions">${d ? dueBadge(d.due_date) : ""}
          <button class="small-btn edit-date-btn" type="button" data-car="${car.id}" data-kind="${kind}">${d ? "Edit" : "Add"}</button></span></div>
        <form class="dateForm hidden" data-car="${car.id}" data-kind="${kind}">
          <label>Due date <input name="due_date" type="date" value="${d ? d.due_date : ""}" required></label>
          <label>Reminder date (optional) <input name="reminder_date" type="date" value="${d && d.reminder_date ? d.reminder_date : ""}" ${d ? `max="${d.due_date}"` : ""}></label>
          <p class="muted small">We email you on the reminder date, plus a week before, a day before and on the due date.</p>
          <div class="form-actions"><button class="primary" type="submit">Save</button>
          <button class="small-btn cancel-date-btn" type="button">Cancel</button></div>
        </form>
      </div>`;
    }).join("");
    const month = todayISO().slice(0, 7);
    const carExp = data.expenses.filter((x) =>
      x.car_id === car.id && x.expense_date.startsWith(month));
    const carExpTotal = carExp.reduce((sum, x) => sum + Number(x.amount), 0);
    return `<div class="card car-card">
      <span class="eyebrow">My car</span>
      <h2>${esc(car.make)} ${esc(car.model)} ${car.year ? "(" + car.year + ")" : ""}</h2>
      <span class="reg-plate">${esc(car.reg)}</span>
      <p class="muted small">Expenses this month: <strong>${eur(carExpTotal)}</strong>${carExp.length ? " · " + carExp.length + (carExp.length === 1 ? " expense" : " expenses") : ""}</p>${dates}
    </div>`;
  }).join("");

  const docRows = data.documents.map((d) => `
    <div class="row"><div><strong>${esc(d.name)}</strong>
      <div class="sub">${fmtDate(d.created_at.slice(0, 10))}</div></div>
      <span><button class="small-btn" data-view-doc="${esc(d.storage_path)}" type="button">View</button>
      <button class="small-btn danger" data-del-doc="${d.id}" data-path="${esc(d.storage_path)}" type="button">Delete</button></span>
    </div>`).join("");

  // Data first: car cards (with dates) and the document list lead;
  // the add-car and upload forms sit behind "+ Add" panels.
  $("view-car").innerHTML = `
    ${carBlocks || `<div class="card"><span class="eyebrow">My car</span><h2>No car yet</h2><p class="empty">No car on your account — that is completely fine. You can use groups, trips and expenses as a passenger. Add a car whenever you are ready.</p>
      <button class="primary empty-cta" type="button" data-panel-open="addCar">+ Add your car</button></div>`}
    ${formPanel("documents", "My documents", "+ Upload", `
      <form id="docForm">
        <label>Document name <input name="name" required placeholder="e.g. Insurance certificate 2026"></label>
        <label>File (photo or PDF) <input name="file" type="file" accept="image/*,.pdf" required></label>
        <button class="primary" type="submit">Upload document</button>
      </form>`, {
      sub: "Insurance cert, NCT record, service receipts — private to your account.",
      before: docRows || `<p class="empty">No documents yet.</p>
        <button class="primary empty-cta" type="button" data-panel-open="documents">+ Upload a document</button>` })}
    ${formPanel("addCar", data.cars.length ? "Add another car" : "Add your car",
      "+ Add car", `
      <form id="carForm">
        <label>Make <input name="make" required></label>
        <label>Model <input name="model" required></label>
        <label>Registration <input name="reg" required></label>
        <label>Year (optional) <input name="year" type="number" min="1950" max="2100"></label>
        <button class="primary" type="submit">${data.cars.length ? "Add car" : "Add your car"}</button>
      </form>`)}`;
  wireFormPanels();

  document.querySelectorAll(".edit-date-btn").forEach((btn) => {
    btn.onclick = () => {
      const form = btn.closest(".date-item").querySelector(".dateForm");
      const wasHidden = form.classList.contains("hidden");
      document.querySelectorAll(".dateForm").forEach((f) => f.classList.add("hidden"));
      if (wasHidden) form.classList.remove("hidden");
    };
  });
  document.querySelectorAll(".dateForm").forEach((form) => {
    const due = form.querySelector('[name="due_date"]');
    const rem = form.querySelector('[name="reminder_date"]');
    due.onchange = () => { rem.max = due.value; };
    const todayStr = new Date().toISOString().slice(0, 10);
    if (!rem.value || rem.value >= todayStr) rem.min = todayStr;
  });
  document.querySelectorAll(".cancel-date-btn").forEach((btn) => {
    btn.onclick = () => btn.closest(".dateForm").classList.add("hidden");
  });
  document.querySelectorAll(".dateForm").forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      if (f.get("reminder_date") && f.get("reminder_date") > f.get("due_date"))
        return mainMsg("Reminder date cannot be after the due date.", "error");
      if (f.get("reminder_date") && f.get("reminder_date") < new Date().toISOString().slice(0, 10))
        return mainMsg("Reminder date cannot be in the past.", "error");
      const { error } = await sb.from("car_dates").upsert({
        car_id: form.dataset.car, owner_id: me.id,
        kind: form.dataset.kind, due_date: f.get("due_date"), reminder_date: f.get("reminder_date") || null
      }, { onConflict: "car_id,kind" });
      if (error) return mainMsg(error.message, "error");
      await refresh("Date saved.");
    };
  });
  $("carForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const reg = f.get("reg").trim().toUpperCase();
    const norm = (r) => r.replace(/\s+/g, "").toUpperCase();
    if (data.cars.some((c) => norm(c.reg) === norm(reg)))
      return mainMsg("This car is already added.", "error");
    const { error } = await sb.from("cars").insert({
      owner_id: me.id, make: f.get("make").trim(), model: f.get("model").trim(),
      reg,
      year: f.get("year") ? Number(f.get("year")) : null });
    if (error) return mainMsg(
      /duplicate|unique/i.test(error.message) ? "This car is already added." : error.message, "error");
    await refresh("Car added.");
  };
  $("docForm").onsubmit = onUploadDoc;
  document.querySelectorAll("[data-view-doc]").forEach((b) => {
    b.onclick = async () => {
      const { data, error } = await sb.storage.from("documents")
        .createSignedUrl(b.dataset.viewDoc, 300);
      if (error) return mainMsg(error.message, "error");
      window.open(data.signedUrl, "_blank");
    };
  });
  document.querySelectorAll("[data-del-doc]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Delete this document?")) return;
      const { error: rmErr } = await sb.storage.from("documents")
        .remove([b.dataset.path]);
      if (rmErr) return mainMsg(
        "Could not delete the file, so the document was kept: " +
        rmErr.message, "error");
      const { error } = await sb.from("documents").delete().eq("id", b.dataset.delDoc);
      if (error) return mainMsg(error.message, "error");
      await refresh("Document deleted.");
    };
  });
}
