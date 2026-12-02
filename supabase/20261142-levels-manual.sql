-- Levels only by hand for now (the user's decision 2026-12-02): no automatic move from level 1 to level 2 at 100 miles.
-- The team is still deciding what will open level 2 (a test or a voice message); until then a mentor moves a participant
-- with «Перевести на 2» (app_set_member_level, unchanged). The triggers on works and reviews stay and only read the level.
-- Apply once to an existing database after 20261141; bootstrap.sql includes it for new ones. Running it again changes nothing.
begin;

create or replace function public.app_check_member_level(p_user uuid, p_delay interval default '0 seconds')
returns smallint language plpgsql stable security definer set search_path = public as $$
declare member public.users%rowtype;
begin
  select * into member from public.users where id = p_user;
  if member.id is null or member.role <> 'member' then return null; end if;
  -- No automatic level: miles no longer move anyone up.
  return public.app_member_level(p_user);
end $$;

revoke all on function public.app_check_member_level(uuid, interval) from public, anon, authenticated;
grant execute on function public.app_check_member_level(uuid, interval) to service_role;
notify pgrst, 'reload schema';
commit;
