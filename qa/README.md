# KarVault QA suite

Automated scenario tests for KarVault. They load the real `index.html`
+ the ES modules under `js/` in jsdom against an in-memory fake Supabase (auth, tables,
RPCs, storage), so every test runs the shipped code end to end
without touching production data.

## Run it

```sh
npm install   # once
npm test      # every time — exit 0 = all green
```

**Rule: run `npm test` before every push, and before reporting any
KarVault change done. A red suite means the change is not done.**
Muse must follow this rule for every KarVault code change.

CI: `.github/workflows/qa.yml` runs the same suite on every push to
`main` and on pull requests. Optional local gate:
`cp qa/pre-push.sh .git/hooks/pre-push && chmod +x .git/hooks/pre-push`.

## Coverage

- **Auth** (`auth.test.js`) — register with/without car, partial-car
  and bad-year rejection, email-exists hint, existing-email guidance,
  wrong-password login, unconfirmed login + resend, forgot password
  (blank form, generic reply), email confirmation on/off, confirm-link
  landing with/without session, expired link, invite link skipping the
  landing page, account name/email/password change rules.
- **Cars, dates, documents** (`cars.test.js`) — add car, duplicate
  registration, no-car empty state, per-item date Edit/Add pre-filled,
  reminder-date validation (past / after due), document upload/delete.
- **Groups** (`groups.test.js`) — create requires a car + car picker,
  join by code/invite link with optional car + driver/passenger,
  no-car join, bad code, already-member invite, leave removes car,
  owner-leave ownership transfer, sole-owner leave deletes group,
  delete group permissions, departed member's car hidden, driver toggle.
- **Trips & rotation** (`trips.test.js`) — car required (no
  "Not recorded"), driver auto-selects car, driver excluded from
  passengers, manual car change sticks, passenger-only excluded from
  driver picker and who-drives-next, future date blocked, next-car
  fairness (fewest uses, longest ago, absent owner excluded).
- **Expenses** (`expenses.test.js`) — personal/group car picker,
  multiple cars force a choice, general option, settle-up split,
  by-car summary + filter, future-date cap.
- **UI & static** (`ui.test.js`) — splash with no landing flash,
  exactly one tab panel visible (no ghosting), tab-switch refetch,
  floating toast auto-dismiss/clear-on-tab, no scroll jump on
  same-view refresh, no greeting, inputs ≥16px (no iOS zoom), no
  `backdrop-filter`, desktop grid rules, compact people chips,
  required migrations present, cache-busting.

Not covered here: Supabase row-level security and reminder emails
(server-side SQL/Edge Function) and real iPhone rendering — those
still need a live check after deploy.

## Adding a scenario

Add a `test("area: behaviour", async () => { ... })` to the matching
`qa/*.test.js` file using `makeApp(seedOverrides)` from
`qa/harness.js`. Every new feature or bug fix should land with a test.
