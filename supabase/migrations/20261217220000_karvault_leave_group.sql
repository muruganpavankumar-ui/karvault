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
