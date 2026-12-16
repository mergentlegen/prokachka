-- Run on a disposable database after bootstrap and every migration. Every fixture is rolled back.
-- One story of a participant's miles from the first answer to the rating, through the same database functions the site
-- and the Telegram bot call: a work sent through the bot, returned, sent again, accepted, re-graded; a mentor's
-- «засчитать»; a test checked by itself; a program step; a ready game; a review (отзыв); stars; lowering a task's
-- miles; deleting a task. After every step the rating (app_ranking — the only source of miles on the site) must show
-- exactly the expected total: nothing counted twice, nothing lost, nothing leaking into another team.
begin;
do $$
#variable_conflict use_variable
declare
  team uuid := gen_random_uuid(); other_team uuid := gen_random_uuid();
  leader uuid := gen_random_uuid(); alice uuid := gen_random_uuid(); bob uuid := gen_random_uuid(); carol uuid := gen_random_uuid();
  work_task uuid := gen_random_uuid(); quiz_task uuid := gen_random_uuid();
  program uuid := gen_random_uuid(); step1 uuid := gen_random_uuid(); step2 uuid := gen_random_uuid();
  game_task uuid; review_id uuid; work_id uuid; first_work uuid; quiz_id uuid;
  test_only jsonb := '[{"id":"q1","kind":"single","prompt":"Сколько?","options":["1","2"],"correct":[1]},
    {"id":"q2","kind":"multiple","prompt":"Какие?","options":["А","Б","В"],"correct":[0,2]}]';
  right_answers jsonb := '{"q1":{"choice":[1]},"q2":{"choice":[0,2]}}';
  route_answers jsonb := jsonb_build_object('study',jsonb_build_array(true,true),'studyTime','по утрам','dream','Дом для семьи','sum',1200000,'currency','₸',
    'hook','💰 Найду деньги на старт','gameAnswers',jsonb_build_array(1,0,0,1,0,1,0),'flipOpen',true,
    'quizAnswers',jsonb_build_array(1,0,1,1,2),'station','💵 Первый доход — за 14 дней','names',jsonb_build_array('Алия','Бек','Саша'));
  result jsonb; i integer; version integer;
begin
  insert into public.teams(id,name) values(team, 'rewards-' || team), (other_team, 'rewards-other-' || other_team);
  insert into public.users(id,name,first_name,last_name,email,login,password_hash,role,team_id,telegram_id) values
    (leader,'Leader','Team','Leader',leader || '@test.invalid',leader::text,'test','admin',team,'9810000001'),
    (alice,'Alice','Alice','Member',alice || '@test.invalid',alice::text,'test','member',team,'9810000002'),
    (bob,'Bob','Bob','Member',bob || '@test.invalid',bob::text,'test','member',team,'9810000003'),
    (carol,'Carol','Carol','Other',carol || '@test.invalid',carol::text,'test','member',other_team,'9810000004');
  update public.users set parent_user_id = leader where id in (alice, bob);
  insert into public.tasks(id,title,description,team_id,max_points,publisher_id,level) values
    (work_task,'Рассказ о себе','Напишите о себе',team,10,leader,1),
    (quiz_task,'Короткий тест','Ответьте на вопросы',team,5,leader,1);
  perform public.app_task_quiz_save(leader, quiz_task, test_only);
  insert into public.task_programs(id, team_id, title, deadline_hours, publisher_id) values (program, team, 'Старт', 48, leader);
  insert into public.tasks(id,title,description,team_id,max_points,publication_type,program_id,position,publisher_id,deadline_hours) values
    (step1,'Шаг 1','Первый шаг',team,3,'sequential',program,1,leader,48),
    (step2,'Шаг 2','Второй шаг',team,4,'sequential',program,2,leader,48);
  if not exists (select 1 from public.member_program_progress where user_id = alice and program_id = program) then
    insert into public.member_program_progress(user_id, program_id, current_task_id, unlocked_at, due_at, status)
      values (alice, program, step1, now(), now() + interval '48 hours', 'active');
  end if;
  assert (select current_task_id = step1 and status = 'active' from public.member_program_progress where user_id = alice and program_id = program),
    'the program does not start on step 1';
  result := public.app_create_program(jsonb_build_object('teamId',team,'publisherId',leader,'title','Мечта → маршрут','templateKey','dream-route','deadlineHours',720,
    'tasks',jsonb_build_array(jsonb_build_object('title','Мечта → маршрут','description','Учебный маршрут','maxPoints',10,'publicationType','evergreen','interactiveKind','dream-route'))));
  game_task := (result->'tasks'->0->>'id')::uuid;
  assert game_task is not null, 'the ready game was not published: ' || result::text;

  -- The rating starts at zero for everyone.
  assert (select coalesce(sum(points), 0) from public.app_ranking(team, 'points')) = 0, 'miles before any work';

  -- 1. A work sent through the Telegram bot waits for the mentor and brings nothing yet.
  insert into public.telegram_submission_sessions(token_hash,user_id,task_id,telegram_id,expires_at) values('rewards-1-' || alice, alice, work_task, '9810000002', now() + interval '30 minutes');
  result := public.tg_begin_submission('rewards-1-' || alice, '9810000002', 100);
  assert not (result ? 'validationError'), 'the bot refused a new work: ' || result::text;
  result := public.tg_submit_answer('9810000002','9810000002',101,9810000101,'text','Меня зовут Алиса, я работаю учителем.',null);
  assert not (result ? 'validationError'), 'the bot did not take the answer: ' || result::text;
  select id into first_work from public.submissions where user_id = alice and task_id = work_task;
  assert (select status = 'pending' from public.submissions where id = first_work), 'the work is not waiting for the mentor';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 0, 'a waiting work brought miles';
  -- While it waits, the same task cannot be sent again.
  insert into public.telegram_submission_sessions(token_hash,user_id,task_id,telegram_id,expires_at) values('rewards-2-' || alice, alice, work_task, '9810000002', now() + interval '30 minutes');
  assert public.tg_begin_submission('rewards-2-' || alice, '9810000002', 110) ? 'validationError', 'a second work was opened while the first one waits';

  -- 2. Returned for changes: still nothing.
  version := (select review_version from public.submissions where id = first_work);
  result := public.app_feedback_review_submission(first_work, leader, false, 'revision', 0, 'Добавьте, почему вы пришли в команду.', version);
  assert result ? 'data', 'the mentor could not return the work: ' || result::text;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 0, 'a returned work brought miles';

  -- 3. Sent again through the bot and accepted with more miles than the task is worth: capped at the task's 10.
  insert into public.telegram_submission_sessions(token_hash,user_id,task_id,telegram_id,expires_at) values('rewards-3-' || alice, alice, work_task, '9810000002', now() + interval '30 minutes');
  result := public.tg_begin_submission('rewards-3-' || alice, '9810000002', 120);
  assert not (result ? 'validationError'), 'the bot refused the corrected work: ' || result::text;
  result := public.tg_submit_answer('9810000002','9810000002',121,9810000121,'text','Меня зовут Алиса. Пришла, чтобы путешествовать с семьёй.',null);
  assert not (result ? 'validationError'), 'the bot did not take the corrected answer: ' || result::text;
  select id, review_version into work_id, version from public.submissions where user_id = alice and task_id = work_task and status = 'pending';
  assert work_id is not null, 'the corrected work is not waiting for the mentor';
  result := public.app_feedback_review_submission(work_id, leader, false, 'accepted', 50, 'Отлично!', version);
  assert result ? 'data', 'the mentor could not accept the work: ' || result::text;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 10, 'accepted work: expected 10 miles';
  assert (select count(*) from public.submissions where user_id = alice and task_id = work_task and status = 'accepted') = 1, 'two accepted works for one task';

  -- 4. A second mentor working from an old screen cannot change it; a fresh re-grade replaces the miles, never adds them.
  assert public.app_feedback_review_submission(work_id, leader, false, 'accepted', 3, 'Старый экран', version) ? 'validationError', 'a stale review was saved';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 10, 'a stale review changed miles';
  result := public.app_feedback_review_submission(work_id, leader, false, 'accepted', 7, 'Пересмотрел: 7 миль.', version + 1);
  assert result ? 'data', 'the re-grade failed: ' || result::text;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 7, 're-grade: expected 7 miles, not 17';
  assert (select e.points = 7 from public.feedback_events e join public.feedback_threads f on f.id = e.thread_id
    where f.member_user_id = alice and f.task_id = work_task and e.kind = 'review' order by e.seq desc limit 1),
    'the conversation shows another number than the rating';

  -- 5. An accepted task cannot be sent again through the bot.
  insert into public.telegram_submission_sessions(token_hash,user_id,task_id,telegram_id,expires_at) values('rewards-4-' || alice, alice, work_task, '9810000002', now() + interval '30 minutes');
  assert public.tg_begin_submission('rewards-4-' || alice, '9810000002', 130) ? 'validationError', 'an accepted task was opened again';

  -- 6. «Засчитать выполнение» by the mentor: once per task.
  result := public.app_mentor_record_submission(work_task, bob, leader, false, 9, 'Рассказал на встрече.');
  assert result ? 'data', 'the mentor could not record a completion: ' || result::text;
  assert public.app_mentor_record_submission(work_task, bob, leader, false, 9, 'Ещё раз') ? 'validationError', 'a completion was recorded twice';
  assert (select points from public.app_ranking(team, 'points') where id = bob) = 9, 'completion: expected 9 miles for Bob';

  -- 7. A test answered without mistakes is accepted at once; sending the same answers again changes nothing.
  insert into public.task_quiz_drafts(user_id, task_id, answers) values (alice, quiz_task, right_answers);
  result := public.app_task_quiz_submit(alice, quiz_task, 'Тест: 2 из 2 верно', 2, 2, right_answers);
  assert result ? 'data', 'the test was not saved: ' || result::text;
  quiz_id := (result->'data'->>'id')::uuid;
  result := public.app_task_quiz_submit(alice, quiz_task, 'Тест: 2 из 2 верно', 2, 2, right_answers);
  assert (select count(*) from public.submissions where user_id = alice and task_id = quiz_task) = 1, 'the test was saved twice';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 12, 'test: expected 7 + 5 = 12 miles';

  -- 8. A program step accepted by the mentor brings its miles and opens the next step.
  insert into public.telegram_submission_sessions(token_hash,user_id,task_id,telegram_id,expires_at) values('rewards-5-' || alice, alice, step1, '9810000002', now() + interval '30 minutes');
  result := public.tg_begin_submission('rewards-5-' || alice, '9810000002', 140);
  assert not (result ? 'validationError'), 'the bot refused the program step: ' || result::text;
  result := public.tg_submit_answer('9810000002','9810000002',141,9810000141,'text','Первый шаг сделан.',null);
  select id, review_version into work_id, version from public.submissions where user_id = alice and task_id = step1 and status = 'pending';
  result := public.app_feedback_review_submission(work_id, leader, false, 'accepted', 3, 'Хорошо', version);
  assert result ? 'data', 'the program step was not accepted: ' || result::text;
  assert (select current_task_id = step2 from public.member_program_progress where user_id = alice and program_id = program), 'the next step did not open';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 15, 'program step: expected 12 + 3 = 15 miles';

  -- 9. A ready game pays its miles once, however many times it is finished.
  result := public.app_dream_route(alice, game_task, 'start', 0, '{}');
  for i in 1..11 loop result := public.app_dream_route(alice, game_task, 'save', i, route_answers); end loop;
  result := public.app_dream_route(alice, game_task, 'complete', 0, '{}');
  assert (result->'submission'->>'points')::int = 10, 'the game did not pay: ' || result::text;
  result := public.app_dream_route(alice, game_task, 'complete', 0, '{}');
  assert (select count(*) from public.submissions where user_id = alice and task_id = game_task) = 1, 'the game paid twice';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 25, 'game: expected 15 + 10 = 25 miles';

  -- 10. A published review (отзыв) brings 1 mile; deleting it takes the mile back.
  -- The site picks the review's id before saving (its photos are stored under it).
  review_id := gen_random_uuid();
  result := public.app_review_save(alice, review_id, 5, 'Мне очень нравится наша команда!', '[]'::jsonb);
  assert result ? 'data', 'the review was not saved: ' || result::text;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 26, 'review: expected 26 miles';
  result := public.app_review_delete(alice, review_id, false);
  assert not (result ? 'validationError' or result ? 'forbidden'), 'the review was not deleted: ' || result::text;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 25, 'deleted review: expected 25 miles';

  -- 11. Stars are a separate rating and never turn into miles.
  insert into public.star_awards(user_id, team_id, mentor_id, award_kind, stars, comment) values (alice, team, leader, 'classic', 2, 'За помощь новичкам');
  assert (select points from public.app_ranking(team, 'stars') where id = alice) = 2, 'stars: expected 2';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 25, 'stars changed miles';

  -- 12. Lowering a task's miles lowers what was already given above the new price; raising it back gives nothing back.
  update public.tasks set max_points = 5 where id = work_task;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 23, 'lowered task: Alice expected 25 - 2 = 23 miles';
  assert (select points from public.app_ranking(team, 'points') where id = bob) = 5, 'lowered task: Bob expected 5 miles';
  update public.tasks set max_points = 10 where id = work_task;
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 23, 'raising the price gave miles back';

  -- 13. Deleting a task takes its miles away with its works.
  delete from public.tasks where id = quiz_task;
  assert not exists (select 1 from public.submissions where id = quiz_id), 'the deleted task left its work';
  assert (select points from public.app_ranking(team, 'points') where id = alice) = 18, 'deleted task: expected 23 - 5 = 18 miles';

  -- 14. The total is exactly the accepted works plus reviews, the whole-site rating agrees with the team rating,
  --     and another team sees none of it.
  assert (select points from public.app_ranking(team, 'points') where id = alice)
    = (select coalesce(sum(points), 0) from public.submissions where user_id = alice and status = 'accepted')
      + (select count(*) from public.reviews where user_id = alice), 'the rating is not the sum of accepted works';
  assert (select points from public.app_ranking(null, 'points') where id = alice) = 18, 'the whole-site rating differs from the team rating';
  assert not exists (select 1 from public.app_ranking(other_team, 'points') where id in (alice, bob)), 'another team sees these members';
  assert (select points from public.app_ranking(other_team, 'points') where id = carol) = 0, 'miles leaked into another team';
  assert not exists (select 1 from public.app_ranking(team, 'points') where id = leader), 'the team admin is listed in the rating';
end $$;
rollback;
