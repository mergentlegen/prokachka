-- The journal line is written in the same transaction as the action it describes, for the actions that matter most:
-- a level change, role/team access, network rights, deleting a person, deleting a team. Before, the server did the
-- action and then wrote the journal in a second request: a failure in between left the action without a trace.
-- Now either both happen or neither does. The old functions stay as they were, so the running site keeps working
-- until the new code is deployed.
begin;

-- One journal line inside the caller's transaction. An error here (a broken entry, a full table) undoes the action.
-- p_actor = {"id": uuid or null for the CEO login, "name": text, "role": "ceo"|"admin"|"member"}.
create or replace function public.app_audit_write(p_actor jsonb, p_action text, p_target_id text, p_target_label text,
  p_team_id uuid, p_details jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_actor is null or jsonb_typeof(p_actor) <> 'object' or coalesce(p_actor->>'role', '') = '' then
    raise exception 'The journal needs the person who acted';
  end if;
  perform public.app_record_audit((p_actor->>'id')::uuid, p_actor->>'name', p_actor->>'role', p_action, p_target_id,
    p_target_label, p_team_id, coalesce(p_details, '{}'::jsonb));
end $$;

-- «Перевести на уровень» / «Вернуть на уровень».
create or replace function public.app_set_member_level_audited(p_actor jsonb, p_user uuid, p_level smallint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; member public.users%rowtype;
begin
  result := public.app_set_member_level((p_actor->>'id')::uuid, p_user, p_level);
  if result ? 'level' then
    select * into member from public.users where id = p_user;
    perform public.app_audit_write(p_actor, 'user.level', p_user::text, coalesce(member.name, ''), member.team_id,
      jsonb_build_object('level', (result->>'level')::int));
  end if;
  return result;
end $$;

-- The team leader's network: who checks work, who publishes, whose branch a person is in.
create or replace function public.app_update_network_user_audited(p_actor jsonb, p_target uuid, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare before public.users%rowtype; result jsonb; saved jsonb; details jsonb := '{}'::jsonb; next_parent uuid;
begin
  -- The same lock app_update_network_user takes, taken first so the «before» picture cannot change under us.
  perform pg_advisory_xact_lock(20260917, 1);
  select * into before from public.users where id = p_target for update;
  result := public.app_update_network_user((p_actor->>'id')::uuid, p_target, p_patch);
  if not (result ? 'data') or before.id is null then return result; end if;
  saved := result->'data';
  if p_patch ? 'can_review' and (saved->>'can_review')::boolean is distinct from before.can_review then
    details := details || jsonb_build_object('canReview', (saved->>'can_review')::boolean);
  end if;
  if p_patch ? 'can_publish_tasks' and (saved->>'can_publish_tasks')::boolean is distinct from before.can_publish_tasks then
    details := details || jsonb_build_object('canPublishTasks', (saved->>'can_publish_tasks')::boolean);
  end if;
  next_parent := (saved->>'parent_user_id')::uuid;
  if next_parent is distinct from before.parent_user_id then
    details := details || jsonb_build_object('parent', jsonb_build_array(
      (select name from public.users where id = before.parent_user_id), (select name from public.users where id = next_parent)));
  end if;
  if details <> '{}'::jsonb then
    perform public.app_audit_write(p_actor, 'user.network', p_target::text, before.name, before.team_id, details);
  end if;
  return result;
end $$;

-- The CEO gives a person the role of participant or team leader and puts them into a team (or out of every team).
-- p_team_given = false leaves the team as it is. Same rules as the server had: a new team starts a new «joined» date
-- and drops the branch; a leader loses the participant rights and the branch.
create or replace function public.app_update_user_access_audited(p_actor jsonb, p_target uuid, p_role text,
  p_team_given boolean, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare before public.users%rowtype; saved public.users%rowtype; details jsonb := '{}'::jsonb;
begin
  if p_role is null or p_role not in ('admin', 'member') then
    return jsonb_build_object('validationError', 'Можно назначить только участника или наставника.');
  end if;
  select * into before from public.users where id = p_target for update;
  if not found then return jsonb_build_object('notFound', true); end if;
  update public.users set
    role = p_role::public.user_role,
    team_id = case when p_team_given then p_team else team_id end,
    team_joined_at = case
      when not p_team_given then team_joined_at
      when p_team is null then null
      when before.team_id = p_team and before.team_joined_at is not null then before.team_joined_at
      else now() end,
    parent_user_id = case when p_role = 'admin' or (p_team_given and before.team_id is distinct from p_team) then null else parent_user_id end,
    can_review = case when p_role = 'admin' then false else can_review end,
    can_publish_tasks = case when p_role = 'admin' then false else can_publish_tasks end,
    can_invite_members = case when p_role = 'admin' then false else can_invite_members end
    where id = p_target returning * into saved;
  if before.role is distinct from saved.role then details := details || jsonb_build_object('role', jsonb_build_array(before.role, saved.role)); end if;
  if before.team_id is distinct from saved.team_id then
    details := details || jsonb_build_object('team', jsonb_build_array(
      (select name from public.teams where id = before.team_id), (select name from public.teams where id = saved.team_id)));
  end if;
  if details <> '{}'::jsonb then
    perform public.app_audit_write(p_actor, 'user.access', p_target::text, before.name, coalesce(saved.team_id, before.team_id), details);
  end if;
  return jsonb_build_object('data', jsonb_build_object(
    'id', saved.id, 'name', saved.name, 'avatar_path', saved.avatar_path, 'login', saved.login, 'role', saved.role,
    'team_id', saved.team_id, 'team_joined_at', saved.team_joined_at, 'parent_user_id', saved.parent_user_id,
    'can_review', saved.can_review, 'can_publish_tasks', saved.can_publish_tasks, 'can_invite_members', saved.can_invite_members,
    'created_at', saved.created_at));
end $$;

-- Deleting a person for good (the CEO). The journal keeps the name and role after the account is gone.
create or replace function public.app_delete_user_audited(p_actor jsonb, p_target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare before public.users%rowtype; result jsonb;
begin
  select * into before from public.users where id = p_target;
  result := public.app_delete_user(p_target, false);
  if coalesce((result->>'deleted')::boolean, false) then
    perform public.app_audit_write(p_actor, 'user.delete', p_target::text, before.name, null, jsonb_build_object('role', before.role));
  end if;
  return result;
end $$;

-- Deleting a team for good (the CEO).
create or replace function public.app_delete_team_audited(p_actor jsonb, p_team uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare label text;
begin
  delete from public.teams where id = p_team returning name into label;
  if found then perform public.app_audit_write(p_actor, 'team.delete', p_team::text, label, null, '{}'::jsonb); end if;
  return jsonb_build_object('deleted', found);
end $$;

revoke all on function public.app_audit_write(jsonb,text,text,text,uuid,jsonb),
  public.app_set_member_level_audited(jsonb,uuid,smallint), public.app_update_network_user_audited(jsonb,uuid,jsonb),
  public.app_update_user_access_audited(jsonb,uuid,text,boolean,uuid), public.app_delete_user_audited(jsonb,uuid),
  public.app_delete_team_audited(jsonb,uuid) from public, anon, authenticated;
grant execute on function public.app_audit_write(jsonb,text,text,text,uuid,jsonb),
  public.app_set_member_level_audited(jsonb,uuid,smallint), public.app_update_network_user_audited(jsonb,uuid,jsonb),
  public.app_update_user_access_audited(jsonb,uuid,text,boolean,uuid), public.app_delete_user_audited(jsonb,uuid),
  public.app_delete_team_audited(jsonb,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
