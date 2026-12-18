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
