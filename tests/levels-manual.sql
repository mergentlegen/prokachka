\set ON_ERROR_STOP on
-- 20261142: levels only by hand. Miles never move a participant up; a mentor still moves them with «Перевести на 2».
begin;
do $$
declare team uuid:=gen_random_uuid(); admin_id uuid:=gen_random_uuid(); mentor uuid:=gen_random_uuid(); member uuid:=gen_random_uuid();
  t1 uuid:=gen_random_uuid(); t2 uuid:=gen_random_uuid(); t3 uuid:=gen_random_uuid();
begin
  insert into teams(id,name) values(team,'levels-manual-'||team);
  insert into users(id,name,first_name,last_name,email,login,password_hash,role,team_id,can_review) values
    (admin_id,'Admin','Admin','Test',admin_id||'@test.invalid',admin_id::text,'test','admin',team,false),
    (mentor,'Mentor','Mentor','Test',mentor||'@test.invalid',mentor::text,'test','member',team,true),
    (member,'Member','Member','Test',member||'@test.invalid',member::text,'test','member',team,false);
  update users set parent_user_id=mentor where id=member;
  insert into tasks(id,title,description,team_id,max_points) values(t1,'A','a',team,60),(t2,'B','b',team,60),(t3,'C','c',team,60);

  -- 180 miles on level 1, works and a review: still level 1, no congratulation.
  insert into submissions(user_id,task_id,status,points,media_type,answer_text) values(member,t1,'accepted',60,'text','a'),(member,t2,'accepted',60,'text','b');
  insert into submissions(user_id,task_id,status,points,media_type,answer_text) values(member,t3,'pending',0,'text','c');
  update submissions set status='accepted', points=60 where user_id=member and task_id=t3;
  insert into reviews(user_id,body,rating) values(member,'A review of ten letters or more.',5);
  if app_member_level(member)<>1 then raise exception 'Moved up automatically'; end if;
  if exists(select 1 from member_levels where user_id=member) then raise exception 'A level row appeared by itself'; end if;
  if exists(select 1 from telegram_notification_jobs where kind='level-up' and (recipient_id=member or payload->>'memberId'=member::text)) then raise exception 'Congratulation without a move'; end if;
  if app_check_member_level(member)<>1 then raise exception 'The check moved the participant'; end if;
  if app_check_member_level(admin_id) is not null then raise exception 'The check answers for a non-participant'; end if;

  -- By hand it still works, with the congratulation.
  if (app_set_member_level(admin_id,member,2::smallint)->>'level')::int<>2 then raise exception 'Could not move up by hand'; end if;
  if app_member_level(member)<>2 then raise exception 'Hand move lost'; end if;
  if not exists(select 1 from telegram_notification_jobs where kind='level-up' and recipient_id=member) then raise exception 'No congratulation for the hand move'; end if;
  if (app_set_member_level(admin_id,member,1::smallint)->>'level')::int<>1 then raise exception 'Could not return to level 1'; end if;

  if has_function_privilege('authenticated','public.app_check_member_level(uuid,interval)','execute')
    or has_function_privilege('anon','public.app_check_member_level(uuid,interval)','execute') then raise exception 'Browser can run the level check'; end if;
end $$;
rollback;
