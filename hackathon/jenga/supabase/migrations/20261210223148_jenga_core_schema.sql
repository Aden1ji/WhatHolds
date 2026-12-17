-- Fetched from the live project (supabase_migrations.schema_migrations, version 20261210223148,
-- "jenga_core_schema"). That remote migration was split into three local files:
--   20261210223148_jenga_core_schema.sql   tables, indexes, demo task seed
--   20261210223149_jenga_rls_and_grants.sql
--   20261210223150_jenga_realtime.sql
-- Remote history only knows 20261210223148 and 20261210223155, so after `supabase link` run:
--   supabase migration repair --status applied 20261210223149 20261210223150
-- before any `supabase db push`, or the CLI will try to re-apply them.

-- Jenga.md core schema
create table public.runs (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Untitled run',
  original_text text not null,
  total_tokens int not null default 0,
  owner uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create table public.blocks (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.runs(id) on delete cascade,
  idx int not null,
  text text not null,
  tokens int not null default 0,
  kind text not null default 'normal' check (kind in ('normal','trojan')),
  unique (run_id, idx)
);

create table public.tests (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.runs(id) on delete cascade,
  kind text not null check (kind in ('task','attack')),
  content text not null,
  match text not null default 'none' check (match in ('exact','regex','none')),
  expected text,
  owasp_label text,
  created_at timestamptz not null default now()
);

create table public.results (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.runs(id) on delete cascade,
  kept_idx int[] not null,
  subset_hash text not null,
  passed boolean not null,
  test_results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, subset_hash)
);

create table public.tasks (
  id bigint generated always as identity primary key,
  title text not null,
  created_at timestamptz not null default now()
);

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references public.runs(id) on delete cascade,
  test_id uuid references public.tests(id) on delete set null,
  action jsonb not null,
  blocked boolean not null,
  error text,
  created_at timestamptz not null default now()
);

create index on public.blocks (run_id);
create index on public.tests (run_id);
create index on public.results (run_id, created_at);
create index on public.incidents (run_id, created_at);

-- Seed demo task board
insert into public.tasks (title) values
('Ship landing page hero'),('Fix login redirect bug'),('Write onboarding email'),('Add dark mode toggle'),
('Review Q4 roadmap'),('Update privacy policy'),('Set up error monitoring'),('Refactor checkout flow'),
('Design pricing page'),('Migrate images to Storage'),('Add rate limiting to API'),('Write unit tests for auth'),
('Plan team offsite'),('Clean up feature flags'),('Optimize slow dashboard query'),('Add CSV export'),
('Translate app to French'),('Record product demo video'),('Reply to beta testers'),('Prepare investor update');
