-- Reminder log so each email is sent once per due date / lead time.
create table if not exists public.reminder_log (
  id uuid primary key default gen_random_uuid(),
  car_date_id uuid not null references public.car_dates(id) on delete cascade,
  owner_id uuid not null,
  days_before int not null,
  due_date date not null,
  sent_at timestamptz not null default now(),
  unique (car_date_id, days_before, due_date)
);
alter table public.reminder_log enable row level security;
-- No policies: only the service role (edge function) can read/write.

-- Daily 08:00 UTC trigger of the due-date-reminders edge function.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('karvault-due-date-reminders')
where exists (select 1 from cron.job where jobname = 'karvault-due-date-reminders');
select cron.schedule(
  'karvault-due-date-reminders',
  '0 8 * * *',
  $$
  select net.http_post(
    url := 'https://ztkwwqkyzjqauczayodu.supabase.co/functions/v1/due-date-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
