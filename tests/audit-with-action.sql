-- Run on a disposable database after bootstrap. Every fixture is rolled back.
-- The five key actions write their journal line in the same transaction (supabase/20261144-audit-with-action.sql):
-- the line says the same as before, and when the line cannot be written the action is undone too.
begin;
do $$
#variable_conflict use_variable
declare
  team uuid := gen_random_uuid(); other uuid := gen_random_uuid();
  leader uuid := gen_random_uuid(); mentor uuid := gen_random_uuid(); member uuid := gen_random_uuid(); spare uuid := gen_random_uuid();
  ceo jsonb := '{"id": null, "name": "CEO", "role": "ceo"}';
  lead_actor jsonb; broken jsonb; result jsonb; entry public.audit_log%rowtype; failed boolean;
begin
  insert into public.teams(id,name) values(team, 'Команда А ' || team), (other, 'Команда Б ' || other);
  insert into public.users(id,name,first_name,last_name,email,login,password_hash,role,team_id,can_review) values
    (leader,'Руководитель','Руко','Водитель',leader || '@test.invalid',leader::text,'test','admin',team,false),
    (mentor,'Наставник','Нас','Тавник',mentor || '@test.invalid',mentor::text,'test','member',team,true),
    (member,'Алия Бекова','Алия','Бекова',member || '@test.invalid',member::text,'test','member',team,false),
    (spare,'Запасной','Зап','Асной',spare || '@test.invalid',spare::text,'test','member',team,false);
  update public.users set parent_user_id = mentor where id = member;
  lead_actor := jsonb_build_object('id', leader, 'name', 'Руководитель', 'role', 'admin');
  -- An entry the journal refuses (no such role): the action must not stay without its line.
  broken := jsonb_build_object('id', leader, 'name', 'Руководитель', 'role', 'robot');

  -- 1. Level.
  result := public.app_set_member_level_audited(lead_actor, member, 2::smallint);
  assert (result->>'level')::int = 2, 'level not set: ' || result;
  select * into entry from public.audit_log where action = 'user.level' and target_id = member::text;
  assert entry.actor_id = leader and entry.target_label = 'Алия Бекова' and entry.team_id = team and entry.details = '{"level": 2}', 'level line wrong';
  failed := false;
  begin perform public.app_set_member_level_audited(broken, member, 3::smallint); exception when check_violation then failed := true; end;
  assert failed and public.app_member_level(member) = 2, 'level changed without its journal line';
  result := public.app_set_member_level_audited(jsonb_build_object('id', mentor, 'name', 'Наставник', 'role', 'member'), member, 3::smallint);
  assert result ? 'forbidden' and (select count(*) from public.audit_log where action = 'user.level' and target_id = member::text) = 1, 'a refused change was journaled';

  -- 2. Network rights and branch.
  result := public.app_update_network_user_audited(lead_actor, member, jsonb_build_object('can_review', true, 'parent_user_id', leader));
  assert (result->'data'->>'can_review')::boolean, 'right not given';
  select * into entry from public.audit_log where action = 'user.network' and target_id = member::text;
  assert entry.details = jsonb_build_object('canReview', true, 'parent', jsonb_build_array('Наставник', 'Руководитель')), 'network line wrong: ' || entry.details;
  result := public.app_update_network_user_audited(lead_actor, member, '{"can_review": true}');
  assert (select count(*) from public.audit_log where action = 'user.network' and target_id = member::text) = 1, 'a change to the same value was journaled';
  failed := false;
  begin perform public.app_update_network_user_audited(broken, member, '{"can_publish_tasks": true}'); exception when check_violation then failed := true; end;
  assert failed and not (select can_publish_tasks from public.users where id = member), 'right given without its journal line';

  -- 3. Role and team (the CEO).
  failed := false;
  begin perform public.app_update_user_access_audited(jsonb_build_object('id', null, 'name', 'CEO', 'role', 'robot'), spare, 'admin', true, other);
  exception when check_violation then failed := true; end;
  assert failed and (select role = 'member' and team_id = team from public.users where id = spare), 'access changed without its journal line';
  result := public.app_update_user_access_audited(ceo, mentor, 'admin', true, other);
  assert result->'data'->>'role' = 'admin' and (result->'data'->>'team_id')::uuid = other, 'access not saved: ' || result;
  assert (select not can_review and parent_user_id is null and team_joined_at is not null from public.users where id = mentor), 'leader kept participant rights';
  select * into entry from public.audit_log where action = 'user.access' and target_id = mentor::text;
  assert entry.actor_id is null and entry.actor_name = 'CEO' and entry.actor_role = 'ceo' and entry.team_id = other
    and entry.details = jsonb_build_object('role', jsonb_build_array('member', 'admin'), 'team', jsonb_build_array('Команда А ' || team, 'Команда Б ' || other)), 'access line wrong: ' || entry.details;
  -- Same role, team kept (not given): no change, no line.
  result := public.app_update_user_access_audited(ceo, mentor, 'admin', false, null);
  assert (select count(*) from public.audit_log where action = 'user.access' and target_id = mentor::text) = 1, 'an unchanged access was journaled';
  assert public.app_update_user_access_audited(ceo, gen_random_uuid(), 'member', false, null) ? 'notFound', 'missing person not reported';
  assert public.app_update_user_access_audited(ceo, spare, 'ceo', false, null) ? 'validationError', 'CEO role could be given';

  -- 4. Deleting a person.
  failed := false;
  begin perform public.app_delete_user_audited(jsonb_build_object('id', null, 'name', 'CEO', 'role', 'robot'), spare); exception when check_violation then failed := true; end;
  assert failed and exists(select 1 from public.users where id = spare), 'person deleted without its journal line';
  result := public.app_delete_user_audited(ceo, spare);
  assert (result->>'deleted')::boolean and not exists(select 1 from public.users where id = spare), 'person not deleted';
  select * into entry from public.audit_log where action = 'user.delete' and target_id = spare::text;
  assert entry.target_label = 'Запасной' and entry.details = '{"role": "member"}', 'deletion line wrong';
  result := public.app_delete_user_audited(ceo, spare);
  assert result ? 'notFound' and (select count(*) from public.audit_log where action = 'user.delete' and target_id = spare::text) = 1, 'a second deletion was journaled';

  -- 5. Deleting a team.
  update public.users set team_id = null, team_joined_at = null, parent_user_id = null where team_id = other;
  failed := false;
  begin perform public.app_delete_team_audited(jsonb_build_object('id', null, 'name', 'CEO', 'role', 'robot'), other); exception when check_violation then failed := true; end;
  assert failed and exists(select 1 from public.teams where id = other), 'team deleted without its journal line';
  assert (public.app_delete_team_audited(ceo, other)->>'deleted')::boolean, 'team not deleted';
  select * into entry from public.audit_log where action = 'team.delete' and target_id = other::text;
  assert entry.target_label = 'Команда Б ' || other and entry.team_id is null, 'team line wrong';
  assert not (public.app_delete_team_audited(ceo, other)->>'deleted')::boolean, 'a missing team reported as deleted';

  -- A journal line needs the person who acted.
  failed := false;
  begin perform public.app_audit_write(null, 'team.delete', 'x', 'x', null, '{}'); exception when others then failed := true; end;
  assert failed, 'a line without the actor was written';

  -- Only the server may call these.
  assert not has_function_privilege('authenticated', 'public.app_update_user_access_audited(jsonb,uuid,text,boolean,uuid)', 'execute'), 'browser can change access';
  assert not has_function_privilege('anon', 'public.app_delete_team_audited(jsonb,uuid)', 'execute'), 'anyone can delete a team';
  assert not has_function_privilege('authenticated', 'public.app_audit_write(jsonb,text,text,text,uuid,jsonb)', 'execute'), 'browser can write the journal';
  assert has_function_privilege('service_role', 'public.app_delete_user_audited(jsonb,uuid)', 'execute'), 'server cannot delete';
end $$;
rollback;
