/* KarVault auth: boot, sign-in/register, email confirmation,
   password flows and account settings. */
import { $, VIEWS, avatar, cfg, clearMsgsFrom, configured, data, dismissToast, esc, fmtDate, formPanel, justConfirmed, loadAll, mainMsg, me, pendingConfirmEmail, profile, renderAll, sb, setAppEntered, setJustConfirmed, setMe, setMsg, setPendingConfirmEmail, setPendingJoinCode, setProfile, setSb, showToast, showView, wireFormPanels } from "./shared.js?v=202612182100";

/* Auth message with clickable Log in / Register / Forgot password actions.
   Floats like every toast, but stays until an action or the close
   button is tapped — no auto-dismiss while it needs a decision. */
export function setAuthMsg(html, kind, email) {
  if (!html) { clearMsgsFrom("authMsg"); return; }
  const toast = showToast(html, kind,
    { html: true, sticky: html.includes("data-act"), source: "authMsg" });
  if (toast) wireAuthActions(toast, email);
}
export function wireAuthActions(el, email) {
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
export const actBtn = (act, label) =>
  '<button type="button" class="linklike" data-act="' + act + '">' + label + "</button>";

/* ------------------------------------------------------------ boot/auth */
export function showSplash() {
  $("splashScreen").classList.remove("hidden");
  $("homeScreen").classList.add("hidden");
  $("authScreen").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
}
export function hideSplash() { $("splashScreen").classList.add("hidden"); }
export function showLanding() {
  hideSplash();
  $("accountBtn").classList.add("hidden");
  $("logoutBtn").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  // Invite links go straight to log in / register, no landing page.
  if (!new URLSearchParams(location.search).get("join"))
    $("homeScreen").classList.remove("hidden");
}

export async function boot() {
  if (!configured) {
    hideSplash();
    $("setupScreen").classList.remove("hidden");
    return;
  }
  setSb(window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey));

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
    setJustConfirmed(confirming);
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

export function showResetForm() {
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

export function showForgotForm() {
  $("loginForm").classList.add("hidden");
  $("registerForm").classList.add("hidden");
  $("resetForm").classList.add("hidden");
  $("confirmScreen").classList.add("hidden");
  $("forgotForm").classList.remove("hidden");
  document.querySelector('#forgotForm input[name="email"]').value = "";
  setMsg($("authMsg"), "");
  document.querySelector('#forgotForm input[name="email"]').focus();
}

export async function onForgotPassword(e) {
  e.preventDefault();
  const email = new FormData(e.target).get("email").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return setMsg($("authMsg"), "Enter a valid email address.", "error");
  await sb.auth.resetPasswordForEmail(email, {
    redirectTo: "https://karvault.online/" });
  setMsg($("authMsg"),
    "If this email is registered with us, you will receive a password reset link.", "ok");
}

export async function onResetPassword(e) {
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

export function switchAuthTab(login) {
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
export function showConfirmScreen(email) {
  hideSplash();
  $("homeScreen").classList.add("hidden");
  $("mainScreen").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  $("loginForm").classList.add("hidden");
  $("registerForm").classList.add("hidden");
  $("forgotForm").classList.add("hidden");
  $("resetForm").classList.add("hidden");
  setPendingConfirmEmail(email || "");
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

export async function resendConfirmation(email) {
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

export async function onLogin(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const { data, error } = await sb.auth.signInWithPassword({
    email: f.get("email").trim(), password: f.get("password") });
  if (error) {
    const email = f.get("email").trim();
    if (error.code === "email_not_confirmed" ||
        /email not confirmed|not confirmed/i.test(error.message)) {
      setPendingConfirmEmail(email);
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

export async function onRegister(e) {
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
export async function ensureProfileAndCar() {
  const { data: existing } = await sb.from("profiles")
    .select("*").eq("id", me.id).maybeSingle();
  setProfile(existing);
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
    setProfile(data);
  }
  // If an email change was confirmed since last login, keep the profile
  // (and therefore reminder emails) in step with the auth email.
  if (profile && me.email && profile.email !== me.email) {
    const { data: updated } = await sb.from("profiles")
      .update({ email: me.email }).eq("id", me.id).select().single();
    if (updated) setProfile(updated);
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

export async function enterApp(user) {
  setMe(user);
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
      setPendingJoinCode(String(joinCode).trim());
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
    setJustConfirmed(false);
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
  setAppEntered(true);
}


/* ------------------------------------------------------- account settings */
export function renderAccount() {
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

    ${formPanel("editName", "Display name", "Edit", `
      <form id="nameForm">
        <label>Your name <input name="name" autocomplete="name" maxlength="60" value="${esc(profile.name)}" required></label>
        <button class="primary" type="submit">Save name</button>
      </form>`, { sub: "Your group members see: <strong>" + esc(profile.name) + "</strong>" })}

    ${formPanel("editEmail", "Email address", "Change", `
      <form id="emailForm">
        <label>New email <input name="email" type="email" autocomplete="email" placeholder="you@example.com" required></label>
        <button class="primary" type="submit">Change email</button>
      </form>`, { sub: "Current: <strong>" + esc(me.email || "") + "</strong>. Changing it sends a confirmation link to the new address — your login email only changes once you confirm." })}

    ${formPanel("editPassword", "Password", "Change", `
      <form id="passwordForm">
        <label>Current password <input name="current" type="password" autocomplete="current-password" required></label>
        <label>New password <input name="password" type="password" autocomplete="new-password" minlength="6" required></label>
        <label>Repeat new password <input name="password2" type="password" autocomplete="new-password" minlength="6" required></label>
        <button class="primary" type="submit">Change password</button>
      </form>`, { sub: "Enter your current password, then choose a new one." })}

    <div class="card"><h2>Privacy &amp; terms</h2>
      <p class="muted small"><a href="privacy.html">Privacy policy</a> ·
        <a href="terms.html">Terms of use</a></p>
    </div>

    ${formPanel("deleteAccount", "Delete account", "Delete…", `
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
      </form>`, { btnCls: "danger-btn" })}`;
  wireFormPanels();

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
    setProfile(updated);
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
    if (updated && updated.user) setMe(updated.user);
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
    // If that fails, abort: deleting the account anyway would leave
    // the files orphaned in storage with nobody able to remove them.
    const paths = data.documents.map((d) => d.storage_path).filter(Boolean);
    if (paths.length) {
      const { error: storageError } =
        await sb.storage.from("documents").remove(paths);
      if (storageError) {
        busy(e.target, false);
        return mainMsg("Could not delete your document files (" +
          storageError.message + ") — account not deleted. " +
          "Please try again.", "error");
      }
    }
    const { error } = await sb.rpc("delete_my_account");
    busy(e.target, false);
    if (error) return mainMsg(error.message, "error");
    await sb.auth.signOut();
    setMe(null); setProfile(null); setAppEntered(false);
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
