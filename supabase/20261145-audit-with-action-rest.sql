-- The rest of the journal moves into the action's own transaction (20261144 did levels, access, network rights and
-- deletions of people and teams): tasks, program steps and games, programs, stars, reminders, join requests, reviews
-- removed by a mentor, announcements and teams. Each function below does the action and writes its journal line
-- together: either both happen or neither does. The line says exactly what the server wrote before.
-- Two lines stay outside on purpose: «task.video» and «announcement.create» come after a file upload to storage,
-- which a database transaction cannot undo.
-- Nothing old is changed or removed, so the running site keeps working until the new code is deployed.
begin;

-- «Новое задание» (a plain task or a step added through the task form). p_task holds the columns the server checked.
create or replace function public.app_task_create_audited(p_actor jsonb, p_task jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.tasks%rowtype;
begin
  insert into public.tasks(title, description, team_id, max_points, deadline_at, resource_url, publisher_id, audience_root_id,
    is_active, publication_type, program_id, position, deadline_hours, level, voice_answer)
  values (p_task->>'title', p_task->>'description', (p_task->>'team_id')::uuid, coalesce((p_task->>'max_points')::int, 0),
    (p_task->>'deadline_at')::timestamptz, p_task->>'resource_url', (p_task->>'publisher_id')::uuid, (p_task->>'audience_root_id')::uuid,
    coalesce((p_task->>'is_active')::boolean, true), coalesce(p_task->>'publication_type', 'evergreen'), (p_task->>'program_id')::uuid,
    (p_task->>'position')::int, (p_task->>'deadline_hours')::int, coalesce((p_task->>'level')::int, 1), coalesce((p_task->>'voice_answer')::boolean, false))
  returning * into saved;
  perform public.app_audit_write(p_actor, 'task.create', saved.id::text, saved.title, saved.team_id,
    jsonb_build_object('miles', saved.max_points) || case when saved.publication_type = 'sequential' then '{"programStep": true}'::jsonb else '{}'::jsonb end);
  return to_jsonb(saved);
end $$;

-- «Удалить задание». p_team limits a team leader or publisher to their own team (null for the CEO).
create or replace function public.app_task_delete_audited(p_actor jsonb, p_task uuid, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare label text; team uuid;
begin
  delete from public.tasks where id = p_task and (p_team is null or team_id = p_team) returning title, team_id into label, team;
  if found then perform public.app_audit_write(p_actor, 'task.delete', p_task::text, label, team, '{}'::jsonb); end if;
  return jsonb_build_object('deleted', found);
end $$;

-- «Напомнить» about a task: the Telegram reminders are queued and the journal line written together.
create or replace function public.app_task_nudge_audited(p_actor jsonb, p_task uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; task public.tasks%rowtype;
begin
  result := public.app_task_nudge((p_actor->>'id')::uuid, p_task, true);
  if result ? 'data' then
    select * into task from public.tasks where id = p_task;
    perform public.app_audit_write(p_actor, 'task.nudge', p_task::text, task.title, task.team_id,
      jsonb_build_object('recipients', coalesce((result->'data'->>'queued')::int, 0)));
  end if;
  return result;
end $$;

-- A new step at the end of a running program.
create or replace function public.app_program_add_step_audited(p_actor jsonb, p_program uuid, p_title text, p_description text,
  p_resource_url text, p_max_points integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := public.app_program_add_step((p_actor->>'id')::uuid, p_program, p_title, p_description, p_resource_url, p_max_points);
  if result ? 'data' then
    perform public.app_audit_write(p_actor, 'task.create', result->'data'->>'id', p_title,
      (select team_id from public.task_programs where id = p_program),
      jsonb_build_object('programStep', true, 'miles', p_max_points, 'reopened', coalesce((result->>'reopened')::int, 0)));
  end if;
  return result;
end $$;

-- A ready game added as a program step. p_label and p_reward are the game's name and miles from the site's catalog.
create or replace function public.app_program_add_game_audited(p_actor jsonb, p_program uuid, p_kind text, p_label text, p_reward integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := public.app_program_add_game((p_actor->>'id')::uuid, p_program, p_kind);
  if result ? 'data' then
    perform public.app_audit_write(p_actor, 'task.create', result->'data'->>'id', p_label,
      (select team_id from public.task_programs where id = p_program), jsonb_build_object('programStep', true, 'miles', p_reward));
  end if;
  return result;
end $$;

-- «Новая программа»: a program above level 1 is created on its level in the same transaction, as before.
create or replace function public.app_create_program_audited(p_actor jsonb, p_input jsonb, p_level smallint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := case when coalesce(p_level, 1) > 1 then public.app_create_program_level(p_input, p_level) else public.app_create_program(p_input) end;
  if result->'program'->>'id' is not null then
    perform public.app_audit_write(p_actor, 'program.create', result->'program'->>'id', result->'program'->>'title',
      (result->'program'->>'team_id')::uuid, jsonb_build_object('steps', jsonb_array_length(coalesce(p_input->'tasks', '[]'::jsonb))));
  end if;
  return result;
end $$;

-- Program changes; only a new name goes to the journal, as before.
create or replace function public.app_update_program_audited(p_actor jsonb, p_id uuid, p_patch jsonb, p_ceo boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; before public.task_programs%rowtype;
begin
  select * into before from public.task_programs where id = p_id for update;
  result := public.app_update_program(p_id, p_patch, (p_actor->>'id')::uuid, p_ceo);
  if result ? 'data' and before.id is not null and (result->'data'->>'title') is distinct from before.title then
    perform public.app_audit_write(p_actor, 'program.rename', p_id::text, result->'data'->>'title', before.team_id,
      jsonb_build_object('name', jsonb_build_array(before.title, result->'data'->>'title')));
  end if;
  return result;
end $$;

-- «Удалить программу» with its steps.
create or replace function public.app_program_delete_audited(p_actor jsonb, p_program uuid, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare label text; team uuid;
begin
  delete from public.task_programs where id = p_program and (p_team is null or team_id = p_team) returning title, team_id into label, team;
  if found then perform public.app_audit_write(p_actor, 'program.delete', p_program::text, label, team, '{}'::jsonb); end if;
  return jsonb_build_object('deleted', found);
end $$;

-- Stars for a participant. Returns the award as the site shows it (with the mentor's name).
create or replace function public.app_star_award_audited(p_actor jsonb, p_user uuid, p_team uuid, p_kind text, p_stars integer, p_comment text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.star_awards%rowtype;
begin
  insert into public.star_awards(user_id, team_id, mentor_id, award_kind, stars, comment)
    values (p_user, p_team, (p_actor->>'id')::uuid, p_kind, p_stars, coalesce(p_comment, ''))
    returning * into saved;
  perform public.app_audit_write(p_actor, 'star.award', p_user::text, (select name from public.users where id = p_user), p_team,
    jsonb_build_object('stars', p_stars, 'kind', p_kind));
  return to_jsonb(saved) || jsonb_build_object('mentor', jsonb_build_object('name', (select name from public.users where id = saved.mentor_id)));
end $$;

-- «Отменить» stars.
create or replace function public.app_star_revoke_audited(p_actor jsonb, p_award uuid, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.star_awards%rowtype;
begin
  delete from public.star_awards where id = p_award and (p_team is null or team_id = p_team) returning * into saved;
  if found then
    perform public.app_audit_write(p_actor, 'star.revoke', p_award::text, (select name from public.users where id = saved.user_id), saved.team_id,
      case when saved.stars > 0 then jsonb_build_object('stars', saved.stars) else '{}'::jsonb end);
  end if;
  return jsonb_build_object('deleted', found);
end $$;

-- «Принять» / «Отклонить» a join request.
create or replace function public.app_review_join_request_audited(p_actor jsonb, p_id uuid, p_status text, p_ceo boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; request public.team_join_requests%rowtype;
begin
  result := public.app_review_join_request(p_id, p_status, (p_actor->>'id')::uuid, p_ceo);
  if coalesce((result->>'processed')::boolean, false) then
    select * into request from public.team_join_requests where id = p_id;
    perform public.app_audit_write(p_actor, case when p_status = 'approved' then 'request.approve' else 'request.reject' end,
      p_id::text, (select name from public.users where id = request.user_id), request.team_id, '{}'::jsonb);
  end if;
  return result;
end $$;

-- A review (отзыв) removed by a mentor or leader goes to the journal; authors removing their own do not.
create or replace function public.app_review_delete_audited(p_actor jsonb, p_review uuid, p_ceo boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := public.app_review_delete((p_actor->>'id')::uuid, p_review, p_ceo);
  if coalesce((result->>'deleted')::boolean, false) and not coalesce((result->>'own')::boolean, false) then
    perform public.app_audit_write(p_actor, 'review.delete', p_review::text, result->>'authorName', (result->>'teamId')::uuid,
      jsonb_build_object('rating', (result->>'rating')::int));
  end if;
  return result;
end $$;

-- «Удалить объявление».
create or replace function public.app_announcement_delete_audited(p_actor jsonb, p_announcement uuid, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare label text; team uuid;
begin
  delete from public.announcements where id = p_announcement and (p_team is null or team_id = p_team) returning title, team_id into label, team;
  if found then perform public.app_audit_write(p_actor, 'announcement.delete', p_announcement::text, label, team, '{}'::jsonb); end if;
  return jsonb_build_object('deleted', found);
end $$;

-- A new team (CEO).
create or replace function public.app_team_create_audited(p_actor jsonb, p_name text, p_description text, p_is_active boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.teams%rowtype;
begin
  insert into public.teams(name, description, is_active) values (btrim(p_name), coalesce(btrim(p_description), ''), coalesce(p_is_active, true))
    returning * into saved;
  perform public.app_audit_write(p_actor, 'team.create', saved.id::text, saved.name, saved.id, '{}'::jsonb);
  return to_jsonb(saved);
end $$;

-- Team changes (CEO). p_patch may hold name, description, is_active. A new name or description is «team.update»,
-- switching the team on or off is «team.enable» / «team.disable», as before.
create or replace function public.app_team_update_audited(p_actor jsonb, p_team uuid, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare before public.teams%rowtype; saved public.teams%rowtype;
begin
  select * into before from public.teams where id = p_team for update;
  if not found then return jsonb_build_object('notFound', true); end if;
  update public.teams set
    name = case when p_patch ? 'name' then btrim(p_patch->>'name') else name end,
    description = case when p_patch ? 'description' then btrim(p_patch->>'description') else description end,
    is_active = case when p_patch ? 'is_active' then (p_patch->>'is_active')::boolean else is_active end
  where id = p_team returning * into saved;
  if saved.name <> before.name or (p_patch ? 'description' and coalesce(saved.description, '') <> btrim(coalesce(before.description, ''))) then
    perform public.app_audit_write(p_actor, 'team.update', p_team::text, saved.name, p_team,
      case when saved.name <> before.name then jsonb_build_object('name', jsonb_build_array(before.name, saved.name)) else '{}'::jsonb end);
  end if;
  if p_patch ? 'is_active' and saved.is_active <> before.is_active then
    perform public.app_audit_write(p_actor, case when saved.is_active then 'team.enable' else 'team.disable' end, p_team::text, saved.name, p_team, '{}'::jsonb);
  end if;
  return jsonb_build_object('data', to_jsonb(saved));
end $$;

-- «Деактивировать команду» (CEO): only switching an active team off is a journal line.
create or replace function public.app_team_disable_audited(p_actor jsonb, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare before public.teams%rowtype;
begin
  select * into before from public.teams where id = p_team for update;
  if not found then return jsonb_build_object('disabled', false); end if;
  update public.teams set is_active = false where id = p_team;
  if before.is_active then perform public.app_audit_write(p_actor, 'team.disable', p_team::text, before.name, p_team, '{}'::jsonb); end if;
  return jsonb_build_object('disabled', before.is_active);
end $$;

revoke all on function public.app_task_create_audited(jsonb,jsonb), public.app_task_delete_audited(jsonb,uuid,uuid),
  public.app_task_nudge_audited(jsonb,uuid), public.app_program_add_step_audited(jsonb,uuid,text,text,text,integer),
  public.app_program_add_game_audited(jsonb,uuid,text,text,integer), public.app_create_program_audited(jsonb,jsonb,smallint),
  public.app_update_program_audited(jsonb,uuid,jsonb,boolean), public.app_program_delete_audited(jsonb,uuid,uuid),
  public.app_star_award_audited(jsonb,uuid,uuid,text,integer,text), public.app_star_revoke_audited(jsonb,uuid,uuid),
  public.app_review_join_request_audited(jsonb,uuid,text,boolean), public.app_review_delete_audited(jsonb,uuid,boolean),
  public.app_announcement_delete_audited(jsonb,uuid,uuid), public.app_team_create_audited(jsonb,text,text,boolean),
  public.app_team_update_audited(jsonb,uuid,jsonb), public.app_team_disable_audited(jsonb,uuid) from public, anon, authenticated;
grant execute on function public.app_task_create_audited(jsonb,jsonb), public.app_task_delete_audited(jsonb,uuid,uuid),
  public.app_task_nudge_audited(jsonb,uuid), public.app_program_add_step_audited(jsonb,uuid,text,text,text,integer),
  public.app_program_add_game_audited(jsonb,uuid,text,text,integer), public.app_create_program_audited(jsonb,jsonb,smallint),
  public.app_update_program_audited(jsonb,uuid,jsonb,boolean), public.app_program_delete_audited(jsonb,uuid,uuid),
  public.app_star_award_audited(jsonb,uuid,uuid,text,integer,text), public.app_star_revoke_audited(jsonb,uuid,uuid),
  public.app_review_join_request_audited(jsonb,uuid,text,boolean), public.app_review_delete_audited(jsonb,uuid,boolean),
  public.app_announcement_delete_audited(jsonb,uuid,uuid), public.app_team_create_audited(jsonb,text,text,boolean),
  public.app_team_update_audited(jsonb,uuid,jsonb), public.app_team_disable_audited(jsonb,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
