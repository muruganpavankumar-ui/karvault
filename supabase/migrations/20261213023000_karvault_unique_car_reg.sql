-- One car per registration per owner (spaces/case ignored).
-- Edited 2026-12-17: this migration never applied because duplicate
-- registrations already existed, so index creation failed and blocked
-- every later migration (including the data wipe). Remove duplicates
-- (keeping the earliest) first, then create the index.
delete from public.cars c
using public.cars keep
where c.owner_id = keep.owner_id
  and upper(regexp_replace(c.reg, '\s+', '', 'g'))
    = upper(regexp_replace(keep.reg, '\s+', '', 'g'))
  and (c.created_at, c.id) > (keep.created_at, keep.id);

create unique index if not exists cars_owner_reg_unique
  on public.cars (owner_id, upper(regexp_replace(reg, '\s+', '', 'g')));
