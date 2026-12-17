-- A Telegram notification that could not be sent for a week is no longer news. Most of them wait for a participant
-- who never linked Telegram: the queue keeps them, and the day the person links the bot they would receive every
-- old mentor reply at once. The delivery run now calls this function and cancels such notifications.
-- Only notifications already due count: a job scheduled for later (a submission time-out) waits for its time.
-- A job locked by a running delivery is left alone, so a message being sent right now is never cancelled under it.
-- Nothing old is changed or removed, so the running site keeps working until the new code is deployed.
begin;

create or replace function public.app_cancel_stale_telegram_jobs(p_days integer default 7)
returns integer language plpgsql security definer set search_path = '' as $$
declare cancelled integer;
begin
  if p_days is null or p_days < 1 then raise exception 'p_days must be at least 1' using errcode = '22023'; end if;
  update public.telegram_notification_jobs j
     set cancelled_at = now(), locked_until = null, last_error = coalesce(j.last_error, 'Not delivered within ' || p_days || ' days')
   where j.delivered_at is null and j.cancelled_at is null
     and j.created_at < now() - make_interval(days => p_days)
     and j.available_at <= now()
     and (j.locked_until is null or j.locked_until < now());
  get diagnostics cancelled = row_count;
  return cancelled;
end $$;

revoke all on function public.app_cancel_stale_telegram_jobs(integer) from public, anon, authenticated;
grant execute on function public.app_cancel_stale_telegram_jobs(integer) to service_role;

notify pgrst, 'reload schema';
commit;
