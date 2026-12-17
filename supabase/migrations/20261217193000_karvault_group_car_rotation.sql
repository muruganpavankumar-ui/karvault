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
