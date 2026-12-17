-- Verification complete 2026-12-17: all app tables and documents
-- storage counted 0 after the wipe. Drop the temporary counts function.
drop function if exists public.karvault_wipe_counts();
