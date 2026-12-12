-- Grant table access to signed-in users. Row-level security policies
-- still decide which rows each user can see or change.
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.profiles,
  public.cars,
  public.car_dates,
  public.documents,
  public.groups,
  public.group_members,
  public.trips,
  public.trip_passengers,
  public.expenses
to authenticated;
grant execute on function public.join_group_by_code(text) to authenticated;
