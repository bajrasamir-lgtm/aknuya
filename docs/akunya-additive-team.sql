begin;
-- The named IT account storage is independent of all existing identity tables.
create table portal_private.akunya_team_it_accounts(
 id uuid primary key default gen_random_uuid(), email text unique not null check(email=lower(email) and length(email)<=320),
 display_name text not null check(length(display_name) between 1 and 80),
 project_codes text[] not null check(cardinality(project_codes) between 1 and 50 and array_position(project_codes,null) is null),
 active boolean not null default true, created_at timestamptz not null default now()
);
create table portal_private.akunya_team_it_invites(
 digest bytea primary key check(octet_length(digest)=32), account_id uuid not null references portal_private.akunya_team_it_accounts(id),
 expires_at timestamptz not null, used_at timestamptz, created_at timestamptz not null default now()
);
create table portal_private.akunya_team_it_devices(
 digest bytea primary key check(octet_length(digest)=32), account_id uuid not null references portal_private.akunya_team_it_accounts(id),
 expires_at timestamptz not null, created_at timestamptz not null default now()
);
create table portal_private.akunya_team_it_event_actor(
 event_id bigint primary key references public.portal_events(id), account_id uuid not null references portal_private.akunya_team_it_accounts(id)
);
create table portal_private.akunya_team_it_mutations(
 account_id uuid not null references portal_private.akunya_team_it_accounts(id), request_id uuid not null,
 fingerprint bytea not null, task_id uuid not null references public.portal_tasks(id), result jsonb not null,
 created_at timestamptz not null default now(), primary key(account_id,request_id)
);
alter table portal_private.akunya_team_it_accounts enable row level security;
alter table portal_private.akunya_team_it_invites enable row level security;
alter table portal_private.akunya_team_it_devices enable row level security;
alter table portal_private.akunya_team_it_event_actor enable row level security;
alter table portal_private.akunya_team_it_mutations enable row level security;
revoke all on portal_private.akunya_team_it_accounts, portal_private.akunya_team_it_invites, portal_private.akunya_team_it_devices, portal_private.akunya_team_it_event_actor, portal_private.akunya_team_it_mutations from public, anon, authenticated, service_role;
create function portal_private.akunya_team_issue_it(p_email text,p_minutes integer default 30) returns text
language plpgsql security invoker set search_path='' as $fn$
declare a portal_private.akunya_team_it_accounts; code text;
begin
 if p_minutes is null or p_minutes not between 5 and 30 then raise exception 'Ungültige Freigabe' using errcode='22023';end if;
 select x.* into a from portal_private.akunya_team_it_accounts x where x.email=lower(p_email) and x.active for share;
 if not found then raise exception 'Keine Freigabe' using errcode='42501';end if;
 if cardinality(a.project_codes)<>(select count(*) from public.portal_projects p where p.code=any(a.project_codes)) then raise exception 'Projektfreigabe ungültig' using errcode='42501';end if;
 code:=encode(extensions.gen_random_bytes(16),'hex');
 insert into portal_private.akunya_team_it_invites(digest,account_id,expires_at) values(extensions.digest(code,'sha256'),a.id,now()+make_interval(mins=>p_minutes));
 return code;
end $fn$;
revoke all on function portal_private.akunya_team_issue_it(text,integer) from public,anon,authenticated,service_role;

-- Only enrich items that the original device RPC already authorized.
create function portal_private.akunya_team_card(c jsonb) returns jsonb language sql stable set search_path='' as $fn$
 select c || case when a.display_name is null then '{}'::jsonb else jsonb_build_object('review_actor',a.display_name) end
 from (select 1) s left join lateral (
   select a.display_name from public.portal_events e
   join portal_private.akunya_team_it_event_actor m on m.event_id=e.id
   join portal_private.akunya_team_it_accounts a on a.id=m.account_id
   where e.id=(select e2.id from public.portal_events e2 where e2.task_id=(c->>'id')::uuid and e2.event_kind='state' and e2.body like '% -> review' order by e2.created_at desc,e2.id desc limit 1)
 ) a on true
$fn$;
revoke all on function portal_private.akunya_team_card(jsonb) from public,anon,authenticated,service_role;

create function portal_private.akunya_team_event(e jsonb) returns jsonb language sql stable set search_path='' as $fn$
 select e||jsonb_build_object('actor_name',coalesce(
 (select a.display_name from portal_private.akunya_team_it_event_actor m join portal_private.akunya_team_it_accounts a on a.id=m.account_id where m.event_id=(e->>'id')::bigint),
 (select n.display_name from public.portal_events p join portal_private.akunya_canonical_names n on n.user_id=p.actor_id where p.id=(e->>'id')::bigint)))
$fn$;
revoke all on function portal_private.akunya_team_event(jsonb) from public,anon,authenticated,service_role;

create function public.akunya_team_v3(p_action text,p_code text,p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare v_d bytea; inv portal_private.akunya_team_it_invites; a portal_private.akunya_team_it_accounts;
 t public.portal_tasks; ticket uuid; project text; token text; previous portal_private.akunya_team_it_mutations;
 v_request uuid; fp bytea; body text; target text; ev bigint; v_version integer; v_pos integer;
 result jsonb; cards jsonb; projects jsonb; events jsonb; viz jsonb;
begin
 if jsonb_typeof(p_args) is distinct from 'object' or octet_length(p_args::text)>50000 then raise exception 'Anfrage ungültig' using errcode='22023';end if;
 if p_action='pair' and p_code ~ '^[0-9a-f]{32}$' and p_args='{}'::jsonb then
   v_d:=extensions.digest(p_code,'sha256');
   select i.* into inv from portal_private.akunya_team_it_invites i where i.digest=v_d for update;
   if found then
     if inv.used_at is not null or inv.expires_at<=clock_timestamp() then raise exception 'Einladung ungültig' using errcode='42501';end if;
     select x.* into a from portal_private.akunya_team_it_accounts x where x.id=inv.account_id and x.active for share;
     if not found then raise exception 'Einladung ungültig' using errcode='42501';end if;
     token:=encode(extensions.gen_random_bytes(32),'hex');
     insert into portal_private.akunya_team_it_devices(digest,account_id,expires_at) values(extensions.digest(token,'sha256'),a.id,now()+interval '90 days');
     update portal_private.akunya_team_it_invites i set used_at=clock_timestamp() where i.digest=v_d and i.used_at is null;
     return jsonb_build_object('ok',true,'device',token);
   end if;
 end if;
 if p_code ~ '^[0-9a-f]{64}$' then
   v_d:=extensions.digest(p_code,'sha256');
   select x.* into a from portal_private.akunya_team_it_devices d join portal_private.akunya_team_it_accounts x on x.id=d.account_id
   where d.digest=v_d and d.expires_at>clock_timestamp() and x.active for share of d,x;
 end if;
 if a.id is null then
   -- Existing authenticated-device workflow is unchanged. It validates every device and action itself.
   result:=public.akunya_canonical_v2(p_action,p_code,p_args);
   if p_action='load' then return result||jsonb_build_object('tasks',(select coalesce(jsonb_agg(portal_private.akunya_team_card(c) order by i),'[]'::jsonb) from jsonb_array_elements(result->'tasks') with ordinality j(c,i)));end if;
   if p_action='detail' then return result||jsonb_build_object('task',portal_private.akunya_team_card(result->'task'),'events',(select coalesce(jsonb_agg(portal_private.akunya_team_event(e) order by i),'[]'::jsonb) from jsonb_array_elements(result->'events') with ordinality j(e,i)));end if;
   return result;
 end if;
 if p_action is null or p_action not in ('load','detail','state','review','comment') then raise exception 'Aktion nicht freigegeben' using errcode='42501';end if;
 if p_action='load' then
   select coalesce(jsonb_agg(jsonb_build_object('code',p.code,'name',p.name) order by p.name),'[]'::jsonb) into projects from public.portal_projects p where p.code=any(a.project_codes);
   select coalesce(jsonb_agg(portal_private.akunya_team_card(portal_private.akunya_canonical_card(x,'it')) order by x.project_code,x.task_no),'[]'::jsonb) into cards from public.portal_tasks x where x.project_code=any(a.project_codes) and x.state in ('released','working','review','changes','done');
   return jsonb_build_object('role','it','projects',projects,'tasks',cards);
 end if;
 ticket:=(p_args->>'id')::uuid;
 select x.project_code into project from public.portal_tasks x where x.id=ticket and x.project_code=any(a.project_codes) and x.state in ('released','working','review','changes','done');
 if not found then raise exception 'Aufgabe nicht zugänglich' using errcode='42501';end if;
 if p_action='detail' then
   select x.* into t from public.portal_tasks x where x.id=ticket and x.project_code=project and x.state in ('released','working','review','changes','done');
   if not found then raise exception 'Aufgabe nicht zugänglich' using errcode='42501';end if;
   select jsonb_build_object('before_png',v.before_png,'after_png',v.after_png,'addition',v.addition,'visual_kind',v.visual_kind,'reference_url',v.reference_url) into viz from public.portal_task_visuals v where v.task_id=ticket;
   select coalesce(jsonb_agg(portal_private.akunya_team_event(jsonb_build_object('id',e.id::text,'event_kind',e.event_kind,'body',e.body,'actor_role',e.actor_role,'created_at',e.created_at)) order by e.created_at,e.id),'[]'::jsonb) into events from public.portal_events e where e.task_id=ticket;
   return jsonb_build_object('task',portal_private.akunya_team_card(portal_private.akunya_canonical_card(t,'it')),'visual',viz,'events',events);
 end if;
 perform 1 from public.portal_projects p where p.code=project for no key update;
 select x.* into t from public.portal_tasks x where x.id=ticket and x.project_code=project and x.state in ('released','working','review','changes','done') for update;
 if not found then raise exception 'Aufgabe nicht zugänglich' using errcode='42501';end if;
 v_request:=(p_args->>'mutation_id')::uuid;
 if v_request is null then raise exception 'Anfrage-ID fehlt' using errcode='22023';end if;
 fp:=extensions.digest(p_action||':'||p_args::text,'sha256');
 select m.* into previous from portal_private.akunya_team_it_mutations m where m.account_id=a.id and m.request_id=v_request;
 if found then
   if previous.fingerprint is distinct from fp then raise exception 'Anfrage-ID bereits verwendet' using errcode='22023';end if;
   return previous.result;
 end if;
 body:=btrim(coalesce(p_args->>'text',''));
 if length(body)>4000 then raise exception 'Kommentar zu lang' using errcode='22023';end if;
 if p_action='comment' then
   if length(body)=0 then raise exception 'Kommentar fehlt' using errcode='22023';end if;
   v_version:=t.version;
 else
   if t.version is distinct from (p_args->>'version')::integer then raise exception 'Stand geändert. Bitte neu laden.' using errcode='40001';end if;
   target:=case p_action when 'review' then 'review' else p_args->>'state' end;
   if target is null or target not in ('working','review') or not(target=any(portal_private.akunya_canonical_actions('it',t.state))) then raise exception 'Statuswechsel nicht freigegeben' using errcode='42501';end if;
   -- Place the moved task after existing items in the target lane. No existing ordering rows are removed.
   select coalesce(max(o.position),-1)+1 into v_pos from public.portal_tasks x join portal_private.akunya_canonical_order o on o.task_id=x.id where x.project_code=project and x.state=target;
   insert into portal_private.akunya_canonical_order(task_id,position) values(ticket,v_pos) on conflict(task_id) do update set position=excluded.position;
   update public.portal_tasks x set state=target,version=x.version+1,updated_at=now(),review_at=case when target='review' then now() else x.review_at end,review_by=case when target='review' then null else x.review_by end where x.id=ticket returning version into v_version;
   insert into public.portal_events(task_id,actor_id,actor_role,event_kind,body) values(ticket,null,'it','state',t.state||' -> '||target) returning id into ev;
   insert into portal_private.akunya_team_it_event_actor(event_id,account_id) values(ev,a.id);
 end if;
 if length(body)>0 then
   insert into public.portal_events(task_id,actor_id,actor_role,event_kind,body) values(ticket,null,'it','comment',body) returning id into ev;
   insert into portal_private.akunya_team_it_event_actor(event_id,account_id) values(ev,a.id);
 end if;
 result:=jsonb_build_object('ok',true,'id',ticket,'version',v_version);
 insert into portal_private.akunya_team_it_mutations(account_id,request_id,fingerprint,task_id,result) values(a.id,v_request,fp,ticket,result);
 return result;
end $fn$;
revoke all on function public.akunya_team_v3(text,text,jsonb) from public,anon,authenticated,service_role;
commit;
