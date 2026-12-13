-- One-time wipe requested by owner 2026-12-13: all app data, logins kept.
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
delete from storage.objects where bucket_id = 'documents';
