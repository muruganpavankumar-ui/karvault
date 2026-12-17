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
