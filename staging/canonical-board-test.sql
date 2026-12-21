-- Run only against an isolated staging database after the adapter script.
-- Fixtures and any temporary changes roll back. Never use production.
begin;
do $test$
declare
  owner_user uuid:=gen_random_uuid();
  it_user uuid:=gen_random_uuid();
  owner_code text;
  it_code text;
  owner_invite text;
  it_invite text;
  expired_invite text;
  revoked_invite text;
  wrong_role_invite text;
  legacy_invite text:=encode(extensions.gen_random_bytes(16),'hex');
  outside_code text:=encode(extensions.gen_random_bytes(32),'hex');
  project_a text:='fixture_'||gen_random_uuid()::text;
  project_b text:='fixture_'||gen_random_uuid()::text;
  card_a uuid:=gen_random_uuid();
  card_b uuid:=gen_random_uuid();
  card_hidden uuid:=gen_random_uuid();
  card_reorder uuid:=gen_random_uuid();
  request_one uuid:=gen_random_uuid();
  record_result jsonb;
  root_args jsonb:=jsonb_build_object('id',card_a);
begin
  if has_function_privilege('anon','public.akunya_canonical_v2(text,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.akunya_canonical_v2(text,text,jsonb)','EXECUTE') then
    raise exception 'Staging adapter should be closed by default';
  end if;
  if exists(select 1 from unnest(array['anon','authenticated','service_role']) x(app_role)
    where has_function_privilege(x.app_role,'portal_private.akunya_issue_canonical_invite(uuid,text,text[],integer)','EXECUTE')) then
    raise exception 'Private invitation issuance is callable by an app role';
  end if;
  insert into auth.users(id) values (owner_user),(it_user);
  insert into public.portal_projects(code,name) values (project_a,project_a),(project_b,project_b);
  insert into portal_private.members(user_id,project_code,role)
    values (owner_user,project_a,'admin'),(it_user,project_a,'it'),(it_user,project_b,'it');
  insert into public.portal_tasks(id,task_no,project_code,area,title,brief,acceptance,priority,state,version)
    values (card_a,card_a::text,project_a,'test','Visible task','Fixture','', 'normal','released',0),
    (card_b,card_b::text,project_b,'test','Outside task','Fixture','', 'normal','released',0),
    (card_hidden,card_hidden::text,project_a,'test','Unreleased task','Fixture','', 'normal','collected',0),
    (card_reorder,card_reorder::text,project_a,'test','Second task','Fixture','', 'normal','released',0);
  insert into portal_private.akunya_devices(digest,role,kind,expires_at)
    values (extensions.digest(outside_code,'sha256'),'it','device',now()+interval '1 hour'),
           (extensions.digest(legacy_invite,'sha256'),'it','pair',now()+interval '1 hour');
  begin perform public.akunya_canonical_v2('pair',legacy_invite); raise exception 'Legacy invite accepted by v2';
    exception when insufficient_privilege then null; end;
  begin perform portal_private.akunya_issue_canonical_invite(it_user,'owner',array[project_a]); raise exception 'Wrong owner grant minted';
    exception when insufficient_privilege then null; end;
  begin perform portal_private.akunya_issue_canonical_invite(owner_user,'owner',array[project_a,project_b]); raise exception 'Outside project minted';
    exception when insufficient_privilege then null; end;
  owner_invite:=portal_private.akunya_issue_canonical_invite(owner_user,'owner',array[project_a]);
  it_invite:=portal_private.akunya_issue_canonical_invite(it_user,'it',array[project_a]);
  expired_invite:=portal_private.akunya_issue_canonical_invite(owner_user,'owner',array[project_a]);
  revoked_invite:=portal_private.akunya_issue_canonical_invite(owner_user,'owner',array[project_a]);
  wrong_role_invite:=portal_private.akunya_issue_canonical_invite(it_user,'it',array[project_a]);
  update portal_private.akunya_canonical_invites set expires_at=now()-interval '1 second'
    where digest=extensions.digest(expired_invite,'sha256');
  delete from portal_private.akunya_canonical_invites where digest=extensions.digest(revoked_invite,'sha256');
  begin perform public.akunya_canonical_v2('pair',expired_invite); raise exception 'Expired invite accepted';
    exception when insufficient_privilege then null; end;
  begin perform public.akunya_canonical_v2('pair',revoked_invite); raise exception 'Revoked invite accepted';
    exception when insufficient_privilege then null; end;
  update portal_private.members set role='member' where user_id=it_user and project_code=project_a;
  begin perform public.akunya_canonical_v2('pair',wrong_role_invite); raise exception 'Role drift accepted at pair';
    exception when insufficient_privilege then null; end;
  update portal_private.members set role='it' where user_id=it_user and project_code=project_a;
  if exists(select 1 from portal_private.akunya_devices where digest in
    (extensions.digest(owner_invite,'sha256'),extensions.digest(it_invite,'sha256'))) then
    raise exception 'V2 invite placed in legacy store';
  end if;
  begin perform public.akunya_canonical_v2('pair',it_invite,'{"role":"owner"}'::jsonb); raise exception 'Client-selected role accepted';
    exception when insufficient_privilege then null; end;
  record_result:=public.akunya_canonical_v2('pair',owner_invite);
  owner_code:=record_result->>'device';
  if record_result->>'ok' is distinct from 'true' or owner_code is null or owner_code !~ '^[0-9a-f]{64}$' then raise exception 'Owner enrollment failed'; end if;
  record_result:=public.akunya_canonical_v2('pair',it_invite);
  it_code:=record_result->>'device';
  if record_result->>'ok' is distinct from 'true' or it_code is null or it_code !~ '^[0-9a-f]{64}$' then raise exception 'IT enrollment failed'; end if;
  begin perform public.akunya_canonical_v2('pair',it_invite); raise exception 'Invite replay accepted';
    exception when insufficient_privilege then null; end;
  if exists(select 1 from portal_private.akunya_devices where digest in
    (extensions.digest(owner_code,'sha256'),extensions.digest(it_code,'sha256'))) then
    raise exception 'V2 device placed in legacy store';
  end if;
  if not exists(select 1 from portal_private.akunya_canonical_devices where digest=extensions.digest(it_code,'sha256')
    and user_id=it_user and device_role='it' and project_codes=array[project_a]) then
    raise exception 'IT device identity/scope not bound';
  end if;

  begin perform public.akunya_canonical_v2('load',outside_code); raise exception 'Unmapped device leaked';
    exception when insufficient_privilege then null; end;
  begin perform public.akunya_canonical_v2('detail',it_code,jsonb_build_object('id',card_b)); raise exception 'Cross-project data leaked';
    exception when insufficient_privilege then null; end;
  begin perform public.akunya_canonical_v2('detail',it_code,jsonb_build_object('id',card_hidden)); raise exception 'Unreleased data leaked';
    exception when insufficient_privilege then null; end;
  update portal_private.members set role='member' where user_id=it_user and project_code=project_a;
  begin perform public.akunya_canonical_v2('load',it_code); raise exception 'Paired device survived role removal';
    exception when insufficient_privilege then null; end;
  update portal_private.members set role='it' where user_id=it_user and project_code=project_a;
  record_result:=public.akunya_canonical_v2('load',it_code);
  if jsonb_array_length(record_result->'projects')<>1 or jsonb_array_length(record_result->'tasks')<>2 then raise exception 'Wrong scope'; end if;
  record_result:=public.akunya_canonical_v2('state',it_code,root_args||jsonb_build_object('state','working','version',0));
  if (record_result->>'version')::integer<>1 then raise exception 'Working not recorded'; end if;
  record_result:=public.akunya_canonical_v2('review',it_code,root_args||jsonb_build_object('text','Fixture comment','version',1,'mutation_id',request_one));
  if (record_result->>'version')::integer<>2 then raise exception 'Review not recorded'; end if;
  perform public.akunya_canonical_v2('review',it_code,root_args||jsonb_build_object('text','Fixture comment','version',1,'mutation_id',request_one));
  begin perform public.akunya_canonical_v2('review',it_code,root_args||jsonb_build_object('text','Changed text','version',1,'mutation_id',request_one)); raise exception 'Mutation ID misuse accepted';
    exception when invalid_parameter_value then null; end;
  if (select count(*) from public.portal_events where task_id=card_a and event_kind='comment')<>1 then raise exception 'Duplicate comment'; end if;
  record_result:=public.akunya_canonical_v2('detail',owner_code,root_args);
  if record_result#>>'{task,state}' is distinct from 'review' or record_result#>>'{task,comment_count}' is distinct from '1' then raise exception 'Review missing from other device'; end if;
  begin perform public.akunya_canonical_v2('state',it_code,root_args||jsonb_build_object('state','done','version',2)); raise exception 'IT could approve';
    exception when insufficient_privilege then null; end;
  begin perform public.akunya_canonical_v2('requestChanges',owner_code,root_args||jsonb_build_object('version',2)); raise exception 'Rework reason not required';
    exception when invalid_parameter_value then null; end;
  begin perform public.akunya_canonical_v2('state',owner_code,root_args||jsonb_build_object('state','done','version',1)); raise exception 'Stale approval succeeded';
    exception when serialization_failure then null; end;
  perform public.akunya_canonical_v2('requestChanges',owner_code,root_args||jsonb_build_object('text','Fixture rework reason','version',2));
  perform public.akunya_canonical_v2('review',it_code,root_args||jsonb_build_object('version',3));
  perform public.akunya_canonical_v2('state',owner_code,root_args||jsonb_build_object('state','done','version',4));
  record_result:=public.akunya_canonical_v2('detail',it_code,root_args);
  if record_result#>>'{task,state}' is distinct from 'done' or record_result#>>'{task,comment_count}' is distinct from '2' then raise exception 'Archived discussion missing'; end if;
  if not exists(select 1 from public.portal_events where task_id=card_a and actor_id=it_user and actor_role='it' and event_kind='comment')
    or not exists(select 1 from portal_private.akunya_canonical_audit where task_id=card_a and user_id=owner_user and actor_role='admin') then
    raise exception 'Missing distinct role audit';
  end if;
  perform public.akunya_canonical_v2('order',owner_code,jsonb_build_object('project_code',project_a,'state','released',
    'ids',jsonb_build_array(card_reorder),'versions',jsonb_build_object(card_reorder::text,0)));
  begin perform public.akunya_canonical_v2('order',owner_code,jsonb_build_object('project_code',project_a,'state','released',
      'ids',jsonb_build_array(card_reorder),'versions',jsonb_build_object(card_reorder::text,0)));
      raise exception 'Stale order accepted'; exception when serialization_failure then null; end;
  if (select position from portal_private.akunya_canonical_order where task_id=card_reorder) is distinct from 0 then raise exception 'Order missing'; end if;
  delete from portal_private.akunya_canonical_devices where digest=extensions.digest(owner_code,'sha256');
  begin perform public.akunya_canonical_v2('load',owner_code); raise exception 'Revoked device accepted';
    exception when insufficient_privilege then null; end;
  update portal_private.akunya_canonical_devices set expires_at=now()-interval '1 second' where digest=extensions.digest(it_code,'sha256');
  begin perform public.akunya_canonical_v2('load',it_code); raise exception 'Expired device accepted';
    exception when insufficient_privilege then null; end;
end $test$;
rollback;
