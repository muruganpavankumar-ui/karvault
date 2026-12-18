-- ============================================================================
-- KarVault — Supabase schema snapshot (regenerated 2026-12-18)
--
-- supabase/migrations/ holds the migrations; migrations are the source of truth
-- and deploy automatically via the Supabase GitHub integration. This file
-- is a convenience snapshot for a FRESH project only: it is the
-- migrations below concatenated in order (data-wipe migrations
-- excluded — they were one-off cleanups, not schema). Do not run it
-- against the live project, and regenerate it whenever a migration
-- is added so it never goes stale again.
--
-- Included migrations:
--   20261212100000_karvault_initial_schema.sql
--   20261212103000_karvault_deploy_check.sql
--   20261212104000_karvault_grants.sql
--   20261212105500_karvault_email_exists.sql
--   20261212120000_karvault_reminders.sql
--   20261212121500_karvault_service_grants.sql
--   20261213020000_karvault_reminder_date.sql
--   20261213021000_karvault_reminder_before_due.sql
--   20261213023000_karvault_unique_car_reg.sql
--   20261217193000_karvault_group_car_rotation.sql
--   20261217194500_karvault_expense_car.sql
--   20261217210000_karvault_join_options.sql
--   20261217220000_karvault_leave_group.sql
--   20261218170000_karvault_security_hardening.sql
--   20261218180000_karvault_remaining_features.sql
--   20261218193000_karvault_pentest_hardening.sql
--   20261218200000_karvault_review2_fixes.sql
--
-- Notes for a fresh project:
--   * The reminder cron job points at the production project URL and
--     a vault secret named reminder_cron_secret — adjust both.
--   * email_exists() is intentionally callable by anon (submit-only
--     register check, accepted trade-off); every other function is
--     authenticated-only.
-- ============================================================================


-- ============================================================
-- 20261212100000_karvault_initial_schema.sql
-- ============================================================

-- ============================================================================
-- Karvault — Supabase schema
-- Paste this whole file into Supabase Dashboard -> SQL Editor -> Run.
-- Safe to run once on a fresh project. (Re-running will error on objects
-- that already exist; that is expected — don't re-run it.)
--
-- Security model:
--   * Every table has row-level security (RLS) switched ON.
--   * Private account data (cars, dates, documents, personal expenses,
--     stats) is only visible to its owner.
--   * Group data (shared trips, shared expenses, member names) is only
--     visible to members of that group.
--   * Joining a group happens through the join_group_by_code() function,
--     so nobody can add themselves to a group without its invite code,
--     and nobody can add OTHER people to groups.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables ---
create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  name       text not null,
  email      text,
  created_at timestamptz not null default now()
);

create table public.cars (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  make       text not null,
  model      text not null,
  reg        text not null,
  year       int,
  created_at timestamptz not null default now()
);

-- NCT / motor tax / insurance / service due dates, per car, per account.
create table public.car_dates (
  id         uuid primary key default gen_random_uuid(),
  car_id     uuid not null references public.cars (id) on delete cascade,
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('nct','tax','insurance','service')),
  due_date   date not null,
  created_at timestamptz not null default now(),
  unique (car_id, kind)
);

-- Document metadata; the file itself lives in the private "documents"
-- storage bucket under a folder named with the owner's user id.
create table public.documents (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  car_id       uuid references public.cars (id) on delete set null,
  name         text not null,
  storage_path text not null,
  created_at   timestamptz not null default now()
);

create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  invite_code text not null unique,
  created_at  timestamptz not null default now()
);

create table public.group_members (
  group_id  uuid not null references public.groups (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  role      text not null default 'member' check (role in ('owner','member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table public.trips (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid references public.groups (id) on delete cascade, -- null = personal trip
  driver_id   uuid not null references public.profiles (id) on delete cascade,
  destination text not null,
  distance_km numeric(8,1),
  trip_date   date not null default current_date,
  created_by  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now()
);

create table public.trip_passengers (
  trip_id uuid not null references public.trips (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (trip_id, user_id)
);

-- group_id null = personal expense. For group expenses, paid_by is who
-- actually paid (not necessarily who logged it) and the cost is split
-- equally between the group's members in the app.
create table public.expenses (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid references public.groups (id) on delete cascade,
  car_id       uuid references public.cars (id) on delete set null,
  paid_by      uuid not null references public.profiles (id) on delete cascade,
  created_by   uuid not null references public.profiles (id) on delete cascade,
  category     text not null check (category in
                 ('fuel','parking','tolls','service','insurance','tax','nct','other')),
  amount       numeric(10,2) not null check (amount > 0),
  note         text,
  expense_date date not null default current_date,
  created_at   timestamptz not null default now()
);

create index on public.cars (owner_id);
create index on public.car_dates (owner_id, due_date);
create index on public.documents (owner_id);
create index on public.group_members (user_id);
create index on public.trips (group_id, trip_date desc);
create index on public.trips (driver_id);
create index on public.expenses (group_id, expense_date desc);
create index on public.expenses (paid_by);

-- ------------------------------------------------- helper functions (RLS) --
-- SECURITY DEFINER so policy checks don't recurse into the same tables.
create or replace function public.is_group_member(gid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.group_members
                 where group_id = gid and user_id = auth.uid());
$$;

create or replace function public.shares_group_with(other uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.group_members a
    join public.group_members b on a.group_id = b.group_id
    where a.user_id = auth.uid() and b.user_id = other);
$$;

create or replace function public.can_see_trip(tid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.trips t
    where t.id = tid
      and (t.driver_id = auth.uid()
           or t.created_by = auth.uid()
           or (t.group_id is not null and public.is_group_member(t.group_id))));
$$;

-- Join a group with its invite code. This is the ONLY way to join a group
-- you don't own, so the code acts as the key. Returns the group row.
create or replace function public.join_group_by_code(code text)
returns public.groups language plpgsql security definer
set search_path = public as $$
declare g public.groups;
begin
  if auth.uid() is null then raise exception 'You must be logged in to join a group'; end if;
  select * into g from public.groups where invite_code = upper(trim(code));
  if not found then raise exception 'No group found with that invite code'; end if;
  insert into public.group_members (group_id, user_id, role)
  values (g.id, auth.uid(), 'member')
  on conflict (group_id, user_id) do nothing;
  return g;
end $$;

revoke all on function public.join_group_by_code(text) from public, anon;
grant execute on function public.join_group_by_code(text) to authenticated;

-- ------------------------------------------------------------ enable RLS ---
alter table public.profiles        enable row level security;
alter table public.cars            enable row level security;
alter table public.car_dates       enable row level security;
alter table public.documents       enable row level security;
alter table public.groups          enable row level security;
alter table public.group_members   enable row level security;
alter table public.trips           enable row level security;
alter table public.trip_passengers enable row level security;
alter table public.expenses        enable row level security;

-- ---------------------------------------------------------------- policies -
-- Profiles: see yourself, plus people you share a group with (for names).
create policy "profiles select" on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_group_with(id));
create policy "profiles insert" on public.profiles for insert to authenticated
  with check (id = auth.uid());
create policy "profiles update" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Cars, dates, documents: strictly private to the owning account.
create policy "cars own" on public.cars for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "car_dates own" on public.car_dates for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "documents own" on public.documents for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Groups: members can see the group; only the owner can change/delete it.
create policy "groups select" on public.groups for select to authenticated
  using (owner_id = auth.uid() or public.is_group_member(id));
create policy "groups insert" on public.groups for insert to authenticated
  with check (owner_id = auth.uid());
create policy "groups update" on public.groups for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "groups delete" on public.groups for delete to authenticated
  using (owner_id = auth.uid());

-- Members: co-members can see the member list. Direct insert is only
-- allowed for the group owner adding THEMSELVES at creation time; everyone
-- else joins via join_group_by_code(). You can remove yourself (leave);
-- the owner can remove anyone.
create policy "members select" on public.group_members for select to authenticated
  using (user_id = auth.uid() or public.is_group_member(group_id));
create policy "members insert self as owner" on public.group_members
  for insert to authenticated
  with check (user_id = auth.uid()
              and exists (select 1 from public.groups g
                          where g.id = group_id and g.owner_id = auth.uid()));
create policy "members delete" on public.group_members for delete to authenticated
  using (user_id = auth.uid()
         or exists (select 1 from public.groups g
                    where g.id = group_id and g.owner_id = auth.uid()));

-- Trips: group members see group trips; personal trips are private.
create policy "trips select" on public.trips for select to authenticated
  using (driver_id = auth.uid() or created_by = auth.uid()
         or (group_id is not null and public.is_group_member(group_id)));
create policy "trips insert" on public.trips for insert to authenticated
  with check (created_by = auth.uid()
              and (group_id is null or public.is_group_member(group_id)));
create policy "trips update" on public.trips for update to authenticated
  using (created_by = auth.uid() or driver_id = auth.uid())
  with check (created_by = auth.uid() or driver_id = auth.uid());
create policy "trips delete" on public.trips for delete to authenticated
  using (created_by = auth.uid() or driver_id = auth.uid());

create policy "passengers select" on public.trip_passengers for select
  to authenticated using (public.can_see_trip(trip_id));
create policy "passengers insert" on public.trip_passengers for insert
  to authenticated with check (public.can_see_trip(trip_id));
create policy "passengers delete" on public.trip_passengers for delete
  to authenticated using (public.can_see_trip(trip_id));

-- Expenses: personal expenses are private. Group expenses are visible to
-- every member (so each member's share shows in their own account), and
-- only a member can add one. Attribution is paid_by, set by the app.
create policy "expenses select" on public.expenses for select to authenticated
  using (paid_by = auth.uid() or created_by = auth.uid()
         or (group_id is not null and public.is_group_member(group_id)));
create policy "expenses insert" on public.expenses for insert to authenticated
  with check (created_by = auth.uid()
              and (group_id is null or public.is_group_member(group_id)));
create policy "expenses update" on public.expenses for update to authenticated
  using (created_by = auth.uid() or paid_by = auth.uid())
  with check (created_by = auth.uid() or paid_by = auth.uid());
create policy "expenses delete" on public.expenses for delete to authenticated
  using (created_by = auth.uid() or paid_by = auth.uid());

-- --------------------------------------------------------- storage bucket --
-- Private bucket for car documents. Files live under "<user-id>/..." and
-- only that user can read/write their own folder.
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do nothing;

create policy "documents bucket read own" on storage.objects for select
  to authenticated
  using (bucket_id = 'documents'
         and (storage.foldername(name))[1] = auth.uid()::text);
create policy "documents bucket insert own" on storage.objects for insert
  to authenticated
  with check (bucket_id = 'documents'
              and (storage.foldername(name))[1] = auth.uid()::text);
create policy "documents bucket update own" on storage.objects for update
  to authenticated
  using (bucket_id = 'documents'
         and (storage.foldername(name))[1] = auth.uid()::text);
create policy "documents bucket delete own" on storage.objects for delete
  to authenticated
  using (bucket_id = 'documents'
         and (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================================
-- 20261212103000_karvault_deploy_check.sql
-- ============================================================

-- Karvault deployment check: ensures the GitHub integration applies
-- pending migrations to the production database.
select 1;

-- ============================================================
-- 20261212104000_karvault_grants.sql
-- ============================================================

-- Grant table access to signed-in users. Row-level security policies
-- still decide which rows each user can see or change.
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.profiles,
  public.cars,
  public.car_dates,
  public.documents,
  public.groups,
  public.group_members,
  public.trips,
  public.trip_passengers,
  public.expenses
to authenticated;
grant execute on function public.join_group_by_code(text) to authenticated;

-- ============================================================
-- 20261212105500_karvault_email_exists.sql
-- ============================================================

-- Lets the sign-up / log-in screens check whether an email already
-- has an account, so users are guided to the right tab.
create or replace function public.email_exists(check_email text)
returns boolean
language sql
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from auth.users
    where lower(email) = lower(trim(check_email))
  );
$$;
revoke all on function public.email_exists(text) from public;
grant execute on function public.email_exists(text) to anon, authenticated;

-- ============================================================
-- 20261212120000_karvault_reminders.sql
-- ============================================================

-- Reminder log so each email is sent once per due date / lead time.
create table if not exists public.reminder_log (
  id uuid primary key default gen_random_uuid(),
  car_date_id uuid not null references public.car_dates(id) on delete cascade,
  owner_id uuid not null,
  days_before int not null,
  due_date date not null,
  sent_at timestamptz not null default now(),
  unique (car_date_id, days_before, due_date)
);
alter table public.reminder_log enable row level security;
-- No policies: only the service role (edge function) can read/write.

-- Daily 08:00 UTC trigger of the due-date-reminders edge function.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('karvault-due-date-reminders')
where exists (select 1 from cron.job where jobname = 'karvault-due-date-reminders');
select cron.schedule(
  'karvault-due-date-reminders',
  '0 8 * * *',
  $$
  select net.http_post(
    url := 'https://ztkwwqkyzjqauczayodu.supabase.co/functions/v1/due-date-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ============================================================
-- 20261212121500_karvault_service_grants.sql
-- ============================================================

grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ============================================================
-- 20261213020000_karvault_reminder_date.sql
-- ============================================================

alter table public.car_dates add column if not exists reminder_date date;

-- ============================================================
-- 20261213021000_karvault_reminder_before_due.sql
-- ============================================================

-- Reminder date must not be after the due date.
-- Edited 2026-12-17: this migration never applied because an existing
-- test row had reminder_date after due_date, so adding the constraint
-- failed and blocked every later migration (including the data wipe).
-- Clear violating reminder dates first, then add the constraint.
update public.car_dates
  set reminder_date = null
  where reminder_date is not null and reminder_date > due_date;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'car_dates_reminder_not_after_due'
      and conrelid = 'public.car_dates'::regclass
  ) then
    alter table public.car_dates
      add constraint car_dates_reminder_not_after_due
      check (reminder_date is null or reminder_date <= due_date);
  end if;
end $$;

-- ============================================================
-- 20261213023000_karvault_unique_car_reg.sql
-- ============================================================

-- One car per registration per owner (spaces/case ignored).
-- Edited 2026-12-17: this migration never applied because duplicate
-- registrations already existed, so index creation failed and blocked
-- every later migration (including the data wipe). Remove duplicates
-- (keeping the earliest) first, then create the index.
delete from public.cars c
using public.cars keep
where c.owner_id = keep.owner_id
  and upper(regexp_replace(c.reg, '\s+', '', 'g'))
    = upper(regexp_replace(keep.reg, '\s+', '', 'g'))
  and (c.created_at, c.id) > (keep.created_at, keep.id);

create unique index if not exists cars_owner_reg_unique
  on public.cars (owner_id, upper(regexp_replace(reg, '\s+', '', 'g')));

-- ============================================================
-- 20261217193000_karvault_group_car_rotation.sql
-- ============================================================

-- KarVault group car rotation (2026-12-17)
-- Three people, three cars: members link their own car to a group, trips
-- record which car was used, and the app suggests whose car is next.
-- Private dates/documents stay private; only a linked car's
-- make/model/reg/year/owner become visible to fellow group members.

alter table public.trips
  add column if not exists car_id uuid references public.cars (id) on delete set null;
alter table public.trips
  add column if not exists note text;

create table if not exists public.group_cars (
  group_id   uuid not null references public.groups (id) on delete cascade,
  car_id     uuid not null references public.cars (id) on delete cascade,
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (group_id, car_id)
);

create index if not exists group_cars_group_idx on public.group_cars (group_id);
create index if not exists trips_car_idx on public.trips (car_id);

-- SECURITY DEFINER helpers so RLS policies do not recurse.
create or replace function public.car_shared_with_me(cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.group_cars gc
    where gc.car_id = cid and public.is_group_member(gc.group_id));
$$;

create or replace function public.is_group_car(gid uuid, cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.group_cars
    where group_id = gid and car_id = cid);
$$;

alter table public.group_cars enable row level security;

drop policy if exists "group cars select" on public.group_cars;
create policy "group cars select" on public.group_cars for select to authenticated
  using (public.is_group_member(group_id));

-- You can only link your OWN car, and only to a group you belong to.
drop policy if exists "group cars insert own" on public.group_cars;
create policy "group cars insert own" on public.group_cars for insert to authenticated
  with check (owner_id = auth.uid()
              and public.is_group_member(group_id)
              and exists (select 1 from public.cars c
                          where c.id = car_id and c.owner_id = auth.uid()));

-- Car owner can unlink; group owner can remove any car from the group.
drop policy if exists "group cars delete" on public.group_cars;
create policy "group cars delete" on public.group_cars for delete to authenticated
  using (owner_id = auth.uid()
         or exists (select 1 from public.groups g
                    where g.id = group_id and g.owner_id = auth.uid()));

-- Linked cars become readable by fellow group members (make/model/reg/year
-- only — dates and documents live in separate, still-private tables).
drop policy if exists "cars group linked select" on public.cars;
create policy "cars group linked select" on public.cars for select to authenticated
  using (public.car_shared_with_me(id));

-- A group trip's car must be one of the group's linked cars.
drop policy if exists "trips insert" on public.trips;
create policy "trips insert" on public.trips for insert to authenticated
  with check (created_by = auth.uid()
              and (group_id is null or public.is_group_member(group_id))
              and (car_id is null or group_id is null
                   or public.is_group_car(group_id, car_id)));

grant select, insert, update, delete on public.group_cars to authenticated;

-- ============================================================
-- 20261217194500_karvault_expense_car.sql
-- ============================================================

-- KarVault expense car picker (2026-12-17)
-- expenses.car_id already exists from the initial schema, but the app
-- silently used the account's first car. The form now asks which car
-- an expense is for (or "No car / general"). Tighten RLS so the car
-- must make sense for the expense:
--   * personal expense -> one of your own cars, or null (general)
--   * group expense    -> a car linked to that group, or null (general)

alter table public.expenses
  add column if not exists car_id uuid references public.cars (id) on delete set null;

create index if not exists expenses_car_idx on public.expenses (car_id);

-- SECURITY DEFINER helper so policy checks do not recurse into RLS.
create or replace function public.expense_car_ok(gid uuid, cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select cid is null
      or (gid is null and exists (
            select 1 from public.cars c
            where c.id = cid and c.owner_id = auth.uid()))
      or (gid is not null and exists (
            select 1 from public.group_cars gc
            where gc.group_id = gid and gc.car_id = cid));
$$;

drop policy if exists "expenses insert" on public.expenses;
create policy "expenses insert" on public.expenses for insert to authenticated
  with check (created_by = auth.uid()
              and (group_id is null or public.is_group_member(group_id))
              and public.expense_car_ok(group_id, car_id));

drop policy if exists "expenses update" on public.expenses;
create policy "expenses update" on public.expenses for update to authenticated
  using (created_by = auth.uid() or paid_by = auth.uid())
  with check ((created_by = auth.uid() or paid_by = auth.uid())
              and public.expense_car_ok(group_id, car_id));

-- ============================================================
-- 20261217210000_karvault_join_options.sql
-- ============================================================

-- KarVault join options (2026-12-17)
-- Joining a group optionally asks: which of your cars to connect to the
-- group, and whether you want to be a driver or passenger only.
-- Driver status is per group membership; existing members default to
-- driver. Non-drivers are excluded from who-drives-next / driver picker.

alter table public.group_members
  add column if not exists is_driver boolean not null default true;

-- Replace the join RPC with an options-aware version. Defaults keep the
-- old one-argument call ({code}) working. The chosen car must be the
-- joiner's own car; it is linked to the group in the same call.
drop function if exists public.join_group_by_code(text);
create or replace function public.join_group_by_code(
  code text,
  p_is_driver boolean default true,
  p_car_id uuid default null)
returns public.groups language plpgsql security definer
set search_path = public as $$
declare g public.groups;
begin
  if auth.uid() is null then raise exception 'You must be logged in to join a group'; end if;
  select * into g from public.groups where invite_code = upper(trim(code));
  if not found then raise exception 'No group found with that invite code'; end if;
  if p_car_id is not null and not exists (
    select 1 from public.cars c where c.id = p_car_id and c.owner_id = auth.uid())
  then raise exception 'That car is not on your account'; end if;
  insert into public.group_members (group_id, user_id, role, is_driver)
  values (g.id, auth.uid(), 'member', coalesce(p_is_driver, true))
  on conflict (group_id, user_id)
  do update set is_driver = coalesce(p_is_driver, true);
  if p_car_id is not null then
    insert into public.group_cars (group_id, car_id, owner_id)
    values (g.id, p_car_id, auth.uid())
    on conflict (group_id, car_id) do nothing;
  end if;
  return g;
end $$;

revoke all on function public.join_group_by_code(text, boolean, uuid) from public, anon;
grant execute on function public.join_group_by_code(text, boolean, uuid) to authenticated;

-- Members can change their own driver status later (Groups tab).
-- An RPC rather than a broad UPDATE policy, so role/group cannot be
-- tampered with through the API.
create or replace function public.set_my_group_driver(gid uuid, p_is_driver boolean)
returns void language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  update public.group_members
     set is_driver = coalesce(p_is_driver, true)
   where group_id = gid and user_id = auth.uid();
  if not found then raise exception 'You are not a member of that group'; end if;
end $$;

revoke all on function public.set_my_group_driver(uuid, boolean) from public, anon;
grant execute on function public.set_my_group_driver(uuid, boolean) to authenticated;

-- ============================================================
-- 20261217220000_karvault_leave_group.sql
-- ============================================================

-- KarVault leaving a group (2026-12-17)
-- Bug: a member who left kept their car in "Cars in this group"
-- ("Someone's Audi Q2") because leaving only deleted the membership.
-- Now, atomically in the database:
--   * leaving/removal unlinks that member's car(s) from the group;
--   * existing orphaned group_cars rows are cleaned up;
--   * if the owner leaves, ownership transfers to the longest-standing
--     remaining member, or the group is deleted if nobody is left —
--     a group is never orphaned;
--   * past group trips/expenses still show the car and the person's
--     name after they leave (history stays readable).

-- 1. Clean up cars already orphaned by past departures.
delete from public.group_cars gc
where not exists (
  select 1 from public.group_members gm
  where gm.group_id = gc.group_id and gm.user_id = gc.owner_id);

-- 2. Safety net for every membership removal (leave, owner removes a
--    member, account deletion): unlink their cars, and never orphan
--    a group whose owner departs.
create or replace function public.on_group_member_removed()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  g public.groups;
  heir uuid;
begin
  delete from public.group_cars
   where group_id = old.group_id and owner_id = old.user_id;

  select * into g from public.groups where id = old.group_id;
  if found and g.owner_id = old.user_id then
    select user_id into heir from public.group_members
     where group_id = old.group_id
     order by joined_at asc, user_id asc
     limit 1;
    if heir is null then
      -- Owner was the last member: the group goes with them.
      delete from public.groups where id = old.group_id;
    else
      update public.groups set owner_id = heir where id = old.group_id;
      update public.group_members set role = 'owner'
       where group_id = old.group_id and user_id = heir;
    end if;
  end if;
  return old;
end $$;

drop trigger if exists group_member_removed on public.group_members;
create trigger group_member_removed
  after delete on public.group_members
  for each row execute function public.on_group_member_removed();

-- 3. Explicit leave RPC used by the app (the trigger above does the
--    car unlink + ownership transfer in the same transaction).
create or replace function public.leave_group(gid uuid)
returns void language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  delete from public.group_members
   where group_id = gid and user_id = auth.uid();
  if not found then raise exception 'You are not a member of that group'; end if;
end $$;

revoke all on function public.leave_group(uuid) from public, anon;
grant execute on function public.leave_group(uuid) to authenticated;

-- 4. History stays sensible after someone leaves: a car named on a
--    group trip/expense in a group I belong to stays readable
--    (make/model/reg), even once it is unlinked from the rotation.
create or replace function public.car_in_my_group_history(cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.trips t
    where t.car_id = cid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.expenses x
    where x.car_id = cid and x.group_id is not null
      and public.is_group_member(x.group_id));
$$;

drop policy if exists "cars group history select" on public.cars;
create policy "cars group history select" on public.cars for select to authenticated
  using (public.car_in_my_group_history(id));

-- 5. Likewise the departed person's name stays readable where they
--    appear in my groups' history (driver, passenger, payer).
create or replace function public.profile_in_my_group_history(pid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.trips t
    where t.driver_id = pid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.trip_passengers tp
    join public.trips t on t.id = tp.trip_id
    where tp.user_id = pid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.expenses x
    where x.paid_by = pid and x.group_id is not null
      and public.is_group_member(x.group_id));
$$;

drop policy if exists "profiles group history select" on public.profiles;
create policy "profiles group history select" on public.profiles for select to authenticated
  using (public.profile_in_my_group_history(id));

-- ============================================================
-- 20261218170000_karvault_security_hardening.sql
-- ============================================================

-- KarVault security hardening (2026-12-18)
-- Response to an external code review. The frontend checks were never
-- the security boundary; these rules now also hold in the database,
-- so direct API calls cannot bypass them:
--   * trips/expenses cannot be moved into a group you are not in, and
--     driver/payer/car relationships are validated on insert AND update;
--   * trip passengers must be members of the trip's group, never the
--     driver (personal trips: only the trip owner);
--   * group_cars was already owner/member/own-car enforced
--     (20261217193000) — unchanged here;
--   * documents bucket gets a server-side size + MIME limit;
--   * group expenses snapshot their participants + shares at creation,
--     so settle-up never re-splits history when membership changes;
--   * trip+passengers, group+membership+car and expense+snapshot are
--     created in single transactions via RPCs.

-- ------------------------------------------------------------- helpers --
create or replace function public.is_member_of(gid uuid, uid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.group_members
                 where group_id = gid and user_id = uid);
$$;

create or replace function public.is_driver_of(gid uuid, uid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.group_members
                 where group_id = gid and user_id = uid
                   and coalesce(is_driver, true));
$$;

-- A trip record is only valid if every relationship holds:
--   personal: you drive, in one of your own cars (or none recorded);
--   group:    you are a member, the driver is a member marked as a
--             driver, and the car is linked to that group (or none).
create or replace function public.trip_record_ok(gid uuid, driver uuid, cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select case
    when gid is null then
      driver = auth.uid()
      and (cid is null or exists (select 1 from public.cars c
             where c.id = cid and c.owner_id = auth.uid()))
    else
      public.is_member_of(gid, auth.uid())
      and public.is_driver_of(gid, driver)
      and (cid is null or public.is_group_car(gid, cid))
  end;
$$;

-- Same for expenses: payer must be you (personal) or a group member,
-- and the car must be yours / group-linked (expense_car_ok, existing).
create or replace function public.expense_record_ok(gid uuid, payer uuid, cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select case
    when gid is null then
      payer = auth.uid() and public.expense_car_ok(gid, cid)
    else
      public.is_member_of(gid, auth.uid())
      and public.is_member_of(gid, payer)
      and public.expense_car_ok(gid, cid)
  end;
$$;

-- A passenger row is only valid if the actor can act on the trip, the
-- passenger belongs to the trip's group (personal: the trip owner),
-- and the passenger is not the driver.
create or replace function public.passenger_ok(tid uuid, uid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.trips t
    where t.id = tid
      and uid <> t.driver_id
      and (t.created_by = auth.uid() or t.driver_id = auth.uid()
           or (t.group_id is not null
               and public.is_member_of(t.group_id, auth.uid())))
      and case when t.group_id is null then uid = t.created_by
               else public.is_member_of(t.group_id, uid) end);
$$;

-- --------------------------------------------------------------- trips --
drop policy if exists "trips insert" on public.trips;
create policy "trips insert" on public.trips for insert to authenticated
  with check (created_by = auth.uid()
              and public.trip_record_ok(group_id, driver_id, car_id));

drop policy if exists "trips update" on public.trips;
create policy "trips update" on public.trips for update to authenticated
  using (created_by = auth.uid() or driver_id = auth.uid())
  with check ((created_by = auth.uid() or driver_id = auth.uid())
              and public.trip_record_ok(group_id, driver_id, car_id));

-- ---------------------------------------------------------- passengers --
drop policy if exists "passengers insert" on public.trip_passengers;
create policy "passengers insert" on public.trip_passengers
  for insert to authenticated
  with check (public.passenger_ok(trip_id, user_id));

drop policy if exists "passengers update" on public.trip_passengers;
create policy "passengers update" on public.trip_passengers
  for update to authenticated
  using (public.passenger_ok(trip_id, user_id))
  with check (public.passenger_ok(trip_id, user_id));

drop policy if exists "passengers delete" on public.trip_passengers;
create policy "passengers delete" on public.trip_passengers
  for delete to authenticated
  using (public.passenger_ok(trip_id, user_id));

-- ------------------------------------------------------------ expenses --
drop policy if exists "expenses insert" on public.expenses;
create policy "expenses insert" on public.expenses for insert to authenticated
  with check (created_by = auth.uid()
              and public.expense_record_ok(group_id, paid_by, car_id));

drop policy if exists "expenses update" on public.expenses;
create policy "expenses update" on public.expenses for update to authenticated
  using (created_by = auth.uid() or paid_by = auth.uid())
  with check ((created_by = auth.uid() or paid_by = auth.uid())
              and public.expense_record_ok(group_id, paid_by, car_id));

-- ------------------------------------------- expense participant snapshot --
create table if not exists public.expense_participants (
  expense_id uuid not null references public.expenses (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  share      numeric(12,4) not null check (share >= 0),
  primary key (expense_id, user_id)
);
create index if not exists expense_participants_user_idx
  on public.expense_participants (user_id);

alter table public.expense_participants enable row level security;

create or replace function public.can_see_expense(eid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.expenses x
    where x.id = eid
      and (x.paid_by = auth.uid() or x.created_by = auth.uid()
           or (x.group_id is not null
               and public.is_member_of(x.group_id, auth.uid()))));
$$;

drop policy if exists "expense participants select"
  on public.expense_participants;
create policy "expense participants select"
  on public.expense_participants for select to authenticated
  using (public.can_see_expense(expense_id));
-- No direct insert/update/delete policy: snapshots are written only by
-- create_expense() below, so they cannot be tampered with via the API.

grant select on public.expense_participants to authenticated;

-- Freeze existing group expenses at today's membership, so from now on
-- nobody joining/leaving re-splits history.
insert into public.expense_participants (expense_id, user_id, share)
select x.id, gm.user_id,
       x.amount / nullif((select count(*) from public.group_members m2
                           where m2.group_id = x.group_id), 0)
from public.expenses x
join public.group_members gm on gm.group_id = x.group_id
where x.group_id is not null
on conflict (expense_id, user_id) do nothing;

-- A departed participant's name stays readable in settle-up history.
create or replace function public.profile_in_my_group_history(pid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.trips t
    where t.driver_id = pid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.trip_passengers tp
    join public.trips t on t.id = tp.trip_id
    where tp.user_id = pid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.expenses x
    where x.paid_by = pid and x.group_id is not null
      and public.is_group_member(x.group_id))
  or exists (
    select 1 from public.expense_participants ep
    join public.expenses x on x.id = ep.expense_id
    where ep.user_id = pid and x.group_id is not null
      and public.is_group_member(x.group_id));
$$;

-- ------------------------------------------------- transactional creates --
create or replace function public.create_expense(
  p_group_id uuid, p_car_id uuid, p_paid_by uuid, p_category text,
  p_amount numeric, p_note text, p_expense_date date)
returns public.expenses language plpgsql security definer
set search_path = public as $$
declare x public.expenses; n int;
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  if not public.expense_record_ok(p_group_id, p_paid_by, p_car_id) then
    raise exception 'That payer or car does not belong to this expense';
  end if;
  insert into public.expenses
    (group_id, car_id, paid_by, created_by, category, amount, note, expense_date)
  values (p_group_id, p_car_id, p_paid_by, auth.uid(), p_category,
          p_amount, p_note, coalesce(p_expense_date, current_date))
  returning * into x;
  if p_group_id is not null then
    select count(*) into n from public.group_members
     where group_id = p_group_id;
    insert into public.expense_participants (expense_id, user_id, share)
    select x.id, user_id, p_amount / n
      from public.group_members where group_id = p_group_id;
  end if;
  return x;
end $$;

create or replace function public.create_trip(
  p_group_id uuid, p_driver_id uuid, p_car_id uuid, p_destination text,
  p_distance_km numeric, p_trip_date date, p_note text,
  p_passengers uuid[] default '{}')
returns public.trips language plpgsql security definer
set search_path = public as $$
declare t public.trips; pid uuid;
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  if not public.trip_record_ok(p_group_id, p_driver_id, p_car_id) then
    raise exception 'That driver or car does not belong to this trip';
  end if;
  foreach pid in array coalesce(p_passengers, '{}') loop
    if pid = p_driver_id
       or (p_group_id is not null
           and not public.is_member_of(p_group_id, pid))
       or (p_group_id is null and pid <> auth.uid()) then
      raise exception 'A passenger does not belong to this trip';
    end if;
  end loop;
  insert into public.trips
    (group_id, driver_id, car_id, destination, distance_km, trip_date,
     note, created_by)
  values (p_group_id, p_driver_id, p_car_id, p_destination, p_distance_km,
          coalesce(p_trip_date, current_date), p_note, auth.uid())
  returning * into t;
  insert into public.trip_passengers (trip_id, user_id)
  select t.id, unnest(coalesce(p_passengers, '{}'))
  on conflict do nothing;
  return t;
end $$;

create or replace function public.create_group(
  p_name text, p_car_id uuid, p_invite_code text)
returns public.groups language plpgsql security definer
set search_path = public as $$
declare g public.groups;
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  if not exists (select 1 from public.cars c
                 where c.id = p_car_id and c.owner_id = auth.uid()) then
    raise exception 'Connect one of your own cars to the group';
  end if;
  insert into public.groups (name, owner_id, invite_code)
  values (p_name, auth.uid(), p_invite_code)
  returning * into g;
  insert into public.group_members (group_id, user_id, role, is_driver)
  values (g.id, auth.uid(), 'owner', true);
  insert into public.group_cars (group_id, car_id, owner_id)
  values (g.id, p_car_id, auth.uid());
  return g;
end $$;

revoke all on function public.create_expense(uuid, uuid, uuid, text, numeric, text, date)
  from public, anon;
grant execute on function public.create_expense(uuid, uuid, uuid, text, numeric, text, date)
  to authenticated;
revoke all on function public.create_trip(uuid, uuid, uuid, text, numeric, date, text, uuid[])
  from public, anon;
grant execute on function public.create_trip(uuid, uuid, uuid, text, numeric, date, text, uuid[])
  to authenticated;
revoke all on function public.create_group(text, uuid, text) from public, anon;
grant execute on function public.create_group(text, uuid, text) to authenticated;

-- ------------------------------------------------------------- documents --
-- Server-side limits on the private bucket (the app checks too):
-- 10 MB max, images + PDF only.
update storage.buckets
   set file_size_limit = 10485760,
       allowed_mime_types = array[
         'image/jpeg', 'image/png', 'image/webp', 'image/gif',
         'image/heic', 'image/heif', 'application/pdf']
 where id = 'documents';

-- ============================================================
-- 20261218180000_karvault_remaining_features.sql
-- ============================================================

-- KarVault remaining features (2026-12-18)
-- * Group join approval: invite joins become PENDING requests; only
--   approved members can see group data. Owner approves/declines.
--   Existing members stay approved. Invite reset still kills old code.
-- * Settlement history: recorded settle-up payments.
-- * Account deletion: delete_my_account() removes personal data,
--   leaves groups (ownership transfers), anonymises shared history
--   to "Former member", and deletes the auth user.
-- Distance-based rotation is app-side (trips.distance_km already stored).

-- ------------------------------------------------------- join approval --
alter table public.group_members
  add column if not exists status text not null default 'approved'
    check (status in ('pending', 'approved')),
  add column if not exists pending_car_id uuid
    references public.cars (id) on delete set null;

-- Approved membership is the only membership that grants access.
create or replace function public.is_group_member(gid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.group_members
                 where group_id = gid and user_id = auth.uid()
                   and status = 'approved');
$$;

create or replace function public.is_member_of(gid uuid, uid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.group_members
                 where group_id = gid and user_id = uid
                   and status = 'approved');
$$;

create or replace function public.is_driver_of(gid uuid, uid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.group_members
                 where group_id = gid and user_id = uid
                   and status = 'approved' and coalesce(is_driver, true));
$$;

create or replace function public.shares_group_with(other uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.group_members a
    join public.group_members b on a.group_id = b.group_id
    where a.user_id = auth.uid() and b.user_id = other
      and a.status = 'approved' and b.status = 'approved');
$$;

create or replace function public.is_group_owner(gid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (select 1 from public.groups
                 where id = gid and owner_id = auth.uid());
$$;

-- Member list: approved co-members, yourself (incl. your pending row),
-- and the owner (who must see pending requests to approve them).
drop policy if exists "members select" on public.group_members;
create policy "members select" on public.group_members for select to authenticated
  using (user_id = auth.uid()
         or public.is_group_member(group_id)
         or public.is_group_owner(group_id));

-- Driver toggle only for approved members.
create or replace function public.set_my_group_driver(gid uuid, p_is_driver boolean)
returns void language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  update public.group_members
     set is_driver = coalesce(p_is_driver, true)
   where group_id = gid and user_id = auth.uid() and status = 'approved';
  if not found then raise exception 'You are not a member of that group'; end if;
end $$;

-- Leaving/cancelling: heir must be an approved member; a pending
-- departure never transfers ownership.
create or replace function public.on_group_member_removed()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  g public.groups;
  heir uuid;
begin
  delete from public.group_cars
   where group_id = old.group_id and owner_id = old.user_id;
  if old.status = 'approved' then
    select * into g from public.groups where id = old.group_id;
    if found and g.owner_id = old.user_id then
      select user_id into heir from public.group_members
       where group_id = old.group_id and status = 'approved'
       order by joined_at asc, user_id asc
       limit 1;
      if heir is null then
        delete from public.groups where id = old.group_id;
      else
        update public.groups set owner_id = heir where id = old.group_id;
        update public.group_members set role = 'owner'
         where group_id = old.group_id and user_id = heir;
      end if;
    end if;
  end if;
  return old;
end $$;

-- Join = request. Returns {group_id, name, status}. Already-approved
-- members keep working (choices applied, car linked immediately);
-- everyone else waits for the owner. The chosen car is only linked
-- on approval, so pending users expose nothing to the group.
create or replace function public.request_join_group(
  code text,
  p_is_driver boolean default true,
  p_car_id uuid default null)
returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  g public.groups;
  existing public.group_members;
  new_status text;
begin
  if auth.uid() is null then raise exception 'You must be logged in to join a group'; end if;
  select * into g from public.groups where invite_code = upper(trim(code));
  if not found then raise exception 'No group found with that invite code'; end if;
  if p_car_id is not null and not exists (
    select 1 from public.cars c where c.id = p_car_id and c.owner_id = auth.uid())
  then raise exception 'That car is not on your account'; end if;
  select * into existing from public.group_members
   where group_id = g.id and user_id = auth.uid();
  if found and existing.status = 'approved' then
    update public.group_members
       set is_driver = coalesce(p_is_driver, true), pending_car_id = null
     where group_id = g.id and user_id = auth.uid();
    if p_car_id is not null then
      insert into public.group_cars (group_id, car_id, owner_id)
      values (g.id, p_car_id, auth.uid())
      on conflict (group_id, car_id) do nothing;
    end if;
    new_status := 'approved';
  elsif g.owner_id = auth.uid() then
    insert into public.group_members
      (group_id, user_id, role, is_driver, status, pending_car_id)
    values (g.id, auth.uid(), 'owner', coalesce(p_is_driver, true), 'approved', null)
    on conflict (group_id, user_id)
    do update set status = 'approved', role = 'owner',
                  is_driver = coalesce(p_is_driver, true),
                  pending_car_id = null;
    if p_car_id is not null then
      insert into public.group_cars (group_id, car_id, owner_id)
      values (g.id, p_car_id, auth.uid())
      on conflict (group_id, car_id) do nothing;
    end if;
    new_status := 'approved';
  else
    insert into public.group_members
      (group_id, user_id, role, is_driver, status, pending_car_id)
    values (g.id, auth.uid(), 'member', coalesce(p_is_driver, true),
            'pending', p_car_id)
    on conflict (group_id, user_id)
    do update set is_driver = coalesce(p_is_driver, true),
                  pending_car_id = p_car_id;
    new_status := 'pending';
  end if;
  return jsonb_build_object('group_id', g.id, 'name', g.name,
                            'status', new_status);
end $$;

revoke all on function public.request_join_group(text, boolean, uuid)
  from public, anon;
grant execute on function public.request_join_group(text, boolean, uuid)
  to authenticated;

-- Back-compat: the old RPC now also creates a pending request.
create or replace function public.join_group_by_code(
  code text,
  p_is_driver boolean default true,
  p_car_id uuid default null)
returns public.groups language plpgsql security definer
set search_path = public as $$
declare
  r jsonb;
  g public.groups;
begin
  r := public.request_join_group(code, p_is_driver, p_car_id);
  select * into g from public.groups where id = (r ->> 'group_id')::uuid;
  return g;
end $$;

revoke all on function public.join_group_by_code(text, boolean, uuid)
  from public, anon;
grant execute on function public.join_group_by_code(text, boolean, uuid)
  to authenticated;

-- Pending users can see which groups they are waiting on (name only,
-- no invite code, no group data).
create or replace function public.my_pending_groups()
returns table (group_id uuid, name text, joined_at timestamptz)
language sql security definer stable
set search_path = public as $$
  select g.id, g.name, gm.joined_at
    from public.group_members gm
    join public.groups g on g.id = gm.group_id
   where gm.user_id = auth.uid() and gm.status = 'pending'
   order by gm.joined_at;
$$;

revoke all on function public.my_pending_groups() from public, anon;
grant execute on function public.my_pending_groups() to authenticated;

create or replace function public.approve_join_request(gid uuid, uid uuid)
returns void language plpgsql security definer
set search_path = public as $$
declare pending public.group_members;
begin
  if not public.is_group_owner(gid) then
    raise exception 'Only the group owner can approve join requests';
  end if;
  select * into pending from public.group_members
   where group_id = gid and user_id = uid and status = 'pending';
  if not found then raise exception 'No pending request from that person'; end if;
  update public.group_members
     set status = 'approved', pending_car_id = null, joined_at = now()
   where group_id = gid and user_id = uid;
  if pending.pending_car_id is not null and exists (
    select 1 from public.cars c
     where c.id = pending.pending_car_id and c.owner_id = uid) then
    insert into public.group_cars (group_id, car_id, owner_id)
    values (gid, pending.pending_car_id, uid)
    on conflict (group_id, car_id) do nothing;
  end if;
end $$;

revoke all on function public.approve_join_request(uuid, uuid)
  from public, anon;
grant execute on function public.approve_join_request(uuid, uuid)
  to authenticated;

create or replace function public.decline_join_request(gid uuid, uid uuid)
returns void language plpgsql security definer
set search_path = public as $$
begin
  if not public.is_group_owner(gid) then
    raise exception 'Only the group owner can decline join requests';
  end if;
  delete from public.group_members
   where group_id = gid and user_id = uid and status = 'pending';
  if not found then raise exception 'No pending request from that person'; end if;
end $$;

revoke all on function public.decline_join_request(uuid, uuid)
  from public, anon;
grant execute on function public.decline_join_request(uuid, uuid)
  to authenticated;

-- Group creation: creator is approved immediately.
create or replace function public.create_group(
  p_name text, p_car_id uuid, p_invite_code text)
returns public.groups language plpgsql security definer
set search_path = public as $$
declare g public.groups;
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  if not exists (select 1 from public.cars c
                 where c.id = p_car_id and c.owner_id = auth.uid()) then
    raise exception 'Connect one of your own cars to the group';
  end if;
  insert into public.groups (name, owner_id, invite_code)
  values (p_name, auth.uid(), p_invite_code)
  returning * into g;
  insert into public.group_members (group_id, user_id, role, is_driver, status)
  values (g.id, auth.uid(), 'owner', true, 'approved');
  insert into public.group_cars (group_id, car_id, owner_id)
  values (g.id, p_car_id, auth.uid());
  return g;
end $$;

-- Expense snapshots split between APPROVED members only.
create or replace function public.create_expense(
  p_group_id uuid, p_car_id uuid, p_paid_by uuid, p_category text,
  p_amount numeric, p_note text, p_expense_date date)
returns public.expenses language plpgsql security definer
set search_path = public as $$
declare x public.expenses; n int;
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  if not public.expense_record_ok(p_group_id, p_paid_by, p_car_id) then
    raise exception 'That payer or car does not belong to this expense';
  end if;
  insert into public.expenses
    (group_id, car_id, paid_by, created_by, category, amount, note, expense_date)
  values (p_group_id, p_car_id, p_paid_by, auth.uid(), p_category,
          p_amount, p_note, coalesce(p_expense_date, current_date))
  returning * into x;
  if p_group_id is not null then
    select count(*) into n from public.group_members
     where group_id = p_group_id and status = 'approved';
    insert into public.expense_participants (expense_id, user_id, share)
    select x.id, user_id, p_amount / n
      from public.group_members
     where group_id = p_group_id and status = 'approved';
  end if;
  return x;
end $$;

-- --------------------------------------------------- settlement history --
create table if not exists public.settlements (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references public.groups (id) on delete cascade,
  from_user    uuid not null references public.profiles (id) on delete cascade,
  to_user      uuid not null references public.profiles (id) on delete cascade,
  amount       numeric(10,2) not null check (amount > 0),
  note         text,
  settled_date date not null default current_date
                 check (settled_date <= current_date),
  created_by   uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now(),
  check (from_user <> to_user)
);
create index if not exists settlements_group_idx
  on public.settlements (group_id, settled_date desc);

alter table public.settlements enable row level security;

drop policy if exists "settlements select" on public.settlements;
create policy "settlements select" on public.settlements
  for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists "settlements insert" on public.settlements;
create policy "settlements insert" on public.settlements
  for insert to authenticated
  with check (created_by = auth.uid()
              and public.is_member_of(group_id, auth.uid())
              and public.is_member_of(group_id, from_user)
              and public.is_member_of(group_id, to_user));

drop policy if exists "settlements delete" on public.settlements;
create policy "settlements delete" on public.settlements
  for delete to authenticated
  using (created_by = auth.uid());

grant select, insert, delete on public.settlements to authenticated;

-- Departed settlement names stay readable in history.
create or replace function public.profile_in_my_group_history(pid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from public.trips t
    where t.driver_id = pid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.trip_passengers tp
    join public.trips t on t.id = tp.trip_id
    where tp.user_id = pid and t.group_id is not null
      and public.is_group_member(t.group_id))
  or exists (
    select 1 from public.expenses x
    where x.paid_by = pid and x.group_id is not null
      and public.is_group_member(x.group_id))
  or exists (
    select 1 from public.expense_participants ep
    join public.expenses x on x.id = ep.expense_id
    where ep.user_id = pid and x.group_id is not null
      and public.is_group_member(x.group_id))
  or exists (
    select 1 from public.settlements s
    where (s.from_user = pid or s.to_user = pid)
      and public.is_group_member(s.group_id));
$$;

-- ----------------------------------------------------- account deletion --
-- Shared history references the profile row, so the profile must be
-- able to outlive the auth user as an anonymised tombstone.
alter table public.profiles
  drop constraint if exists profiles_id_fkey;

create or replace function public.delete_my_account()
returns void language plpgsql security definer
set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'You must be logged in'; end if;

  -- Personal records go entirely.
  delete from public.trips where group_id is null and created_by = uid;
  delete from public.expenses where group_id is null and created_by = uid;
  delete from public.documents where owner_id = uid;
  delete from public.car_dates where owner_id = uid;
  -- Cars go (dates/documents cascade; group trip/expense car links
  -- become null, group_cars rows cascade away).
  delete from public.cars where owner_id = uid;
  -- Leave every group: trigger unlinks cars, transfers ownership to
  -- the longest-standing approved member, or deletes a sole-member
  -- group. Pending requests simply vanish.
  delete from public.group_members where user_id = uid;
  -- Anonymise shared history (trips, expenses, shares, settlements
  -- keep their amounts; the name becomes "Former member").
  update public.profiles set name = 'Former member', email = null
   where id = uid;
  -- Delete the login itself. Document files are removed by the app
  -- from storage before this call; any orphaned file is in a private
  -- bucket folder only this (now deleted) user could read.
  delete from auth.users where id = uid;
end $$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ============================================================
-- 20261218193000_karvault_pentest_hardening.sql
-- ============================================================

-- KarVault pen-test hardening (2026-12-18)
-- Anon probes + RLS audit found the API surface closed (every table
-- 401 for anon, RPCs permission-denied, storage private) except the
-- known email_exists enumeration oracle. The remaining app-only
-- rules an authenticated user could bypass via direct API calls:
--   * negative trip distance, which would game the distance-based
--     car/driver rotation (a car at -500 km is always "next");
--   * far-future trip/expense dates, which the app blocks but the
--     database accepted.
-- NOT VALID so any pre-existing odd rows cannot block deployment;
-- the checks still apply to every new or updated row. The +1 day
-- allows for timezone skew between the phone and the database.

alter table public.trips
  add constraint trips_distance_nonnegative
  check (distance_km is null or distance_km >= 0) not valid;

alter table public.trips
  add constraint trips_date_not_future
  check (trip_date <= current_date + 1) not valid;

alter table public.expenses
  add constraint expenses_date_not_future
  check (expense_date <= current_date + 1) not valid;

-- ============================================================
-- 20261218200000_karvault_review2_fixes.sql
-- ============================================================

-- KarVault second external review fixes (2026-12-18)
--   * SECURITY DEFINER helper functions were executable by anon via
--     PostgREST (PostgreSQL grants EXECUTE to PUBLIC by default), so
--     e.g. is_member_of(gid, uid) answered membership questions for
--     anyone. Revoke from PUBLIC/anon; authenticated keeps EXECUTE
--     because RLS policy expressions run as the querying user.
--     email_exists is the one deliberate exception (submit-only
--     register check, accepted trade-off) and is left untouched.
--   * Expense snapshot shares now allocate cents deterministically
--     so they always sum exactly to the expense amount.
--   * Invite join attempts are rate-limited in the database.

-- ------------------------------------------------- function privileges --
-- Helpers used by RLS policies / RPC bodies.
revoke all on function public.is_group_member(uuid) from public, anon;
grant execute on function public.is_group_member(uuid) to authenticated;
revoke all on function public.shares_group_with(uuid) from public, anon;
grant execute on function public.shares_group_with(uuid) to authenticated;
revoke all on function public.can_see_trip(uuid) from public, anon;
grant execute on function public.can_see_trip(uuid) to authenticated;
revoke all on function public.car_shared_with_me(uuid) from public, anon;
grant execute on function public.car_shared_with_me(uuid) to authenticated;
revoke all on function public.is_group_car(uuid, uuid) from public, anon;
grant execute on function public.is_group_car(uuid, uuid) to authenticated;
revoke all on function public.expense_car_ok(uuid, uuid) from public, anon;
grant execute on function public.expense_car_ok(uuid, uuid) to authenticated;
revoke all on function public.car_in_my_group_history(uuid) from public, anon;
grant execute on function public.car_in_my_group_history(uuid) to authenticated;
revoke all on function public.profile_in_my_group_history(uuid) from public, anon;
grant execute on function public.profile_in_my_group_history(uuid) to authenticated;
revoke all on function public.is_member_of(uuid, uuid) from public, anon;
grant execute on function public.is_member_of(uuid, uuid) to authenticated;
revoke all on function public.is_driver_of(uuid, uuid) from public, anon;
grant execute on function public.is_driver_of(uuid, uuid) to authenticated;
revoke all on function public.is_group_owner(uuid) from public, anon;
grant execute on function public.is_group_owner(uuid) to authenticated;
revoke all on function public.trip_record_ok(uuid, uuid, uuid) from public, anon;
grant execute on function public.trip_record_ok(uuid, uuid, uuid) to authenticated;
revoke all on function public.expense_record_ok(uuid, uuid, uuid) from public, anon;
grant execute on function public.expense_record_ok(uuid, uuid, uuid) to authenticated;
revoke all on function public.passenger_ok(uuid, uuid) from public, anon;
grant execute on function public.passenger_ok(uuid, uuid) to authenticated;
revoke all on function public.can_see_expense(uuid) from public, anon;
grant execute on function public.can_see_expense(uuid) to authenticated;
-- Trigger function: direct calls error anyway, but anon must not
-- reach it at all.
revoke all on function public.on_group_member_removed() from public, anon;
grant execute on function public.on_group_member_removed() to authenticated;

-- RPCs: re-assert authenticated-only (create or replace in later
-- migrations preserves privileges, but state it explicitly).
revoke all on function public.join_group_by_code(text) from public, anon;
grant execute on function public.join_group_by_code(text) to authenticated;
revoke all on function public.join_group_by_code(text, boolean, uuid)
  from public, anon;
grant execute on function public.join_group_by_code(text, boolean, uuid)
  to authenticated;
revoke all on function public.set_my_group_driver(uuid, boolean)
  from public, anon;
grant execute on function public.set_my_group_driver(uuid, boolean)
  to authenticated;
revoke all on function public.leave_group(uuid) from public, anon;
grant execute on function public.leave_group(uuid) to authenticated;
revoke all on function public.create_expense(uuid, uuid, uuid, text, numeric, text, date)
  from public, anon;
grant execute on function public.create_expense(uuid, uuid, uuid, text, numeric, text, date)
  to authenticated;
revoke all on function public.create_trip(uuid, uuid, uuid, text, numeric, date, text, uuid[])
  from public, anon;
grant execute on function public.create_trip(uuid, uuid, uuid, text, numeric, date, text, uuid[])
  to authenticated;
revoke all on function public.create_group(text, uuid, text) from public, anon;
grant execute on function public.create_group(text, uuid, text) to authenticated;
revoke all on function public.request_join_group(text, boolean, uuid)
  from public, anon;
grant execute on function public.request_join_group(text, boolean, uuid)
  to authenticated;
revoke all on function public.my_pending_groups() from public, anon;
grant execute on function public.my_pending_groups() to authenticated;
revoke all on function public.approve_join_request(uuid, uuid)
  from public, anon;
grant execute on function public.approve_join_request(uuid, uuid)
  to authenticated;
revoke all on function public.decline_join_request(uuid, uuid)
  from public, anon;
grant execute on function public.decline_join_request(uuid, uuid)
  to authenticated;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Future functions created by the migration role start closed;
-- every new RPC/helper must grant EXECUTE explicitly.
alter default privileges in schema public
  revoke execute on functions from public;

-- ------------------------------------------- expense rounding (cents) --
-- Shares are whole cents; the remainder cents go one each to the
-- earliest-joined members, so shares always sum to the amount
-- exactly (100 / 3 = 33.34 + 33.33 + 33.33, not 99.9999).
create or replace function public.create_expense(
  p_group_id uuid, p_car_id uuid, p_paid_by uuid, p_category text,
  p_amount numeric, p_note text, p_expense_date date)
returns public.expenses language plpgsql security definer
set search_path = public as $$
declare
  x public.expenses;
  n int;
  total_cents bigint;
  base_cents bigint;
  extra_cents int;
begin
  if auth.uid() is null then raise exception 'You must be logged in'; end if;
  if not public.expense_record_ok(p_group_id, p_paid_by, p_car_id) then
    raise exception 'That payer or car does not belong to this expense';
  end if;
  insert into public.expenses
    (group_id, car_id, paid_by, created_by, category, amount, note, expense_date)
  values (p_group_id, p_car_id, p_paid_by, auth.uid(), p_category,
          p_amount, p_note, coalesce(p_expense_date, current_date))
  returning * into x;
  if p_group_id is not null then
    select count(*) into n from public.group_members
     where group_id = p_group_id and status = 'approved';
    if n > 0 then
      total_cents := round(x.amount * 100)::bigint;
      base_cents := total_cents / n;
      extra_cents := (total_cents % n)::int;
      insert into public.expense_participants (expense_id, user_id, share)
      select x.id, m.user_id,
             (base_cents + case when m.rn <= extra_cents then 1 else 0 end)
               / 100.0
        from (select user_id,
                     row_number() over (order by joined_at asc, user_id asc)
                       as rn
                from public.group_members
               where group_id = p_group_id and status = 'approved') m;
    end if;
  end if;
  return x;
end $$;

revoke all on function public.create_expense(uuid, uuid, uuid, text, numeric, text, date)
  from public, anon;
grant execute on function public.create_expense(uuid, uuid, uuid, text, numeric, text, date)
  to authenticated;

-- Fix existing snapshots the same way (participant set unchanged,
-- only sub-cent rounding is redistributed; deterministic by user_id
-- because departed participants may no longer have a joined_at).
with ranked as (
  select ep.expense_id, ep.user_id,
         row_number() over (partition by ep.expense_id
                            order by ep.user_id asc) as rn,
         count(*) over (partition by ep.expense_id) as n,
         round(x.amount * 100)::bigint as total_cents
    from public.expense_participants ep
    join public.expenses x on x.id = ep.expense_id
)
update public.expense_participants ep
   set share = ((r.total_cents / r.n)
                + case when r.rn <= (r.total_cents % r.n) then 1 else 0 end)
               / 100.0
  from ranked r
 where ep.expense_id = r.expense_id and ep.user_id = r.user_id;

-- --------------------------------------------- invite join rate limit --
-- Every non-member join attempt is logged. The RPC returns a status
-- object instead of raising for invalid/rate-limited attempts,
-- because raising would roll back the log row that enforces the
-- limit. Limits: 10 attempts per user per hour, 5 pending requests
-- at once. Already-approved members and the owner are exempt.
create table if not exists public.join_request_log (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists join_request_log_user_time_idx
  on public.join_request_log (user_id, created_at desc);
alter table public.join_request_log enable row level security;
-- No policies and no grants: only the SECURITY DEFINER RPC touches it.
revoke all on table public.join_request_log from public, anon, authenticated;

create or replace function public.request_join_group(
  code text,
  p_is_driver boolean default true,
  p_car_id uuid default null)
returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  g public.groups;
  existing public.group_members;
  new_status text;
  attempts int;
  pending_count int;
begin
  if auth.uid() is null then raise exception 'You must be logged in to join a group'; end if;
  select * into g from public.groups where invite_code = upper(trim(code));
  if found then
    select * into existing from public.group_members
     where group_id = g.id and user_id = auth.uid();
  end if;

  -- Throttle everyone except approved members / the owner.
  if not found
     or g.owner_id <> auth.uid()
        and not (existing.user_id is not null
                 and existing.status = 'approved') then
    delete from public.join_request_log
     where user_id = auth.uid()
       and created_at < now() - interval '7 days';
    select count(*) into attempts from public.join_request_log
     where user_id = auth.uid()
       and created_at > now() - interval '1 hour';
    if attempts >= 10 then
      return jsonb_build_object('status', 'rate_limited',
        'message', 'Too many join attempts. Please wait an hour and try again.');
    end if;
    insert into public.join_request_log (user_id) values (auth.uid());
    if found and (existing.user_id is null
                  or existing.status <> 'pending') then
      select count(*) into pending_count from public.group_members
       where user_id = auth.uid() and status = 'pending';
      if pending_count >= 5 then
        return jsonb_build_object('status', 'rate_limited',
          'message', 'You already have 5 join requests waiting for approval. '
                     || 'Wait for those groups to respond first.');
      end if;
    end if;
  end if;

  if not found then
    return jsonb_build_object('status', 'invalid',
      'message', 'No group found with that invite code');
  end if;
  if p_car_id is not null and not exists (
    select 1 from public.cars c where c.id = p_car_id and c.owner_id = auth.uid())
  then
    return jsonb_build_object('status', 'invalid',
      'message', 'That car is not on your account');
  end if;

  if existing.user_id is not null and existing.status = 'approved' then
    update public.group_members
       set is_driver = coalesce(p_is_driver, true), pending_car_id = null
     where group_id = g.id and user_id = auth.uid();
    if p_car_id is not null then
      insert into public.group_cars (group_id, car_id, owner_id)
      values (g.id, p_car_id, auth.uid())
      on conflict (group_id, car_id) do nothing;
    end if;
    new_status := 'approved';
  elsif g.owner_id = auth.uid() then
    insert into public.group_members
      (group_id, user_id, role, is_driver, status, pending_car_id)
    values (g.id, auth.uid(), 'owner', coalesce(p_is_driver, true), 'approved', null)
    on conflict (group_id, user_id)
    do update set status = 'approved', role = 'owner',
                  is_driver = coalesce(p_is_driver, true),
                  pending_car_id = null;
    if p_car_id is not null then
      insert into public.group_cars (group_id, car_id, owner_id)
      values (g.id, p_car_id, auth.uid())
      on conflict (group_id, car_id) do nothing;
    end if;
    new_status := 'approved';
  else
    insert into public.group_members
      (group_id, user_id, role, is_driver, status, pending_car_id)
    values (g.id, auth.uid(), 'member', coalesce(p_is_driver, true),
            'pending', p_car_id)
    on conflict (group_id, user_id)
    do update set is_driver = coalesce(p_is_driver, true),
                  pending_car_id = p_car_id;
    new_status := 'pending';
  end if;
  return jsonb_build_object('group_id', g.id, 'name', g.name,
                            'status', new_status);
end $$;

revoke all on function public.request_join_group(text, boolean, uuid)
  from public, anon;
grant execute on function public.request_join_group(text, boolean, uuid)
  to authenticated;

-- Back-compat wrapper: returns null (not an exception) for invalid
-- or rate-limited attempts so the attempt log is never rolled back.
create or replace function public.join_group_by_code(
  code text,
  p_is_driver boolean default true,
  p_car_id uuid default null)
returns public.groups language plpgsql security definer
set search_path = public as $$
declare
  r jsonb;
  g public.groups;
begin
  r := public.request_join_group(code, p_is_driver, p_car_id);
  if r ->> 'status' not in ('pending', 'approved') then
    return null;
  end if;
  select * into g from public.groups where id = (r ->> 'group_id')::uuid;
  return g;
end $$;

revoke all on function public.join_group_by_code(text, boolean, uuid)
  from public, anon;
grant execute on function public.join_group_by_code(text, boolean, uuid)
  to authenticated;
