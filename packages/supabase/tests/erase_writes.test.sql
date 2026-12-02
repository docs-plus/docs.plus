-- An erased account cannot write back its profile, preferences or push devices
-- (#579, migration 20261024120000). The rollback leaves the shared local stack unchanged.
begin;
create extension if not exists pgtap with schema extensions;

-- 29-lint-hardening.sql §9 takes PUBLIC EXECUTE from new functions that postgres owns.
-- The checks below call pgTAP as authenticated, so grant what it lacks.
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
           and not has_function_privilege('authenticated', d.objid, 'execute')
    loop
        execute format('grant execute on function %s to authenticated', fn::regprocedure);
    end loop;
end
$$;

select plan(22);

-- a1 is the erased account, b1 the live one. handle_new_user creates public.users rows.
insert into auth.users (id, email) values
    ('58320000-0000-4000-8000-0000000000a1', 'erase-gone-583@example.test'),
    ('58320000-0000-4000-8000-0000000000b1', 'erase-live-583@example.test');

-- valid_deletion needs deleted_at > created_at, and now() does not move inside a transaction.
update public.users
   set full_name = 'Before',
       created_at = now() - interval '1 day',
       notification_preferences = case
           when id = '58320000-0000-4000-8000-0000000000b1'
           then '{"email_bounce_info":{"type":"hard"}}'::jsonb
           else '{}'::jsonb
       end,
       deleted_at = case when id = '58320000-0000-4000-8000-0000000000a1' then now() end
 where id in ('58320000-0000-4000-8000-0000000000a1', '58320000-0000-4000-8000-0000000000b1');

-- Seed one unread notification per user (a1 seeded before marking deleted via direct bypass check:
-- skip_unopenable_notification drops inserts for deleted_at IS NOT NULL, so seed a1 with a workspace
-- fixture for notify_document_content_change and insert notifications while temporarily live).
update public.users set deleted_at = null where id = '58320000-0000-4000-8000-0000000000a1';
insert into public.notifications (id, receiver_user_id, type, message_preview) values
    ('58320000-0000-4000-8000-0000000000f1', '58320000-0000-4000-8000-0000000000a1', 'system_alert', 'erased-notif'),
    ('58320000-0000-4000-8000-0000000000f2', '58320000-0000-4000-8000-0000000000b1', 'system_alert', 'live-notif');
update public.users set deleted_at = now() where id = '58320000-0000-4000-8000-0000000000a1';

insert into public.workspaces (id, name, slug)
values ('58320000-0000-4000-8000-0000000000c1', 'Test 583 erase', 'test-583-erase');
insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type)
values (
    '58320000-0000-4000-8000-0000000000c1', '58320000-0000-4000-8000-0000000000c1',
    '58320000-0000-4000-8000-0000000000c1', 'test-583-erase', 'Test 583 erase',
    '58320000-0000-4000-8000-0000000000b1', 'PUBLIC'
);
insert into public.workspace_members (workspace_id, member_id, follow_state) values
    ('58320000-0000-4000-8000-0000000000c1', '58320000-0000-4000-8000-0000000000a1', 'following');

-- Prod never ran 29-lint-hardening.sql §4, so authenticated may write this table there
-- and the policy is the guard. Grant it here so the policy decides.
grant insert on public.push_subscriptions to authenticated;

-- The erased account.
set local role authenticated;
set local request.jwt.claims to '{"sub":"58320000-0000-4000-8000-0000000000a1","role":"authenticated"}';

update public.users set full_name = 'After' where id = '58320000-0000-4000-8000-0000000000a1';
update public.notifications set readed_at = now() where id = '58320000-0000-4000-8000-0000000000f1';

select throws_ok(
    $$insert into public.push_subscriptions (user_id, device_id, push_credentials)
      values ('58320000-0000-4000-8000-0000000000a1', 'test-583-erased', '{"endpoint":"https://push.example.test/sub"}')$$,
    '42501', 'new row violates row-level security policy for table "push_subscriptions"',
    'an erased account cannot insert a push subscription'
);

select is(
    public.update_notification_preferences('{"push_enabled": false}'),
    null::jsonb,
    'update_notification_preferences returns null for an erased account'
);

select is(
    public.register_push_subscription('test-583-erased-rpc', 'Test 583', 'web', '{"endpoint":"https://push.example.test/sub"}'),
    null::uuid,
    'register_push_subscription returns null for an erased account'
);

-- The live account.
set local request.jwt.claims to '{"sub":"58320000-0000-4000-8000-0000000000b1","role":"authenticated"}';

update public.users set full_name = 'After' where id = '58320000-0000-4000-8000-0000000000b1';
update public.notifications set readed_at = now() where id = '58320000-0000-4000-8000-0000000000f2';

select throws_ok(
    $$update public.notifications set message_preview = 'forged'
      where id = '58320000-0000-4000-8000-0000000000f2'$$,
    '42501', null,
    'authenticated cannot update notifications columns other than readed_at'
);

select lives_ok(
    $$insert into public.push_subscriptions (user_id, device_id, push_credentials)
      values ('58320000-0000-4000-8000-0000000000b1', 'test-583-live', '{"endpoint":"https://push.example.test/sub"}')$$,
    'a live account inserts a push subscription'
);

select throws_ok(
    $$insert into public.push_subscriptions (user_id, device_id, push_credentials)
      values ('58320000-0000-4000-8000-0000000000b1', 'test-583-bad-endpoint', '{}')$$,
    '23514', null,
    'push_subscriptions CHECK rejects missing or non-https endpoint'
);

select is(
    (public.update_notification_preferences('{"push_enabled": false}')) ->> 'push_enabled',
    'false',
    'a live account saves its preferences'
);

select throws_ok(
    $$select public.update_notification_preferences(null)$$,
    '22023', 'patch_must_be_object',
    'update_notification_preferences rejects null patch'
);

select throws_ok(
    $$select public.update_notification_preferences(jsonb_build_object('timezone', repeat('a', 4100)))$$,
    '22023', 'patch_too_large',
    'update_notification_preferences rejects patches over 4096 bytes'
);

select throws_ok(
    $$select public.update_notification_preferences('{"unknown_key": null}')$$,
    '22023', 'invalid_preference_value',
    'update_notification_preferences rejects unknown keys even with null value'
);

select throws_ok(
    $$select public.update_notification_preferences('{"email_bounce_info": {"type": "soft"}}')$$,
    '22023', 'invalid_preference_value',
    'update_notification_preferences rejects non-null email_bounce_info'
);

select is(
    (public.update_notification_preferences('{"email_enabled": true, "email_bounce_info": null}')) -> 'email_bounce_info' ->> 'type',
    'hard',
    'update_notification_preferences strips legacy null email_bounce_info without erasing it'
);

select isnt(
    public.register_push_subscription('test-583-live-rpc', 'Test 583', 'web', '{"endpoint":"https://push.example.test/sub"}'),
    null::uuid,
    'a live account registers a push subscription'
);

select throws_ok(
    $$select public.register_push_subscription('test-583-http', 'Test 583', 'web', '{"endpoint":"http://insecure.example.test/sub"}')$$,
    '22023', 'invalid_push_endpoint',
    'register_push_subscription rejects non-https endpoints'
);

do $$
declare
    i int;
begin
    for i in 1..21 loop
        perform public.register_push_subscription(
            'test-583-cap-' || i::text,
            'Device ' || i::text,
            'web',
            jsonb_build_object('endpoint', 'https://push.example.test/sub/' || i::text)
        );
    end loop;
end
$$;

reset role;
select is(
    (select count(*)::int from public.push_subscriptions
      where user_id = '58320000-0000-4000-8000-0000000000b1' and is_active = true),
    20,
    'register_push_subscription caps active devices at 20 per user'
);

select is(
    (select readed_at from public.notifications where id = '58320000-0000-4000-8000-0000000000f1'),
    null::timestamptz,
    'an erased account cannot mark notifications read via RLS'
);

select isnt(
    (select readed_at from public.notifications where id = '58320000-0000-4000-8000-0000000000f2'),
    null::timestamptz,
    'a live account marks its notification readed_at'
);

select is(
    public.notify_document_content_change('58320000-0000-4000-8000-0000000000c1'),
    0,
    'notify_document_content_change skips erased followers'
);

select is(
    public.notify_document_content_change('58320000-0000-4000-8000-0000000000c1', '{}', '58320000-0000-4000-8000-0000000000a1'),
    0,
    'notify_document_content_change skips erased p_only_user'
);

select is(
    (select full_name from public.users where id = '58320000-0000-4000-8000-0000000000a1'),
    'Before',
    'an UPDATE by an erased account changes 0 rows'
);

select is(
    (select full_name from public.users where id = '58320000-0000-4000-8000-0000000000b1'),
    'After',
    'a live account updates its profile'
);

select is(
    (select notification_preferences from public.users where id = '58320000-0000-4000-8000-0000000000a1'),
    '{}'::jsonb,
    'update_notification_preferences writes nothing for an erased account'
);

select * from finish();
rollback;
