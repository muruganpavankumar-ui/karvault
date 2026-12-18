"use strict";
/* KarVault QA harness.
   Loads the real index.html + the ES modules under js/ in jsdom
   against an in-memory fake Supabase (auth + tables + RPCs +
   storage), so every scenario runs the shipped code end to end
   without touching production. jsdom cannot load native ES
   modules, so the harness concatenates the module sources with
   import/export syntax stripped (the modules use only named
   imports and declaration exports, and shared state is updated
   through setter functions, so the concatenated form behaves the
   same) and appends the entry point's boot() call.
   Row-level security itself lives in the SQL migrations and is not
   emulated here; the fake enforces the same uniqueness rules the app
   relies on (duplicate car reg per owner, invite-code clash). */
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const INDEX = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const MODULE_FILES = ["shared", "auth", "cars", "documents",
                      "expenses", "groups", "trips"];
const MODULES = {};
for (const name of MODULE_FILES)
  MODULES[name] = fs.readFileSync(
    path.join(ROOT, "js", name + ".js"), "utf8");
const ENTRY = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
const stripModuleSyntax = (src) => src
  .replace(/^import \{[^}]*\} from "[^"]*";$/gm, "")
  .replace(/^export (?=(?:async )?function |const |let )/gm, "");
const APP = MODULE_FILES.map((n) => stripModuleSyntax(MODULES[n]))
  .join("\n") + "\nboot();\n";
const CSS = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");

let idSeq = 0;
const nextId = (p) => p + "-" + (++idSeq);
const clone = (o) => JSON.parse(JSON.stringify(o));

/* ------------------------------------------------------------ fake DB */
function makeDb(seed) {
  const tables = {
    profiles: [], cars: [], car_dates: [], documents: [], expenses: [],
    groups: [], group_members: [], trips: [], trip_passengers: [],
    group_cars: [], expense_participants: [], settlements: [],
    join_request_log: []
  };
  for (const [k, rows] of Object.entries(seed.tables || {}))
    tables[k] = clone(rows);
  const calls = [];
  const norm = (r) => String(r || "").replace(/\s+/g, "").toUpperCase();

  function insertRows(table, rows) {
    rows = Array.isArray(rows) ? rows : [rows];
    const out = [];
    for (const row of rows) {
      const r = { ...row };
      if (table === "cars" && tables.cars.some((c) =>
          c.owner_id === r.owner_id && norm(c.reg) === norm(r.reg)))
        return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      if (table === "groups" && tables.groups.some((g) =>
          g.invite_code === r.invite_code))
        return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      if (!r.id) r.id = nextId(table);
      if (!r.created_at) r.created_at = "2026-12-17T10:00:00Z";
      tables[table].push(r);
      out.push(r);
    }
    return { data: out, error: null };
  }

  function query(table) {
    const filters = [];
    const orders = [];
    let limitN = null;
    const match = (r) => filters.every(([op, col, val]) =>
      op === "eq" ? r[col] === val : val.includes(r[col]));
    const run = () => {
      let rows = tables[table].filter(match);
      for (const [col, asc] of [...orders].reverse())
        rows = [...rows].sort((a, b) =>
          String(a[col] ?? "").localeCompare(String(b[col] ?? "")) * (asc ? 1 : -1));
      if (limitN !== null) rows = rows.slice(0, limitN);
      return clone(rows);
    };
    const q = {
      select() { return q; },
      eq(col, val) { filters.push(["eq", col, val]); return q; },
      in(col, val) { filters.push(["in", col, val]); return q; },
      order(col, opts) { orders.push([col, !opts || opts.ascending !== false]); return q; },
      limit(n) { limitN = n; return q; },
      maybeSingle: async () => ({ data: run()[0] || null, error: null }),
      single: async () => {
        const rows = run();
        return rows.length
          ? { data: rows[0], error: null }
          : { data: null, error: { message: "no rows" } };
      },
      then(resolve, reject) {
        return Promise.resolve({ data: run(), error: null }).then(resolve, reject);
      }
    };
    return q;
  }

  function mutate(table, op, payload, opts) {
    const filters = [];
    let result = null;
    const apply = () => {
      if (result) return result;
      if (op === "insert") {
        const r = insertRows(table, payload);
        result = r.error ? { data: null, error: r.error }
          : { data: clone(r.data), error: null, _rows: r.data };
      } else if (op === "upsert") {
        const keys = (opts && opts.onConflict || "id").split(",");
        const rows = Array.isArray(payload) ? payload : [payload];
        const out = [];
        for (const row of rows) {
          const hit = tables[table].find((r) => keys.every((k) => r[k] === row[k]));
          if (hit) { Object.assign(hit, row); out.push(hit); }
          else {
            const r = insertRows(table, row);
            if (r.error) { result = { data: null, error: r.error }; return result; }
            out.push(r.data[0]);
          }
        }
        result = { data: clone(out), error: null, _rows: out };
      } else if (op === "update") {
        const hit = tables[table].filter((r) =>
          filters.every(([col, val]) => r[col] === val));
        if (table === "groups" && payload.invite_code &&
            tables.groups.some((g) => !hit.includes(g) &&
              g.invite_code === payload.invite_code)) {
          result = { data: null, error: { code: "23505",
            message: "duplicate key value violates unique constraint" } };
          return result;
        }
        hit.forEach((r) => Object.assign(r, payload));
        result = { data: clone(hit), error: null, _rows: hit };
      } else if (op === "delete") {
        const hit = tables[table].filter((r) =>
          filters.every(([col, val]) => r[col] === val));
        tables[table] = tables[table].filter((r) => !hit.includes(r));
        if (table === "groups") for (const g of hit) {
          for (const t of ["group_members", "group_cars", "trips", "expenses", "settlements"])
            tables[t] = tables[t].filter((r) => r.group_id !== g.id);
        }
        result = { data: clone(hit), error: null, _rows: hit };
      }
      return result;
    };
    const m = {
      eq(col, val) { filters.push([col, val]); return m; },
      select() { return m; },
      single: async () => {
        const r = apply();
        return r.error ? { data: null, error: r.error }
          : { data: clone(r._rows[0] || null), error: null };
      },
      maybeSingle: async () => m.single(),
      then(resolve, reject) {
        const r = apply();
        return Promise.resolve({ data: r.data, error: r.error }).then(resolve, reject);
      }
    };
    return m;
  }

  return { tables, calls,
    from(table) {
      return {
        select: () => query(table),
        insert: (rows) => { calls.push(["insert", table, clone(rows)]); return mutate(table, "insert", rows); },
        upsert: (rows, opts) => { calls.push(["upsert", table, clone(rows)]); return mutate(table, "upsert", rows, opts); },
        update: (patch) => { calls.push(["update", table, clone(patch)]); return mutate(table, "update", patch); },
        delete: () => { calls.push(["delete", table]); return mutate(table, "delete"); }
      };
    },
    insertRows
  };
}

/* ---------------------------------------------------------- fake auth */
function makeAuth(seed, db) {
  const users = new Map(); // email -> {user, password, confirmed}
  for (const u of seed.users || [])
    users.set(u.email.toLowerCase(), {
      password: u.password || "secret1",
      confirmed: u.confirmed !== false,
      user: { id: u.id, email: u.email, created_at: "2026-12-12T10:00:00Z",
              user_metadata: u.user_metadata || {}, new_email: u.new_email || null }
    });
  let sessionUser = null;
  if (seed.sessionEmail) {
    const rec = users.get(seed.sessionEmail.toLowerCase());
    if (rec) sessionUser = rec.user;
  }
  const calls = [];
  const auth = {
    calls,
    get sessionUser() { return sessionUser; },
    async getSession() {
      return { data: { session: sessionUser ? { user: clone(sessionUser) } : null } };
    },
    onAuthStateChange(cb) { auth._cb = cb; return { data: { subscription: {} } }; },
    async signUp({ email, password, options }) {
      calls.push(["signUp", email]);
      const key = email.toLowerCase();
      if (users.has(key))
        return { data: { user: null, session: null },
                 error: { message: "User already registered" } };
      const user = { id: nextId("user"), email, created_at: "2026-12-17T10:00:00Z",
                     user_metadata: (options && options.data) || {}, new_email: null };
      users.set(key, { password, confirmed: !seed.confirmOn, user });
      if (seed.confirmOn)
        return { data: { user: clone(user), session: null }, error: null };
      sessionUser = user;
      return { data: { user: clone(user), session: { user: clone(user) } }, error: null };
    },
    async signInWithPassword({ email, password }) {
      calls.push(["signIn", email]);
      const rec = users.get(email.toLowerCase());
      if (!rec || rec.password !== password)
        return { data: { user: null }, error: { message: "Invalid login credentials" } };
      if (!rec.confirmed)
        return { data: { user: null },
                 error: { code: "email_not_confirmed", message: "Email not confirmed" } };
      sessionUser = rec.user;
      return { data: { user: clone(rec.user), session: { user: clone(rec.user) } }, error: null };
    },
    async signOut() { sessionUser = null; return { error: null }; },
    async resend({ email }) {
      calls.push(["resend", email]);
      if (seed.resendRateLimited)
        return { error: { message: "For security purposes, you can only request this after 60 seconds" } };
      return { error: null };
    },
    async resetPasswordForEmail(email) {
      calls.push(["resetPassword", email]);
      return { error: null };
    },
    async updateUser(patch) {
      calls.push(["updateUser", clone(patch)]);
      if (!sessionUser) return { data: { user: null }, error: { message: "not logged in" } };
      const rec = [...users.values()].find((u) => u.user.id === sessionUser.id);
      if (patch.password && rec) rec.password = patch.password;
      if (patch.email) sessionUser.new_email = patch.email;
      if (patch.data) Object.assign(sessionUser.user_metadata, patch.data);
      return { data: { user: clone(sessionUser) }, error: null };
    }
  };
  return auth;
}

/* ------------------------------------------------------------ RPCs */
function makeRpc(seed, db, auth) {
  const missing = new Set(seed.missingRpc || []);
  return async function rpc(name, args) {
    db.calls.push(["rpc", name, clone(args || {})]);
    if (missing.has(name))
      return { data: null, error: { code: "PGRST202",
        message: "Could not find the function public." + name } };
    const me = auth.sessionUser;
    if (name === "email_exists") {
      const email = String(args.check_email || "").toLowerCase();
      return { data: db.tables.profiles.some((p) =>
        String(p.email || "").toLowerCase() === email), error: null };
    }
    const doJoin = (args) => {
      const code = String(args.code || "").trim().toUpperCase();
      const g = db.tables.groups.find((x) => x.invite_code === code);
      if (!g) return { error: { message: "No group found with that invite code." } };
      if (args.p_car_id) {
        const car = db.tables.cars.find((c) => c.id === args.p_car_id);
        if (!car || car.owner_id !== me.id)
          return { error: { message: "That car is not yours." } };
      }
      const existing = db.tables.group_members.find((m) =>
        m.group_id === g.id && m.user_id === me.id);
      const approved = (existing && existing.status !== "pending") ||
        g.owner_id === me.id;
      if (existing) {
        existing.is_driver = args.p_is_driver !== false;
        existing.status = approved ? "approved" : "pending";
        existing.pending_car_id = approved ? null : (args.p_car_id || null);
        if (approved && g.owner_id === me.id) existing.role = "owner";
      } else {
        db.tables.group_members.push({ id: nextId("member"), group_id: g.id,
          user_id: me.id, role: g.owner_id === me.id ? "owner" : "member",
          is_driver: args.p_is_driver !== false,
          status: approved ? "approved" : "pending",
          pending_car_id: approved ? null : (args.p_car_id || null) });
      }
      if (approved && args.p_car_id &&
          !db.tables.group_cars.some((r) => r.group_id === g.id && r.car_id === args.p_car_id))
        db.tables.group_cars.push({ id: nextId("gc"), group_id: g.id,
          car_id: args.p_car_id, owner_id: me.id });
      return { group: g, status: approved ? "approved" : "pending" };
    };
    if (name === "request_join_group" || name === "join_group_by_code") {
      // Mirror the DB rate limit: 10 attempts/hour, 5 pending max;
      // approved members and the owner are exempt. Invalid and
      // rate-limited attempts return a status object, not an error,
      // so the attempt log survives (wrapper returns null).
      const code = String(args.code || "").trim().toUpperCase();
      const g = db.tables.groups.find((x) => x.invite_code === code);
      const existing = g && db.tables.group_members.find((m) =>
        m.group_id === g.id && m.user_id === me.id);
      const exempt = g && (g.owner_id === me.id ||
        (existing && existing.status !== "pending"));
      const blocked = (message) => name === "request_join_group"
        ? { data: { status: "rate_limited", message }, error: null }
        : { data: null, error: null };
      if (!exempt) {
        const hourAgo = Date.now() - 3600e3;
        const attempts = db.tables.join_request_log.filter((r) =>
          r.user_id === me.id && Date.parse(r.created_at) > hourAgo).length;
        if (attempts >= 10)
          return blocked("Too many join attempts. Please wait an hour and try again.");
        db.tables.join_request_log.push({ id: nextId("joinlog"),
          user_id: me.id, created_at: new Date().toISOString() });
        const pending = db.tables.group_members.filter((m) =>
          m.user_id === me.id && m.status === "pending").length;
        if (g && !(existing && existing.status === "pending") && pending >= 5)
          return blocked("You already have 5 join requests waiting for approval. " +
            "Wait for those groups to respond first.");
      }
      const r = doJoin(args);
      if (r.error) return name === "request_join_group"
        ? { data: { status: "invalid", message: r.error.message }, error: null }
        : { data: null, error: null };
      return name === "request_join_group"
        ? { data: { group_id: r.group.id, name: r.group.name, status: r.status }, error: null }
        : { data: clone(r.group), error: null };
    }
    if (name === "my_pending_groups") {
      const rows = db.tables.group_members
        .filter((m) => m.user_id === me.id && m.status === "pending")
        .map((m) => ({ group_id: m.group_id,
          name: (db.tables.groups.find((g) => g.id === m.group_id) || {}).name,
          joined_at: m.joined_at || "2026-12-18T10:00:00Z" }));
      return { data: clone(rows), error: null };
    }
    if (name === "approve_join_request" || name === "decline_join_request") {
      const g = db.tables.groups.find((x) => x.id === args.gid);
      if (!g || g.owner_id !== me.id)
        return { data: null, error: { message: "Only the group owner can do that" } };
      const m = db.tables.group_members.find((x) =>
        x.group_id === args.gid && x.user_id === args.uid && x.status === "pending");
      if (!m) return { data: null, error: { message: "No pending request from that person" } };
      if (name === "decline_join_request") {
        db.tables.group_members = db.tables.group_members.filter((x) => x !== m);
      } else {
        const carId = m.pending_car_id;
        m.status = "approved"; m.pending_car_id = null;
        if (carId && db.tables.cars.some((c) => c.id === carId && c.owner_id === args.uid) &&
            !db.tables.group_cars.some((r) => r.group_id === args.gid && r.car_id === carId))
          db.tables.group_cars.push({ id: nextId("gc"), group_id: args.gid,
            car_id: carId, owner_id: args.uid });
      }
      return { data: null, error: null };
    }
    if (name === "delete_my_account") {
      const uid = me.id;
      db.tables.trips = db.tables.trips.filter((t) => !(t.group_id === null && t.created_by === uid));
      db.tables.expenses = db.tables.expenses.filter((x) => !(x.group_id === null && x.created_by === uid));
      db.tables.documents = db.tables.documents.filter((d) => d.owner_id !== uid);
      db.tables.car_dates = db.tables.car_dates.filter((d) => d.owner_id !== uid);
      const myCars = db.tables.cars.filter((c) => c.owner_id === uid).map((c) => c.id);
      db.tables.cars = db.tables.cars.filter((c) => c.owner_id !== uid);
      db.tables.group_cars = db.tables.group_cars.filter((r) => !myCars.includes(r.car_id));
      db.tables.trips.forEach((t) => { if (myCars.includes(t.car_id)) t.car_id = null; });
      db.tables.expenses.forEach((x) => { if (myCars.includes(x.car_id)) x.car_id = null; });
      for (const m of db.tables.group_members.filter((x) => x.user_id === uid)) {
        const g = db.tables.groups.find((x) => x.id === m.group_id);
        const others = db.tables.group_members.filter((x) =>
          x.group_id === m.group_id && x.user_id !== uid && x.status !== "pending");
        db.tables.group_members = db.tables.group_members.filter((x) => x !== m);
        if (g && g.owner_id === uid && m.status !== "pending") {
          if (others.length) {
            g.owner_id = others[0].user_id;
            const promoted = db.tables.group_members.find((x) =>
              x.group_id === g.id && x.user_id === others[0].user_id);
            if (promoted) promoted.role = "owner";
          } else {
            db.tables.groups = db.tables.groups.filter((x) => x.id !== g.id);
            for (const t of ["group_members", "group_cars", "trips", "expenses", "settlements"])
              db.tables[t] = db.tables[t].filter((r) => r.group_id !== g.id);
          }
        }
      }
      const prof = db.tables.profiles.find((x) => x.id === uid);
      if (prof) { prof.name = "Former member"; prof.email = null; }
      return { data: null, error: null };
    }
    if (name === "set_my_group_driver") {
      const m = db.tables.group_members.find((x) =>
        x.group_id === args.gid && x.user_id === me.id && x.status !== "pending");
      if (m) m.is_driver = args.p_is_driver;
      return { data: null, error: null };
    }
    if (name === "leave_group") {
      const gid = args.gid;
      const g = db.tables.groups.find((x) => x.id === gid);
      const members = db.tables.group_members.filter((m) => m.group_id === gid);
      const others = members.filter((m) => m.user_id !== me.id && m.status !== "pending");
      db.tables.group_cars = db.tables.group_cars.filter((r) =>
        !(r.group_id === gid && r.owner_id === me.id));
      db.tables.group_members = db.tables.group_members.filter((m) =>
        !(m.group_id === gid && m.user_id === me.id));
      if (g && g.owner_id === me.id) {
        if (others.length) {
          g.owner_id = others[0].user_id;
          const promoted = db.tables.group_members.find((m) =>
            m.group_id === gid && m.user_id === others[0].user_id);
          if (promoted) promoted.role = "owner";
        } else {
          db.tables.groups = db.tables.groups.filter((x) => x.id !== gid);
          for (const t of ["group_cars", "trips", "expenses"])
            db.tables[t] = db.tables[t].filter((r) => r.group_id !== gid);
        }
      }
      return { data: null, error: null };
    }
    const memberOf = (gid, uid) => db.tables.group_members.some((m) =>
      m.group_id === gid && m.user_id === uid && m.status !== "pending");
    const driverOf = (gid, uid) => db.tables.group_members.some((m) =>
      m.group_id === gid && m.user_id === uid && m.status !== "pending" && m.is_driver !== false);
    const groupCar = (gid, cid) => db.tables.group_cars.some((r) =>
      r.group_id === gid && r.car_id === cid);
    const ownCar = (cid) => db.tables.cars.some((c) =>
      c.id === cid && c.owner_id === me.id);
    if (name === "create_expense") {
      const gid = args.p_group_id || null;
      const ok = gid
        ? memberOf(gid, me.id) && memberOf(gid, args.p_paid_by) &&
          (!args.p_car_id || groupCar(gid, args.p_car_id))
        : args.p_paid_by === me.id && (!args.p_car_id || ownCar(args.p_car_id));
      if (!ok) return { data: null,
        error: { message: "That payer or car does not belong to this expense" } };
      const x = { id: nextId("expenses"), group_id: gid,
        car_id: args.p_car_id || null, paid_by: args.p_paid_by,
        created_by: me.id, category: args.p_category,
        amount: args.p_amount, note: args.p_note || null,
        expense_date: args.p_expense_date, created_at: "2026-12-18T10:00:00Z" };
      db.tables.expenses.push(x);
      if (gid) {
        // Whole-cent shares, remainder cents to earliest joiners,
        // so shares sum exactly to the amount (mirrors migration).
        const members = db.tables.group_members
          .filter((m) => m.group_id === gid && m.status !== "pending")
          .sort((a, b) => String(a.joined_at || "")
            .localeCompare(String(b.joined_at || "")) ||
            String(a.user_id).localeCompare(String(b.user_id)));
        const totalCents = Math.round(args.p_amount * 100);
        const base = Math.floor(totalCents / members.length);
        const extra = totalCents % members.length;
        members.forEach((m, i) => db.tables.expense_participants.push({
          expense_id: x.id, user_id: m.user_id,
          share: (base + (i < extra ? 1 : 0)) / 100 }));
      }
      return { data: clone(x), error: null };
    }
    if (name === "create_trip") {
      const gid = args.p_group_id || null;
      const passengers = args.p_passengers || [];
      const ok = gid
        ? memberOf(gid, me.id) && driverOf(gid, args.p_driver_id) &&
          (!args.p_car_id || groupCar(gid, args.p_car_id))
        : args.p_driver_id === me.id && (!args.p_car_id || ownCar(args.p_car_id));
      if (!ok) return { data: null,
        error: { message: "That driver or car does not belong to this trip" } };
      if (passengers.some((pid) => pid === args.p_driver_id ||
          (gid ? !memberOf(gid, pid) : pid !== me.id)))
        return { data: null,
          error: { message: "A passenger does not belong to this trip" } };
      const t = { id: nextId("trips"), group_id: gid,
        driver_id: args.p_driver_id, car_id: args.p_car_id || null,
        destination: args.p_destination, distance_km: args.p_distance_km,
        trip_date: args.p_trip_date, note: args.p_note || null,
        created_by: me.id, created_at: "2026-12-18T10:00:00Z" };
      db.tables.trips.push(t);
      passengers.forEach((uid) => db.tables.trip_passengers.push(
        { trip_id: t.id, user_id: uid }));
      return { data: clone(t), error: null };
    }
    if (name === "create_group") {
      if (!ownCar(args.p_car_id)) return { data: null,
        error: { message: "Connect one of your own cars to the group" } };
      if (db.tables.groups.some((g) => g.invite_code === args.p_invite_code))
        return { data: null, error: { code: "23505",
          message: "duplicate key value violates unique constraint" } };
      const g = { id: nextId("groups"), name: args.p_name, owner_id: me.id,
        invite_code: args.p_invite_code, created_at: "2026-12-18T10:00:00Z" };
      db.tables.groups.push(g);
      db.tables.group_members.push({ id: nextId("member"), group_id: g.id,
        user_id: me.id, role: "owner", is_driver: true, status: "approved" });
      db.tables.group_cars.push({ id: nextId("gc"), group_id: g.id,
        car_id: args.p_car_id, owner_id: me.id });
      return { data: clone(g), error: null };
    }
    return { data: null, error: { code: "PGRST202", message: "unknown rpc " + name } };
  };
}

/* ------------------------------------------------------- seed builder */
function baseSeed(over) {
  const seed = {
    confirmOn: false,
    sessionEmail: "pavan@example.com",
    users: [
      { id: "u1", email: "pavan@example.com", password: "secret1" },
      { id: "u2", email: "nithishh@example.com", password: "secret1" },
      { id: "u3", email: "cara@example.com", password: "secret1" }
    ],
    tables: {
      profiles: [
        { id: "u1", name: "Pavan", email: "pavan@example.com", created_at: "2026-12-12T10:00:00Z" },
        { id: "u2", name: "Nithishh", email: "nithishh@example.com", created_at: "2026-12-12T10:00:00Z" },
        { id: "u3", name: "Cara", email: "cara@example.com", created_at: "2026-12-12T10:00:00Z" }
      ],
      cars: [
        { id: "car1", owner_id: "u1", make: "Audi", model: "Q2", reg: "182D31396", year: 2018, created_at: "2026-12-12T10:00:00Z" },
        { id: "car2", owner_id: "u2", make: "BMW", model: "C2", reg: "181D31396", year: 2018, created_at: "2026-12-12T10:00:00Z" }
      ],
      car_dates: [], documents: [], expenses: [],
      groups: [{ id: "g1", name: "House", owner_id: "u1", invite_code: "HOUSE1", created_at: "2026-12-12T10:00:00Z" }],
      group_members: [
        { id: "m1", group_id: "g1", user_id: "u1", role: "owner", is_driver: true },
        { id: "m2", group_id: "g1", user_id: "u2", role: "member", is_driver: true },
        { id: "m3", group_id: "g1", user_id: "u3", role: "member", is_driver: false }
      ],
      trips: [], trip_passengers: [],
      group_cars: [
        { id: "gc1", group_id: "g1", car_id: "car1", owner_id: "u1" },
        { id: "gc2", group_id: "g1", car_id: "car2", owner_id: "u2" }
      ]
    }
  };
  return Object.assign(seed, over || {});
}

/* ---------------------------------------------------------- app boot */
async function makeApp(seedOver, url) {
  const seed = baseSeed(seedOver);
  if (seedOver && seedOver.tables) seed.tables = { ...baseSeed().tables, ...seedOver.tables };
  const db = makeDb(seed);
  const auth = makeAuth(seed, db);
  const storageCalls = [];
  const sb = {
    from: (t) => db.from(t),
    rpc: makeRpc(seed, db, auth),
    auth,
    storage: { from: () => ({
      upload: async (p) => { storageCalls.push(["upload", p]);
        return { error: seed.storageUploadError ? { message: seed.storageUploadError } : null }; },
      remove: async (ps) => { storageCalls.push(["remove", ps]);
        return { error: seed.storageRemoveError ? { message: seed.storageRemoveError } : null }; },
      createSignedUrl: async (p) => ({ data: { signedUrl: "https://files.example/" + p }, error: null })
    }) }
  };

  const dom = new JSDOM(INDEX, {
    url: url || "https://karvault.online/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const { window } = dom;
  const scrolls = [];
  window.scrollTo = (...a) => scrolls.push(a);
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.confirm = () => true;
  window.open = () => null;
  window.CAR_CREW_CONFIG = { supabaseUrl: "https://fake.supabase.co", supabaseAnonKey: "fake-key" };
  window.supabase = { createClient: () => sb };

  // Fake timers so toast auto-dismiss / email debounce are testable.
  const timers = [];
  let timerSeq = 0;
  window.setTimeout = (fn, ms) => { const id = ++timerSeq; timers.push({ id, fn, ms }); return id; };
  window.clearTimeout = (id) => {
    const i = timers.findIndex((t) => t.id === id);
    if (i >= 0) timers.splice(i, 1);
  };

  if (seed.localStorage)
    for (const [k, v] of Object.entries(seed.localStorage))
      window.localStorage.setItem(k, v);

  const expose = `
    ;window.__kv = {
      get data() { return data; }, get me() { return me; },
      get profile() { return profile; }, get currentView() { return currentView; },
      get pendingJoinCode() { return pendingJoinCode; },
      showView, mainMsg, setMsg, whoDrivesNext, whichCarNext,
      groupCars, expenseCarOptions, groupBalances, renderAll, refresh
    };`;
  window.eval(APP + expose);

  const settle = async (rounds = 30) => {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < rounds; i++) await Promise.resolve();
  };
  await settle();

  const $ = (id) => window.document.getElementById(id);
  const q = (sel) => window.document.querySelector(sel);
  const qa = (sel) => [...window.document.querySelectorAll(sel)];
  const toastText = () => qa("#toastStack .toast").map((t) => t.textContent).join(" | ");
  const submit = async (form) => {
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await settle();
  };
  const setField = (form, name, value) => {
    const el = form.querySelector(`[name="${name}"]`);
    el.value = value;
    return el;
  };
  const change = async (el) => {
    el.dispatchEvent(new window.Event("change", { bubbles: true }));
    await settle();
  };
  const fireTimers = async (ms) => {
    const due = timers.filter((t) => t.ms <= ms);
    for (const t of due) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
    await settle();
  };

  return { window, document: window.document, $, q, qa, db, auth, sb,
           kv: window.__kv, settle, submit, setField, change, toastText,
           fireTimers, timers, scrolls, storageCalls, seed };
}

module.exports = { makeApp, baseSeed, INDEX, APP, CSS, ROOT,
                   MODULES, MODULE_FILES, ENTRY };
