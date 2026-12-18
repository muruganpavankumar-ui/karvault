"use strict";
/* Karvault — public web version.
   Static site + Supabase (auth + Postgres + storage). No build step.
   Private account data (cars, dates, documents, personal expenses, stats)
   is protected by row-level security in supabase-schema.sql; group data is
   shared only between group members. */

const cfg = window.CAR_CREW_CONFIG || {};
const configured =
  cfg.supabaseUrl && cfg.supabaseAnonKey &&
  !cfg.supabaseUrl.includes("YOUR-PROJECT") &&
  !cfg.supabaseAnonKey.includes("YOUR-ANON");

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = (n) => "€" + Number(n || 0).toFixed(2);
const todayISO = () => new Date().toISOString().slice(0, 10);
const DATE_KINDS = { nct: "NCT", tax: "Motor tax", insurance: "Insurance", service: "Service" };
const CATEGORIES = ["fuel", "parking", "tolls", "service", "insurance", "tax", "nct", "other"];

let sb = null;          // Supabase client
let me = null;          // auth user
let profile = null;
let data = { cars: [], dates: [], documents: [], expenses: [], groups: [],
             members: [], profiles: {}, trips: [], passengers: [],
             groupCars: [], linkedCars: {}, expenseParticipants: [],
             pendingGroups: [], settlements: [] };
let carRotationReady = false; // group_cars table + trips.car_id exist
let currentView = "home";
let pendingConfirmEmail = ""; // email awaiting confirmation (resend target)
let justConfirmed = false;    // landed here from a confirmation link
let expenseCarFilter = null;  // null = all, "" = general, else car id
let pendingJoinCode = "";     // invite-link code awaiting car/driver choices
let appEntered = false;       // true once the app (not splash/auth) is shown
let loadChain = Promise.resolve(); // serialises data loads (no races)
let tabRefreshPromise = null; // in-flight tab-change refresh, if any
let tabRefreshQueued = false; // another tab change arrived mid-refresh
let viewDataStamp = {};    // data snapshot each view was rendered from
const VIEWS = ["home", "trips", "car", "expenses", "groups", "account"];

/* Status messages float as toasts above the bottom nav — they never
   sit in the page flow, never scroll the page, auto-dismiss after
   4 seconds, and clear on any tab switch, so a "Document deleted."
   can never follow you to another view or push content around.
   Auth messages with Log in / Register / Resend actions also float,
   but stay until tapped or dismissed. The register email hint is
   the one inline exception: it is live form guidance, not a status. */
const MSG_TIMEOUT_MS = 4000;
function dismissToast(toast) {
  if (!toast) return;
  if (toast._msgTimer) { clearTimeout(toast._msgTimer); toast._msgTimer = null; }
  toast.remove();
}
function clearAllMsgs() {
  document.querySelectorAll("#toastStack .toast").forEach(dismissToast);
}
function clearMsgsFrom(source) {
  document.querySelectorAll("#toastStack .toast").forEach((t) => {
    if (t.dataset.source === source) dismissToast(t);
  });
}
function showToast(content, kind, opts) {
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
function setMsg(el, text, kind) {
  const source = (el && el.id) || "mainMsg";
  if (!text) { clearMsgsFrom(source); return; }
  showToast(text, kind, { source });
}
const mainMsg = (t, k) => setMsg($("mainMsg"), t, k);

/* Auth message with clickable Log in / Register / Forgot password actions.
   Floats like every toast, but stays until an action or the close
   button is tapped — no auto-dismiss while it needs a decision. */
function setAuthMsg(html, kind, email) {
  if (!html) { clearMsgsFrom("authMsg"); return; }
  const toast = showToast(html, kind,
    { html: true, sticky: html.includes("data-act"), source: "authMsg" });
  if (toast) wireAuthActions(toast, email);
}
function wireAuthActions(el, email) {
  el.querySelectorAll("button[data-act]").forEach((b) => {
    b.onclick = () => {
      const toast = b.closest(".toast");
      if (b.dataset.act === "forgot") {
        if (toast) dismissToast(toast);
        showForgotForm(); return;
      }
      if (b.dataset.act === "resend") {
        if (toast) dismissToast(toast);
        resendConfirmation(email); return;
      }
      const target = b.dataset.act === "register" ? "registerForm" : "loginForm";
      switchAuthTab(b.dataset.act !== "register");
      if (email) {
        const em = document.querySelector("#" + target + ' input[name="email"]');
        em.value = email;
        em.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (toast) dismissToast(toast);
      document.querySelector("#" + target + ' input[name="password"]').focus();
    };
  });
}
const actBtn = (act, label) =>
  '<button type="button" class="linklike" data-act="' + act + '">' + label + "</button>";

/* ------------------------------------------------------------ boot/auth */
function showSplash() {
  $("splashScreen").classList.remove("hidden");
  $("homeScreen").classList.add("hidden");
  $("authScreen").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
}
function hideSplash() { $("splashScreen").classList.add("hidden"); }
function showLanding() {
  hideSplash();
  $("accountBtn").classList.add("hidden");
  $("logoutBtn").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  // Invite links go straight to log in / register, no landing page.
  if (!new URLSearchParams(location.search).get("join"))
    $("homeScreen").classList.remove("hidden");
}

async function boot() {
  if (!configured) {
    hideSplash();
    $("setupScreen").classList.remove("hidden");
    return;
  }
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);

  document.querySelectorAll("[data-goto]").forEach((b) => {
    b.onclick = () => {
      switchAuthTab(b.dataset.goto === "login");
      $("authScreen").scrollIntoView({ behavior: "smooth" });
    };
  });
  $("tabLogin").onclick = () => switchAuthTab(true);
  $("tabRegister").onclick = () => switchAuthTab(false);
  $("loginForm").onsubmit = onLogin;
  $("registerForm").onsubmit = onRegister;
  $("forgotBtn").onclick = () => showForgotForm();
  $("forgotForm").onsubmit = onForgotPassword;
  $("forgotBackBtn").onclick = () => switchAuthTab(true);
  $("resetForm").onsubmit = onResetPassword;
  $("resendConfirmBtn").onclick = () => resendConfirmation(pendingConfirmEmail);
  $("confirmBackBtn").onclick = () => switchAuthTab(true);
  $("accountBtn").onclick = () => showView("account");
  $("logoutBtn").onclick = async () => {
    try { localStorage.removeItem("karvaultLastView"); } catch (e) {}
    await sb.auth.signOut(); location.reload();
  };
  document.querySelectorAll("#bottomNav button").forEach((b) => {
    b.onclick = () => showView(b.dataset.view);
  });

  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
  const linkType = hashParams.get("type") || "";
  const recovering = linkType === "recovery";
  const confirming = linkType === "signup" || linkType === "email" ||
    linkType === "email_change";
  const linkError = hashParams.get("error_description") || hashParams.get("error");
  const { data: { session } } = await sb.auth.getSession();
  if (linkError) {
    // Expired / already-used confirmation (or reset) link.
    history.replaceState(null, "", location.pathname + location.search);
    showLanding();
    const saved = localStorage.getItem("karvaultPendingConfirmEmail") || "";
    setAuthMsg("That link has expired or was already used. " +
      (saved
        ? actBtn("resend", "Resend confirmation email") + " to " + esc(saved) +
          ", or " + actBtn("login", "Log in") + " if you already confirmed."
        : actBtn("login", "Log in") + " if you already confirmed, or " +
          actBtn("register", "Register") + " again."),
      "error", saved);
  } else if (recovering && session) showResetForm();
  else if (session) {
    justConfirmed = confirming;
    if (confirming) history.replaceState(null, "", location.pathname + location.search);
    await enterApp(session.user);
  } else if (confirming) {
    // Confirmed, but no session came back with the link — log in normally.
    history.replaceState(null, "", location.pathname + location.search);
    showLanding();
    switchAuthTab(true);
    setMsg($("authMsg"), "Email confirmed — now log in.", "ok");
  } else showLanding();

  sb.auth.onAuthStateChange(async (event, session) => {
    if (event === "PASSWORD_RECOVERY") { showResetForm(); return; }
    if (session && !me && !recovering && !linkError) await enterApp(session.user);
  });
}

function showResetForm() {
  hideSplash();
  $("homeScreen").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  $("loginForm").classList.add("hidden");
  $("registerForm").classList.add("hidden");
  $("confirmScreen").classList.add("hidden");
  $("resetForm").classList.remove("hidden");
  setMsg($("authMsg"), "Choose a new password to finish resetting.", "ok");
}

function showForgotForm() {
  $("loginForm").classList.add("hidden");
  $("registerForm").classList.add("hidden");
  $("resetForm").classList.add("hidden");
  $("confirmScreen").classList.add("hidden");
  $("forgotForm").classList.remove("hidden");
  document.querySelector('#forgotForm input[name="email"]').value = "";
  setMsg($("authMsg"), "");
  document.querySelector('#forgotForm input[name="email"]').focus();
}

async function onForgotPassword(e) {
  e.preventDefault();
  const email = new FormData(e.target).get("email").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return setMsg($("authMsg"), "Enter a valid email address.", "error");
  await sb.auth.resetPasswordForEmail(email, {
    redirectTo: "https://karvault.online/" });
  setMsg($("authMsg"),
    "If this email is registered with us, you will receive a password reset link.", "ok");
}

async function onResetPassword(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  if (f.get("password") !== f.get("password2"))
    return setMsg($("authMsg"), "The two passwords do not match.", "error");
  const { data, error } = await sb.auth.updateUser({ password: f.get("password") });
  if (error) return setMsg($("authMsg"), error.message, "error");
  history.replaceState(null, "", location.pathname);
  setMsg($("authMsg"), "Password updated — welcome back.", "ok");
  if (data.user) await enterApp(data.user);
}

function switchAuthTab(login) {
  $("tabLogin").classList.toggle("active", login);
  $("tabRegister").classList.toggle("active", !login);
  $("loginForm").classList.toggle("hidden", !login);
  $("registerForm").classList.toggle("hidden", login);
  $("forgotForm").classList.add("hidden");
  $("resetForm").classList.add("hidden");
  $("confirmScreen").classList.add("hidden");
  setMsg($("authMsg"), "");
}

/* "Check your email" screen shown after registering when Supabase
   email confirmation is on (sign-up returns no session). */
function showConfirmScreen(email) {
  hideSplash();
  $("homeScreen").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  $("loginForm").classList.add("hidden");
  $("registerForm").classList.add("hidden");
  $("forgotForm").classList.add("hidden");
  $("resetForm").classList.add("hidden");
  pendingConfirmEmail = email || "";
  $("confirmEmailAddr").textContent = pendingConfirmEmail;
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem("carCrewPending") || "null"); } catch (e) {}
  $("confirmCarNote").textContent = pending && pending.car
    ? "Your optional car details are saved and will be added when you first log in."
    : "No car is needed to use KarVault.";
  $("confirmScreen").classList.remove("hidden");
  setMsg($("authMsg"), "");
  $("authScreen").scrollIntoView({ behavior: "smooth" });
}

async function resendConfirmation(email) {
  const target = (email || pendingConfirmEmail ||
    localStorage.getItem("karvaultPendingConfirmEmail") || "").trim();
  if (!target) return setMsg($("authMsg"),
    "Enter your email on the Register tab first, then resend.", "error");
  const { error } = await sb.auth.resend({
    type: "signup", email: target,
    options: { emailRedirectTo: "https://karvault.online/" } });
  if (error) return setMsg($("authMsg"),
    /rate|too many|seconds/i.test(error.message)
      ? "Please wait a minute before resending — email sending is rate-limited."
      : error.message, "error");
  showConfirmScreen(target);
  setMsg($("authMsg"), "Confirmation email resent to " + target + ".", "ok");
}

async function onLogin(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const { data, error } = await sb.auth.signInWithPassword({
    email: f.get("email").trim(), password: f.get("password") });
  if (error) {
    const email = f.get("email").trim();
    if (error.code === "email_not_confirmed" ||
        /email not confirmed|not confirmed/i.test(error.message)) {
      pendingConfirmEmail = email;
      localStorage.setItem("karvaultPendingConfirmEmail", email);
      return setAuthMsg("Your email is not confirmed yet. Tap the link in the " +
        "confirmation email we sent to " + esc(email) + ", or " +
        actBtn("resend", "Resend confirmation email") + ".", "error", email);
    }
    return setAuthMsg("Invalid email/password credentials. New here? " + actBtn("register", "Register") + ".",
      "error", email);
  }
  await enterApp(data.user);
}

async function onRegister(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const car = { make: f.get("car_make").trim(), model: f.get("car_model").trim(),
           reg: f.get("car_reg").trim().toUpperCase(),
           year: f.get("car_year") ? Number(f.get("car_year")) : null };
  const carStarted = Boolean(car.make || car.model || car.reg || car.year);
  if (carStarted && (!car.make || !car.model || !car.reg))
    return setMsg($("authMsg"),
      "Car details are optional — either leave them blank, or add make, model and registration.",
      "error");
  if (car.year !== null && (!Number.isInteger(car.year) || car.year < 1950 || car.year > 2100))
    return setMsg($("authMsg"), "Enter a valid car year, or leave it blank.", "error");
  const email = f.get("email").trim();
  // Account-existence check runs once, on submit only — never while
  // typing, so the register form cannot be used to probe addresses.
  const { data: emailExists } = await sb.rpc("email_exists",
    { check_email: email });
  if (emailExists)
    return setAuthMsg("That email already has an account — " +
      actBtn("login", "Log in") + " instead, or " +
      actBtn("forgot", "Forgot password?"), "error", email);
  const pending = { name: f.get("name").trim(), car: carStarted ? car : null };
  // Kept locally so the optional car is still added if email confirmation
  // means the first real session only starts at first login.
  localStorage.setItem("carCrewPending", JSON.stringify(pending));
  localStorage.setItem("karvaultPendingConfirmEmail", email);

  const { data, error } = await sb.auth.signUp({
    email, password: f.get("password"),
    // pending_car rides in user metadata so an optional car provided at
    // sign-up is still added even if the confirmation link is opened on another
    // device/browser where localStorage has nothing.
    options: { data: { name: pending.name, pending_car: pending.car },
      emailRedirectTo: "https://karvault.online/" } });
  if (error) return /already registered|already exists/i.test(error.message)
    ? setAuthMsg("That email already has an account — " + actBtn("login", "Log in") +
        " instead, or " + actBtn("forgot", "Forgot password?"), "error", f.get("email").trim())
    : setMsg($("authMsg"), error.message, "error");
  if (data.session) {
    // Email confirmation off in Supabase: straight into the app.
    await enterApp(data.user);
  } else {
    // Email confirmation on: no session until the emailed link is tapped.
    // (Also covers the already-registered-but-unconfirmed case, where
    // Supabase returns a user with no identities to avoid enumeration.)
    showConfirmScreen(email);
  }
}

/* Make sure the profile exists; add the optional sign-up car if one was provided. */
async function ensureProfileAndCar() {
  const { data: existing } = await sb.from("profiles")
    .select("*").eq("id", me.id).maybeSingle();
  profile = existing;
  const pending = JSON.parse(localStorage.getItem("carCrewPending") || "null") ||
    (me.user_metadata && me.user_metadata.pending_car
      ? { name: me.user_metadata.name, car: me.user_metadata.pending_car }
      : null);
  if (!profile) {
    const name = (pending && pending.name) ||
      (me.user_metadata && me.user_metadata.name) || me.email.split("@")[0];
    const { data, error } = await sb.from("profiles")
      .insert({ id: me.id, name, email: me.email }).select().single();
    if (error) throw error;
    profile = data;
  }
  // If an email change was confirmed since last login, keep the profile
  // (and therefore reminder emails) in step with the auth email.
  if (profile && me.email && profile.email !== me.email) {
    const { data: updated } = await sb.from("profiles")
      .update({ email: me.email }).eq("id", me.id).select().single();
    if (updated) profile = updated;
  }
  const { data: cars } = await sb.from("cars").select("id").eq("owner_id", me.id);
  let carAdded = false;
  const pendingCar = pending && pending.car;
  if ((!cars || cars.length === 0) && pendingCar &&
      pendingCar.make && pendingCar.model && pendingCar.reg) {
    const { error } = await sb.from("cars")
      .insert({ owner_id: me.id, ...pendingCar });
    if (error) throw error;
    carAdded = true;
  }
  if (pending) localStorage.removeItem("carCrewPending");
  localStorage.removeItem("karvaultPendingConfirmEmail");
  // Clear the metadata copy so a deleted car is never resurrected later.
  if (me.user_metadata && me.user_metadata.pending_car)
    sb.auth.updateUser({ data: { pending_car: null } }).catch(() => {});
  return carAdded;
}

async function enterApp(user) {
  me = user;
  showSplash(); // clean loading state until account + data are ready
  let carAdded = false;
  try {
    carAdded = await ensureProfileAndCar();
    await loadAll();
  } catch (err) {
    showLanding();
    return setMsg($("authMsg"), "Could not load your account: " + err.message, "error");
  }

  // Invite link: ?join=CODE — ask the optional join questions (which
  // car to connect, driver or passenger only) before joining, unless
  // already a member of that group.
  const joinCode = new URLSearchParams(location.search).get("join");
  if (joinCode) {
    history.replaceState(null, "", location.pathname);
    if (!data.groups.some((g) =>
        g.invite_code === String(joinCode).trim().toUpperCase()))
      pendingJoinCode = String(joinCode).trim();
  }
  renderAll();
  let savedView = null;
  try { savedView = localStorage.getItem("karvaultLastView"); } catch (e) {}
  const validViews = VIEWS;
  // Data was just loaded above — no tab-change refetch for this one.
  showView(joinCode ? "groups"
    : validViews.includes(savedView) ? savedView
    : data.groups.length ? "home" : "groups", { skipRefresh: true });
  if (justConfirmed) {
    justConfirmed = false;
    mainMsg("Email confirmed — welcome to KarVault." +
      (carAdded ? " Your car has been added." : ""), "ok");
  }
  // Single clean reveal: splash -> app, no overlapping panels.
  hideSplash();
  $("authScreen").classList.add("hidden");
  $("homeScreen").classList.add("hidden");
  $("mainScreen").classList.remove("hidden");
  $("bottomNav").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden");
  $("accountBtn").classList.remove("hidden");
  $("accountAvatar").textContent =
    String(profile.name || "?").trim().charAt(0).toUpperCase() || "?";
  appEntered = true;
}

/* ------------------------------------------------------------------ data */
async function loadAll() {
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
  data.groupCars = []; data.linkedCars = {}; carRotationReady = false;
  if (groupIds.length) {
    const gc = await sb.from("group_cars").select("*").in("group_id", groupIds);
    if (!gc.error) {
      carRotationReady = true;
      data.groupCars = gc.data;
      const linkedIds = [...new Set(gc.data.map((r) => r.car_id))];
      if (linkedIds.length) {
        const lc = await sb.from("cars").select("*").in("id", linkedIds);
        if (!lc.error) (lc.data || []).forEach((c) => { data.linkedCars[c.id] = c; });
      }
    }
  } else {
    const probe = await sb.from("group_cars").select("group_id").limit(1);
    carRotationReady = !probe.error;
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

const nameOf = (id) => data.profiles[id] || "Someone";
const groupMembers = (gid) => data.members
  .filter((m) => m.group_id === gid && m.status !== "pending");
const pendingMembers = (gid) => data.members
  .filter((m) => m.group_id === gid && m.status === "pending");
const groupTrips = (gid) => data.trips.filter((t) => t.group_id === gid);
const groupExpenses = (gid) => data.expenses.filter((x) => x.group_id === gid);
const memberOf = (gid, uid) =>
  data.members.find((m) => m.group_id === gid && m.user_id === uid
    && m.status !== "pending");
/* Driver status is per group; rows from before the column existed
   (or a not-yet-deployed migration) count as drivers. */
const isDriverIn = (gid, uid) => {
  const m = memberOf(gid, uid);
  return !m || m.is_driver !== false;
};

/* Fair rotation by distance: among the people going, whoever has driven
   fewest kilometres on shared trips drives next; ties go to fewest trips,
   then whoever drove longest ago. Trips without a distance count as 0 km
   but still count as a trip, so old records keep working. */
function whoDrivesNext(gid, goingIds) {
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

/* Only current members' cars are in the rotation. Leaving unlinks a
   member's car in the database; this filter also hides any stale link
   left by an older departure. */
const groupCars = (gid) => data.groupCars.filter((r) => r.group_id === gid)
  .filter((r) => memberOf(gid, r.owner_id))
  .map((r) => ({ ...r, car: data.linkedCars[r.car_id] }))
  .filter((r) => r.car);
const carLabel = (car) => car ? (car.make + " " + car.model).trim() : "";
const ownerCarLabel = (r) =>
  nameOf(r.owner_id) + "'s " + carLabel(r.car);
const carFullLabel = (car) => car
  ? carLabel(car) + (car.reg ? " · " + car.reg : "") : "";
/* Cars an expense can be attached to: personal -> your own cars;
   group -> cars linked to that group. "No car / general" is always
   an explicit extra choice in the form. */
function expenseCarOptions(gid) {
  if (!gid) return data.cars.map((c) => ({ id: c.id, label: carFullLabel(c) }));
  return groupCars(gid).map((r) => ({
    id: r.car_id, label: ownerCarLabel(r) + (r.car.reg ? " · " + r.car.reg : "")
  }));
}
const expenseCarLabel = (x) => x.car_id
  ? (carFullLabel(data.linkedCars[x.car_id]) || "a car") : "No car / general";

function carUsage(gid, carId) {
  const mine = groupTrips(gid).filter((t) => t.car_id === carId);
  const last = mine.length
    ? mine.map((t) => t.trip_date).sort().slice(-1)[0] : null;
  const km = mine.reduce((sum, t) => sum + Number(t.distance_km || 0), 0);
  return { count: mine.length, km, last };
}
const fmtKm = (km) => (Math.round(Number(km || 0) * 10) / 10) + " km";

/* Fair car rotation by distance: among linked cars whose owner is going
   (all linked cars if nobody ticked), the car driven fewest kilometres on
   group trips is next; ties go to fewest uses, then longest ago. */
function whichCarNext(gid, goingIds) {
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

/* Participants snapshotted when an expense was created; null for
   expenses from before snapshots existed. */
function expenseSnapshot(expenseId) {
  const rows = (data.expenseParticipants || [])
    .filter((r) => r.expense_id === expenseId);
  return rows.length ? rows : null;
}
/* My share of an expense: the snapshot share if there is one (history
   never re-splits when people join/leave), else today's membership. */
function myExpenseShare(x) {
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
function groupBalances(gid) {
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

function dueBadge(dueDate) {
  const days = Math.ceil((new Date(dueDate) - new Date(todayISO())) / 86400000);
  if (days < 0) return `<span class="badge over">Overdue by ${-days}d</span>`;
  if (days === 0) return `<span class="badge over">Due today</span>`;
  if (days <= 30) return `<span class="badge warn">Due in ${days}d</span>`;
  return `<span class="badge">Due in ${days}d</span>`;
}
const fmtDate = (d) => new Date(d + "T00:00:00")
  .toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const avatar = (name) =>
  `<span class="avatar" aria-hidden="true">${esc(String(name || "?").trim().charAt(0).toUpperCase() || "?")}</span>`;

/* -------------------------------------------------------------- rendering */
function showView(view, opts) {
  clearAllMsgs();
  const tabChanged = view !== currentView;
  currentView = view;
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
function queueLoad(task) {
  const run = loadChain.then(task, task);
  loadChain = run.catch(() => {});
  return run;
}

/* Background refetch for a tab change. Rapid tab tapping coalesces:
   one fetch in flight, at most one more queued behind it — never a
   fetch per tap. Renders whichever tab is current when data lands. */
function refreshViewData() {
  if (tabRefreshPromise) { tabRefreshQueued = true; return tabRefreshPromise; }
  tabRefreshPromise = queueLoad(async () => {
    do {
      tabRefreshQueued = false;
      try {
        // Keep the account tab honest too: name/email may have
        // changed on another device since login.
        const { data: freshProfile } = await sb.from("profiles")
          .select("*").eq("id", me.id).maybeSingle();
        if (freshProfile) {
          profile = freshProfile;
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
  }).finally(() => { tabRefreshPromise = null; });
  return tabRefreshPromise;
}

const VIEW_RENDERERS = {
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
const dataStamp = () => JSON.stringify({ data, profile });

function renderViewPreservingForm(view) {
  const viewEl = $("view-" + view);
  const snapshot = snapshotFormState(viewEl);
  VIEW_RENDERERS[view]();
  restoreFormState(viewEl, snapshot);
  viewDataStamp[view] = dataStamp();
}

function controlKey(el) {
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

function snapshotFormState(viewEl) {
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
  // A computed "whose car next" answer stays on screen.
  const nextResult = viewEl.querySelector("#nextResult");
  if (nextResult && nextResult.innerHTML)
    saved.set("__nextResult", { type: "html", html: nextResult.innerHTML });
  return saved;
}

function restoreFormState(viewEl, saved) {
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
    } else if (state.type === "html") {
      const el = viewEl.querySelector("#nextResult");
      if (el) el.innerHTML = state.html;
    } else apply(key, state);
  });
}

function renderAll() {
  renderHome(); renderTrips(); renderCar(); renderExpenses(); renderGroups(); renderAccount();
  const stamp = dataStamp();
  VIEWS.forEach((v) => { viewDataStamp[v] = stamp; });
}

function myStats() {
  const driven = data.trips.filter((t) => t.driver_id === me.id);
  const passenger = data.passengers.filter((p) => p.user_id === me.id).length;
  const km = driven.reduce((s, t) => s + Number(t.distance_km || 0), 0);
  const month = todayISO().slice(0, 7);
  const paidThisMonth = data.expenses
    .filter((x) => x.paid_by === me.id && x.expense_date.startsWith(month))
    .reduce((s, x) => s + Number(x.amount), 0);
  return { driven: driven.length, passenger, km, paidThisMonth };
}

function renderHome() {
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

function memberChecks(gid, prefix, checkedAll, excludeId, checkedIds) {
  return groupMembers(gid)
    .filter((m) => m.user_id !== excludeId)
    .map((m) => `
    <label><input type="checkbox" name="${prefix}" value="${m.user_id}"
      ${(checkedIds ? checkedIds.includes(m.user_id) : checkedAll) ? "checked" : ""}> ${esc(nameOf(m.user_id))}${m.is_driver === false ? " (passenger only)" : ""}</label>`).join("");
}

function renderTrips() {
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

  $("view-trips").innerHTML = `
    <div class="card"><h2>Whose car next?</h2>
      ${firstGroup ? `
      <label>Group <select id="nextGroup">${groupOptions}</select></label>
      <p class="muted small">Tick who is going on this trip:</p>
      <div class="checks" id="nextGoing">${memberChecks(firstGroup.id, "going", true)}</div>
      <button class="primary" id="nextBtn" type="button">Tell me whose car</button>
      <p id="nextResult"></p>` :
      `<p class="empty">Join or create a group first (Groups tab).</p>`}
    </div>

    <div class="card"><h2>Log a trip</h2>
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
      </form>
    </div>

    ${usage ? `<div class="card"><h2>Usage by person</h2>${usage}</div>` : ""}
    <div class="card"><h2>Recent trips</h2>
      ${tripRows || `<p class="empty">No trips logged yet.</p>`}</div>`;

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

async function onAddTrip(e) {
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
  // One transaction (trip + passengers) via RPC; fall back to the old
  // two-step insert only if the migration has not landed yet.
  let { error } = await sb.rpc("create_trip", {
    p_group_id: row.group_id, p_driver_id: row.driver_id,
    p_car_id: carRotationReady ? row.car_id : null,
    p_destination: row.destination, p_distance_km: row.distance_km,
    p_trip_date: row.trip_date,
    p_note: carRotationReady ? row.note : null,
    p_passengers: passengers });
  if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
    const ins = await sb.from("trips").insert(row).select().single();
    if (ins.error) return mainMsg(ins.error.message, "error");
    if (passengers.length) {
      const { error: pErr } = await sb.from("trip_passengers")
        .insert(passengers.map((user_id) => ({ trip_id: ins.data.id, user_id })));
      if (pErr) return mainMsg("Trip saved, but passengers failed: " + pErr.message, "error");
    }
    error = null;
  }
  if (error) return mainMsg(error.message, "error");
  await refresh("Trip saved. 🚗");
}

function renderCar() {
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

  $("view-car").innerHTML = `
    ${carBlocks || `<div class="card"><span class="eyebrow">My car</span><h2>Add your car</h2><p class="empty">No car on your account — that is completely fine. You can use groups, trips and expenses as a passenger. Add a car below whenever you are ready.</p></div>`}
    <div class="card"><h2>${data.cars.length ? "Add another car" : "Add your car"}</h2>
      <form id="carForm">
        <label>Make <input name="make" required></label>
        <label>Model <input name="model" required></label>
        <label>Registration <input name="reg" required></label>
        <label>Year (optional) <input name="year" type="number" min="1950" max="2100"></label>
        <button class="primary" type="submit">${data.cars.length ? "Add car" : "Add your car"}</button>
      </form>
    </div>
    <div class="card"><h2>My documents</h2>
      <p class="muted small">Insurance cert, NCT record, service receipts — private to your account.</p>
      ${docRows || `<p class="empty">No documents yet.</p>`}
      <form id="docForm">
        <label>Document name <input name="name" required placeholder="e.g. Insurance certificate 2026"></label>
        <label>File (photo or PDF) <input name="file" type="file" accept="image/*,.pdf" required></label>
        <button class="primary" type="submit">Upload document</button>
      </form>
    </div>`;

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

const DOC_MAX_BYTES = 10 * 1024 * 1024; // matches the bucket limit
const DOC_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif",
                   "image/heic", "image/heif", "application/pdf"];
async function onUploadDoc(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const fileInput = e.target.querySelector('[name="file"]');
  const file = (fileInput && fileInput.files && fileInput.files[0]) ||
    f.get("file");
  if (!file || !file.size) return mainMsg("Choose a file first.", "error");
  if (file.size > DOC_MAX_BYTES)
    return mainMsg("That file is over 10 MB — documents must be 10 MB or smaller.", "error");
  // Some phones report no MIME type for HEIC; fall back to extension.
  const extOk = /\.(jpe?g|png|webp|gif|heic|heif|pdf)$/i.test(file.name || "");
  if (!DOC_TYPES.includes(file.type) && !(file.type === "" && extOk))
    return mainMsg("Only photos (JPEG, PNG, WebP, HEIC) and PDFs can be uploaded.", "error");
  const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = me.id + "/" + Date.now() + "-" + safe;
  const { error: upErr } = await sb.storage.from("documents").upload(path, file);
  if (upErr) return mainMsg("Upload failed: " + upErr.message, "error");
  const { error } = await sb.from("documents").insert({
    owner_id: me.id, car_id: data.cars[0] ? data.cars[0].id : null,
    name: f.get("name").trim(), storage_path: path });
  if (error) {
    // Don't leave an orphaned file behind a failed row insert.
    await sb.storage.from("documents").remove([path]);
    return mainMsg(error.message, "error");
  }
  await refresh("Document uploaded.");
}

function renderExpenses() {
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
      expenseCarFilter = b.dataset.expFilter === "__all" ? null : b.dataset.expFilter;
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

function inviteLink(code) {
  return location.origin + location.pathname + "?join=" + code;
}

function groupCarsBlock(g) {
  if (!carRotationReady)
    return `<p class="muted small">Car rotation is switching on — refresh in a minute.</p>`;
  const linked = groupCars(g.id);
  const nextCar = whichCarNext(g.id, groupMembers(g.id).map((m) => m.user_id));
  const rows = linked.map((r) => {
    const u = carUsage(g.id, r.car_id);
    const mine = r.owner_id === me.id;
    return `<div class="group-row">
      ${avatar(nameOf(r.owner_id))}
      <div class="group-row-main">
        <div class="group-row-title"><strong>${esc(ownerCarLabel(r))}</strong>
        ${nextCar && nextCar.car_id === r.car_id
          ? `<span class="badge next-car-badge">Next car</span>` : ""}</div>
        <div class="sub">${r.car.reg ? esc(r.car.reg) + " · " : ""}${u.count} use${u.count === 1 ? "" : "s"} · ${fmtKm(u.km)}${u.last
          ? " · last " + fmtDate(u.last) : " · never used"}</div>
      </div>
      ${mine ? `<button class="row-action danger" type="button"
        data-unlink-car="${r.car_id}" data-group="${g.id}">Remove</button>` : ""}
    </div>`;
  }).join("");
  const unlinkedMine = data.cars.filter((c) =>
    !linked.some((r) => r.car_id === c.id));
  const addForm = unlinkedMine.length ? `
    <form class="linkCarForm" data-group="${g.id}">
      <label>Add my car to this group
        <select name="car_id">${unlinkedMine.map((c) =>
          `<option value="${c.id}">${esc(carLabel(c))}${c.reg ? " (" + esc(c.reg) + ")" : ""}</option>`).join("")}
        </select></label>
      <button class="primary" type="submit">Add my car</button>
    </form>` : "";
  const noCarYet = membersWithoutCar(g);
  return `${rows || `<p class="empty">No cars linked yet. Members who have a car can add it here; members without one are passengers and are not in the car rotation.</p>`}
    ${nextCar ? `<p class="next-car-line">Next car: <strong>${esc(ownerCarLabel(nextCar))}</strong>
      <span class="muted">(${fmtKm(nextCar.km)} driven, used ${nextCar.count} time${nextCar.count === 1 ? "" : "s"}${nextCar.last
        ? ", last " + fmtDate(nextCar.last) : ", never used yet"})</span></p>` : ""}
    ${noCarYet ? `<p class="muted small">No car connected to this group yet: ${esc(noCarYet)}</p>` : ""}
    ${addForm}`;
}

function membersWithoutCar(g) {
  const owners = new Set(groupCars(g.id).map((r) => r.owner_id));
  return groupMembers(g.id).filter((m) => !owners.has(m.user_id))
    .map((m) => nameOf(m.user_id)).join(", ");
}

/* Optional join questions, shared by join-by-code and invite link:
   which of your cars to connect (or skip), and driver vs passenger
   only. Both can be changed later in the Groups tab. */
function joinOptionsFields() {
  const carField = data.cars.length ? `
        <label>Add one of your cars to this group (optional)
          <select name="car_id">
            <option value="">No car / skip for now</option>
            ${data.cars.map((c) =>
              `<option value="${c.id}">${esc(carLabel(c))}${c.reg ? " (" + esc(c.reg) + ")" : ""}</option>`).join("")}
          </select></label>`
    : `<p class="muted small">You have no car on your account — that is fine.
        You can add one later in My car and connect it to the group.</p>
       <input type="hidden" name="car_id" value="">`;
  return `${carField}
        <label>Will you drive in this group? (optional)
          <select name="is_driver">
            <option value="true" selected>Yes — I can drive</option>
            <option value="false">No — passenger only</option>
          </select></label>`;
}
const joinChoices = (form) => {
  const f = new FormData(form);
  return { carId: f.get("car_id") || null,
           isDriver: f.get("is_driver") !== "false" };
};

function renderGroups() {
  const blocks = data.groups.map((g) => {
    const members = groupMembers(g.id);
    const isOwner = g.owner_id === me.id;
    return `<div class="card group-card">
      <span class="eyebrow">Group</span>
      <h2>${esc(g.name)}</h2>
      <p class="muted small">Invite link — send this to the people you drive with.
        They create their own account — a car is optional — then you approve
        their join request below.</p>
      <p class="invite">${esc(inviteLink(g.invite_code))}</p>
      <p>Join code: <strong class="join-code">${esc(g.invite_code)}</strong></p>
      <button class="small-btn" data-copy="${esc(inviteLink(g.invite_code))}" type="button">Copy invite link</button>
      ${navigator.share ? `<button class="small-btn" data-share="${esc(inviteLink(g.invite_code))}" data-gname="${esc(g.name)}" type="button">Share…</button>` : ""}
      ${isOwner ? `<button class="small-btn" data-reset-invite="${g.id}" type="button">Reset invite link</button>` : ""}
      <h3>Cars in this group</h3>
      ${groupCarsBlock(g)}
      ${isOwner && pendingMembers(g.id).length ? `<h3>Join requests (${pendingMembers(g.id).length})</h3>
      ${pendingMembers(g.id).map((m) => `<div class="group-row">
        ${avatar(nameOf(m.user_id))}
        <div class="group-row-main">
          <div class="group-row-title"><strong>${esc(nameOf(m.user_id))}</strong></div>
          <div class="pill-row"><span class="badge warn">Waiting for approval</span>
          <span class="badge">${m.is_driver === false ? "Passenger only" : "Driver"}</span></div>
        </div>
        <button class="row-action toggle" type="button"
          data-approve-join="${g.id}" data-user="${m.user_id}">Approve</button>
        <button class="row-action danger" type="button"
          data-decline-join="${g.id}" data-user="${m.user_id}">Decline</button>
      </div>`).join("")}` : ""}
      <h3>Members (${members.length})</h3>
      ${members.map((m) => `<div class="group-row">
        ${avatar(nameOf(m.user_id))}
        <div class="group-row-main">
          <div class="group-row-title"><strong>${esc(nameOf(m.user_id))}</strong>${m.user_id === me.id ? `<span class="you-tag">(you)</span>` : ""}</div>
          <div class="pill-row"><span class="badge">${m.role}</span>
          <span class="badge${m.is_driver === false ? " warn" : ""}">${m.is_driver === false ? "Passenger only" : "Driver"}</span></div>
        </div>
        ${m.user_id === me.id ? `<button class="row-action toggle" type="button"
          data-toggle-driver="${g.id}" data-driver="${m.is_driver === false ? "true" : "false"}">${m.is_driver === false ? "I can drive" : "Make passenger"}</button>` : ""}
      </div>`).join("")}
      <p style="margin-top:14px">
        <button class="danger" data-leave-group="${g.id}" data-owner="${isOwner}" type="button">Leave group</button>
        ${isOwner
          ? `<button class="danger" data-del-group="${g.id}" type="button">Delete group</button>` : ""}
      </p>
    </div>`;
  }).join("");

  $("view-groups").innerHTML = `
    ${(data.pendingGroups || []).map((pg) => `<div class="card">
      <span class="eyebrow">Waiting for approval</span>
      <h2>${esc(pg.name)}</h2>
      <p class="muted small">Your join request is with the group owner.
        You will see the group's trips and expenses once they approve you.</p>
      <button class="small-btn danger" type="button"
        data-cancel-join="${pg.group_id}">Cancel request</button>
    </div>`).join("")}
    ${pendingJoinCode ? `<div class="card join-invite-card"><span class="eyebrow">Group invite</span>
      <h2>You have been invited to a group</h2>
      <p class="muted small">Two quick optional choices, then the group owner
        approves your request. You can change both later here in Groups.</p>
      <form id="pendingJoinForm">${joinOptionsFields()}
        <button class="primary" type="submit">Request to join</button>
        <button class="small-btn" type="button" id="pendingJoinDismiss">Not now</button>
      </form></div>` : ""}
    <div class="card"><h2>Create a group</h2>
      <p class="muted small">For people who drive regularly together — your house,
        family, friends. You’ll get a shareable invite link straight away.</p>
      ${data.cars.length ? `<form id="groupForm">
        <label>Group name <input name="name" required placeholder="e.g. House car"></label>
        <label>Connect your car to this group
          <select name="car_id" required>${data.cars.map((c) =>
            `<option value="${c.id}">${esc(carLabel(c))}${c.reg ? " (" + esc(c.reg) + ")" : ""}</option>`).join("")}
          </select></label>
        <p class="muted small">The group creator connects a car. People who join later do not need a car.</p>
        <button class="primary" type="submit">Create group &amp; get invite link</button>
      </form>` : `<p class="empty">To create a group, first add at least one car to your account. You can still join someone else’s group without a car.</p>
        <button class="primary" type="button" data-goto-view="car">Add your car first</button>`}
    </div>
    <div class="card"><h2>Join a group</h2>
      <form id="joinForm">
        <label>Invite code <input name="code" required placeholder="e.g. K7QX2M"
          autocapitalize="characters"></label>
        ${joinOptionsFields()}
        <button class="primary" type="submit">Request to join</button>
      </form>
    </div>
    ${blocks}`;

  if ($("groupForm")) $("groupForm").onsubmit = onCreateGroup;
  document.querySelectorAll("[data-goto-view]").forEach((b) => {
    b.onclick = () => showView(b.dataset.gotoView);
  });
  $("joinForm").onsubmit = async (e) => {
    e.preventDefault();
    await joinGroup(new FormData(e.target).get("code"), joinChoices(e.target));
  };
  if ($("pendingJoinForm")) {
    $("pendingJoinForm").onsubmit = async (e) => {
      e.preventDefault();
      const code = pendingJoinCode;
      pendingJoinCode = "";
      await joinGroup(code, joinChoices(e.target));
    };
    $("pendingJoinDismiss").onclick = () => {
      pendingJoinCode = "";
      renderGroups(); showView("groups");
    };
  }
  document.querySelectorAll("[data-approve-join]").forEach((b) => {
    b.onclick = async () => {
      const { error } = await sb.rpc("approve_join_request",
        { gid: b.dataset.approveJoin, uid: b.dataset.user });
      if (error) return mainMsg(error.message, "error");
      await refresh(nameOf(b.dataset.user) + " is in the group now. 🎉", "groups");
    };
  });
  document.querySelectorAll("[data-decline-join]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Decline " + nameOf(b.dataset.user) + "'s join request?")) return;
      const { error } = await sb.rpc("decline_join_request",
        { gid: b.dataset.declineJoin, uid: b.dataset.user });
      if (error) return mainMsg(error.message, "error");
      await refresh("Join request declined.", "groups");
    };
  });
  document.querySelectorAll("[data-cancel-join]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Cancel your join request?")) return;
      const { error } = await sb.rpc("leave_group", { gid: b.dataset.cancelJoin });
      if (error) return mainMsg(error.message, "error");
      await refresh("Join request cancelled.", "groups");
    };
  });
  document.querySelectorAll("[data-toggle-driver]").forEach((b) => {
    b.onclick = async () => {
      const wantDriver = b.dataset.driver === "true";
      const { error } = await sb.rpc("set_my_group_driver",
        { gid: b.dataset.toggleDriver, p_is_driver: wantDriver });
      if (error) return mainMsg(error.message, "error");
      await refresh(wantDriver
        ? "You are a driver in this group again. 🚗"
        : "You are passenger only in this group now.", "groups");
    };
  });
  document.querySelectorAll("[data-copy]").forEach((b) => {
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); mainMsg("Invite link copied.", "ok"); }
      catch { mainMsg("Copy failed — long-press the link to copy it.", "error"); }
    };
  });
  document.querySelectorAll("[data-share]").forEach((b) => {
    b.onclick = () => navigator.share({
      title: "Join my Karvault group",
      text: "Join “" + b.dataset.gname + "” on Karvault:",
      url: b.dataset.share }).catch(() => {});
  });
  document.querySelectorAll("[data-reset-invite]").forEach((b) => {
    b.onclick = async () => {
      const gid = b.dataset.resetInvite;
      const group = data.groups.find((g) => g.id === gid);
      if (!group || group.owner_id !== me.id) return;
      if (!confirm("Reset the invite link for “" + group.name + "”? " +
        "The old link and join code stop working immediately. " +
        "Existing members, trips and expenses are unaffected.")) return;
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeInviteCode();
        if (code === group.invite_code) continue;
        const { data: updated, error } = await sb.from("groups")
          .update({ invite_code: code }).eq("id", gid).select().single();
        if (error) {
          if (error.code === "23505") continue; // invite code clash — retry
          return mainMsg(error.message, "error");
        }
        if (!updated || updated.invite_code !== code)
          return mainMsg("Invite link was not reset — only the group owner can do that.", "error");
        await refresh("Invite link reset — the old link and code no longer work. Share the new one below.", "groups");
        return;
      }
      mainMsg("Could not reset the invite link, please try again.", "error");
    };
  });
  document.querySelectorAll("[data-del-group]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Delete this group for everyone? Its shared trips and expenses will be deleted too.")) return;
      const { error } = await sb.from("groups").delete().eq("id", b.dataset.delGroup);
      if (error) return mainMsg(error.message, "error");
      await refresh("Group deleted.");
    };
  });
  document.querySelectorAll(".linkCarForm").forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const carId = new FormData(form).get("car_id");
      const { error } = await sb.from("group_cars").insert({
        group_id: form.dataset.group, car_id: carId, owner_id: me.id });
      if (error) return mainMsg(error.message, "error");
      await refresh("Your car is in the rotation. 🚗", "groups");
    };
  });
  document.querySelectorAll("[data-unlink-car]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Remove your car from this group rotation?")) return;
      const { error } = await sb.from("group_cars").delete()
        .eq("group_id", b.dataset.group).eq("car_id", b.dataset.unlinkCar);
      if (error) return mainMsg(error.message, "error");
      await refresh("Car removed from the group.", "groups");
    };
  });
  document.querySelectorAll("[data-leave-group]").forEach((b) => {
    b.onclick = async () => {
      const gid = b.dataset.leaveGroup;
      const others = groupMembers(gid).filter((m) => m.user_id !== me.id);
      const warn = b.dataset.owner === "true"
        ? (others.length
            ? "Leave this group? Ownership passes to " + nameOf(others[0].user_id) +
              ", and your car is removed from the group rotation. Past trips and expenses stay."
            : "Leave this group? You are the only member, so the group will be deleted.")
        : "Leave this group? Your car is removed from the group rotation. Past trips and expenses stay.";
      if (!confirm(warn)) return;
      let { error } = await sb.rpc("leave_group", { gid });
      if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
        // Migration not deployed yet: unlink my cars, then leave.
        await sb.from("group_cars").delete()
          .eq("group_id", gid).eq("owner_id", me.id);
        ({ error } = await sb.from("group_members").delete()
          .eq("group_id", gid).eq("user_id", me.id));
      }
      if (error) return mainMsg(error.message, "error");
      await refresh("You left the group. Your car was removed from its rotation.");
    };
  });
}

function makeInviteCode() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alikes
  let code = "";
  const buf = new Uint32Array(6);
  crypto.getRandomValues(buf);
  buf.forEach((n) => { code += chars[n % chars.length]; });
  return code;
}

async function onCreateGroup(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const name = (f.get("name") || "").trim();
  const carId = f.get("car_id") || "";
  if (!data.cars.length) {
    showView("car");
    mainMsg("Add at least one car to your account before creating a group. You can still join a group without a car.", "error");
    return;
  }
  if (!data.cars.some((c) => c.id === carId))
    return mainMsg("Choose which of your cars to connect to this group.", "error");
  for (let attempt = 0; attempt < 5; attempt++) {
    // One transaction: group + owner membership + connected car.
    let { error } = await sb.rpc("create_group", {
      p_name: name, p_car_id: carId, p_invite_code: makeInviteCode() });
    if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
      // Migration not landed yet: old three-step create with rollback.
      const ins = await sb.from("groups")
        .insert({ name, owner_id: me.id, invite_code: makeInviteCode() })
        .select().single();
      if (ins.error) {
        if (ins.error.code === "23505") continue; // code clash — retry
        return mainMsg(ins.error.message, "error");
      }
      const group = ins.data;
      const { error: mErr } = await sb.from("group_members")
        .insert({ group_id: group.id, user_id: me.id, role: "owner" });
      if (mErr) return mainMsg(mErr.message, "error");
      const { error: cErr } = await sb.from("group_cars")
        .insert({ group_id: group.id, car_id: carId, owner_id: me.id });
      if (cErr) {
        await sb.from("groups").delete().eq("id", group.id);
        return mainMsg("Group not created — your car could not be connected: " +
          cErr.message, "error");
      }
      error = null;
    }
    if (error) {
      if (error.code === "23505") continue; // invite code clash — retry
      return mainMsg(error.message, "error");
    }
    await refresh("Group created and your car is connected — share the invite link below. 🎉", "groups");
    return;
  }
  mainMsg("Could not create the group, please try again.", "error");
}

async function joinGroup(code, choices) {
  choices = choices || { carId: null, isDriver: true };
  let { data: result, error } = await sb.rpc("request_join_group", {
    code: String(code || "").trim(),
    p_is_driver: choices.isDriver,
    p_car_id: choices.carId || null });
  if (error && (error.code === "PGRST202" || /function/i.test(error.message || ""))) {
    // Migration not deployed yet: old instant join.
    const old = await sb.rpc("join_group_by_code", {
      code: String(code || "").trim(),
      p_is_driver: choices.isDriver,
      p_car_id: choices.carId || null });
    error = old.error;
    result = old.data ? { name: old.data.name, status: "approved" } : null;
  }
  if (error) {
    pendingJoinCode = "";
    renderAll(); showView("groups"); mainMsg(error.message, "error"); return;
  }
  if (result && result.status === "pending") {
    await refresh("Request sent to join \u201c" + result.name +
      "\u201d — the group owner needs to approve you first.", "groups");
    return;
  }
  await refresh("You joined \u201c" + (result ? result.name : "the group") + "\u201d" +
    (choices.isDriver ? " as a driver" : " as passenger only") +
    (choices.carId ? ", with your car connected" : "") +
    ". Its shared trips and expenses now connect to your account.", "groups");
}

/* ------------------------------------------------------- account settings */
function renderAccount() {
  if (!me || !profile) return;
  const memberSince = (profile.created_at || me.created_at || "").slice(0, 10);
  const pendingEmail = me.new_email || "";
  $("view-account").innerHTML = `
    <div class="card dash-hero account-hero">
      <span class="avatar avatar-lg" aria-hidden="true">${esc(String(profile.name || "?").trim().charAt(0).toUpperCase() || "?")}</span>
      <div class="account-id">
        <span class="eyebrow">Your account</span>
        <h2>${esc(profile.name)}</h2>
        <p class="account-email">${esc(me.email || profile.email || "")}</p>
        <p class="account-meta">${memberSince ? "Member since " + fmtDate(memberSince) + " · " : ""}${data.cars.length} car${data.cars.length === 1 ? "" : "s"} · ${data.groups.length} group${data.groups.length === 1 ? "" : "s"}</p>
      </div>
    </div>
    ${pendingEmail ? `<div class="card"><p class="msg ok">Email change pending: confirm the link sent to <strong>${esc(pendingEmail)}</strong> to finish. Until then, you still log in with ${esc(me.email)}.</p></div>` : ""}

    <div class="card"><h2>Display name</h2>
      <p class="muted small">This is the name your group members see.</p>
      <form id="nameForm">
        <label>Your name <input name="name" autocomplete="name" maxlength="60" value="${esc(profile.name)}" required></label>
        <button class="primary" type="submit">Save name</button>
      </form>
    </div>

    <div class="card"><h2>Email address</h2>
      <p class="muted small">Current: <strong>${esc(me.email || "")}</strong>. Changing it sends a confirmation link to the new address — your login email only changes once you confirm.</p>
      <form id="emailForm">
        <label>New email <input name="email" type="email" autocomplete="email" placeholder="you@example.com" required></label>
        <button class="primary" type="submit">Change email</button>
      </form>
    </div>

    <div class="card"><h2>Privacy &amp; terms</h2>
      <p class="muted small"><a href="privacy.html">Privacy policy</a> ·
        <a href="terms.html">Terms of use</a></p>
    </div>

    <div class="card"><h2>Delete account</h2>
      <p class="muted small">Permanently deletes your login, cars, dates,
        documents and personal trips/expenses, and removes you from every
        group (ownership passes to the next member). Shared group history
        keeps its amounts, with your name shown as “Former member”.
        This cannot be undone.</p>
      <form id="deleteAccountForm">
        <label>Your password <input name="password" type="password"
          autocomplete="current-password" required></label>
        <label>Type DELETE to confirm <input name="confirm" required
          autocapitalize="characters" placeholder="DELETE"></label>
        <button class="danger" type="submit">Delete my account</button>
      </form>
    </div>

    <div class="card"><h2>Password</h2>
      <p class="muted small">Enter your current password, then choose a new one.</p>
      <form id="passwordForm">
        <label>Current password <input name="current" type="password" autocomplete="current-password" required></label>
        <label>New password <input name="password" type="password" autocomplete="new-password" minlength="6" required></label>
        <label>Repeat new password <input name="password2" type="password" autocomplete="new-password" minlength="6" required></label>
        <button class="primary" type="submit">Change password</button>
      </form>
    </div>`;

  const busy = (form, on) => {
    const btn = form.querySelector('button[type="submit"]');
    if (btn) { btn.disabled = on; btn.style.opacity = on ? ".65" : ""; }
  };

  $("nameForm").onsubmit = async (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get("name").trim();
    if (!name) return setMsg($("nameMsg"), "Enter a name.", "error");
    busy(e.target, true);
    // Upsert so a missing profile row (e.g. after a data wipe) is recreated.
    const { data: updated, error } = await sb.from("profiles")
      .upsert({ id: me.id, name, email: me.email }, { onConflict: "id" })
      .select().single();
    busy(e.target, false);
    if (error) return setMsg($("nameMsg"), error.message, "error");
    profile = updated;
    data.profiles[me.id] = profile.name;
    $("accountAvatar").textContent =
      String(profile.name).trim().charAt(0).toUpperCase() || "?";
    renderAll(); showView("account");
    setMsg($("nameMsg"), "Name saved.", "ok");
  };

  $("emailForm").onsubmit = async (e) => {
    e.preventDefault();
    const email = new FormData(e.target).get("email").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return setMsg($("emailMsg"), "Enter a valid email address.", "error");
    if (email.toLowerCase() === String(me.email || "").toLowerCase())
      return setMsg($("emailMsg"), "That is already your email address.", "error");
    busy(e.target, true);
    const { data: exists } = await sb.rpc("email_exists", { check_email: email });
    if (exists) {
      busy(e.target, false);
      return setMsg($("emailMsg"),
        "That email already has a KarVault account.", "error");
    }
    const { data: updated, error } = await sb.auth.updateUser(
      { email }, { emailRedirectTo: "https://karvault.online/" });
    busy(e.target, false);
    if (error) return setMsg($("emailMsg"), error.message, "error");
    if (updated && updated.user) me = updated.user;
    e.target.reset();
    renderAll(); showView("account");
    setMsg($("emailMsg"),
      me.email && me.email.toLowerCase() === email.toLowerCase() && !me.new_email
        ? "Email updated to " + email + "."
        : "Confirmation link sent to " + email + ". Open it to finish — " +
          "until then, keep logging in with your current email.", "ok");
  };

  $("deleteAccountForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (String(f.get("confirm") || "").trim().toUpperCase() !== "DELETE")
      return mainMsg("Type DELETE to confirm account deletion.", "error");
    if (!confirm("Delete your KarVault account permanently? This cannot be undone."))
      return;
    busy(e.target, true);
    const { error: reauthError } = await sb.auth.signInWithPassword({
      email: me.email, password: f.get("password") });
    if (reauthError) {
      busy(e.target, false);
      return mainMsg("Password is incorrect — account not deleted.", "error");
    }
    // Remove document files first (storage rows are owner-only).
    const paths = data.documents.map((d) => d.storage_path).filter(Boolean);
    if (paths.length) await sb.storage.from("documents").remove(paths);
    const { error } = await sb.rpc("delete_my_account");
    busy(e.target, false);
    if (error) return mainMsg(error.message, "error");
    await sb.auth.signOut();
    me = null; profile = null; appEntered = false;
    try { localStorage.removeItem("karvaultLastView"); } catch (err) {}
    $("bottomNav").classList.add("hidden");
    showLanding();
    setAuthMsg("Your account and personal data have been deleted.", "ok");
  };

  $("passwordForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get("password").length < 6)
      return setMsg($("passwordMsg"),
        "New password must be at least 6 characters.", "error");
    if (f.get("password") !== f.get("password2"))
      return setMsg($("passwordMsg"), "The two new passwords do not match.", "error");
    busy(e.target, true);
    // Reauthenticate with the current password before allowing a change.
    const { error: reauthError } = await sb.auth.signInWithPassword({
      email: me.email, password: f.get("current") });
    if (reauthError) {
      busy(e.target, false);
      return setMsg($("passwordMsg"), "Current password is incorrect.", "error");
    }
    const { error } = await sb.auth.updateUser({ password: f.get("password") });
    busy(e.target, false);
    if (error) return setMsg($("passwordMsg"), error.message, "error");
    e.target.reset();
    setMsg($("passwordMsg"), "Password changed.", "ok");
  };
}

async function refresh(message, view) {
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

boot();
