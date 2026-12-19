-- AI message brand provenance, zero-oracle RLS, preference validation, and 5-RPC
-- projection checks (#899). Runs in one transaction and rolls back cleanly.
begin;
create extension if not exists pgtap with schema extensions;

do $$
declare
    fn oid;
begin
    for fn in
        select d.objid
          from pg_depend d
          join pg_extension e on e.oid = d.refobjid
         where e.extname = 'pgtap'
           and d.classid = 'pg_proc'::regclass
           and d.deptype = 'e'
           and not (has_function_privilege('anon', d.objid, 'execute')
                    and has_function_privilege('authenticated', d.objid, 'execute')
                    and has_function_privilege('service_role', d.objid, 'execute'))
    loop
        execute format('grant execute on function %s to anon, authenticated, service_role', fn::regprocedure);
    end loop;
end
$$;

select plan(45);

-- Seed users: author (a1), peer viewer (b1), private owner (c1).
insert into auth.users (id, email) values
    ('89900000-0000-4000-8000-0000000000a1', 'prov-author-899@example.test'),
    ('89900000-0000-4000-8000-0000000000b1', 'prov-peer-899@example.test'),
    ('89900000-0000-4000-8000-0000000000c1', 'prov-privowner-899@example.test');

-- Seed one public doc and one invite-only private doc.
insert into public.workspaces (id, name, slug) values
    ('89900000-0000-4000-8000-000000000101', 'Test 899 public', 'test-899-public'),
    ('89900000-0000-4000-8000-000000000102', 'Test 899 private', 'test-899-private');

insert into public.document_access (document_id, is_private, general_access, owner_id, is_deleted) values
    ('89900000-0000-4000-8000-000000000101', false, 'edit', '89900000-0000-4000-8000-0000000000a1', false),
    ('89900000-0000-4000-8000-000000000102', true, 'invite', '89900000-0000-4000-8000-0000000000c1', false);

insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    ('89900000-0000-4000-8000-000000000201', '89900000-0000-4000-8000-000000000101',
     '89900000-0000-4000-8000-000000000201', 'test-899-pub-ch', 'Public', '89900000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('89900000-0000-4000-8000-000000000202', '89900000-0000-4000-8000-000000000102',
     '89900000-0000-4000-8000-000000000202', 'test-899-priv-ch', 'Private', '89900000-0000-4000-8000-0000000000c1', 'PUBLIC');

-- Seed media objects so media-window RPCs can also be tested.
insert into storage.objects (bucket_id, name) values
    ('media', '89900000-0000-4000-8000-0000000000a1/89900000-0000-4000-8000-000000000201/claude.png'),
    ('media', '89900000-0000-4000-8000-0000000000a1/89900000-0000-4000-8000-000000000201/local-ai.png');

-- Messages in public channel:
-- e1: human message
-- e2: Claude message with media
-- e3: local/Cursor AI message (app_brand = 'AI') with media
-- e4: legacy v2.4.0 via_agent message with no provenance row
-- e5: soft-deleted Claude message
-- e6: private-doc Claude message (owner c1)
insert into public.messages (id, channel_id, user_id, content, type, metadata, medias, deleted_at) values
    ('89900000-0000-4000-8000-0000000000e1', '89900000-0000-4000-8000-000000000201',
     '89900000-0000-4000-8000-0000000000a1', 'human hello', 'text', null, null, null),
    ('89900000-0000-4000-8000-0000000000e2', '89900000-0000-4000-8000-000000000201',
     '89900000-0000-4000-8000-0000000000a1', 'claude hello', 'text', '{"via_agent": true}'::jsonb,
     '[{"path":"89900000-0000-4000-8000-0000000000a1/89900000-0000-4000-8000-000000000201/claude.png","type":"image"}]'::jsonb, null),
    ('89900000-0000-4000-8000-0000000000e3', '89900000-0000-4000-8000-000000000201',
     '89900000-0000-4000-8000-0000000000a1', 'local ai hello', 'text', '{"via_agent": true}'::jsonb,
     '[{"path":"89900000-0000-4000-8000-0000000000a1/89900000-0000-4000-8000-000000000201/local-ai.png","type":"image"}]'::jsonb, null),
    ('89900000-0000-4000-8000-0000000000e4', '89900000-0000-4000-8000-000000000201',
     '89900000-0000-4000-8000-0000000000a1', 'legacy ai hello', 'text', '{"via_agent": true}'::jsonb, null, null),
    ('89900000-0000-4000-8000-0000000000e5', '89900000-0000-4000-8000-000000000201',
     '89900000-0000-4000-8000-0000000000a1', 'deleted claude', 'text', '{"via_agent": true}'::jsonb, null, now()),
    ('89900000-0000-4000-8000-0000000000e6', '89900000-0000-4000-8000-000000000202',
     '89900000-0000-4000-8000-0000000000c1', 'private chatgpt', 'text', '{"via_agent": true}'::jsonb, null, null);

insert into public.message_agent_provenance (message_id, app_brand) values
    ('89900000-0000-4000-8000-0000000000e2', 'Claude'),
    ('89900000-0000-4000-8000-0000000000e3', 'AI'),
    ('89900000-0000-4000-8000-0000000000e5', 'Claude'),
    ('89900000-0000-4000-8000-0000000000e6', 'ChatGPT');

-- 1-5. Table hardening, CHECK allowlist, non-Realtime, hidden prefs column.
select is(
    exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public'
           and tablename = 'message_agent_provenance'
    ),
    false,
    'message_agent_provenance is excluded from supabase_realtime'
);

select is(
    has_table_privilege('authenticated', 'public.message_agent_provenance', 'INSERT,UPDATE,DELETE')
    or has_table_privilege('anon', 'public.message_agent_provenance', 'INSERT,UPDATE,DELETE'),
    false,
    'browser roles cannot write to message_agent_provenance'
);

select is(
    has_column_privilege('authenticated', 'public.users', 'notification_preferences', 'SELECT')
    or has_column_privilege('anon', 'public.users', 'notification_preferences', 'SELECT'),
    false,
    'users.notification_preferences stays hidden from browser roles'
);

select throws_ok(
    $$insert into public.message_agent_provenance (message_id, app_brand)
      values ('89900000-0000-4000-8000-0000000000e1', 'Cursor')$$,
    '23514', null,
    'CHECK constraint rejects disallowed brand Cursor (aligned with TS 3-value allowlist)'
);

select is(
    to_regprocedure('public.user_details_json(public.users)'),
    null::regprocedure,
    'public.user_details_json(public.users) is dropped (eliminates PostgREST ComputedFields 42501 leak)'
);

select is(
    exists (
        select 1
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'internal'
           and c.relname = 'hydrated_messages'
           and c.relkind = 'v'
           and 'security_invoker=true' = any(coalesce(c.reloptions, array[]::text[]))
    ),
    true,
    'internal.hydrated_messages view exists with security_invoker=true'
);

-- 5-7. Preference allowlist validation via update_notification_preferences.
set local role authenticated;
set local request.jwt.claims to '{"sub":"89900000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (public.update_notification_preferences('{"show_ai_labels": false, "mask_ai_app_name": false}'::jsonb) ->> 'show_ai_labels'),
    'false',
    'update_notification_preferences accepts boolean show_ai_labels and mask_ai_app_name'
);

select throws_ok(
    $$select public.update_notification_preferences('{"mask_ai_app_name": "yes"}'::jsonb)$$,
    '22023', null,
    'update_notification_preferences rejects non-boolean mask_ai_app_name'
);

select throws_ok(
    $$select public.update_notification_preferences('{"show_ai_labels": 1}'::jsonb)$$,
    '22023', null,
    'update_notification_preferences rejects non-boolean show_ai_labels'
);

-- Reset show_ai_labels back to true, mask_ai_app_name = false.
select lives_ok(
    $$select public.update_notification_preferences('{"show_ai_labels": true, "mask_ai_app_name": false}'::jsonb)$$,
    'author resets AI preferences to defaults'
);

-- 8-13. Unmasked state (mask_ai_app_name = false): peer viewer sees Claude via table & all 5 RPCs,
--       and zero-oracle checks return false for human, AI-only, deleted, and private rows.
reset role;
set local role authenticated;
set local request.jwt.claims to '{"sub":"89900000-0000-4000-8000-0000000000b1","role":"authenticated"}';

select is(
    internal.can_read_message_agent_provenance('89900000-0000-4000-8000-0000000000e1'),
    false,
    'zero-oracle: human message returns false from can_read_message_agent_provenance'
);

select is(
    internal.can_read_message_agent_provenance('89900000-0000-4000-8000-0000000000e3'),
    false,
    'zero-oracle: unbranded AI row returns false to non-author (indistinguishable from masked)'
);

select is(
    internal.can_read_message_agent_provenance('89900000-0000-4000-8000-0000000000e5'),
    false,
    'soft-deleted message provenance is hidden'
);

select is(
    internal.can_read_message_agent_provenance('89900000-0000-4000-8000-0000000000e6'),
    false,
    'private document provenance is hidden from non-member'
);

select is(
    (select app_brand from public.message_agent_provenance where message_id = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'peer reads unmasked Claude brand directly from message_agent_provenance'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'unmasked fetch_message_window returns Claude for e2'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e3'),
    'AI',
    'unmasked fetch_message_window returns AI for local AI message e3'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e4'),
    'AI',
    'fetch_message_window falls back to AI for legacy via_agent message without provenance row'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e1'),
    null::text,
    'fetch_message_window returns null app_brand for human message'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_messages_since('89900000-0000-4000-8000-000000000201', 0, 100)) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'unmasked fetch_messages_since returns Claude for e2'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_media_message_window('89900000-0000-4000-8000-000000000201', null, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'unmasked fetch_media_message_window returns Claude for e2'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_media_messages_since('89900000-0000-4000-8000-000000000201', 0, 100)) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'unmasked fetch_media_messages_since returns Claude for e2'
);

select is(
    (select elem ->> 'app_brand'
       from public.get_channel_aggregate_data('89900000-0000-4000-8000-000000000201', 20, null) agg,
            jsonb_array_elements(agg.last_messages) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'unmasked get_channel_aggregate_data returns Claude for e2'
);

-- 22-23. Anon sees unmasked Claude on PUBLIC doc, nothing on private doc.
reset role;
set local role anon;
set local request.jwt.claims to '{"role":"anon"}';

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'anon sees unmasked Claude via fetch_message_window on PUBLIC channel'
);

select is(
    (select count(*)::int from public.message_agent_provenance where message_id = '89900000-0000-4000-8000-0000000000e6'),
    0,
    'anon cannot read private-document provenance'
);

-- 24. Author enables mask_ai_app_name = true.
reset role;
set local role authenticated;
set local request.jwt.claims to '{"sub":"89900000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (public.update_notification_preferences('{"mask_ai_app_name": true}'::jsonb) ->> 'mask_ai_app_name'),
    'true',
    'author enables mask_ai_app_name = true'
);

-- 25-29. Author STILL sees own Claude brand across direct SELECT and all 5 RPCs (What you see).
select is(
    (select app_brand from public.message_agent_provenance where message_id = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'author still reads own Claude brand directly when mask_ai_app_name is true'
);

select is(
    (select app_brand from internal.hydrated_messages where id = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'author still reads own Claude brand via internal.hydrated_messages when masked'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'author still receives Claude in fetch_message_window when masked'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_messages_since('89900000-0000-4000-8000-000000000201', 0, 100)) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'author still receives Claude in fetch_messages_since when masked'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_media_message_window('89900000-0000-4000-8000-000000000201', null, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'author still receives Claude in fetch_media_message_window when masked'
);

select is(
    (select elem ->> 'app_brand'
       from public.get_channel_aggregate_data('89900000-0000-4000-8000-000000000201', 20, null) agg,
            jsonb_array_elements(agg.last_messages) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'Claude',
    'author still receives Claude in get_channel_aggregate_data when masked'
);

-- 30-35. Peer viewer gets 0 direct provenance rows and 'AI' across ALL 5 RPCs (What others see).
reset role;
set local role authenticated;
set local request.jwt.claims to '{"sub":"89900000-0000-4000-8000-0000000000b1","role":"authenticated"}';

select is(
    (select count(*)::int from public.message_agent_provenance where message_id = '89900000-0000-4000-8000-0000000000e2'),
    0,
    'peer gets 0 direct provenance rows for masked Claude message'
);

select is(
    (select app_brand from internal.hydrated_messages where id = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'peer gets AI (not Claude) via internal.hydrated_messages when masked'
);

select is(
    (select count(*)::int from internal.hydrated_messages where id = '89900000-0000-4000-8000-0000000000e6'),
    0,
    'peer gets 0 rows for inaccessible private-doc message via internal.hydrated_messages'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'peer receives AI (not Claude) in fetch_message_window when masked'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_messages_since('89900000-0000-4000-8000-000000000201', 0, 100)) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'peer receives AI (not Claude) in fetch_messages_since when masked'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_media_message_window('89900000-0000-4000-8000-000000000201', null, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'peer receives AI (not Claude) in fetch_media_message_window when masked'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_media_messages_since('89900000-0000-4000-8000-000000000201', 0, 100)) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'peer receives AI (not Claude) in fetch_media_messages_since when masked'
);

select is(
    (select elem ->> 'app_brand'
       from public.get_channel_aggregate_data('89900000-0000-4000-8000-000000000201', 20, null) agg,
            jsonb_array_elements(agg.last_messages) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'peer receives AI (not Claude) in get_channel_aggregate_data when masked'
);

-- 36-38. Anon also gets 0 direct provenance rows and 'AI' when author masks.
reset role;
set local role anon;
set local request.jwt.claims to '{"role":"anon"}';

select is(
    (select count(*)::int from public.message_agent_provenance where message_id = '89900000-0000-4000-8000-0000000000e2'),
    0,
    'anon gets 0 direct provenance rows for masked Claude message'
);

select is(
    (select app_brand from internal.hydrated_messages where id = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'anon gets AI (not Claude) via internal.hydrated_messages when masked'
);

select is(
    (select count(*)::int from internal.hydrated_messages where id = '89900000-0000-4000-8000-0000000000e6'),
    0,
    'anon gets 0 rows for private-doc message via internal.hydrated_messages'
);

select is(
    (select elem ->> 'app_brand'
       from jsonb_array_elements(public.fetch_message_window('89900000-0000-4000-8000-000000000201', 'tail', null, 40, 40) -> 'rows') elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'anon receives AI (not Claude) in fetch_message_window when masked'
);

select is(
    (select elem ->> 'app_brand'
       from public.get_channel_aggregate_data('89900000-0000-4000-8000-000000000201', 20, null) agg,
            jsonb_array_elements(agg.last_messages) elem
      where elem ->> 'id' = '89900000-0000-4000-8000-0000000000e2'),
    'AI',
    'anon receives AI (not Claude) in get_channel_aggregate_data when masked'
);

select * from finish();
rollback;
