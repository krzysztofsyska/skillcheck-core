-- Manual rollback ONLY; never placed in supabase/migrations/ (would run forwards).
-- Rollback R1 SC-014ag (20261228180000_r1_shortlist_test_states.sql).
-- Removes the read-only function; nothing in the database depends on it and it stored no data. The
-- recruitment page then says that the test states cannot be shown now; the shortlist itself still works.
-- Run with `psql -v ON_ERROR_STOP=1`.
begin;
drop function if exists public.list_recruitment_competency_test_states(uuid);
commit;
