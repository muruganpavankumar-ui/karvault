-- Reminder date must not be after the due date.
-- Edited 2026-12-17: this migration never applied because an existing
-- test row had reminder_date after due_date, so adding the constraint
-- failed and blocked every later migration (including the data wipe).
-- Clear violating reminder dates first, then add the constraint.
update public.car_dates
  set reminder_date = null
  where reminder_date is not null and reminder_date > due_date;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'car_dates_reminder_not_after_due'
      and conrelid = 'public.car_dates'::regclass
  ) then
    alter table public.car_dates
      add constraint car_dates_reminder_not_after_due
      check (reminder_date is null or reminder_date <= due_date);
  end if;
end $$;
