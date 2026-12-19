-- Notification category 'access_request' (#830) and direct unread counts for
-- 'access_request' + 'invitation' (#830, #834), plus no-duplicate PG push/email
-- allowlist checks. Runs in one transaction and rolls back cleanly.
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
           and not (has_function_privilege('authenticated', d.objid, 'execute')
                    and has_function_privilege('service_role', d.objid, 'execute'))
    loop
        execute format('grant execute on function %s to authenticated, service_role', fn::regprocedure);
    end loop;
end
$$;

select plan(18);

-- Seed receiver (a1), sender (a2), and two workspaces: open/public (c1) and private inaccessible (c2).
insert into auth.users (id, email) values
    ('83000000-0000-4000-8000-0000000000a1', 'notif-recv-830@example.test'),
    ('83000000-0000-4000-8000-0000000000a2', 'notif-send-830@example.test');

-- Enable push + immediate email + active push subscription on a1 so triggers WOULD fire
-- if 'access_request' or 'invitation' ever leaked past the explicit allowlists.
update public.users
   set status = 'OFFLINE',
       notification_preferences = jsonb_build_object(
         'push_enabled', true,
         'push_mentions', true,
         'push_replies', true,
         'push_reactions', true,
         'push_content_changes', true,
         'email_enabled', true,
         'email_mentions', true,
         'email_replies', true,
         'email_reactions', true,
         'email_content_changes', true,
         'email_frequency', 'immediate'
       )
 where id = '83000000-0000-4000-8000-0000000000a1';

insert into public.push_subscriptions (user_id, device_id, platform, push_credentials, is_active) values
    ('83000000-0000-4000-8000-0000000000a1', 'dev-830', 'web',
     '{"endpoint":"https://push.example.test/830","keys":{"p256dh":"k1","auth":"k2"}}'::jsonb, true);

insert into public.workspaces (id, name, slug) values
    ('83000000-0000-4000-8000-0000000000c1', 'Test 830 public', 'test-830-public'),
    ('83000000-0000-4000-8000-0000000000c2', 'Test 830 private', 'test-830-private');

insert into public.document_access (document_id, is_private, general_access, owner_id, is_deleted) values
    ('83000000-0000-4000-8000-0000000000c1', false, 'edit', '83000000-0000-4000-8000-0000000000a1', false),
    ('83000000-0000-4000-8000-0000000000c2', true, 'invite', '83000000-0000-4000-8000-0000000000a2', false);

insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    ('83000000-0000-4000-8000-0000000000d1', '83000000-0000-4000-8000-0000000000c1',
     '83000000-0000-4000-8000-0000000000d1', 'test-830-pub-ch', 'Public', '83000000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('83000000-0000-4000-8000-0000000000d2', '83000000-0000-4000-8000-0000000000c2',
     '83000000-0000-4000-8000-0000000000d2', 'test-830-priv-ch', 'Private', '83000000-0000-4000-8000-0000000000a2', 'PUBLIC');

-- 1-6. Enum, salience exhaustiveness, privilege lock, & email allowlist checks.
select is(
    'access_request'::public.notification_category::text,
    'access_request',
    'access_request is a valid public.notification_category enum value'
);

select is(
    (select count(*)::int
       from pg_enum e
       join pg_type t on t.oid = e.enumtypid
       join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'public'
        and t.typname = 'notification_category'
        and coalesce(internal.notification_salience(e.enumlabel::public.notification_category), '') not in ('direct', 'passive')),
    0,
    'internal.notification_salience classifies every public.notification_category enum label as direct or passive'
);

select is(
    internal.notification_salience('direct_message'::public.notification_category),
    'direct',
    'internal.notification_salience classifies direct_message as direct'
);

select is(
    has_function_privilege('anon', 'internal.notification_salience(public.notification_category)', 'EXECUTE')
    or has_function_privilege('authenticated', 'internal.notification_salience(public.notification_category)', 'EXECUTE')
    or not has_function_privilege('service_role', 'internal.notification_salience(public.notification_category)', 'EXECUTE'),
    false,
    'internal.notification_salience is service_role-only (closed to anon and authenticated)'
);

select is(
    internal.is_email_category_enabled(
      '{"email_enabled": true, "email_mentions": true}'::jsonb,
      'access_request'::public.notification_category
    ),
    false,
    'internal.is_email_category_enabled returns false for access_request'
);

select is(
    internal.is_email_category_enabled(
      '{"email_enabled": true, "email_mentions": true}'::jsonb,
      'invitation'::public.notification_category
    ),
    false,
    'internal.is_email_category_enabled returns false for invitation'
);

-- Capture queue baseline before inserting notifications.
create temp table _q_before as
select
    (select count(*) from pgmq.q_push_notifications where message ->> 'user_id' = '83000000-0000-4000-8000-0000000000a1') as push_cnt,
    (select count(*) from public.email_queue where user_id = '83000000-0000-4000-8000-0000000000a1') as email_cnt;

-- Insert:
-- - 1 channel-bound access_request in c1
-- - 1 channel-less (account-wide) access_request
-- - 1 channel-bound invitation in c1
-- - 1 channel-less (account-wide) invitation
-- - 1 passive content_change in c1 (positive control: SHOULD enqueue push)
-- - 1 channel-bound access_request in inaccessible private doc c2 (dropped by skip_unopenable_notification)
insert into public.notifications (type, sender_user_id, receiver_user_id, channel_id, message_preview, action_url) values
    ('access_request', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     '83000000-0000-4000-8000-0000000000d1', 'requested edit access', '/test-830-public'),
    ('access_request', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     null, 'requested access to doc without channel', '/test-830-public'),
    ('invitation', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     '83000000-0000-4000-8000-0000000000d1', 'invited you to edit', '/test-830-public'),
    ('invitation', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     null, 'offered ownership transfer', '/test-830-public'),
    ('content_change', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     '83000000-0000-4000-8000-0000000000d1', 'document updated', '/test-830-public'),
    ('access_request', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     '83000000-0000-4000-8000-0000000000d2', 'should be skipped by gate', '/test-830-private');

-- 4. Positive control: content_change enqueued 1 push (proving the push trigger is live in this test).
select is(
    (select count(*) from pgmq.q_push_notifications where message ->> 'user_id' = '83000000-0000-4000-8000-0000000000a1')
      - (select push_cnt from _q_before),
    1::bigint,
    'positive control: allowlisted content_change enqueued exactly 1 push (access_request/invitation enqueued 0)'
);

-- 5. Private-doc access_request was dropped by skip_unopenable_notification.
select is(
    (select count(*) from public.notifications
      where receiver_user_id = '83000000-0000-4000-8000-0000000000a1'
        and channel_id = '83000000-0000-4000-8000-0000000000d2')::int,
    0,
    'skip_unopenable_notification drops access_request on inaccessible private doc'
);

-- 6-7. Isolated no-push / no-email check for access_request and invitation inserts.
create temp table _q_mid as
select
    (select count(*) from pgmq.q_push_notifications where message ->> 'user_id' = '83000000-0000-4000-8000-0000000000a1') as push_cnt,
    (select count(*) from public.email_queue where user_id = '83000000-0000-4000-8000-0000000000a1') as email_cnt;

insert into public.notifications (type, sender_user_id, receiver_user_id, channel_id, message_preview, action_url) values
    ('access_request', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     null, 'second access_request for queue check', '/test-830-public'),
    ('invitation', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     null, 'second invitation for queue check', '/test-830-public');

select is(
    (select count(*) from pgmq.q_push_notifications where message ->> 'user_id' = '83000000-0000-4000-8000-0000000000a1')
      - (select push_cnt from _q_mid),
    0::bigint,
    '07-4 enqueue_push_notification enqueues zero pushes for access_request and invitation'
);

select is(
    (select count(*) from public.email_queue where user_id = '83000000-0000-4000-8000-0000000000a1')
      - (select email_cnt from _q_mid),
    0::bigint,
    '07-5 queue_email_notification enqueues zero PG emails for access_request and invitation'
);

-- 6-12. Verify get_unread_notif_counts and get_unread_counts_by_workspace as authenticated a1.
-- Total unread for a1:
--   channel d1 (workspace c1): 1 access_request + 1 invitation (direct=2), 1 content_change (passive=1)
--   account-wide (channel_id IS NULL): 2 access_request + 2 invitation (direct=4)
-- => get_unread_notif_counts(null): direct=6, passive=1
-- => get_unread_notif_counts(c1):   direct=6, passive=1 (account-wide included in every workspace)
-- => get_unread_counts_by_workspace([c1, c2]): c1 has direct=2, passive=1; c2 omitted.
set local role authenticated;
set local request.jwt.claims to '{"sub":"83000000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (select direct_unread_count from public.get_unread_notif_counts(null)),
    6::bigint,
    'get_unread_notif_counts(null) counts channel-bound and channel-less access_request + invitation in direct_unread_count'
);

select is(
    (select passive_unread_count from public.get_unread_notif_counts(null)),
    1::bigint,
    'get_unread_notif_counts(null) keeps passive_unread_count unchanged'
);

select is(
    (select direct_unread_count from public.get_unread_notif_counts('83000000-0000-4000-8000-0000000000c1')),
    6::bigint,
    'get_unread_notif_counts(workspace) includes workspace and account-wide access_request + invitation'
);

select is(
    (select direct_unread_count
       from public.get_unread_counts_by_workspace(array['83000000-0000-4000-8000-0000000000c1', '83000000-0000-4000-8000-0000000000c2'])
      where workspace_id = '83000000-0000-4000-8000-0000000000c1'),
    2::bigint,
    'get_unread_counts_by_workspace counts channel-bound access_request + invitation in direct_unread_count'
);

select is(
    (select passive_unread_count
       from public.get_unread_counts_by_workspace(array['83000000-0000-4000-8000-0000000000c1', '83000000-0000-4000-8000-0000000000c2'])
      where workspace_id = '83000000-0000-4000-8000-0000000000c1'),
    1::bigint,
    'get_unread_counts_by_workspace keeps passive_unread_count accurate'
);

select is(
    (select count(*)::int
       from public.get_unread_counts_by_workspace(array['83000000-0000-4000-8000-0000000000c1', '83000000-0000-4000-8000-0000000000c2'])
      where workspace_id = '83000000-0000-4000-8000-0000000000c2'),
    0,
    'get_unread_counts_by_workspace omits inaccessible private workspace'
);

-- 17-18. direct_message increments direct_unread_count in both unread-count RPCs (no silent drop).
reset role;
insert into public.notifications (type, sender_user_id, receiver_user_id, channel_id, message_preview, action_url) values
    ('direct_message', '83000000-0000-4000-8000-0000000000a2', '83000000-0000-4000-8000-0000000000a1',
     '83000000-0000-4000-8000-0000000000d1', 'sent you a direct message', '/test-830-public');

set local role authenticated;
set local request.jwt.claims to '{"sub":"83000000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (select direct_unread_count from public.get_unread_notif_counts(null)),
    7::bigint,
    'get_unread_notif_counts counts direct_message in direct_unread_count'
);

select is(
    (select direct_unread_count
       from public.get_unread_counts_by_workspace(array['83000000-0000-4000-8000-0000000000c1', '83000000-0000-4000-8000-0000000000c2'])
      where workspace_id = '83000000-0000-4000-8000-0000000000c1'),
    3::bigint,
    'get_unread_counts_by_workspace counts direct_message in direct_unread_count'
);

select * from finish();
rollback;
