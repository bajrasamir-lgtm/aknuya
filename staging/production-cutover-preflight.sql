-- Review-only, metadata/count preflight. Target verification happens outside SQL.
-- Run only against the explicitly verified intended project.
begin read only;
do $preflight$
declare
  expected text[]:=array[
    'public.portal_tasks.id:uuid','public.portal_tasks.task_no:text','public.portal_tasks.project_code:text',
    'public.portal_tasks.area:text','public.portal_tasks.title:text','public.portal_tasks.brief:text','public.portal_tasks.acceptance:text',
    'public.portal_tasks.state:text','public.portal_tasks.priority:text','public.portal_tasks.version:integer',
    'public.portal_tasks.review_at:timestamptz','public.portal_tasks.review_by:uuid','public.portal_tasks.updated_at:timestamptz',
    'public.portal_events.id:bigint','public.portal_events.task_id:uuid','public.portal_events.actor_id:uuid',
    'public.portal_events.actor_role:text','public.portal_events.event_kind:text','public.portal_events.body:text',
    'public.portal_events.created_at:timestamptz',
    'public.portal_projects.code:text','public.portal_projects.name:text',
    'public.portal_task_visuals.task_id:uuid','public.portal_task_visuals.before_png:text',
    'public.portal_task_visuals.after_png:text','public.portal_task_visuals.addition:text',
    'public.portal_task_visuals.reference_url:text','public.portal_task_visuals.visual_kind:text',
    'portal_private.members.user_id:uuid','portal_private.members.project_code:text','portal_private.members.role:text'
  ];
  missing text[];
  unexpected text[];
begin
  select array_agg(req order by req) into missing
  from unnest(expected) req
  where not exists (
    select 1 from pg_attribute a join pg_class c on a.attrelid=c.oid join pg_namespace n on c.relnamespace=n.oid
    where a.attnum>0 and not a.attisdropped and
      n.nspname||'.'||c.relname||'.'||a.attname||':'||a.atttypid::regtype::text=replace(req,':timestamptz',':timestamp with time zone')
  );
  if missing is not null then raise exception 'Schema mismatch: %', missing; end if;
  select array_agg(n.nspname||'.'||c.relname order by c.relname) into unexpected
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where (n.nspname='portal_private' and c.relname in ('akunya_canonical_devices','akunya_canonical_invites','akunya_canonical_order','akunya_canonical_audit'))
       or (n.nspname='public' and c.relname='akunya_canonical_comment_counts');
  if unexpected is not null
    or to_regprocedure('public.akunya_canonical_v2(text,text,jsonb)') is not null
    or to_regprocedure('portal_private.akunya_issue_canonical_invite(uuid,text,text[],integer)') is not null
    or to_regprocedure('portal_private.akunya_canonical_actions(text,text)') is not null
    or to_regprocedure('portal_private.akunya_canonical_card(public.portal_tasks,text)') is not null
  then raise exception 'The intended additive migration is not clean; review existing canonical objects (no overwrite)'; end if;
  if to_regprocedure('extensions.digest(text,text)') is null
    or to_regprocedure('extensions.gen_random_bytes(integer)') is null
    or to_regprocedure('portal_private.capture_event_role()') is null
    or to_regprocedure('public.akunya_sync_v1(text,text,jsonb)') is null
    or to_regclass('portal_private.akunya_board') is null
    or to_regclass('portal_private.akunya_notes') is null
  then raise exception 'Required extension, event role trigger, or legacy objects missing'; end if;
  if not exists(select 1 from pg_trigger
    where tgrelid='public.portal_events'::regclass and not tgisinternal
      and tgfoid='portal_private.capture_event_role()'::regprocedure and tgenabled in ('O','A'))
  then raise exception 'Event role trigger is not active'; end if;
  if exists(select 1 from pg_class c where c.oid in ('public.portal_tasks'::regclass,'public.portal_events'::regclass,
    'public.portal_task_visuals'::regclass) and not c.relrowsecurity)
  then raise exception 'A protected canonical table is not row-level secured'; end if;
  if not exists(select 1 from pg_constraint k join pg_attribute a on a.attrelid=k.conrelid
    where k.conrelid='public.portal_tasks'::regclass and k.contype='u' and a.attname='task_no'
      and k.conkey=array[a.attnum]::smallint[]) then raise exception 'Canonical task-number uniqueness is not assured'; end if;
  if exists(select 1 from public.portal_tasks t where state is null or state not in
      ('collected','preparing','approval','released','working','review','changes','done')
      or priority is null or priority not in ('normal','high','urgent')) then
    raise exception 'Unsupported state or priority in existing data';
  end if;
end $preflight$;

-- No customer content, profile IDs, email addresses, code digests or invitation values.
select jsonb_build_object(
  'canonical_tasks',(select count(*) from public.portal_tasks),
  'canonical_states',(select jsonb_object_agg(x.state,x.n) from (select state,count(*) n from public.portal_tasks group by state) x),
  'canonical_projects',(select count(*) from public.portal_projects),
  'canonical_events',(select count(*) from public.portal_events),
  'canonical_visuals',(select count(*) from public.portal_task_visuals),
  'canonical_members',(select count(*) from portal_private.members),
  'legacy_notes',(select count(*) from portal_private.akunya_notes),
  'legacy_versions',(select jsonb_agg(version) from portal_private.akunya_board),
  'preflight','pass; existing cards and membership still require explicit private reconciliation'
) as checks;
rollback;
