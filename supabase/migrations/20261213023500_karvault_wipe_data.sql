-- One-time wipe requested by owner 2026-12-13: all app data, logins kept.
-- Edited 2026-12-17: removed direct delete from storage.objects, which
-- Supabase blocks (protect-delete trigger) and which rolled back this
-- whole migration on first deploy, so the truncate never applied.
-- Storage cleanup is in 20261217114100_karvault_wipe_documents_storage.sql.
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
