"use strict";
const { test, assert, eq, includes, notIncludes } = require("./framework");
const { makeApp } = require("./harness");

const loggedOut = { sessionEmail: null };
const fillRegister = (app, fields) => {
  const form = app.$("registerForm");
  for (const [k, v] of Object.entries(fields)) app.setField(form, k, v);
  return form;
};

test("auth: register without car, confirmation off -> straight into app", async () => {
  const app = await makeApp({ ...loggedOut, tables: { profiles: [], cars: [], groups: [], group_members: [], group_cars: [] } });
  const form = fillRegister(app, { name: "New Person", email: "new@example.com", password: "secret1" });
  await app.submit(form);
  assert(!app.$("mainScreen").classList.contains("hidden"), "main screen shown");
  eq(app.db.tables.cars.length, 0, "no car created");
  eq(app.db.tables.profiles.length, 1, "profile created");
});

test("auth: register with car, confirmation off -> car added", async () => {
  const app = await makeApp({ ...loggedOut, tables: { profiles: [], cars: [], groups: [], group_members: [], group_cars: [] } });
  const form = fillRegister(app, { name: "New", email: "new@example.com", password: "secret1",
    car_make: "Toyota", car_model: "Corolla", car_reg: "221d12345", car_year: "2022" });
  await app.submit(form);
  eq(app.db.tables.cars.length, 1, "car created");
  eq(app.db.tables.cars[0].reg, "221D12345", "reg upper-cased");
});

test("auth: partial car details at register are rejected", async () => {
  const app = await makeApp(loggedOut);
  const form = fillRegister(app, { name: "New", email: "new@example.com", password: "secret1", car_make: "Toyota" });
  await app.submit(form);
  includes(app.toastText(), "either leave them blank");
  assert(app.$("mainScreen").classList.contains("hidden"), "not in app");
});

test("auth: invalid car year at register is rejected", async () => {
  const app = await makeApp(loggedOut);
  const form = fillRegister(app, { name: "New", email: "new@example.com", password: "secret1",
    car_make: "Toyota", car_model: "Corolla", car_reg: "221D1", car_year: "1800" });
  await app.submit(form);
  includes(app.toastText(), "valid car year");
});

test("auth: register, confirmation on -> check-your-email screen + resend works", async () => {
  const app = await makeApp({ ...loggedOut, confirmOn: true });
  const form = fillRegister(app, { name: "New", email: "new@example.com", password: "secret1" });
  await app.submit(form);
  assert(!app.$("confirmScreen").classList.contains("hidden"), "confirm screen shown");
  eq(app.$("confirmEmailAddr").textContent, "new@example.com");
  includes(app.$("confirmCarNote").textContent, "No car is needed");
  app.$("resendConfirmBtn").click();
  await app.settle();
  assert(app.auth.calls.some((c) => c[0] === "resend"), "resend called");
  includes(app.toastText(), "Confirmation email resent");
});

test("auth: register with car, confirmation on -> car note says details saved", async () => {
  const app = await makeApp({ ...loggedOut, confirmOn: true });
  const form = fillRegister(app, { name: "New", email: "new@example.com", password: "secret1",
    car_make: "Toyota", car_model: "Corolla", car_reg: "221D1" });
  await app.submit(form);
  includes(app.$("confirmCarNote").textContent, "will be added when you first log in");
  const pending = JSON.parse(app.window.localStorage.getItem("carCrewPending"));
  eq(pending.car.make, "Toyota", "pending car kept locally");
});

test("auth: registering an existing email offers Log in / Forgot password", async () => {
  const app = await makeApp(loggedOut);
  const form = fillRegister(app, { name: "Pavan", email: "pavan@example.com", password: "secret1" });
  await app.submit(form);
  includes(app.toastText(), "already has an account");
  assert(app.q('#toastStack [data-act="login"]'), "login action present");
  assert(app.q('#toastStack [data-act="forgot"]'), "forgot action present");
});

test("auth: no email-exists check while typing on Register; checked once on submit", async () => {
  const app = await makeApp(loggedOut);
  const input = app.q('#registerForm input[name="email"]');
  input.value = "pavan@example.com";
  input.dispatchEvent(new app.window.Event("input", { bubbles: true }));
  await app.fireTimers(1000);
  assert(!app.db.calls.some((c) => c[0] === "rpc" && c[1] === "email_exists"),
    "no email_exists RPC while typing");
  eq(app.$("registerEmailHint"), null, "no live hint element");
  const form = fillRegister(app, { name: "Pavan", email: "pavan@example.com", password: "secret1" });
  await app.submit(form);
  eq(app.db.calls.filter((c) => c[0] === "rpc" && c[1] === "email_exists").length, 1,
    "email_exists checked exactly once on submit");
  includes(app.toastText(), "already has an account");
  assert(app.q('#toastStack [data-act="login"]'), "login action present");
  assert(app.q('#toastStack [data-act="forgot"]'), "forgot action present");
  assert(!app.auth.calls.some((c) => c[0] === "signUp"), "signUp not attempted");
});

test("auth: login with wrong password shows invalid-credentials + Register", async () => {
  const app = await makeApp(loggedOut);
  const form = app.$("loginForm");
  app.setField(form, "email", "pavan@example.com");
  app.setField(form, "password", "wrong-pass");
  await app.submit(form);
  includes(app.toastText(), "Invalid email/password credentials. New here?");
  assert(app.$("mainScreen").classList.contains("hidden"), "not in app");
});

test("auth: login unconfirmed email offers resend, resend works", async () => {
  const app = await makeApp({ ...loggedOut,
    users: [{ id: "u9", email: "unconfirmed@example.com", password: "secret1", confirmed: false }] });
  const form = app.$("loginForm");
  app.setField(form, "email", "unconfirmed@example.com");
  app.setField(form, "password", "secret1");
  await app.submit(form);
  includes(app.toastText(), "not confirmed yet");
  const btn = app.q('#toastStack [data-act="resend"]');
  assert(btn, "resend action present");
  btn.click();
  await app.settle();
  assert(app.auth.calls.some((c) => c[0] === "resend"), "resend called");
});

test("auth: forgot password opens blank form and replies generically", async () => {
  const app = await makeApp(loggedOut);
  app.setField(app.$("loginForm"), "email", "pavan@example.com");
  app.$("forgotBtn").click();
  await app.settle();
  assert(!app.$("forgotForm").classList.contains("hidden"), "forgot form shown");
  eq(app.q('#forgotForm input[name="email"]').value, "", "email starts blank");
  app.setField(app.$("forgotForm"), "email", "nobody@example.com");
  await app.submit(app.$("forgotForm"));
  includes(app.toastText(), "If this email is registered with us");
});

test("auth: confirm-link landing with session enters app + welcome toast", async () => {
  const app = await makeApp({}, "https://karvault.online/#type=signup&access_token=x");
  assert(!app.$("mainScreen").classList.contains("hidden"), "in app");
  includes(app.toastText(), "Email confirmed — welcome to KarVault");
  eq(app.window.location.hash, "", "hash cleaned");
});

test("auth: confirm-link landing without session asks to log in", async () => {
  const app = await makeApp(loggedOut, "https://karvault.online/#type=signup");
  assert(app.$("mainScreen").classList.contains("hidden"), "not in app");
  includes(app.toastText(), "Email confirmed — now log in");
});

test("auth: expired confirm link offers resend to saved email", async () => {
  const app = await makeApp({ ...loggedOut,
    localStorage: { karvaultPendingConfirmEmail: "new@example.com" } },
    "https://karvault.online/#error=access_denied&error_description=expired");
  includes(app.toastText(), "expired or was already used");
  assert(app.q('#toastStack [data-act="resend"]'), "resend offered");
});

test("auth: invite link while logged out skips landing page", async () => {
  const app = await makeApp(loggedOut, "https://karvault.online/?join=HOUSE1");
  assert(app.$("homeScreen").classList.contains("hidden"), "landing hidden");
  assert(!app.$("authScreen").classList.contains("hidden"), "auth shown");
});

test("account: change display name saves and updates avatar", async () => {
  const app = await makeApp();
  app.kv.showView("account", { skipRefresh: true });
  const form = app.$("nameForm");
  app.setField(form, "name", "Pavan M");
  await app.submit(form);
  eq(app.db.tables.profiles.find((p) => p.id === "u1").name, "Pavan M");
  includes(app.toastText(), "Name saved");
});

test("account: change email sends confirmation, rejects same/existing email", async () => {
  const app = await makeApp();
  app.kv.showView("account", { skipRefresh: true });
  let form = app.$("emailForm");
  app.setField(form, "email", "pavan@example.com");
  await app.submit(form);
  includes(app.toastText(), "already your email");
  form = app.$("emailForm");
  app.setField(form, "email", "nithishh@example.com");
  await app.submit(form);
  includes(app.toastText(), "already has a KarVault account");
  form = app.$("emailForm");
  app.setField(form, "email", "pavan.new@example.com");
  await app.submit(form);
  includes(app.toastText(), "Confirmation link sent to pavan.new@example.com");
  assert(app.auth.calls.some((c) => c[0] === "updateUser" && c[1].email), "updateUser email called");
});

test("account: change password needs correct current + matching new", async () => {
  const app = await makeApp();
  app.kv.showView("account", { skipRefresh: true });
  let form = app.$("passwordForm");
  app.setField(form, "current", "wrong");
  app.setField(form, "password", "newsecret");
  app.setField(form, "password2", "newsecret");
  await app.submit(form);
  includes(app.toastText(), "Current password is incorrect");
  form = app.$("passwordForm");
  app.setField(form, "current", "secret1");
  app.setField(form, "password", "newsecret");
  app.setField(form, "password2", "different");
  await app.submit(form);
  includes(app.toastText(), "do not match");
  form = app.$("passwordForm");
  app.setField(form, "current", "secret1");
  app.setField(form, "password", "newsecret");
  app.setField(form, "password2", "newsecret");
  await app.submit(form);
  includes(app.toastText(), "Password changed");
});
