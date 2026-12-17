-- KarVault expense car picker (2026-12-17)
-- expenses.car_id already exists from the initial schema, but the app
-- silently used the account's first car. The form now asks which car
-- an expense is for (or "No car / general"). Tighten RLS so the car
-- must make sense for the expense:
--   * personal expense -> one of your own cars, or null (general)
--   * group expense    -> a car linked to that group, or null (general)

alter table public.expenses
  add column if not exists car_id uuid references public.cars (id) on delete set null;

create index if not exists expenses_car_idx on public.expenses (car_id);

-- SECURITY DEFINER helper so policy checks do not recurse into RLS.
create or replace function public.expense_car_ok(gid uuid, cid uuid)
returns boolean language sql security definer stable
set search_path = public as $$
  select cid is null
      or (gid is null and exists (
            select 1 from public.cars c
            where c.id = cid and c.owner_id = auth.uid()))
      or (gid is not null and exists (
            select 1 from public.group_cars gc
            where gc.group_id = gid and gc.car_id = cid));
$$;

drop policy if exists "expenses insert" on public.expenses;
create policy "expenses insert" on public.expenses for insert to authenticated
  with check (created_by = auth.uid()
              and (group_id is null or public.is_group_member(group_id))
              and public.expense_car_ok(group_id, car_id));

drop policy if exists "expenses update" on public.expenses;
create policy "expenses update" on public.expenses for update to authenticated
  using (created_by = auth.uid() or paid_by = auth.uid())
  with check ((created_by = auth.uid() or paid_by = auth.uid())
              and public.expense_car_ok(group_id, car_id));
