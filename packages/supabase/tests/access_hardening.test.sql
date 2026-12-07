-- Private-document bookmark stats, notification RLS (including erased-account guard),
-- workspace/channel re-join via join_workspace, and anon RPC grant hardening.
-- Runs in one transaction and rolls back so the shared local stack stays untouched.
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
           and not has_function_privilege('authenticated', d.objid, 'execute')
    loop
        execute format('grant execute on function %s to authenticated', fn::regprocedure);
    end loop;
end
$$;

select plan(36);

-- Seed owner (a1), peer (a2), and erased account (a3).
insert into auth.users (id, email) values
    ('82400000-0000-4000-8000-0000000000a1', 'access-owner@example.test'),
    ('82400000-0000-4000-8000-0000000000a2', 'access-peer@example.test'),
    ('82400000-0000-4000-8000-0000000000a3', 'access-erased@example.test');

update public.users
   set created_at = now() - interval '1 day'
 where id = '82400000-0000-4000-8000-0000000000a3';

-- Seed private-target workspace (initially public so pre-seal bookmarks and notifications exist).
insert into public.workspaces (id, name, slug) values
    ('82400000-0000-4000-8000-0000000000d1', 'Private Doc', 'private-doc-824'),
    ('82400000-0000-4000-8000-0000000000d2', 'Rejoin Doc', 'rejoin-doc-824');

insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    (
        '82400000-0000-4000-8000-0000000000c1',
        '82400000-0000-4000-8000-0000000000d1',
        '82400000-0000-4000-8000-0000000000c1',
        'private-ch-824',
        'Private Channel',
        '82400000-0000-4000-8000-0000000000a1',
        'PUBLIC'
    ),
    (
        '82400000-0000-4000-8000-0000000000c2',
        '82400000-0000-4000-8000-0000000000d2',
        '82400000-0000-4000-8000-0000000000c2',
        'rejoin-pub-824',
        'Rejoin Public',
        '82400000-0000-4000-8000-0000000000a1',
        'PUBLIC'
    ),
    (
        '82400000-0000-4000-8000-0000000000c3',
        '82400000-0000-4000-8000-0000000000d2',
        '82400000-0000-4000-8000-0000000000c3',
        'rejoin-grp-824',
        'Rejoin Group',
        '82400000-0000-4000-8000-0000000000a1',
        'GROUP'
    );

insert into public.messages (id, channel_id, user_id, content, type) values
    (
        '82400000-0000-4000-8000-0000000000e1',
        '82400000-0000-4000-8000-0000000000c1',
        '82400000-0000-4000-8000-0000000000a1',
        'Secret message',
        'text'
    );

insert into public.message_bookmarks (user_id, message_id) values
    ('82400000-0000-4000-8000-0000000000a1', '82400000-0000-4000-8000-0000000000e1'),
    ('82400000-0000-4000-8000-0000000000a2', '82400000-0000-4000-8000-0000000000e1');

-- Seed unread notifications before marking doc_priv Invite only and before erasing a3.
insert into public.notifications (id, receiver_user_id, sender_user_id, channel_id, message_id, type, message_preview) values
    (
        '82400000-0000-4000-8000-0000000000f1',
        '82400000-0000-4000-8000-0000000000a2',
        '82400000-0000-4000-8000-0000000000a1',
        '82400000-0000-4000-8000-0000000000c1',
        '82400000-0000-4000-8000-0000000000e1',
        'mention',
        'private mention for peer'
    ),
    (
        '82400000-0000-4000-8000-0000000000f3',
        '82400000-0000-4000-8000-0000000000a1',
        '82400000-0000-4000-8000-0000000000a2',
        '82400000-0000-4000-8000-0000000000c1',
        '82400000-0000-4000-8000-0000000000e1',
        'mention',
        'private mention for owner'
    ),
    (
        '82400000-0000-4000-8000-0000000000f4',
        '82400000-0000-4000-8000-0000000000a3',
        '82400000-0000-4000-8000-0000000000a1',
        '82400000-0000-4000-8000-0000000000c2',
        null,
        'mention',
        'public mention for erased'
    ),
    (
        '82400000-0000-4000-8000-0000000000f5',
        '82400000-0000-4000-8000-0000000000a3',
        null,
        null,
        null,
        'system_alert',
        'system alert for erased'
    );

-- Seal doc_priv as Invite only owned by a1, and soft-delete a3.
insert into public.document_access (document_id, is_private, general_access, owner_id, is_deleted)
values ('82400000-0000-4000-8000-0000000000d1', true, 'invite', '82400000-0000-4000-8000-0000000000a1', false);

update public.users
   set deleted_at = now()
 where id = '82400000-0000-4000-8000-0000000000a3';

-- Seed peer as a departed member of doc_rejoin (both workspace and channel left_at stamped).
insert into public.workspace_members (workspace_id, member_id, follow_state, content_email_muted_at, left_at, updated_at)
values (
    '82400000-0000-4000-8000-0000000000d2',
    '82400000-0000-4000-8000-0000000000a2',
    'muted',
    now() - interval '2 hours',
    now() - interval '2 hours',
    now() - interval '2 hours'
);

insert into public.channel_members (channel_id, member_id, left_at, updated_at) values
    (
        '82400000-0000-4000-8000-0000000000c2',
        '82400000-0000-4000-8000-0000000000a2',
        now() - interval '2 hours',
        now() - interval '2 hours'
    ),
    (
        '82400000-0000-4000-8000-0000000000c3',
        '82400000-0000-4000-8000-0000000000a2',
        now() - interval '2 hours',
        now() - interval '2 hours'
    );

-- 1-9. Non-owner peer gets zero bookmarks and zero notifications on Invite only doc.
set local role authenticated;
set local request.jwt.claims to '{"sub":"82400000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select is(
    public.get_bookmark_stats('82400000-0000-4000-8000-0000000000d1'),
    '{"total":0,"archived":0,"active":0,"unread":0,"read":0}'::jsonb,
    'non-owner gets zero workspace bookmark stats on Invite only document'
);

select is(
    (public.get_bookmark_stats(null)) ->> 'total',
    '0',
    'non-owner gets zero global bookmark stats for Invite only document bookmarks'
);

select is(
    (select count(*)::int from public.notifications where receiver_user_id = '82400000-0000-4000-8000-0000000000a2'),
    0,
    'non-owner direct SELECT on public.notifications hides Invite only rows'
);

select is(
    (public.notifications_summary('82400000-0000-4000-8000-0000000000d1')) ->> 'unread_count',
    '0',
    'non-owner notifications_summary returns zero for Invite only workspace'
);

select is(
    (public.notifications_summary(null)) ->> 'unread_count',
    '0',
    'non-owner global notifications_summary excludes Invite only rows'
);

select is(
    public.get_unread_notif_count('82400000-0000-4000-8000-0000000000d1'),
    0::bigint,
    'non-owner get_unread_notif_count returns zero for Invite only workspace'
);

select is(
    public.get_unread_notif_count(null),
    0::bigint,
    'non-owner global get_unread_notif_count excludes Invite only rows'
);

select is(
    (select count(*)::int from public.get_unread_notifications_paginated('82400000-0000-4000-8000-0000000000d1')),
    0,
    'non-owner get_unread_notifications_paginated returns zero rows for Invite only workspace'
);

select is(
    (select count(*)::int from public.get_unread_notifications_paginated(null)),
    0,
    'non-owner global get_unread_notifications_paginated excludes Invite only rows'
);

-- Attempt to mark the hidden Invite only notification read via direct UPDATE and RPC.
update public.notifications
   set readed_at = now()
 where id = '82400000-0000-4000-8000-0000000000f1';

select is(
    public.mark_workspace_notifications_as_read('82400000-0000-4000-8000-0000000000d1'),
    0,
    'non-owner mark_workspace_notifications_as_read returns 0 on Invite only workspace'
);

-- 10-12. Positive control: owner still sees their bookmark stats and notifications.
set local request.jwt.claims to '{"sub":"82400000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (public.get_bookmark_stats('82400000-0000-4000-8000-0000000000d1')) ->> 'total',
    '1',
    'owner sees bookmark stats on own Invite only document'
);

select is(
    (select count(*)::int from public.notifications where id = '82400000-0000-4000-8000-0000000000f3'),
    1,
    'owner sees direct notification row on own Invite only document'
);

select is(
    public.get_unread_notif_count('82400000-0000-4000-8000-0000000000d1'),
    1::bigint,
    'owner gets unread notification count on own Invite only document'
);

select is(
    public.mark_workspace_notifications_as_read('82400000-0000-4000-8000-0000000000d1'),
    1,
    'owner mark_workspace_notifications_as_read marks own Invite only notification read'
);

-- 13. Confirm non-owner UPDATE and mark_workspace_notifications_as_read left f1 unread, while owner f3 was marked read.
reset role;
select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f1'),
    null::timestamptz,
    'non-owner cannot update notification on Invite only document via RLS or RPC'
);

select isnt(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f3'),
    null::timestamptz,
    'owner notification on Invite only document was stamped read by RPC'
);

-- Seed a hidden GROUP-channel notification for departed member a2 (c3 has left_at set)
-- plus an account-wide system_alert (f2) and verify global mark_workspace_notifications_as_read(null)
-- marks ONLY the accessible alert and leaves both f1 (Invite only) and f6 (departed GROUP) unread.
update public.channel_members
   set left_at = null
 where channel_id = '82400000-0000-4000-8000-0000000000c3'
   and member_id = '82400000-0000-4000-8000-0000000000a2';

insert into public.notifications (id, receiver_user_id, sender_user_id, channel_id, type, message_preview)
values (
    '82400000-0000-4000-8000-0000000000f6',
    '82400000-0000-4000-8000-0000000000a2',
    '82400000-0000-4000-8000-0000000000a1',
    '82400000-0000-4000-8000-0000000000c3',
    'mention',
    'group mention before departure'
);

update public.channel_members
   set left_at = now() - interval '2 hours'
 where channel_id = '82400000-0000-4000-8000-0000000000c3'
   and member_id = '82400000-0000-4000-8000-0000000000a2';

-- 14-15. Account-wide (channel_id IS NULL) notifications remain readable and updatable for live accounts.
insert into public.notifications (id, receiver_user_id, type, message_preview)
values (
    '82400000-0000-4000-8000-0000000000f2',
    '82400000-0000-4000-8000-0000000000a2',
    'system_alert',
    'account-wide alert for peer'
),
(
    '82400000-0000-4000-8000-0000000000f7',
    '82400000-0000-4000-8000-0000000000a2',
    'system_alert',
    'second account-wide alert for global mark-read'
);

set local role authenticated;
set local request.jwt.claims to '{"sub":"82400000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select is(
    (select count(*)::int from public.notifications where id = '82400000-0000-4000-8000-0000000000f2'),
    1,
    'live account reads account-wide notification with null channel_id'
);

update public.notifications
   set readed_at = now()
 where id = '82400000-0000-4000-8000-0000000000f2';

select is(
    public.mark_workspace_notifications_as_read('82400000-0000-4000-8000-0000000000d2'),
    1,
    'scoped mark_workspace_notifications_as_read marks account-wide alert only and skips departed GROUP channel'
);

reset role;
select isnt(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f2'),
    null::timestamptz,
    'live account marks account-wide notification read'
);

select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f6'),
    null::timestamptz,
    'departed GROUP channel notification stays unread after scoped mark_workspace_notifications_as_read'
);

-- Insert one more account-wide alert to prove global mark_workspace_notifications_as_read(null)
-- excludes both f1 (Invite only) and f6 (departed GROUP) from v_marked and from UPDATE.
insert into public.notifications (id, receiver_user_id, type, message_preview)
values (
    '82400000-0000-4000-8000-0000000000f8',
    '82400000-0000-4000-8000-0000000000a2',
    'system_alert',
    'global mark-read control'
);

set local role authenticated;
set local request.jwt.claims to '{"sub":"82400000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select is(
    public.mark_workspace_notifications_as_read(null),
    1,
    'global mark_workspace_notifications_as_read(null) counts only accessible notifications'
);

reset role;
select is(
    (select count(*)::int from public.notifications
      where id in ('82400000-0000-4000-8000-0000000000f1', '82400000-0000-4000-8000-0000000000f6')
        and readed_at is null),
    2,
    'global mark_workspace_notifications_as_read(null) leaves hidden Invite-only and departed GROUP rows unread'
);

-- 16-17. Erased account stays blocked from updating both channel-linked and account-wide notifications.
set local role authenticated;
set local request.jwt.claims to '{"sub":"82400000-0000-4000-8000-0000000000a3","role":"authenticated"}';

update public.notifications
   set readed_at = now()
 where id in (
    '82400000-0000-4000-8000-0000000000f4',
    '82400000-0000-4000-8000-0000000000f5'
 );

select is(
    public.mark_workspace_notifications_as_read(null),
    0,
    'erased account mark_workspace_notifications_as_read(null) returns 0'
);

reset role;
select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f4'),
    null::timestamptz,
    'erased account cannot update channel-linked notification via RLS or RPC'
);

select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f5'),
    null::timestamptz,
    'erased account cannot update account-wide notification via RLS or RPC'
);

-- 18-23. Re-joining via join_workspace clears workspace_members.left_at and PUBLIC channel_members.left_at.
set local role authenticated;
set local request.jwt.claims to '{"sub":"82400000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select is(
    public.join_workspace('82400000-0000-4000-8000-0000000000d2'),
    true,
    'departed member re-joins workspace via join_workspace'
);

select is(
    internal.is_workspace_member('82400000-0000-4000-8000-0000000000d2'),
    true,
    'internal.is_workspace_member succeeds again after re-join'
);

select is(
    internal.is_channel_member('82400000-0000-4000-8000-0000000000c2'),
    true,
    'internal.is_channel_member succeeds again for PUBLIC channel after re-join'
);

reset role;
select is(
    (select array[follow_state, (content_email_muted_at is null)::text, (left_at is null)::text]
       from public.workspace_members
      where workspace_id = '82400000-0000-4000-8000-0000000000d2'
        and member_id = '82400000-0000-4000-8000-0000000000a2'),
    array['none', 'true', 'true'],
    're-join clears workspace_members.left_at and resets follow_state to none'
);

select is(
    (select array[(left_at is null)::text, (updated_at > now() - interval '1 hour')::text]
       from public.channel_members
      where channel_id = '82400000-0000-4000-8000-0000000000c2'
        and member_id = '82400000-0000-4000-8000-0000000000a2'),
    array['true', 'true'],
    're-join clears channel_members.left_at and updates updated_at for PUBLIC channel'
);

select is(
    (select (left_at is not null)
       from public.channel_members
      where channel_id = '82400000-0000-4000-8000-0000000000c3'
        and member_id = '82400000-0000-4000-8000-0000000000a2'),
    true,
    're-join does not restore membership in non-PUBLIC GROUP channel'
);

-- 24-28. Anon EXECUTE revokes and dead create_thread_message drop.
select is(
    has_function_privilege('anon', 'public.get_unread_notif_count(character varying)', 'EXECUTE'),
    false,
    'anon cannot execute get_unread_notif_count'
);

select is(
    has_function_privilege('anon', 'public.get_channel_members_by_last_read_update(character varying, timestamp with time zone)', 'EXECUTE'),
    false,
    'anon cannot execute get_channel_members_by_last_read_update'
);

select is(
    has_function_privilege('anon', 'public.notifications_summary(character varying)', 'EXECUTE'),
    false,
    'anon cannot execute notifications_summary'
);

select is(
    has_function_privilege('anon', 'public.fetch_mentioned_users(character varying, text)', 'EXECUTE'),
    false,
    'anon cannot execute fetch_mentioned_users'
);

select is(
    exists (
        select 1
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname = 'create_thread_message'
    ),
    false,
    'dead public.create_thread_message function is absent'
);

select * from finish();
rollback;
