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
