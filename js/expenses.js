/* KarVault expenses: splitting, settle-up, settlements. */
import { carFullLabel } from "./cars.js?v=202612181930";
import { groupCars, groupMembers, ownerCarLabel } from "./groups.js?v=202612181930";
import { $, CATEGORIES, data, esc, eur, expenseCarFilter, fmtDate, mainMsg, me, nameOf, refresh, sb, setExpenseCarFilter, todayISO } from "./shared.js?v=202612181930";

export const groupExpenses = (gid) => data.expenses.filter((x) => x.group_id === gid);

/* Cars an expense can be attached to: personal -> your own cars;
   group -> cars linked to that group. "No car / general" is always
   an explicit extra choice in the form. */
export function expenseCarOptions(gid) {
  if (!gid) return data.cars.map((c) => ({ id: c.id, label: carFullLabel(c) }));
  return groupCars(gid).map((r) => ({
    id: r.car_id, label: ownerCarLabel(r) + (r.car.reg ? " · " + r.car.reg : "")
  }));
}
export const expenseCarLabel = (x) => x.car_id
  ? (carFullLabel(data.linkedCars[x.car_id]) || "a car") : "No car / general";


/* Participants snapshotted when an expense was created; null for
   expenses from before snapshots existed. */
export function expenseSnapshot(expenseId) {
  const rows = (data.expenseParticipants || [])
    .filter((r) => r.expense_id === expenseId);
  return rows.length ? rows : null;
}
/* My share of an expense: the snapshot share if there is one (history
   never re-splits when people join/leave), else today's membership. */
export function myExpenseShare(x) {
  if (!x.group_id) return x.paid_by === me.id ? Number(x.amount) : 0;
  const snap = expenseSnapshot(x.id);
  if (snap) {
    const mine = snap.find((r) => r.user_id === me.id);
    return mine ? Number(mine.share) : 0;
  }
  const n = groupMembers(x.group_id).length || 1;
  return Number(x.amount) / n;
}

/* Settle-up for a group: each expense is split between the people who
   shared it when it was created (snapshot); older expenses without a
   snapshot fall back to current members. paid_by is credited. */
export function groupBalances(gid) {
  const members = groupMembers(gid).map((m) => m.user_id);
  const bal = {}; members.forEach((id) => { bal[id] = 0; });
  for (const x of groupExpenses(gid)) {
    const snap = expenseSnapshot(x.id);
    if (snap) {
      snap.forEach((r) => {
        if (bal[r.user_id] === undefined) bal[r.user_id] = 0;
        bal[r.user_id] -= Number(r.share);
      });
    } else if (members.length) {
      const share = Number(x.amount) / members.length;
      members.forEach((id) => { bal[id] -= share; });
    }
    if (bal[x.paid_by] === undefined) bal[x.paid_by] = 0;
    bal[x.paid_by] += Number(x.amount);
  }
  // Recorded settle-up payments move balances back towards zero:
  // the payer's debt shrinks, the receiver is owed that much less.
  for (const s of (data.settlements || []).filter((r) => r.group_id === gid)) {
    if (bal[s.from_user] === undefined) bal[s.from_user] = 0;
    if (bal[s.to_user] === undefined) bal[s.to_user] = 0;
    bal[s.from_user] += Number(s.amount);
    bal[s.to_user] -= Number(s.amount);
  }
  return bal;
}


export function renderExpenses() {
  const month = todayISO().slice(0, 7);
  const mine = data.expenses.filter((x) => x.expense_date.startsWith(month));
  const monthTotal = mine.reduce((s, x) => s + Number(x.amount), 0);
  const myShare = mine.reduce((s, x) => s + myExpenseShare(x), 0);

  const settleBlocks = data.groups.map((g) => {
    const bal = groupBalances(g.id);
    const rows = Object.entries(bal).map(([id, v]) => `
      <div class="row"><span>${esc(nameOf(id))}${id === me.id ? " (you)" : ""}</span>
      <strong>${v > 0.005 ? "is owed " + eur(v)
        : v < -0.005 ? "owes " + eur(-v) : "settled up"}</strong></div>`).join("");
    return `<h3>${esc(g.name)}</h3>${rows}`;
  }).join("");

  const settlementRows = (data.settlements || []).slice(0, 30).map((x) => {
    const g = data.groups.find((gr) => gr.id === x.group_id);
    return `<div class="row"><div>
      <strong>${esc(nameOf(x.from_user))} paid ${esc(nameOf(x.to_user))} ${eur(x.amount)}</strong>
      <div class="sub">${fmtDate(x.settled_date)}${g ? " · " + esc(g.name) : ""}${x.note ? " · " + esc(x.note) : ""}</div></div>
      ${x.created_by === me.id
        ? `<button class="small-btn danger" data-del-settlement="${x.id}" type="button">Delete</button>` : ""}
    </div>`;
  }).join("");

  // Per-car totals for this month (own cars, group cars, general).
  const byCar = new Map();
  for (const x of mine) {
    const key = x.car_id || "";
    const cur = byCar.get(key) || { total: 0, count: 0 };
    cur.total += Number(x.amount); cur.count += 1;
    byCar.set(key, cur);
  }
  const byCarRows = [...byCar.entries()]
    .sort((a, b) => b[1].total - a[1].total).map(([key, v]) => `
      <div class="row"><div><strong>${esc(key
        ? (carFullLabel(data.linkedCars[key]) || "A car") : "No car / general")}</strong>
        <div class="sub">${v.count} ${v.count === 1 ? "expense" : "expenses"} this month</div></div>
      <strong>${eur(v.total)}</strong></div>`).join("");
  const filterKeys = [...new Set(data.expenses.map((x) => x.car_id || ""))];
  const filterChips = data.expenses.length ? `<div class="chip-row">
      <button type="button" class="chip-btn${expenseCarFilter === null ? " active" : ""}" data-exp-filter="__all">All cars</button>
      ${filterKeys.map((key) => `<button type="button" class="chip-btn${expenseCarFilter === key ? " active" : ""}" data-exp-filter="${esc(key)}">${esc(key ? (carFullLabel(data.linkedCars[key]) || "A car") : "No car / general")}</button>`).join("")}
    </div>` : "";
  const visibleExpenses = expenseCarFilter === null ? data.expenses
    : data.expenses.filter((x) => (x.car_id || "") === expenseCarFilter);
  const rows = visibleExpenses.slice(0, 30).map((x) => {
    const g = data.groups.find((gr) => gr.id === x.group_id);
    return `<div class="row"><div>
      <strong>${eur(x.amount)} · ${esc(x.category)}</strong>
      <div class="sub">${fmtDate(x.expense_date)} · paid by ${esc(nameOf(x.paid_by))}
      ${g ? " · " + esc(g.name) + " · your share " + eur(myExpenseShare(x)) : " · personal"}
      · ${esc(expenseCarLabel(x))}
      ${x.note ? " · " + esc(x.note) : ""}</div></div>
      ${(x.created_by === me.id || x.paid_by === me.id)
        ? `<button class="small-btn danger" data-del-exp="${x.id}" type="button">Delete</button>` : ""}
    </div>`;
  }).join("");

  $("view-expenses").innerHTML = `
    <div class="card money-card"><span class="eyebrow">Expenses</span><h2>This month</h2>
      <div class="grid">
        <div class="stat"><b>${eur(monthTotal)}</b><span>all expenses you can see</span></div>
        <div class="stat"><b>${eur(myShare)}</b><span>your share</span></div>
      </div>
      ${settleBlocks ? `<h3>Settle up</h3>${settleBlocks}` : ""}
    </div>
    <div class="card"><h2>Add an expense</h2>
      <form id="expenseForm">
        <label>For
          <select name="group_id" id="expGroup">
            <option value="">Just me / personal</option>
            ${data.groups.map((g) => `<option value="${g.id}">${esc(g.name)} (split equally)</option>`).join("")}
          </select></label>
        <label>Who paid? <select name="paid_by" id="expPaidBy"></select></label>
        <label>Car <select name="car_id" id="expCar"></select></label>
        <label>Category
          <select name="category">${CATEGORIES.map((c) =>
            `<option value="${c}">${c[0].toUpperCase() + c.slice(1)}</option>`).join("")}</select></label>
        <label>Amount (€) <input name="amount" type="number" step="0.01" min="0.01"
          inputmode="decimal" required></label>
        <label>Note (optional) <input name="note" placeholder="e.g. Circle K, M50 toll"></label>
        <label>Date <input name="expense_date" type="date" value="${todayISO()}" max="${todayISO()}" required></label>
        <button class="primary" type="submit">Save expense</button>
      </form>
    </div>
    ${data.groups.length ? `<div class="card"><h2>Record a settle-up payment</h2>
      <p class="muted small">When someone pays what they owe, record it here —
        balances above update straight away.</p>
      <form id="settlementForm">
        <label>Group <select name="group_id" id="settleGroup">
          ${data.groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}
        </select></label>
        <label>Who paid? <select name="from_user" id="settleFrom"></select></label>
        <label>Who received? <select name="to_user" id="settleTo"></select></label>
        <label>Amount (€) <input name="amount" type="number" step="0.01" min="0.01"
          inputmode="decimal" required></label>
        <label>Note (optional) <input name="note" placeholder="e.g. Revolut"></label>
        <label>Date <input name="settled_date" type="date" value="${todayISO()}" max="${todayISO()}" required></label>
        <button class="primary" type="submit">Record payment</button>
      </form>
      ${settlementRows ? `<h3>Settlement history</h3>${settlementRows}` : ""}
    </div>` : ""}
    ${byCarRows ? `<div class="card"><h2>By car this month</h2>${byCarRows}</div>` : ""}
    <div class="card"><h2>Recent expenses</h2>
      ${filterChips}
      ${rows || `<p class="empty">${data.expenses.length ? "No expenses for this car yet." : "No expenses yet."}</p>`}</div>`;

  const refreshPayers = () => {
    const gid = $("expGroup").value;
    const people = gid ? groupMembers(gid).map((m) => m.user_id) : [me.id];
    $("expPaidBy").innerHTML = people.map((id) =>
      `<option value="${id}" ${id === me.id ? "selected" : ""}>${esc(nameOf(id))}</option>`).join("");
    // Car picker: one car -> pre-selected; several -> must choose
    // explicitly (a car, or "No car / general"); none -> general only.
    const cars = expenseCarOptions(gid);
    $("expCar").innerHTML =
      (cars.length > 1 ? `<option value="__choose" selected>Choose a car…</option>` : "") +
      cars.map((c) =>
        `<option value="${c.id}" ${cars.length === 1 ? "selected" : ""}>${esc(c.label)}</option>`).join("") +
      `<option value="" ${cars.length === 0 ? "selected" : ""}>No car / general</option>`;
  };
  $("expGroup").onchange = refreshPayers;
  refreshPayers();
  document.querySelectorAll("[data-exp-filter]").forEach((b) => {
    b.onclick = () => {
      setExpenseCarFilter(b.dataset.expFilter === "__all" ? null : b.dataset.expFilter);
      renderExpenses();
    };
  });

  $("expenseForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get("car_id") === "__choose") {
      mainMsg("Choose which car this expense is for, or pick No car / general.", "error");
      $("expCar").focus();
      return;
    }
    // RPC inserts the expense + participant snapshot in one
    // transaction; fall back to a plain insert if it has not landed.
    let { error } = await sb.rpc("create_expense", {
      p_group_id: f.get("group_id") || null,
      p_car_id: f.get("car_id") || null,
      p_paid_by: f.get("paid_by"),        // attribution: who PAID
      p_category: f.get("category"),
      p_amount: Number(f.get("amount")),
      p_note: f.get("note").trim() || null,
      p_expense_date: f.get("expense_date")
    });
    if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
      ({ error } = await sb.from("expenses").insert({
        group_id: f.get("group_id") || null,
        car_id: f.get("car_id") || null,
        paid_by: f.get("paid_by"),
        created_by: me.id,                  // who logged it (audit only)
        category: f.get("category"),
        amount: Number(f.get("amount")),
        note: f.get("note").trim() || null,
        expense_date: f.get("expense_date")
      }));
    }
    if (error) return mainMsg(error.message, "error");
    await refresh("Expense saved.");
  };
  if ($("settlementForm")) {
    const refreshSettlePeople = () => {
      const gid = $("settleGroup").value;
      const people = groupMembers(gid).map((m) => m.user_id);
      const opts = (sel) => people.map((id) =>
        `<option value="${id}" ${id === sel ? "selected" : ""}>${esc(nameOf(id))}</option>`).join("");
      $("settleFrom").innerHTML = opts(me.id);
      $("settleTo").innerHTML = opts(people.find((id) => id !== me.id) || me.id);
    };
    $("settleGroup").onchange = refreshSettlePeople;
    refreshSettlePeople();
    $("settlementForm").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      if (f.get("from_user") === f.get("to_user"))
        return mainMsg("Choose two different people for the payment.", "error");
      const { error } = await sb.from("settlements").insert({
        group_id: f.get("group_id"),
        from_user: f.get("from_user"), to_user: f.get("to_user"),
        amount: Number(f.get("amount")),
        note: (f.get("note") || "").trim() || null,
        settled_date: f.get("settled_date"), created_by: me.id });
      if (error) return mainMsg(error.message, "error");
      await refresh("Settle-up payment recorded.");
    };
    document.querySelectorAll("[data-del-settlement]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm("Delete this settlement record? Balances will change back.")) return;
        const { error } = await sb.from("settlements").delete()
          .eq("id", b.dataset.delSettlement);
        if (error) return mainMsg(error.message, "error");
        await refresh("Settlement deleted.");
      };
    });
  }
  document.querySelectorAll("[data-del-exp]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Delete this expense?")) return;
      const { error } = await sb.from("expenses").delete().eq("id", b.dataset.delExp);
      if (error) return mainMsg(error.message, "error");
      await refresh("Expense deleted.");
    };
  });
}
