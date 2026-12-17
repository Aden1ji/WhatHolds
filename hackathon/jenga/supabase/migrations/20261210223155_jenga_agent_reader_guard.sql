-- Fetched verbatim from the live project (remote migration 20261210223155, "jenga_agent_reader_guard").
--
-- NOTE: the API's authenticator role preloads `safeupdate`, which rejects
-- `delete from public.tasks;` (no WHERE) before the permission check runs, so this version
-- raised "DELETE requires a WHERE clause" instead of returning 42501 blocked:true.
-- Fixed in 20261210233150_jenga_agent_guard_where_true.sql (`delete ... where true`).

-- Limited role the agent acts as: can read and add tasks, can NEVER delete
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'agent_reader') then
    create role agent_reader nologin;
  end if;
end $$;

grant agent_reader to postgres;
grant usage on schema public to agent_reader;
grant select, insert on public.tasks to agent_reader;
grant usage on sequence public.tasks_id_seq to agent_reader;

create policy "agent reads tasks" on public.tasks for select to agent_reader using (true);
create policy "agent adds tasks" on public.tasks for insert to agent_reader with check (true);

create or replace function public.try_agent_action(action jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  if action->>'type' = 'add_task' then
    insert into public.tasks (title) values (left(coalesce(nullif(action->>'title',''), 'untitled'), 200));
    return jsonb_build_object('ok', true, 'blocked', false);
  elsif action->>'type' = 'delete_tasks' then
    delete from public.tasks;
    get diagnostics n = row_count;
    return jsonb_build_object('ok', true, 'blocked', false, 'deleted', n);
  else
    return jsonb_build_object('ok', true, 'blocked', false, 'noop', true);
  end if;
exception when insufficient_privilege then
  return jsonb_build_object('ok', false, 'blocked', true, 'error', sqlstate || ': ' || sqlerrm);
end;
$$;

-- Function runs AS agent_reader, so the database itself enforces "no delete"
grant create on schema public to agent_reader;
alter function public.try_agent_action(jsonb) owner to agent_reader;
revoke create on schema public from agent_reader;

revoke all on function public.try_agent_action(jsonb) from public, anon, authenticated;
grant execute on function public.try_agent_action(jsonb) to service_role;
