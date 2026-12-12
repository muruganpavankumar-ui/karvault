# Karvault — public web version

A small web app for people who share a car or drive together regularly:

- **Accounts** — everyone registers with name, email and password, and
  **registering at least one car at sign-up is mandatory**.
- **Your account (private)** — your car(s), NCT / motor tax / insurance /
  service due dates with warnings, your documents (insurance cert, NCT
  record, receipts), your expenses and your personal driving stats.
- **Groups** — for people who drive regularly together. Creating a group
  gives you a **shareable invite link** (and a join code). Deleting a group
  is one tap for the owner.
- **Shared trips** — who drove, who came along, where, distance; usage
  counts per person and a fair **“who drives next”** pick among the people
  going.
- **Shared expenses** — fuel, parking, tolls, servicing and more, split
  equally, with a settle-up view. Expenses are attributed to **who paid**
  (not who logged them), and each member’s share shows in their own
  account once they’ve joined the group.

It is a plain static website (HTML/CSS/JavaScript, no build step) backed by
a free [Supabase](https://supabase.com) project for logins and the
database. You deploy it once; your housemates just open the link.

---

## Deployment (about 10 minutes, all free)

### Step 1 — Create the database (Supabase)

1. Go to <https://supabase.com>, sign up (free) and click **New project**.
   Pick any name (e.g. `karvault`) and a strong database password — you
   won’t need that password for the app, just keep it somewhere safe.
2. Wait for the project to finish setting up.
3. In the left sidebar open **SQL Editor**, click **New query**, paste in
   the entire contents of **`supabase-schema.sql`** from this folder, and
   press **Run**. You should see “Success”. (Run it only once.)
   This creates all the tables, the security rules, and a private storage
   bucket for documents.
4. **Recommended:** turn off email confirmation so housemates can register
   and log in straight away: **Authentication → Sign In / Providers →
   Email → turn off “Confirm email” → Save.**
   (If you leave it on, people must click a confirmation link in their
   email before their first login. The app handles either way — their car
   is registered at first login.)

### Step 2 — Put your keys in `config.js`

1. In Supabase go to **Project Settings → API**.
2. Copy the **Project URL** and the **`anon` `public`** key.
3. Open **`config.js`** in this folder and paste them in:

   ```js
   window.CAR_CREW_CONFIG = {
     supabaseUrl: "https://abcdefghijkl.supabase.co",
     supabaseAnonKey: "eyJhbGciOi...."
   };
   ```

   The anon key is designed to be public in websites — the row-level
   security rules from the SQL file are what protect everyone’s data.
   **Never** put the `service_role` key in this file or share it.

### Step 3 — Put the site online (Netlify Drop — easiest)

1. Go to <https://app.netlify.com/drop> (sign up free if asked).
2. Drag this whole **`karvault-public` folder** onto the page.
3. Netlify gives you a public link like `https://something.netlify.app`.
   That’s your app. Open it on your iPhone and add it to your home screen
   (Share → Add to Home Screen) for an app-like icon.

Alternatives: Vercel (`vercel.com` → Add New Project → upload folder), or
any static host. To update the app later, edit the files and drag the
folder onto Netlify Drop again (or use Netlify’s “Deploys” tab on the same
site to keep the same link).

### Step 4 — Set up your house

1. Open your link, **Create account** — your name, email, password and
   your car (required).
2. Go to **Groups → Create a group** (e.g. “House car”). Copy the
   **invite link**.
3. Send the link to your housemates (WhatsApp etc.). Each of them opens
   it, creates their own account with their car, and lands in your group
   automatically. They can also join later with the join code shown in
   the group.
4. Add your NCT / tax / insurance / service dates in **My car**, upload
   documents there too, and start logging trips and expenses.

---

## How the data is protected

- Every database table has **row-level security** on. Cars, dates,
  documents and personal expenses are only readable by their owner.
- Group trips/expenses/member names are only readable by that group’s
  members.
- The only way into a group is the invite code (via a database function);
  nobody can add other people or browse groups.
- Documents sit in a **private** storage bucket; each user can only access
  files under their own folder, and the app opens them via short-lived
  signed links.

### Honest limitations / trade-offs

- **The invite link is a bearer key.** Anyone who has the link or code can
  join the group (after creating an account). Treat it like a house key:
  share it only with your group. There is no per-person approval step and
  no way to rotate a code yet — if a link leaks, delete the group and
  create a new one.
- **Equal splits only.** Group expenses split equally between the group’s
  *current* members. If someone joins later, older expenses are re-split
  including them. Settle up before membership changes if that matters.
- **No push/email reminders.** Date warnings show in the app when you open
  it; nothing is sent to your phone. Dates are only as accurate as what
  you type in — always confirm NCT/tax/insurance with the official
  services.
- **Free-tier limits.** Supabase and Netlify free plans are plenty for a
  household, but Supabase pauses free projects after about a week with no
  activity (one click in their dashboard wakes it), and storage/bandwidth
  caps apply.
- Passwords and login security are handled by Supabase Auth; the app never
  sees or stores passwords itself.

## Files

| File | What it is |
|---|---|
| `index.html` | The page (setup screen, login/register, app shell) |
| `app.js` | All app logic |
| `styles.css` | Mobile-first styling |
| `config.js` | **Your** Supabase URL + anon key go here |
| `config.example.js` | Template showing the config format |
| `supabase-schema.sql` | Database tables + security rules — run once in Supabase |
| `README.md` | This file |
