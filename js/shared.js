/* KarVault shared state, utilities, toasts, data loading and
   the app shell (view switching, home dashboard, refresh). */
import { renderAccount } from "./auth.js?v=202612182100";
import { dueBadge, renderCar } from "./cars.js?v=202612182100";
import { renderExpenses } from "./expenses.js?v=202612182100";
import { groupCars, groupMembers, ownerCarLabel, renderGroups } from "./groups.js?v=202612182100";
import { renderTrips, whichCarNext, whoDrivesNext } from "./trips.js?v=202612182100";

"use strict";
/* Karvault — public web version.
   Static site + Supabase (auth + Postgres + storage). No build step.
   Private account data (cars, dates, documents, personal expenses, stats)
   is protected by row-level security in supabase-schema.sql; group data is
   shared only between group members. */

export const cfg = window.CAR_CREW_CONFIG || {};
export const configured =
  cfg.supabaseUrl && cfg.supabaseAnonKey &&
  !cfg.supabaseUrl.includes("YOUR-PROJECT") &&
  !cfg.supabaseAnonKey.includes("YOUR-ANON");

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const eur = (n) => "€" + Number(n || 0).toFixed(2);
export const todayISO = () => new Date().toISOString().slice(0, 10);
export const DATE_KINDS = { nct: "NCT", tax: "Motor tax", insurance: "Insurance", service: "Service" };
export const CATEGORIES = ["fuel", "parking", "tolls", "service", "insurance", "tax", "nct", "other"];

export let sb = null;          // Supabase client
export let me = null;          // auth user
export let profile = null;
export const data = { cars: [], dates: [], documents: [], expenses: [], groups: [],
             members: [], profiles: {}, trips: [], passengers: [],
             groupCars: [], linkedCars: {}, expenseParticipants: [],
             pendingGroups: [], settlements: [] };
export let carRotationReady = false; // group_cars table + trips.car_id exist
export let currentView = "home";
export let pendingConfirmEmail = ""; // email awaiting confirmation (resend target)
export let justConfirmed = false;    // landed here from a confirmation link
export let expenseCarFilter = null;  // null = all, "" = general, else car id
export let pendingJoinCode = "";     // invite-link code awaiting car/driver choices
export let appEntered = false;       // true once the app (not splash/auth) is shown
export let loadChain = Promise.resolve(); // serialises data loads (no races)
export let tabRefreshPromise = null; // in-flight tab-change refresh, if any
export let tabRefreshQueued = false; // another tab change arrived mid-refresh
export const viewDataStamp = {};    // data snapshot each view was rendered from
export const VIEWS = ["home", "trips", "car", "expenses", "groups", "account"];

/* State setters: ES module import bindings are read-only, so other
   modules update shared state through these. Reads use the live
   bindings above directly. */
export function setSb(v) { sb = v; }
export function setMe(v) { me = v; }
export function setProfile(v) { profile = v; }
export function setCarRotationReady(v) { carRotationReady = v; }
export function setCurrentView(v) { currentView = v; }
export function setPendingConfirmEmail(v) { pendingConfirmEmail = v; }
export function setJustConfirmed(v) { justConfirmed = v; }
export function setExpenseCarFilter(v) { expenseCarFilter = v; }
export function setPendingJoinCode(v) { pendingJoinCode = v; }
export function setAppEntered(v) { appEntered = v; }
export function setLoadChain(v) { loadChain = v; }
export function setTabRefreshPromise(v) { tabRefreshPromise = v; }
export function setTabRefreshQueued(v) { tabRefreshQueued = v; }


/* Status messages float as toasts above the bottom nav — they never
   sit in the page flow, never scroll the page, auto-dismiss after
   4 seconds, and clear on any tab switch, so a "Document deleted."
   can never follow you to another view or push content around.
   Auth messages with Log in / Register / Resend actions also float,
   but stay until tapped or dismissed. The register email hint is
   the one inline exception: it is live form guidance, not a status. */
export const MSG_TIMEOUT_MS = 4000;
export function dismissToast(toast) {
  if (!toast) return;
  if (toast._msgTimer) { clearTimeout(toast._msgTimer); toast._msgTimer = null; }
  toast.remove();
}
export function clearAllMsgs() {
  document.querySelectorAll("#toastStack .toast").forEach(dismissToast);
}
export function clearMsgsFrom(source) {
  document.querySelectorAll("#toastStack .toast").forEach((t) => {
    if (t.dataset.source === source) dismissToast(t);
  });
}
export function showToast(content, kind, opts) {
  const stack = $("toastStack");
  if (!stack || !content) return null;
  opts = opts || {};
  // One toast per source: a newer message replaces the older one.
  if (opts.source) clearMsgsFrom(opts.source);
  // Never stack more than three.
  while (stack.children.length >= 3) dismissToast(stack.firstElementChild);
  const toast = document.createElement("div");
  toast.className = "toast" + (kind ? " " + kind : "");
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  if (opts.source) toast.dataset.source = opts.source;
  const text = document.createElement("span");
  text.className = "toast-text";
  if (opts.html) text.innerHTML = content; else text.textContent = content;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "Dismiss message");
  close.textContent = "\u00d7";
  close.onclick = () => dismissToast(toast);
  toast.append(text, close);
  stack.appendChild(toast);
  if (!opts.sticky)
    toast._msgTimer = setTimeout(() => dismissToast(toast), MSG_TIMEOUT_MS);
  return toast;
}
export function setMsg(el, text, kind) {
  const source = (el && el.id) || "mainMsg";
  if (!text) { clearMsgsFrom(source); return; }
  showToast(text, kind, { source });
}
/* ------------------------------------------------- data-first form panels
   Every tab leads with its data (summary/list); forms live in
   collapsible panels opened by a "+ Add …" button, so a tab is
   never a wall of fields with the data pushed below. Same pattern
   everywhere: panelBtn + panelBody, or formPanel for a whole card.
   Forms keep their ids/handlers — only visibility changes. */
export const panelBtn = (id, label, cls) =>
  `<button class="add-btn${cls ? " " + cls : ""}" type="button"
     data-panel-toggle="${id}" aria-expanded="false"
     aria-controls="panel-${id}">${label}</button>`;
export const panelBody = (id, body) =>
  `<div class="panel-body hidden" id="panel-${id}">${body}</div>`;
export function formPanel(id, title, btnLabel, body, opts) {
  opts = opts || {};
  return `<div class="card form-panel${opts.cls ? " " + opts.cls : ""}">
    <div class="panel-head"><div><h2>${title}</h2>${
      opts.sub ? `<p class="muted small panel-sub">${opts.sub}</p>` : ""}</div>
      ${panelBtn(id, btnLabel, opts.btnCls)}</div>
    ${opts.before || ""}${panelBody(id, body)}</div>`;
}
export function openFormPanel(id) {
  const body = $("panel-" + id);
  if (!body) return;
  body.classList.remove("hidden");
  document.querySelectorAll(`[data-panel-toggle="${id}"]`).forEach((b) => {
    b.setAttribute("aria-expanded", "true"); b.classList.add("open");
  });
  try { body.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
  catch (e) { /* jsdom / older browsers: panel is open, that is enough */ }
}
export function wireFormPanels() {
  document.querySelectorAll("[data-panel-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const body = $("panel-" + btn.dataset.panelToggle);
      if (!body) return;
      const open = !body.classList.toggle("hidden");
      btn.setAttribute("aria-expanded", String(open));
      btn.classList.toggle("open", open);
    };
  });
  // Empty-state calls to action open the matching panel.
  document.querySelectorAll("[data-panel-open]").forEach((btn) => {
    btn.onclick = () => openFormPanel(btn.dataset.panelOpen);
  });
}

export const mainMsg = (t, k) => setMsg($("mainMsg"), t, k);


/* ------------------------------------------------------------------ data */
export async function loadAll() {
  const [cars, dates, docs, expenses, memberships, trips, passengers] =
    await Promise.all([
      sb.from("cars").select("*").eq("owner_id", me.id).order("created_at"),
      sb.from("car_dates").select("*").eq("owner_id", me.id).order("due_date"),
      sb.from("documents").select("*").eq("owner_id", me.id)
        .order("created_at", { ascending: false }),
      sb.from("expenses").select("*").order("expense_date", { ascending: false }),
      sb.from("group_members").select("*").eq("user_id", me.id),
      sb.from("trips").select("*").order("trip_date", { ascending: false })
        .order("created_at", { ascending: false }),
      sb.from("trip_passengers").select("*")
    ]);
  for (const r of [cars, dates, docs, expenses, memberships, trips, passengers])
    if (r.error) throw r.error;

  data.cars = cars.data; data.dates = dates.data; data.documents = docs.data;
  data.expenses = expenses.data; data.trips = trips.data;
  data.passengers = passengers.data;

  const approvedIds = memberships.data
    .filter((m) => m.status !== "pending").map((m) => m.group_id);
  const groupIds = approvedIds;
  // Groups I am waiting to join (name only — no group data until the
  // owner approves).
  data.pendingGroups = [];
  if (memberships.data.some((m) => m.status === "pending")) {
    const pg = await sb.rpc("my_pending_groups");
    if (!pg.error && pg.data) data.pendingGroups = pg.data;
    else {
      const ids = memberships.data.filter((m) => m.status === "pending")
        .map((m) => m.group_id);
      const gq = await sb.from("groups").select("id,name").in("id", ids);
      if (!gq.error) data.pendingGroups = (gq.data || [])
        .map((g) => ({ group_id: g.id, name: g.name }));
    }
  }
  if (groupIds.length) {
    const [groups, members] = await Promise.all([
      sb.from("groups").select("*").in("id", groupIds).order("created_at"),
      sb.from("group_members").select("*").in("group_id", groupIds)
    ]);
    if (groups.error) throw groups.error;
    if (members.error) throw members.error;
    data.groups = groups.data; data.members = members.data;
  } else { data.groups = []; data.members = []; }

  // Group car rotation: cars members linked to each group. Degrade
  // gracefully if the migration has not landed yet.
  data.groupCars = []; data.linkedCars = {}; setCarRotationReady(false);
  if (groupIds.length) {
    const gc = await sb.from("group_cars").select("*").in("group_id", groupIds);
    if (!gc.error) {
      setCarRotationReady(true);
      data.groupCars = gc.data;
      const linkedIds = [...new Set(gc.data.map((r) => r.car_id))];
      if (linkedIds.length) {
        const lc = await sb.from("cars").select("*").in("id", linkedIds);
        if (!lc.error) (lc.data || []).forEach((c) => { data.linkedCars[c.id] = c; });
      }
    }
  } else {
    const probe = await sb.from("group_cars").select("group_id").limit(1);
    setCarRotationReady(!probe.error);
  }
  data.cars.forEach((c) => { data.linkedCars[c.id] = c; });
  // Cars named on expenses (group cars paid for by others) so history
  // can show make/model/reg. RLS only returns own or group-linked cars.
  const expCarIds = [...new Set(
    [...data.expenses, ...data.trips].map((x) => x.car_id)
      .filter((id) => id && !data.linkedCars[id]))];
  if (expCarIds.length) {
    const ec = await sb.from("cars").select("*").in("id", expCarIds);
    if (!ec.error) (ec.data || []).forEach((c) => { data.linkedCars[c.id] = c; });
  }

  // Expense participant snapshots: who shared each group expense when
  // it was created. Missing table (migration lag) = fall back to
  // current membership in settle-up.
  data.expenseParticipants = [];
  const ep = await sb.from("expense_participants").select("*");
  if (!ep.error) data.expenseParticipants = ep.data || [];

  // Recorded settle-up payments (migration lag = none yet).
  data.settlements = [];
  const st = await sb.from("settlements").select("*")
    .order("settled_date", { ascending: false });
  if (!st.error) data.settlements = st.data || [];

  const ids = new Set([me.id]);
  data.expenseParticipants.forEach((r) => ids.add(r.user_id));
  data.members.forEach((m) => ids.add(m.user_id));
  data.trips.forEach((t) => ids.add(t.driver_id));
  data.expenses.forEach((x) => ids.add(x.paid_by));
  data.passengers.forEach((p) => ids.add(p.user_id));
  data.settlements.forEach((x) => { ids.add(x.from_user); ids.add(x.to_user); });
  const { data: profs } = await sb.from("profiles")
    .select("id,name").in("id", [...ids]);
  data.profiles = {};
  (profs || []).forEach((p) => { data.profiles[p.id] = p.name; });
  data.profiles[me.id] = profile.name;
}


export const nameOf = (id) => data.profiles[id] || "Someone";

export const groupTrips = (gid) => data.trips.filter((t) => t.group_id === gid);

export const fmtDate = (d) => new Date(d + "T00:00:00")
  .toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export const avatar = (name) =>
  `<span class="avatar" aria-hidden="true">${esc(String(name || "?").trim().charAt(0).toUpperCase() || "?")}</span>`;

/* -------------------------------------------------------------- rendering */
export function showView(view, opts) {
  clearAllMsgs();
  const tabChanged = view !== currentView;
  setCurrentView(view);
  try { localStorage.setItem("karvaultLastView", view); } catch (e) {}
  // Hide every view first, then show exactly one. No entrance
  // animation on tab views (see styles.css): the incoming tab is
  // fully opaque in the same frame the outgoing one disappears,
  // so iOS Safari has no transparent interval in which the
  // previous tab can ghost through. Inline display is cleared
  // for the active view so CSS controls block vs desktop grid.
  VIEWS.forEach((v) => {
    const el = $("view-" + v);
    el.classList.add("hidden");
    el.style.display = "none";
    el.setAttribute("aria-hidden", "true");
  });
  const activeEl = $("view-" + view);
  activeEl.classList.remove("hidden");
  activeEl.style.display = "";
  activeEl.setAttribute("aria-hidden", "false");
  document.querySelectorAll("#bottomNav button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === view));
  // Top of page only when the user actually changes tab, and
  // instantly — an animated scroll during the switch smears the
  // old and new tabs together. A refresh after an action (and
  // its toast) must not move the page at all.
  if (tabChanged) {
    try { window.scrollTo({ top: 0, left: 0, behavior: "instant" }); }
    catch (e) { window.scrollTo(0, 0); }
  }
  // Synchronous layout flush before paint, so the one visible
  // view is fully laid out in the frame it first appears.
  void activeEl.offsetHeight;
  // Switching tabs refetches in the background and re-renders the
  // tab you landed on, so changes made on another device (or by a
  // group member) appear without a page refresh. The current data
  // shows instantly; fresh data swaps in when it arrives. No splash,
  // no extra scroll. Callers that have just loaded data themselves
  // (initial entry, refresh() after an action) pass skipRefresh.
  if (tabChanged && appEntered && !(opts && opts.skipRefresh))
    refreshViewData();
}

/* Serialise every data load through one chain, so a tab-change
   refetch can never race an action's refresh() and overwrite
   post-action data with a pre-action snapshot (or vice versa). */
export function queueLoad(task) {
  const run = loadChain.then(task, task);
  setLoadChain(run.catch(() => {}));
  return run;
}

/* Background refetch for a tab change. Rapid tab tapping coalesces:
   one fetch in flight, at most one more queued behind it — never a
   fetch per tap. Renders whichever tab is current when data lands. */
export function refreshViewData() {
  if (tabRefreshPromise) { setTabRefreshQueued(true); return tabRefreshPromise; }
  setTabRefreshPromise(queueLoad(async () => {
    do {
      setTabRefreshQueued(false);
      try {
        // Keep the account tab honest too: name/email may have
        // changed on another device since login.
        const { data: freshProfile } = await sb.from("profiles")
          .select("*").eq("id", me.id).maybeSingle();
        if (freshProfile) {
          setProfile(freshProfile);
          $("accountAvatar").textContent =
            String(profile.name || "?").trim().charAt(0).toUpperCase() || "?";
        }
        await loadAll();
        // Re-render only if the landed tab was not already rendered
        // from this exact data (data may have landed while another
        // tab was showing). Skipping the rebuild avoids the flash/
        // duplicate of tearing the view down on every switch.
        if (dataStamp() !== viewDataStamp[currentView])
          renderViewPreservingForm(currentView);
      } catch (err) {
        // Keep showing the last loaded data; say so plainly.
        mainMsg("Could not refresh: " + err.message, "error");
      }
    } while (tabRefreshQueued);
  }).finally(() => { setTabRefreshPromise(null); }));
  return tabRefreshPromise;
}

export const VIEW_RENDERERS = {
  home: () => renderHome(),
  trips: () => renderTrips(),
  car: () => renderCar(),
  expenses: () => renderExpenses(),
  groups: () => renderGroups(),
  account: () => renderAccount()
};

/* Re-render one view from fresh data without wiping anything the
   user has typed but not saved yet. Only controls changed from
   their rendered default are snapshotted, so untouched fields
   (e.g. your display name) still pick up fresh values. */
export const dataStamp = () => JSON.stringify({ data, profile });

export function renderViewPreservingForm(view) {
  const viewEl = $("view-" + view);
  const snapshot = snapshotFormState(viewEl);
  VIEW_RENDERERS[view]();
  restoreFormState(viewEl, snapshot);
  viewDataStamp[view] = dataStamp();
}

export function controlKey(el) {
  const form = el.closest ? el.closest("form") : null;
  const formKey = form
    ? (form.id || form.className + "|" + (form.dataset.group || "") +
       "|" + (form.dataset.car || "") + "|" + (form.dataset.kind || ""))
    : "";
  const name = el.name || el.id;
  if (!name) return null;
  return formKey + "::" + name +
    (el.type === "checkbox" || el.type === "radio" ? "::" + el.value : "");
}

export function snapshotFormState(viewEl) {
  const saved = new Map();
  if (!viewEl) return saved;
  viewEl.querySelectorAll("input, select, textarea").forEach((el) => {
    if (el.type === "hidden" || el.type === "submit" || el.type === "button")
      return;
    const key = controlKey(el);
    if (!key) return;
    if (el.type === "file") {
      // A chosen file cannot be restored by value; keep the node.
      if (el.files && el.files.length) saved.set(key, { type: "file", el });
    } else if (el.type === "checkbox" || el.type === "radio") {
      if (el.checked !== el.defaultChecked)
        saved.set(key, { type: el.type, checked: el.checked });
    } else if (el.tagName === "SELECT") {
      const def = [...el.options].find((o) => o.defaultSelected) || el.options[0];
      if (el.value !== (def ? def.value : ""))
        saved.set(key, { type: "select", value: el.value });
    } else if (el.value !== el.defaultValue) {
      saved.set(key, { type: "value", value: el.value });
    }
  });
  // An open car-date edit form stays open across the refresh.
  const openDate = viewEl.querySelector(".dateForm:not(.hidden)");
  if (openDate)
    saved.set("__openDateForm", { type: "openDate",
      car: openDate.dataset.car, kind: openDate.dataset.kind });
  // Open form panels stay open across the refresh (typed values
  // inside them are snapshotted above like any other control).
  const openPanels = [...viewEl.querySelectorAll(".panel-body:not(.hidden)")]
    .map((el) => el.id.replace(/^panel-/, ""));
  if (openPanels.length)
    saved.set("__openPanels", { type: "panels", ids: openPanels });
  // A computed "whose car next" answer stays on screen.
  const nextResult = viewEl.querySelector("#nextResult");
  if (nextResult && nextResult.innerHTML)
    saved.set("__nextResult", { type: "html", html: nextResult.innerHTML });
  return saved;
}

export function restoreFormState(viewEl, saved) {
  if (!viewEl || !saved.size) return;
  const controls = new Map();
  viewEl.querySelectorAll("input, select, textarea").forEach((el) => {
    const key = controlKey(el);
    if (key && !controls.has(key)) controls.set(key, el);
  });
  const apply = (key, state) => {
    const el = controls.get(key);
    if (!el) return;
    if (state.type === "file") { el.replaceWith(state.el); return; }
    if (state.type === "checkbox" || state.type === "radio") {
      el.checked = state.checked; return;
    }
    if (state.type === "select") {
      // Only restore a choice that still exists in the fresh data.
      if ([...el.options].some((o) => o.value === state.value))
        el.value = state.value;
      return;
    }
    if (state.type === "value") el.value = state.value;
  };
  // Selects that rebuild dependent fields (group pickers) go first,
  // firing their change handler, then everything else lands on top.
  // trip driver after its group: firing its change rebuilds the
  // passenger list (driver excluded) and auto-selects their car;
  // a manually chosen car is restored afterwards and sticks.
  const drivers = ["tripForm::group_id", "tripForm::driver_id",
    "expenseForm::group_id", "::nextGroup"];
  for (const key of drivers) {
    if (!saved.has(key)) continue;
    apply(key, saved.get(key));
    const el = controls.get(key);
    if (el) el.dispatchEvent(new Event("change", { bubbles: true }));
    saved.delete(key);
  }
  saved.forEach((state, key) => {
    if (state.type === "openDate") {
      const form = viewEl.querySelector(
        '.dateForm[data-car="' + state.car + '"][data-kind="' + state.kind + '"]');
      if (form) form.classList.remove("hidden");
    } else if (state.type === "panels") {
      state.ids.forEach((id) => {
        const body = viewEl.querySelector('[id="panel-' + id + '"]');
        if (body) body.classList.remove("hidden");
        viewEl.querySelectorAll(`[data-panel-toggle="${id}"]`).forEach((b) => {
          b.setAttribute("aria-expanded", "true"); b.classList.add("open");
        });
      });
    } else if (state.type === "html") {
      const el = viewEl.querySelector("#nextResult");
      if (el) el.innerHTML = state.html;
    } else apply(key, state);
  });
}

export function renderAll() {
  renderHome(); renderTrips(); renderCar(); renderExpenses(); renderGroups(); renderAccount();
  const stamp = dataStamp();
  VIEWS.forEach((v) => { viewDataStamp[v] = stamp; });
}

export function myStats() {
  const driven = data.trips.filter((t) => t.driver_id === me.id);
  const passenger = data.passengers.filter((p) => p.user_id === me.id).length;
  const km = driven.reduce((s, t) => s + Number(t.distance_km || 0), 0);
  const month = todayISO().slice(0, 7);
  const paidThisMonth = data.expenses
    .filter((x) => x.paid_by === me.id && x.expense_date.startsWith(month))
    .reduce((s, x) => s + Number(x.amount), 0);
  return { driven: driven.length, passenger, km, paidThisMonth };
}

export function renderHome() {
  const s = myStats();
  const upcoming = data.dates.slice(0, 4);
  const nextBlocks = data.groups.map((g) => {
    const ids = groupMembers(g.id).map((m) => m.user_id);
    if (!ids.length) return "";
    const next = whoDrivesNext(g.id, ids);
    const nextCar = whichCarNext(g.id, ids);
    return `<div class="row"><div><strong>${esc(g.name)}</strong>
      <div class="sub">Next to drive (whole group)${nextCar
        ? " · Next car: " + esc(ownerCarLabel(nextCar)) : ""}</div></div>
      ${next ? `<span class="next-driver">${avatar(nameOf(next.id))}${esc(nameOf(next.id))}</span>`
             : `<span class="badge">No drivers yet</span>`}</div>`;
  }).join("");

  $("view-home").innerHTML = `
    <div class="card dash-hero"><span class="eyebrow">Your dashboard</span><h2>Your driving</h2>
      <div class="grid">
        <div class="stat"><b>${s.driven}</b><span>trips driven</span></div>
        <div class="stat"><b>${s.passenger}</b><span>trips as passenger</span></div>
        <div class="stat"><b>${s.km.toFixed(0)} km</b><span>distance driven</span></div>
        <div class="stat"><b>${eur(s.paidThisMonth)}</b><span>paid this month</span></div>
      </div>
    </div>
    <div class="card"><h2>Who drives next · whose car next</h2>
      ${nextBlocks || `<p class="empty">No groups yet. Create one in the Groups tab and share the invite link with the people you drive with.</p>`}
    </div>
    <div class="card"><h2>Car dates coming up</h2>
      ${upcoming.length ? upcoming.map((d) => {
        const car = data.cars.find((c) => c.id === d.car_id);
        return `<div class="row"><div><strong>${DATE_KINDS[d.kind]}</strong>
          <div class="sub">${car ? esc(car.make + " " + car.model) : ""} · ${fmtDate(d.due_date)}</div></div>
          ${dueBadge(d.due_date)}</div>`;
      }).join("") : `<p class="empty">${data.cars.length ? "No dates saved yet — add your NCT, tax, insurance and service dates in the My car tab." : "No car added — that is fine. You can still join groups as a passenger, or add a car later in My car."}</p>`}
    </div>`;
}


export async function refresh(message, view) {
  // Same serial queue as tab-change refetches: this load always runs
  // after any in-flight one, so it sees the just-saved change.
  await queueLoad(async () => {
    await loadAll();
    renderAll();
    // Data is already fresh — showView must not refetch again.
    showView(view || currentView, { skipRefresh: true });
    if (message) mainMsg(message, "ok");
  });
}
