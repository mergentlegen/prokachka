-- Run on a disposable database after bootstrap and 20261146. Every fixture is rolled back.
begin;
do $$
#variable_conflict use_variable
declare
  team uuid := gen_random_uuid(); member uuid := gen_random_uuid();
  old_due uuid := gen_random_uuid(); old_failed uuid := gen_random_uuid(); fresh uuid := gen_random_uuid();
  old_sent uuid := gen_random_uuid(); old_cancelled uuid := gen_random_uuid(); old_locked uuid := gen_random_uuid();
  old_later uuid := gen_random_uuid();
  result integer; refused boolean := false;
begin
  insert into public.teams(id,name) values(team, 'stale-' || team);
  -- A participant who never linked Telegram: the bot never claims notifications for them.
  insert into public.users(id,name,first_name,last_name,email,login,password_hash,role,team_id) values
    (member,'Member','Team','Member',member || '@test.invalid',member::text,'test','member',team);
  insert into public.telegram_notification_jobs(id,recipient_id,kind,created_at,available_at,delivered_at,cancelled_at,locked_until,last_error) values
    (old_due,       member,'permissions',now() - interval '8 days',now() - interval '8 days',null,null,null,null),
    (old_failed,    member,'permissions',now() - interval '8 days',now() - interval '1 hour',null,null,null,'Forbidden: fixture'),
    (fresh,         member,'permissions',now() - interval '6 days',now() - interval '6 days',null,null,null,null),
    (old_sent,      member,'permissions',now() - interval '8 days',now() - interval '8 days',now() - interval '8 days',null,null,null),
    (old_cancelled, member,'permissions',now() - interval '8 days',now() - interval '8 days',null,'2026-01-01 00:00+00',null,null),
    (old_locked,    member,'permissions',now() - interval '8 days',now() - interval '8 days',null,null,now() + interval '1 minute',null),
    (old_later,     member,'permissions',now() - interval '8 days',now() + interval '1 hour',null,null,null,null);

  result := public.app_cancel_stale_telegram_jobs(7);
  assert result >= 2, 'two stale notifications were expected to be cancelled, got ' || result;
  assert (select cancelled_at is not null and locked_until is null and last_error = 'Not delivered within 7 days' from public.telegram_notification_jobs where id = old_due),
    'a week-old unsent notification is cancelled with a reason';
  assert (select cancelled_at is not null and last_error = 'Forbidden: fixture' from public.telegram_notification_jobs where id = old_failed),
    'a week-old notification that kept failing is cancelled and keeps its last error';
  assert (select cancelled_at is null from public.telegram_notification_jobs where id = fresh), 'a six-day-old notification waits';
  assert (select cancelled_at is null and delivered_at is not null from public.telegram_notification_jobs where id = old_sent), 'a sent notification is not touched';
  assert (select cancelled_at = '2026-01-01 00:00+00' from public.telegram_notification_jobs where id = old_cancelled), 'an already cancelled notification keeps its time';
  assert (select cancelled_at is null from public.telegram_notification_jobs where id = old_locked), 'a notification being sent right now is not cancelled';
  assert (select cancelled_at is null from public.telegram_notification_jobs where id = old_later), 'a notification scheduled for later waits for its time';

  perform public.app_cancel_stale_telegram_jobs(7);
  assert not exists (select 1 from public.telegram_notification_jobs where id in (fresh, old_locked, old_later) and cancelled_at is not null),
    'a second run leaves the waiting ones alone';

  begin
    perform public.app_cancel_stale_telegram_jobs(0);
  exception when sqlstate '22023' then refused := true;
  end;
  assert refused, 'zero days would cancel everything at once and must be refused';

  assert not has_function_privilege('anon', 'public.app_cancel_stale_telegram_jobs(integer)', 'execute'), 'anon cannot cancel notifications';
  assert not has_function_privilege('authenticated', 'public.app_cancel_stale_telegram_jobs(integer)', 'execute'), 'a signed-in visitor cannot cancel notifications';
  assert has_function_privilege('service_role', 'public.app_cancel_stale_telegram_jobs(integer)', 'execute'), 'the server can cancel notifications';
end $$;
rollback;
