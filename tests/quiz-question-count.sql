-- Run on a disposable database after bootstrap. Every fixture is rolled back.
begin;
do $$
#variable_conflict use_variable
declare
  team uuid := gen_random_uuid(); leader uuid := gen_random_uuid(); v_task uuid := gen_random_uuid();
begin
  insert into public.teams(id,name) values(team, 'count-' || team);
  insert into public.users(id,name,first_name,last_name,email,login,password_hash,role,team_id) values
    (leader,'Leader','Team','Leader',leader || '@test.invalid',leader::text,'test','admin',team);
  insert into public.tasks(id,title,description,team_id,max_points,publisher_id) values (v_task,'Quiz task','Answer',team,10,leader);

  assert (select is_generated = 'ALWAYS' from information_schema.columns where table_schema = 'public' and table_name = 'task_quizzes' and column_name = 'question_count'),
    'question_count is not a generated column';
  assert public.app_task_quiz_save(leader, v_task, '[{"id":"q1","kind":"single","prompt":"Сколько?","options":["1","2"],"correct":[1]},{"id":"q2","kind":"text","prompt":"Почему?"}]') ? 'data', 'save failed';
  assert (select question_count = 2 from public.task_quizzes where task_id = v_task), 'count after save';
  assert public.app_task_quiz_save(leader, v_task, '[{"id":"q1","kind":"text","prompt":"Одно"}]') ? 'data', 'second save failed';
  assert (select question_count = 1 from public.task_quizzes where task_id = v_task), 'count follows the questions';
end $$;
rollback;
