alter table public.car_dates
  add constraint car_dates_reminder_not_after_due
  check (reminder_date is null or reminder_date <= due_date);
