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
