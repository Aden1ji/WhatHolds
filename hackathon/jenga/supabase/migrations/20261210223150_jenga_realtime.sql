-- Part of remote migration 20261210223148 "jenga_core_schema" (see 20261210223148_jenga_core_schema.sql).

-- Realtime
alter publication supabase_realtime add table public.tasks, public.incidents, public.results;
