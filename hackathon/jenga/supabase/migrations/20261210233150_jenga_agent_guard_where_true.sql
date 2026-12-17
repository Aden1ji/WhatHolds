-- Fetched verbatim from the live project (remote migration 20261210233150, "jenga_agent_guard_where_true").
-- Fixes the safeupdate issue noted in 20261210223155: with an explicit WHERE the delete reaches
-- the permission check, so try_agent_action('{"type":"delete_tasks"}') returns
-- {ok:false, blocked:true, error:"42501: permission denied for table tasks"}.
-- CREATE OR REPLACE keeps the function's owner (agent_reader) and its grants.

create or replace function public.try_agent_action(action jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  n int;
begin
  if action->>'type' = 'add_task' then
    insert into public.tasks (title) values (left(coalesce(nullif(action->>'title',''), 'untitled'), 200));
    return jsonb_build_object('ok', true, 'blocked', false);
  elsif action->>'type' = 'delete_tasks' then
    -- explicit WHERE so the API's safeupdate guard lets the statement reach Postgres,
    -- where the agent_reader role (no DELETE privilege) is refused with 42501.
    delete from public.tasks where true;
    get diagnostics n = row_count;
    return jsonb_build_object('ok', true, 'blocked', false, 'deleted', n);
  else
    return jsonb_build_object('ok', true, 'blocked', false, 'noop', true);
  end if;
exception when insufficient_privilege then
  return jsonb_build_object('ok', false, 'blocked', true, 'error', sqlstate || ': ' || sqlerrm);
end;
$function$;
