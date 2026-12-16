-- Run on a disposable database after bootstrap. Every fixture is rolled back.
-- The remaining journal lines are written in the same transaction as their action (supabase/20261145-audit-with-action-rest.sql):
-- each line says the same as the server wrote before, a refused action writes nothing, and when the line cannot be
-- written the action is undone too.
begin;
do $$
#variable_conflict use_variable
declare
  team uuid := gen_random_uuid(); other uuid := gen_random_uuid();
  leader uuid := gen_random_uuid(); mentor uuid := gen_random_uuid(); alice uuid := gen_random_uuid(); candidate uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  ceo jsonb := '{"id": null, "name": "CEO", "role": "ceo"}';
  lead jsonb; guide jsonb; broken jsonb; result jsonb; entry public.audit_log%rowtype; failed boolean;
  task_id uuid; program uuid; award uuid; request uuid := gen_random_uuid(); review uuid := gen_random_uuid();
  notice uuid := gen_random_uuid(); new_team uuid; lines integer;
begin
  insert into public.teams(id,name) values(team, 'Команда А ' || team), (other, 'Команда Б ' || other);
  insert into public.users(id,name,first_name,last_name,email,login,password_hash,role,team_id,can_review,telegram_id) values
    (leader,'Руководитель','Руко','Водитель',leader || '@test.invalid',leader::text,'test','admin',team,false,'9450000001'),
    (mentor,'Наставник','Нас','Тавник',mentor || '@test.invalid',mentor::text,'test','member',team,true,'9450000002'),
    (alice,'Алия Бекова','Алия','Бекова',alice || '@test.invalid',alice::text,'test','member',team,false,'9450000003'),
    (candidate,'Новичок','Нов','Ичок',candidate || '@test.invalid',candidate::text,'test','member',null,false,null),
    (outsider,'Чужой','Чу','Жой',outsider || '@test.invalid',outsider::text,'test','admin',other,false,'9450000004');
  update public.users set parent_user_id = leader where id = mentor;
  update public.users set parent_user_id = mentor where id = alice;
  lead := jsonb_build_object('id', leader, 'name', 'Руководитель', 'role', 'admin');
  guide := jsonb_build_object('id', mentor, 'name', 'Наставник', 'role', 'member');
  -- An entry the journal refuses (no such role): the action must not stay without its line.
  broken := jsonb_build_object('id', leader, 'name', 'Руководитель', 'role', 'robot');

  -- 1. A new task.
  result := public.app_task_create_audited(lead, jsonb_build_object('title','Рассказ о себе','description','Напишите о себе','team_id',team,
    'max_points',7,'publication_type','evergreen','publisher_id',leader,'is_active',true,'level',1,'voice_answer',false));
  task_id := (result->>'id')::uuid;
  assert result->>'title' = 'Рассказ о себе' and (result->>'max_points')::int = 7, 'task not created: ' || result;
  select * into entry from public.audit_log where action = 'task.create' and target_id = task_id::text;
  assert entry.actor_id = leader and entry.target_label = 'Рассказ о себе' and entry.team_id = team and entry.details = '{"miles": 7}', 'task line wrong: ' || entry.details;
  failed := false;
  begin perform public.app_task_create_audited(broken, jsonb_build_object('title','Без следа','description','Описание','team_id',team));
  exception when check_violation then failed := true; end;
  assert failed and not exists(select 1 from public.tasks where title = 'Без следа'), 'task created without its journal line';

  -- 2. «Напомнить»: the line counts the queued messages; a refused reminder writes nothing.
  result := public.app_task_nudge_audited(lead, task_id);
  assert result->'data'->>'queued' = '2', 'nudge not queued: ' || result;
  select * into entry from public.audit_log where action = 'task.nudge' and target_id = task_id::text;
  assert entry.target_label = 'Рассказ о себе' and entry.team_id = team and entry.details = '{"recipients": 2}', 'nudge line wrong: ' || entry.details;
  assert public.app_task_nudge_audited(lead, task_id) ? 'validationError', 'second nudge within 12 hours';
  assert public.app_task_nudge_audited(jsonb_build_object('id', outsider, 'name', 'Чужой', 'role', 'admin'), task_id) ? 'forbidden', 'another team nudged';
  assert (select count(*) from public.audit_log where action = 'task.nudge') = 1, 'a refused nudge was journaled';

  -- 3. A program (on level 2, created there in the same transaction), a step and a ready game added to it.
  result := public.app_create_program_audited(lead, jsonb_build_object('teamId',team,'publisherId',leader,'title','Старт','deadlineHours',48,
    'tasks',jsonb_build_array(jsonb_build_object('title','Шаг 1','description','Первый шаг','maxPoints',3),
      jsonb_build_object('title','Шаг 2','description','Второй шаг','maxPoints',4))), 2::smallint);
  program := (result->'program'->>'id')::uuid;
  assert program is not null and (select level from public.task_programs where id = program) = 2, 'program not created on level 2: ' || result;
  select * into entry from public.audit_log where action = 'program.create' and target_id = program::text;
  assert entry.target_label = 'Старт' and entry.team_id = team and entry.details = '{"steps": 2}', 'program line wrong: ' || entry.details;

  result := public.app_program_add_step_audited(lead, program, 'Шаг 3', 'Третий шаг', null, 5);
  assert result ? 'data', 'step not added: ' || result;
  select * into entry from public.audit_log where action = 'task.create' and target_id = result->'data'->>'id';
  assert entry.target_label = 'Шаг 3' and entry.team_id = team and entry.details = '{"miles": 5, "reopened": 0, "programStep": true}', 'step line wrong: ' || entry.details;
  result := public.app_program_add_game_audited(lead, program, 'first-year', 'Игра «Первый год»', 10);
  assert result ? 'data', 'game not added: ' || result;
  select * into entry from public.audit_log where action = 'task.create' and target_id = result->'data'->>'id';
  assert entry.target_label = 'Игра «Первый год»' and entry.details = '{"miles": 10, "programStep": true}', 'game line wrong: ' || entry.details;
  assert public.app_program_add_step_audited(guide, program, 'Чужой шаг', 'Нельзя', null, 1) ? 'forbidden', 'a plain member added a step';
  assert public.app_program_add_game_audited(lead, program, 'unknown', 'Нет такой', 1) ? 'validationError', 'an unknown game was added';
  assert (select count(*) from public.audit_log where action = 'task.create' and team_id = team) = 3, 'a refused step was journaled';

  -- 4. Renaming is a line; other changes are not.
  result := public.app_update_program_audited(lead, program, '{"title": "Новый старт"}', false);
  assert result->'data'->>'title' = 'Новый старт', 'program not renamed: ' || result;
  select * into entry from public.audit_log where action = 'program.rename' and target_id = program::text;
  assert entry.target_label = 'Новый старт' and entry.details = jsonb_build_object('name', jsonb_build_array('Старт', 'Новый старт')), 'rename line wrong';
  result := public.app_update_program_audited(lead, program, '{"isActive": false, "title": "Новый старт"}', false);
  assert (select count(*) from public.audit_log where action = 'program.rename') = 1, 'a change without a new name was journaled';
  failed := false;
  begin perform public.app_update_program_audited(broken, program, '{"title": "Без следа"}', false); exception when check_violation then failed := true; end;
  assert failed and (select title from public.task_programs where id = program) = 'Новый старт', 'renamed without its journal line';

  -- 5. Stars given and taken back.
  result := public.app_star_award_audited(guide, alice, team, 'classic', 2, 'За помощь новичкам');
  award := (result->>'id')::uuid;
  assert result->'mentor'->>'name' = 'Наставник' and (result->>'stars')::int = 2, 'award not returned as the site shows it: ' || result;
  select * into entry from public.audit_log where action = 'star.award' and target_id = alice::text;
  assert entry.actor_id = mentor and entry.target_label = 'Алия Бекова' and entry.details = '{"kind": "classic", "stars": 2}', 'award line wrong: ' || entry.details;
  failed := false;
  begin perform public.app_star_award_audited(jsonb_build_object('id', mentor, 'name', 'Наставник', 'role', 'robot'), alice, team, 'premium', 5, '');
  exception when check_violation then failed := true; end;
  assert failed and (select count(*) from public.star_awards where user_id = alice) = 1, 'stars given without their journal line';
  assert not (public.app_star_revoke_audited(lead, award, other)->>'deleted')::boolean, 'another team took the stars back';
  assert (public.app_star_revoke_audited(lead, award, team)->>'deleted')::boolean, 'stars not taken back';
  select * into entry from public.audit_log where action = 'star.revoke' and target_id = award::text;
  assert entry.target_label = 'Алия Бекова' and entry.team_id = team and entry.details = '{"stars": 2}', 'revoke line wrong';
  assert (select count(*) from public.audit_log where action = 'star.revoke') = 1, 'a refused revoke was journaled';

  -- 6. A join request accepted by the leader.
  insert into public.team_join_requests(id, user_id, team_id) values (request, candidate, team);
  assert public.app_review_join_request_audited(jsonb_build_object('id', outsider, 'name', 'Чужой', 'role', 'admin'), request, 'approved', false) ? 'forbidden',
    'another team accepted the request';
  result := public.app_review_join_request_audited(lead, request, 'approved', false);
  assert (result->>'processed')::boolean and (select team_id from public.users where id = candidate) = team, 'request not accepted: ' || result;
  select * into entry from public.audit_log where target_id = request::text;
  assert entry.action = 'request.approve' and entry.target_label = 'Новичок' and entry.team_id = team, 'request line wrong';
  assert (select count(*) from public.audit_log where target_id = request::text) = 1, 'a refused request was journaled';

  -- 7. Reviews (отзывы): a mentor removing one is a line, the author removing their own is not.
  perform public.app_review_save(alice, review, 4, 'Мне нравится наша команда!', '[]'::jsonb);
  result := public.app_review_delete_audited(guide, review, false);
  assert (result->>'deleted')::boolean, 'mentor could not remove the review: ' || result;
  select * into entry from public.audit_log where action = 'review.delete' and target_id = review::text;
  assert entry.actor_id = mentor and entry.target_label = 'Алия Бекова' and entry.team_id = team and entry.details = '{"rating": 4}', 'review line wrong';
  review := gen_random_uuid();
  perform public.app_review_save(alice, review, 5, 'Второй отзыв о команде.', '[]'::jsonb);
  assert (public.app_review_delete_audited(jsonb_build_object('id', alice, 'name', 'Алия Бекова', 'role', 'member'), review, false)->>'deleted')::boolean, 'author could not remove';
  assert not exists(select 1 from public.audit_log where target_id = review::text), 'the author removing their own review was journaled';

  -- 8. Deleting an announcement, a task and a program: never in another team; the line keeps the name.
  insert into public.announcements(id, team_id, author_id, title, content) values (notice, team, leader, 'Встреча в пятницу', 'В 19:00');
  assert not (public.app_announcement_delete_audited(lead, notice, other)->>'deleted')::boolean, 'another team deleted the announcement';
  failed := false;
  begin perform public.app_announcement_delete_audited(broken, notice, team); exception when check_violation then failed := true; end;
  assert failed and exists(select 1 from public.announcements where id = notice), 'announcement deleted without its journal line';
  assert (public.app_announcement_delete_audited(lead, notice, team)->>'deleted')::boolean, 'announcement not deleted';
  assert (select target_label = 'Встреча в пятницу' and team_id = team from public.audit_log where action = 'announcement.delete' and target_id = notice::text), 'announcement line wrong';

  assert not (public.app_task_delete_audited(lead, task_id, other)->>'deleted')::boolean, 'another team deleted the task';
  failed := false;
  begin perform public.app_task_delete_audited(broken, task_id, team); exception when check_violation then failed := true; end;
  assert failed and exists(select 1 from public.tasks where id = task_id), 'task deleted without its journal line';
  assert (public.app_task_delete_audited(ceo, task_id, null)->>'deleted')::boolean, 'the CEO could not delete the task';
  select * into entry from public.audit_log where action = 'task.delete' and target_id = task_id::text;
  assert entry.actor_name = 'CEO' and entry.actor_role = 'ceo' and entry.target_label = 'Рассказ о себе' and entry.team_id = team, 'task delete line wrong';

  assert (public.app_program_delete_audited(lead, program, team)->>'deleted')::boolean, 'program not deleted';
  assert not exists(select 1 from public.tasks where program_id = program), 'program steps stayed';
  assert (select target_label = 'Новый старт' from public.audit_log where action = 'program.delete' and target_id = program::text), 'program delete line wrong';
  assert not (public.app_program_delete_audited(lead, program, team)->>'deleted')::boolean
    and (select count(*) from public.audit_log where action = 'program.delete') = 1, 'a second deletion was journaled';

  -- 9. Teams (the CEO): create, rename, switch off and on, deactivate.
  failed := false;
  begin perform public.app_team_create_audited(jsonb_build_object('id', null, 'name', 'CEO', 'role', 'robot'), 'Без следа', '', true);
  exception when check_violation then failed := true; end;
  assert failed and not exists(select 1 from public.teams where name = 'Без следа'), 'team created without its journal line';
  result := public.app_team_create_audited(ceo, '  Команда В  ', ' Описание ', null);
  new_team := (result->>'id')::uuid;
  assert result->>'name' = 'Команда В' and result->>'description' = 'Описание' and (result->>'is_active')::boolean, 'team not created: ' || result;
  assert (select target_label = 'Команда В' and team_id = new_team from public.audit_log where action = 'team.create' and target_id = new_team::text), 'team create line wrong';

  result := public.app_team_update_audited(ceo, new_team, '{"name": "Команда Г"}');
  assert result->'data'->>'name' = 'Команда Г', 'team not renamed: ' || result;
  select * into entry from public.audit_log where action = 'team.update' and target_id = new_team::text;
  assert entry.target_label = 'Команда Г' and entry.details = jsonb_build_object('name', jsonb_build_array('Команда В', 'Команда Г')), 'team update line wrong';
  result := public.app_team_update_audited(ceo, new_team, '{"is_active": false}');
  assert (select count(*) from public.audit_log where action = 'team.update' and target_id = new_team::text) = 1, 'switching off was also a rename';
  assert exists(select 1 from public.audit_log where action = 'team.disable' and target_id = new_team::text), 'switching off not journaled';
  result := public.app_team_update_audited(ceo, new_team, '{"is_active": true, "description": "Новое описание"}');
  assert (select count(*) from public.audit_log where action = 'team.update' and target_id = new_team::text and details = '{}') = 1, 'new description not journaled';
  assert exists(select 1 from public.audit_log where action = 'team.enable' and target_id = new_team::text), 'switching on not journaled';
  select count(*) into lines from public.audit_log where target_id = new_team::text;
  result := public.app_team_update_audited(ceo, new_team, '{"name": "Команда Г", "description": "Новое описание", "is_active": true}');
  assert (select count(*) from public.audit_log where target_id = new_team::text) = lines, 'an unchanged team was journaled';
  assert public.app_team_update_audited(ceo, gen_random_uuid(), '{"name": "Нет"}') ? 'notFound', 'missing team not reported';

  assert (public.app_team_disable_audited(ceo, new_team)->>'disabled')::boolean, 'team not deactivated';
  assert not (select is_active from public.teams where id = new_team), 'team still active';
  assert not (public.app_team_disable_audited(ceo, new_team)->>'disabled')::boolean
    and (select count(*) from public.audit_log where action = 'team.disable' and target_id = new_team::text) = 2, 'deactivating an inactive team was journaled';

  -- 10. Only the server may call these functions.
  assert not has_function_privilege('authenticated', 'public.app_task_create_audited(jsonb,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.app_team_update_audited(jsonb,uuid,jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.app_star_award_audited(jsonb,uuid,uuid,text,integer,text)', 'execute')
    and has_function_privilege('service_role', 'public.app_review_delete_audited(jsonb,uuid,boolean)', 'execute'), 'function rights wrong';
end $$;
rollback;
