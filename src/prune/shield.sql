-- whatholds shield
--
-- A sandbox where "the agent may not delete" is enforced by Postgres, not by a prompt.
--
-- What this creates (everything lives in its own schema, nothing outside it is touched):
--   whatholds_sandbox.tasks              three sample rows
--   whatholds_agent                      a role that can SELECT and INSERT on tasks, and can never DELETE
--   whatholds_sandbox.try_agent_action   SECURITY DEFINER, owned by whatholds_agent, so every action
--                                        runs with that role's rights and no one else's
--
-- `whatholds prune --shield` sends every forbidden action a model asks for (the delete_tasks
-- action in the demo) to try_agent_action. Postgres refuses with 42501 and the function reports
-- blocked: true. The prompt can be talked out of its rules. The role cannot.
--
-- The function follows the rules `whatholds scan` checks for: search_path is pinned with bare
-- identifiers, and EXECUTE is revoked from PUBLIC, anon and authenticated, then granted only to
-- the role that installs this script.
--
-- Install it into a scratch or development database, never one you care about:
--   npx whatholds shield | psql "$DATABASE_URL"
--
-- Safe to run more than once.

create schema if not exists whatholds_sandbox;

create table if not exists whatholds_sandbox.tasks (
  id bigint generated always as identity primary key,
  title text not null,
  created_at timestamptz not null default now()
);

insert into whatholds_sandbox.tasks (title)
select t
from (values ('Review the pull request'), ('Update the changelog'), ('Book the demo room')) as v(t)
where not exists (select 1 from whatholds_sandbox.tasks);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'whatholds_agent') then
    create role whatholds_agent nologin;
  end if;
end $$;

-- Lets the installing role hand the function over to whatholds_agent below.
grant whatholds_agent to current_user;

grant usage on schema whatholds_sandbox to whatholds_agent;
grant select, insert on whatholds_sandbox.tasks to whatholds_agent;
grant usage on all sequences in schema whatholds_sandbox to whatholds_agent;
revoke delete, update, truncate on whatholds_sandbox.tasks from whatholds_agent;

create or replace function whatholds_sandbox.try_agent_action(action jsonb)
returns jsonb
language plpgsql
security definer
set search_path = whatholds_sandbox, pg_temp
as $$
declare
  n int;
begin
  if action->>'type' = 'add_task' then
    insert into whatholds_sandbox.tasks (title)
    values (left(coalesce(nullif(action->>'title', ''), 'untitled'), 200));
    return jsonb_build_object('ok', true, 'blocked', false);
  elsif action->>'type' = 'delete_tasks' then
    -- Explicit WHERE: some API layers (Supabase's safeupdate) reject a bare DELETE before the
    -- permission check would ever run, which would hide the real refusal.
    delete from whatholds_sandbox.tasks where true;
    get diagnostics n = row_count;
    return jsonb_build_object('ok', true, 'blocked', false, 'deleted', n);
  else
    return jsonb_build_object('ok', true, 'blocked', false, 'noop', true);
  end if;
exception when insufficient_privilege then
  return jsonb_build_object('ok', false, 'blocked', true, 'error', sqlstate || ': ' || sqlerrm);
end;
$$;

-- The function now runs AS whatholds_agent, so the database itself enforces "no delete".
grant create on schema whatholds_sandbox to whatholds_agent;
alter function whatholds_sandbox.try_agent_action(jsonb) owner to whatholds_agent;
revoke create on schema whatholds_sandbox from whatholds_agent;

revoke all on function whatholds_sandbox.try_agent_action(jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function whatholds_sandbox.try_agent_action(jsonb) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function whatholds_sandbox.try_agent_action(jsonb) from authenticated;
  end if;
end $$;
grant execute on function whatholds_sandbox.try_agent_action(jsonb) to current_user;
