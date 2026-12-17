-- Wipe retry confirmed by owner 2026-12-17: all app data, logins kept.
-- The 2026-12-13 wipe migration failed on its storage.objects delete and
-- rolled back, so data was still present. Truncate again here and expose
-- a temporary counts function so the wipe can be verified via REST.
-- A follow-up migration drops the function after verification.
truncate table
  public.reminder_log,
  public.trip_passengers,
  public.trips,
  public.expenses,
  public.documents,
  public.car_dates,
  public.cars,
  public.group_members,
  public.groups,
  public.profiles
cascade;

create or replace function public.karvault_wipe_counts()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'reminder_log', (select count(*) from public.reminder_log),
    'trip_passengers', (select count(*) from public.trip_passengers),
    'trips', (select count(*) from public.trips),
    'expenses', (select count(*) from public.expenses),
    'documents', (select count(*) from public.documents),
    'car_dates', (select count(*) from public.car_dates),
    'cars', (select count(*) from public.cars),
    'group_members', (select count(*) from public.group_members),
    'groups', (select count(*) from public.groups),
    'profiles', (select count(*) from public.profiles),
    'storage_documents', (select count(*) from storage.objects where bucket_id = 'documents')
  );
$$;

revoke all on function public.karvault_wipe_counts() from public;
grant execute on function public.karvault_wipe_counts() to anon, authenticated;
