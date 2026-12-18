# Karvault

**Karvault** is a simple web app for people who share a car or drive together regularly. It keeps your car details, important dates, documents, trips and shared costs in one place — and answers the everyday question: *who drives next?*

**Live app:** https://karvault.online/

## What Karvault does

### Your account
- Register with your name, email and password, confirm your email from the link sent to you, then log in. Adding a car at sign-up is optional: people without a car, including non-drivers, can join groups as passengers and add a car later if needed. If car details are provided at sign-up, they are saved while email confirmation is pending.
- When you submit the register form, the app tells you if an account with that email already exists.
- Forgot password flow by email if you ever get locked out.
- Account settings to change your name, email or password, and in-app **account deletion** (Account tab → Delete account, password + type DELETE): personal data and the login are deleted, groups are left with ownership transferred, and shared history is anonymised to “Former member” so group balances stay correct.
- [Privacy policy](privacy.html) and [terms of use](terms.html) are published on the site and linked from the footer and Account tab.

### Your car (private to you)
- Car details are optional. Add make, model, registration and year at sign-up or later from **My car**; you can add more cars later.
- Important dates with warnings before they are due: **NCT, motor tax, insurance and service**.
- Documents stored with your car, such as insurance certificates, NCT records and service receipts.
- Your personal driving stats and expenses, with monthly totals.

### Email reminders

Karvault emails you about your NCT, motor tax, insurance and service dates
**a week before, a day before, and on the due date**, so nothing expires
without warning. Reminders are checked daily and each one is sent only once
per due date.

## Groups (for people who drive together)
- Create a group and share the **invite link** (or join code) with the people you drive with regularly. The group creator must have at least one car on their account and chooses which car to connect to the group; people joining a group do not need a car — joining optionally asks which of their cars to connect to the group and whether they want to be a driver or passenger only (both changeable later in Groups; passenger-only members are excluded from who-drives-next and the driver picker).
- When someone joins, their membership connects to their own account, so their trips and expenses are tracked properly.
- Joining is **approval-based**: an invite link/code creates a join request, and the group owner approves or declines it in Groups. Pending people cannot see group data, and their chosen car links only on approval. Join requests are rate-limited in the database.
- The owner can **reset the invite link** at any time — the old link and code stop working immediately; existing members, trips and expenses are unaffected.
- Group owners can delete a group; members can leave (their car unlinks, past trips/expenses keep their name/car, and ownership passes to the longest-standing member).

### Shared trips, whose car next and who drives next
- Each member who has a car can add it to the group (Groups tab). Fellow members see its make, model and registration; due dates and documents stay private. Members without a linked car are not in the car rotation and travel as passengers.
- Log shared trips: which car was used, who drove, who came along, where you went, optional distance and a note.
- Usage counts and kilometres per person and per car, with last-used dates. Kilometres are shown for info only.
- A fair **"Next car"** pick among the cars whose owners are going, by **trip count** — fewest uses first, then longest ago / never used. Perfect when three people each have a car and you take one car together.
- A fair **"who drives next"** pick among the people going on the trip, also by trip count (fewest trips, then longest ago); passenger-only members are excluded.

### Shared expenses
- Log fuel, parking, tolls, servicing and other car costs.
- Every expense asks which car it is for — your own cars for personal expenses, the group's linked cars for shared ones, or "No car / general". History, a by-car monthly summary and a car filter keep multiple cars apart.
- Expenses are attributed to **who paid** and split equally, with a settle-up view showing who owes whom. Each expense **snapshots its participants and shares at creation** (whole-cent shares that sum exactly to the amount), so someone joining or leaving later never changes historical balances.
- **Settlement history:** record settle-up payments (who paid whom, amount, date, note); balances account for them and the history is kept in Expenses.
- Each member's share also appears in their own account for personal expense tracking.

## How it works

- **Website:** a fast, mobile-friendly web app that works on iPhone and Android browsers — no app store install needed. Add it to your home screen for an app-like experience.
- **Accounts and data:** secured with row-level security, so your private car details, documents and expenses are only visible to you, and group data is only visible to group members.
- **Invite links:** anyone with a group's invite link or code can request to join after registering; the group owner approves or declines each request in Groups, and pending people cannot see group data. Share links only with people you drive with. The owner can also reset the invite link — the old link and code stop working immediately, and existing members, trips and expenses are unaffected.
- **Fair rotation:** whose car next and who drives next are decided by trip count (fewest trips, then longest ago). Distance is optional and never decides the pick.
- **Settle up:** group expenses snapshot who shared them; recorded settle-up payments are kept as history and move balances back to zero.
- **Account deletion:** Account tab → Delete account (password + type DELETE). Personal data and the login are deleted, groups are left with ownership transferred, and shared history is anonymised to “Former member”. See `privacy.html` and `terms.html`.

## Who it is for

- Housemates sharing one car, including housemates without a car or who do not drive
- Families with a shared family car
- Friends or colleagues who carpool or take turns driving
- Anyone who wants NCT, tax, insurance and service dates, documents and car costs organised in one place

## QA — run before every change

KarVault has an automated QA suite covering auth, cars/dates/documents,
groups, trips/rotation, expenses, security rules and UI behaviour — **102 tests** (`qa/`):

```sh
npm install   # once
npm test      # before every push — exit 0 means all scenarios pass
```

**No KarVault code change is done until `npm test` passes.** This
applies to Muse as well: run the suite before pushing or reporting
any KarVault change complete, and add a test for every new feature or
bug fix. CI (`.github/workflows/qa.yml`) runs the same suite on every
push to `main`. QA runs automatically on every push via GitHub Actions
(`.github/workflows/qa.yml`) — see the repository's **Actions** tab for
run results. See `qa/README.md` for the full coverage list.

The frontend is plain ES modules with no build step: `app.js` is the
entry point and the code lives in `js/` (`shared.js` state/utilities,
`auth.js`, `cars.js`, `documents.js`, `expenses.js`, `groups.js`,
`trips.js`), backed by Supabase (auth, Postgres with row-level
security, private document storage).
