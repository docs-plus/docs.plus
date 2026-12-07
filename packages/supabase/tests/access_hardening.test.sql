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

select plan(28);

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

-- Attempt to mark the hidden Invite only notification read.
update public.notifications
   set readed_at = now()
 where id = '82400000-0000-4000-8000-0000000000f1';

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

-- 13. Confirm non-owner UPDATE on Invite only notification changed 0 rows.
reset role;
select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f1'),
    null::timestamptz,
    'non-owner cannot update notification on Invite only document via RLS'
);

-- 14-15. Account-wide (channel_id IS NULL) notifications remain readable and updatable for live accounts.
insert into public.notifications (id, receiver_user_id, type, message_preview)
values (
    '82400000-0000-4000-8000-0000000000f2',
    '82400000-0000-4000-8000-0000000000a2',
    'system_alert',
    'account-wide alert for peer'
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

reset role;
select isnt(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f2'),
    null::timestamptz,
    'live account marks account-wide notification read'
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

reset role;
select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f4'),
    null::timestamptz,
    'erased account cannot update channel-linked notification via RLS'
);

select is(
    (select readed_at from public.notifications where id = '82400000-0000-4000-8000-0000000000f5'),
    null::timestamptz,
    'erased account cannot update account-wide notification via RLS'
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
