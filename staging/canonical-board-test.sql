-- Run only against an isolated staging database after the adapter script.
-- Fixtures and any temporary changes roll back. Never use production.
begin;
do $test$
declare
  owner_user uuid:=gen_random_uuid();
  it_user uuid:=gen_random_uuid();
  owner_code text:=encode(extensions.gen_random_bytes(32),'hex');
  it_code text:=encode(extensions.gen_random_bytes(32),'hex');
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
  insert into auth.users(id) values (owner_user),(it_user);
  insert into public.portal_projects(code,name) values (project_a,project_a),(project_b,project_b);
  insert into portal_private.members(user_id,project_code,role)
    values (owner_user,project_a,'admin'),(it_user,project_a,'it');
  insert into public.portal_tasks(id,task_no,project_code,area,title,brief,acceptance,priority,state,version)
    values (card_a,card_a::text,project_a,'test','Visible task','Fixture','', 'normal','released',0),
    (card_b,card_b::text,project_b,'test','Outside task','Fixture','', 'normal','released',0),
    (card_hidden,card_hidden::text,project_a,'test','Unreleased task','Fixture','', 'normal','collected',0),
    (card_reorder,card_reorder::text,project_a,'test','Second task','Fixture','', 'normal','released',0);
  insert into portal_private.akunya_devices(digest,role,kind,expires_at)
    values (extensions.digest(owner_code,'sha256'),'owner','device',now()+interval '1 hour'),
    (extensions.digest(it_code,'sha256'),'it','device',now()+interval '1 hour'),
    (extensions.digest(outside_code,'sha256'),'it','device',now()+interval '1 hour');
  insert into portal_private.akunya_canonical_devices(digest,user_id)
    values (extensions.digest(owner_code,'sha256'),owner_user),
    (extensions.digest(it_code,'sha256'),it_user);

  begin perform public.akunya_canonical_v2('load',outside_code); raise exception 'Unmapped device leaked';
    exception when insufficient_privilege then null; end;
  begin perform public.akunya_canonical_v2('detail',it_code,jsonb_build_object('id',card_b)); raise exception 'Cross-project data leaked';
    exception when insufficient_privilege then null; end;
  begin perform public.akunya_canonical_v2('detail',it_code,jsonb_build_object('id',card_hidden)); raise exception 'Unreleased data leaked';
    exception when insufficient_privilege then null; end;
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
  update portal_private.akunya_devices set expires_at=now()-interval '1 second' where digest=extensions.digest(it_code,'sha256');
  begin perform public.akunya_canonical_v2('load',it_code); raise exception 'Expired device accepted';
    exception when insufficient_privilege then null; end;
end $test$;
rollback;
