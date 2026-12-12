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
