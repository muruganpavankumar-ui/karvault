create unique index if not exists cars_owner_reg_unique
  on public.cars (owner_id, upper(regexp_replace(reg, '\s+', '', 'g')));
