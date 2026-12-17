-- Part of remote migration 20261210223148 "jenga_core_schema" (see 20261210223148_jenga_core_schema.sql).
-- Note: on the live project anon/authenticated also hold full table privileges via Supabase's
-- default privileges for the public schema; RLS (no insert/update/delete policies except below)
-- is what actually restricts writes.

-- Explicit Data API grants (required for new public tables)
grant select on public.runs, public.blocks, public.tests, public.results, public.tasks, public.incidents to anon, authenticated;
grant insert on public.runs, public.blocks, public.tests to authenticated;
grant all on public.runs, public.blocks, public.tests, public.results, public.tasks, public.incidents to service_role;

-- RLS
alter table public.runs enable row level security;
alter table public.blocks enable row level security;
alter table public.tests enable row level security;
alter table public.results enable row level security;
alter table public.tasks enable row level security;
alter table public.incidents enable row level security;

create policy "public read runs" on public.runs for select to anon, authenticated using (true);
create policy "owner insert runs" on public.runs for insert to authenticated with check (owner = auth.uid());

create policy "public read blocks" on public.blocks for select to anon, authenticated using (true);
create policy "owner insert blocks" on public.blocks for insert to authenticated
  with check (exists (select 1 from public.runs r where r.id = run_id and r.owner = auth.uid()));

create policy "public read tests" on public.tests for select to anon, authenticated using (true);
create policy "owner insert tests" on public.tests for insert to authenticated
  with check (exists (select 1 from public.runs r where r.id = run_id and r.owner = auth.uid()));

create policy "public read results" on public.results for select to anon, authenticated using (true);
create policy "public read tasks" on public.tasks for select to anon, authenticated using (true);
create policy "public read incidents" on public.incidents for select to anon, authenticated using (true);
