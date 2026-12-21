-- Review-only staging adapter. Do not apply to a production database.
-- After isolated review, explicitly grant EXECUTE in staging only.
begin;
-- Credential scopes are separate from the legacy pairing namespace.
create table portal_private.akunya_canonical_devices (
  digest bytea primary key check(octet_length(digest)=32),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_role text not null check(device_role in ('owner','it')),
  project_codes text[] not null check(cardinality(project_codes) between 1 and 50 and array_position(project_codes,null) is null),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table portal_private.akunya_canonical_invites (
  digest bytea primary key check(octet_length(digest)=32),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_role text not null check(device_role in ('owner','it')),
  project_codes text[] not null check(cardinality(project_codes) between 1 and 50 and array_position(project_codes,null) is null),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table portal_private.akunya_canonical_order (
  task_id uuid primary key references public.portal_tasks(id) on delete cascade,
  position integer not null check(position>=0)
);
create table portal_private.akunya_canonical_audit (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  request_id uuid,
  fingerprint bytea not null,
  actor_role text not null check(actor_role in ('admin','it')),
  action text not null,
  project_code text not null references public.portal_projects(code),
  task_id uuid references public.portal_tasks(id) on delete set null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  unique(user_id,request_id)
);
alter table portal_private.akunya_canonical_devices enable row level security;
alter table portal_private.akunya_canonical_invites enable row level security;
alter table portal_private.akunya_canonical_order enable row level security;
alter table portal_private.akunya_canonical_audit enable row level security;
revoke all on portal_private.akunya_canonical_devices, portal_private.akunya_canonical_invites, portal_private.akunya_canonical_order, portal_private.akunya_canonical_audit from public, anon, authenticated, service_role;
create index akunya_canonical_comment_counts on public.portal_events(task_id, id) where event_kind='comment';

create function portal_private.akunya_canonical_actions(p_role text,p_state text) returns text[]
language sql immutable set search_path='' as $fn$
  select case when p_role='admin' then array['comment','priority'] else array['comment'] end
    || case p_state
      when 'collected' then case when p_role='admin' then array['preparing'] else array[]::text[] end
      when 'preparing' then case when p_role='admin' then array['approval'] else array[]::text[] end
      when 'approval' then case when p_role='admin' then array['released'] else array[]::text[] end
      when 'released' then array['working']
      when 'working' then array['review']
      when 'changes' then array['working','review']
      when 'review' then case when p_role='admin' then array['done','changes'] else array[]::text[] end
      else array[]::text[] end
$fn$;
revoke all on function portal_private.akunya_canonical_actions(text,text) from public, anon, authenticated;

create function portal_private.akunya_canonical_card(t public.portal_tasks,p_role text)
returns jsonb language sql stable set search_path='' as $fn$
  select jsonb_build_object('id',t.id,'task_no',t.task_no,'project_code',t.project_code,
    'area',t.area,'title',t.title,'brief',t.brief,'acceptance',t.acceptance,
    'state',t.state,'priority',t.priority,'version',t.version,'review_at',t.review_at,
    'position',(select o.position from portal_private.akunya_canonical_order o where o.task_id=t.id),
    'comment_count',(select count(*) from public.portal_events e where e.task_id=t.id and e.event_kind='comment'),
    'actions',portal_private.akunya_canonical_actions(p_role,t.state))
$fn$;
revoke all on function portal_private.akunya_canonical_card(public.portal_tasks,text) from public, anon, authenticated;

-- Private issuance for an already authorized DB operator; never exposed as an RPC.
-- The operator verifies the recipient identity and private delivery channel before calling it.
create function portal_private.akunya_issue_canonical_invite(
  p_user_id uuid,p_device_role text,p_project_codes text[],p_minutes integer default 10
) returns text language plpgsql security invoker set search_path='' as $fn$
declare v_member_role text; v_invite text; v_distinct integer; v_memberships integer;
begin
  v_member_role:=case p_device_role when 'owner' then 'admin' when 'it' then 'it' end;
  if p_user_id is null or v_member_role is null or p_minutes is null or p_minutes not between 5 and 30
    or p_project_codes is null or array_ndims(p_project_codes) is distinct from 1
    or cardinality(p_project_codes) not between 1 and 50 or array_position(p_project_codes,null) is not null then
    raise exception 'Einladungsanfrage ungültig' using errcode='22023';
  end if;
  select count(distinct p.code) into v_distinct from unnest(p_project_codes) p(code);
  if v_distinct<>cardinality(p_project_codes) then raise exception 'Doppelte Projektfreigabe' using errcode='22023'; end if;
  select count(*) into v_memberships from (
    select m.project_code from portal_private.members m where m.user_id=p_user_id and m.role=v_member_role
      and m.project_code=any(p_project_codes) order by m.project_code for share
  ) s;
  if v_memberships<>cardinality(p_project_codes) then raise exception 'Projektfreigabe fehlt' using errcode='42501'; end if;
  v_invite:=encode(extensions.gen_random_bytes(16),'hex');
  insert into portal_private.akunya_canonical_invites(digest,user_id,device_role,project_codes,expires_at)
    values(extensions.digest(v_invite,'sha256'),p_user_id,p_device_role,p_project_codes,now()+make_interval(mins=>p_minutes));
  return v_invite;
end $fn$;
revoke all on function portal_private.akunya_issue_canonical_invite(uuid,text,text[],integer) from public, anon, authenticated, service_role;

create function public.akunya_canonical_v2(p_action text,p_code text,p_args jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  v_user uuid; v_device_role text; v_role text; v_project text; v_digest bytea; v_scope text[];
  v_invitation portal_private.akunya_canonical_invites; v_token text; v_memberships integer;
  v_ticket uuid; v_request uuid; v_fingerprint bytea; v_previous record;
  v_task public.portal_tasks; v_version integer; v_state text; v_text text;
  v_priority text; v_lane text; v_ids uuid[]; v_size integer; v_count integer;
  v_result jsonb; v_viz jsonb; v_events jsonb; v_projects jsonb; v_tasks jsonb;
begin
  if jsonb_typeof(p_args) is distinct from 'object' or octet_length(p_args::text)>50000 then
    raise exception 'Anfrage ungültig' using errcode='22023';
  end if;
  if p_action='pair' then
    if p_code is null or p_code !~ '^[0-9a-f]{32}$' or p_args<>'{}'::jsonb then
      raise exception 'Einladung ungültig' using errcode='42501';
    end if;
    v_digest:=extensions.digest(p_code,'sha256');
    select i.* into v_invitation from portal_private.akunya_canonical_invites i
      where i.digest=v_digest and i.expires_at>clock_timestamp() for update;
    if not found or v_invitation.expires_at<=clock_timestamp() then
      raise exception 'Einladung ungültig' using errcode='42501';
    end if;
    v_role:=case v_invitation.device_role when 'owner' then 'admin' when 'it' then 'it' end;
    select count(*) into v_memberships from (
      select m.project_code from portal_private.members m
        where m.user_id=v_invitation.user_id and m.role=v_role and m.project_code=any(v_invitation.project_codes)
        order by m.project_code for share
    ) s;
    if v_memberships<>cardinality(v_invitation.project_codes) then
      raise exception 'Einladung ungültig' using errcode='42501';
    end if;
    v_token:=encode(extensions.gen_random_bytes(32),'hex');
    insert into portal_private.akunya_canonical_devices(digest,user_id,device_role,project_codes,expires_at)
      values(extensions.digest(v_token,'sha256'),v_invitation.user_id,v_invitation.device_role,
        v_invitation.project_codes,now()+interval '90 days');
    delete from portal_private.akunya_canonical_invites where digest=v_digest;
    return jsonb_build_object('ok',true,'device',v_token);
  end if;
  if p_code is null or p_code !~ '^[0-9a-f]{64}$' then
    raise exception 'Gerät nicht freigegeben' using errcode='42501';
  end if;
  v_digest:=extensions.digest(p_code,'sha256');
  select d.user_id,d.device_role,d.project_codes into v_user,v_device_role,v_scope
    from portal_private.akunya_canonical_devices d where d.digest=v_digest and d.expires_at>now() for share of d;
  if not found then raise exception 'Gerät nicht freigegeben' using errcode='42501'; end if;
  v_role:=case v_device_role when 'owner' then 'admin' when 'it' then 'it' end;
  if v_role is null or not exists(select 1 from portal_private.members m where m.user_id=v_user and m.role=v_role and m.project_code=any(v_scope)) then
    raise exception 'Keine Projektfreigabe' using errcode='42501';
  end if;
  if p_action is null or p_action not in ('load','detail','state','review','requestChanges','comment','priority','order') then
    raise exception 'Aktion unbekannt' using errcode='22023';
  end if;
  if p_action='load' then
    select coalesce(jsonb_agg(jsonb_build_object('code',p.code,'name',p.name) order by p.name),'[]'::jsonb)
      into v_projects from public.portal_projects p join portal_private.members m on m.project_code=p.code
      where m.user_id=v_user and m.role=v_role and m.project_code=any(v_scope);
    select coalesce(jsonb_agg(portal_private.akunya_canonical_card(t,v_role) order by t.project_code,t.task_no),'[]'::jsonb)
      into v_tasks from public.portal_tasks t join portal_private.members m on m.project_code=t.project_code
      where m.user_id=v_user and m.role=v_role and m.project_code=any(v_scope)
        and (v_role='admin' or t.state in ('released','working','review','changes','done'));
    return jsonb_build_object('role',v_device_role,'projects',v_projects,'tasks',v_tasks);
  end if;

  if p_action='order' then
    v_project:=p_args->>'project_code';
  else
    v_ticket:=(p_args->>'id')::uuid;
    select t.project_code into v_project from public.portal_tasks t where t.id=v_ticket;
  end if;
  -- Hold the checked membership during the operation (revocation races fail closed).
  perform 1 from portal_private.members m where m.project_code=v_project and m.user_id=v_user and m.role=v_role and m.project_code=any(v_scope) for share;
  if not found then raise exception 'Aufgabe nicht zugänglich' using errcode='42501'; end if;

  if p_action='detail' then
    select t.* into v_task from public.portal_tasks t where t.id=v_ticket and t.project_code=v_project
      and (v_role='admin' or t.state in ('released','working','review','changes','done'));
    if not found then raise exception 'Aufgabe nicht zugänglich' using errcode='42501'; end if;
    select jsonb_build_object('before_png',v.before_png,'after_png',v.after_png,'addition',v.addition,
      'visual_kind',v.visual_kind,'reference_url',v.reference_url) into v_viz
      from public.portal_task_visuals v where v.task_id=v_ticket;
    select coalesce(jsonb_agg(jsonb_build_object('id',e.id::text,'event_kind',e.event_kind,
      'body',e.body,'actor_role',e.actor_role,'created_at',e.created_at) order by e.created_at,e.id),'[]'::jsonb)
      into v_events from public.portal_events e where e.task_id=v_ticket;
    return jsonb_build_object('task',portal_private.akunya_canonical_card(v_task,v_role),'visual',v_viz,'events',v_events);
  end if;

  -- Serialize this project's device mutations. Task row locks and versions also cooperate with the older portal.
  perform 1 from public.portal_projects p where p.code=v_project for no key update;
  v_request:=(p_args->>'mutation_id')::uuid;
  v_fingerprint:=extensions.digest(p_action||':'||p_args::text,'sha256');

  if p_action<>'order' then
    select t.* into v_task from public.portal_tasks t where t.id=v_ticket and t.project_code=v_project
      and (v_role='admin' or t.state in ('released','working','review','changes','done')) for update;
    if not found then raise exception 'Aufgabe nicht zugänglich' using errcode='42501'; end if;
  elsif v_role<>'admin' then
    raise exception 'Aktion nicht freigegeben' using errcode='42501';
  end if;

  if v_request is not null then
    select fingerprint,result into v_previous from portal_private.akunya_canonical_audit where user_id=v_user and request_id=v_request;
    if found then
      if v_previous.fingerprint is distinct from v_fingerprint then raise exception 'Anfrage-ID bereits verwendet' using errcode='22023'; end if;
      return v_previous.result;
    end if;
  end if;

  if p_action='order' then
    v_lane:=p_args->>'state';
    if v_lane is null or v_lane not in ('collected','preparing','approval','released','working','review','changes','done')
      or jsonb_typeof(p_args->'ids') is distinct from 'array' or jsonb_typeof(p_args->'versions') is distinct from 'object' then
      raise exception 'Reihenfolge ungültig' using errcode='22023';
    end if;
    v_size:=jsonb_array_length(p_args->'ids');
    if v_size<1 or v_size>500 then raise exception 'Reihenfolge ungültig' using errcode='22023'; end if;
    select array_agg(x.value::uuid order by x.ordinality),count(distinct x.value::uuid)
      into v_ids,v_count from jsonb_array_elements_text(p_args->'ids') with ordinality x(value,ordinality);
    if v_count<>v_size then raise exception 'Doppelte Aufgabe' using errcode='22023'; end if;
    perform t.id from public.portal_tasks t where t.project_code=v_project and t.state=v_lane order by t.id for update;
    select count(*) into v_count from public.portal_tasks t where t.project_code=v_project and t.state=v_lane;
    if v_count<>v_size or exists(select 1 from public.portal_tasks t where t.project_code=v_project and t.state=v_lane
      and (not(t.id=any(v_ids)) or (p_args->'versions'->>t.id::text) is distinct from t.version::text)) then
      raise exception 'Stand geändert. Bitte neu laden.' using errcode='40001';
    end if;
    insert into portal_private.akunya_canonical_order(task_id,position)
      select x.id,(x.idx-1)::integer from unnest(v_ids) with ordinality x(id,idx)
      on conflict(task_id) do update set position=excluded.position;
    update public.portal_tasks t set version=t.version+1,updated_at=now()
      where t.project_code=v_project and t.state=v_lane and t.id=any(v_ids);
    v_result:=jsonb_build_object('ok',true);
  else
    v_version:=(p_args->>'version')::integer;
    v_text:=btrim(coalesce(p_args->>'text',''));
    if char_length(v_text)>4000 then raise exception 'Kommentar zu lang' using errcode='22023'; end if;
    if p_action in ('state','review','requestChanges','priority') and v_task.version is distinct from v_version then
      raise exception 'Stand geändert. Bitte neu laden.' using errcode='40001';
    end if;
    if p_action='comment' then
      if char_length(v_text)<1 then raise exception 'Kommentar fehlt' using errcode='22023'; end if;
      v_version:=v_task.version;
    elsif p_action='priority' then
      if v_role<>'admin' then raise exception 'Aktion nicht freigegeben' using errcode='42501'; end if;
      v_priority:=p_args->>'priority';
      if v_priority is null or v_priority not in ('normal','high','urgent') then raise exception 'Priorität ungültig' using errcode='22023'; end if;
      update public.portal_tasks set priority=v_priority,version=version+1,updated_at=now()
        where id=v_ticket returning version into v_version;
    else
      v_state:=case p_action when 'review' then 'review' when 'requestChanges' then 'changes' else p_args->>'state' end;
      if v_state is null or v_state in ('comment','priority') or not(v_state=any(portal_private.akunya_canonical_actions(v_role,v_task.state))) then
        raise exception 'Statuswechsel nicht freigegeben' using errcode='42501';
      end if;
      if v_state='changes' and char_length(v_text)<1 then raise exception 'Begründung fehlt' using errcode='22023'; end if;
      update public.portal_tasks set state=v_state,version=version+1,updated_at=now(),
        review_at=case when v_state='review' then now() else review_at end,
        review_by=case when v_state='review' then v_user else review_by end
        where id=v_ticket returning version into v_version;
      delete from portal_private.akunya_canonical_order where task_id=v_ticket;
      insert into public.portal_events(task_id,actor_id,actor_role,event_kind,body)
        values(v_ticket,v_user,v_role,'state',v_task.state||' -> '||v_state);
    end if;
    if p_action='comment' or (p_action in ('state','review','requestChanges') and v_text<>'') then
      insert into public.portal_events(task_id,actor_id,actor_role,event_kind,body)
        values(v_ticket,v_user,v_role,'comment',v_text);
    end if;
    v_result:=jsonb_build_object('ok',true,'id',v_ticket,'version',coalesce(v_version,v_task.version));
  end if;
  insert into portal_private.akunya_canonical_audit(user_id,request_id,fingerprint,actor_role,action,project_code,task_id,result)
    values(v_user,v_request,v_fingerprint,v_role,p_action,v_project,v_ticket,v_result);
  return v_result;
end $fn$;
revoke all on function public.akunya_canonical_v2(text,text,jsonb) from public, anon, authenticated, service_role;
commit;
