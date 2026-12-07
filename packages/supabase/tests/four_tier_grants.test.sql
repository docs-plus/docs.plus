-- Four-tier document roles, orthogonal grants, write-gate RLS, media policies,
-- notification RPCs, email/digest send-time revocation, and purge cleanup (#826).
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
           and not (has_function_privilege('anon', d.objid, 'execute')
                    and has_function_privilege('authenticated', d.objid, 'execute'))
    loop
        execute format('grant execute on function %s to anon, authenticated', fn::regprocedure);
    end loop;
end
$$;

select plan(104);

-- Fixture users (826 prefix): a1 owner, a2 full, a3 edit, a4 comment, a5 view, a6 expired, a7 revoked.
insert into auth.users (id, email) values
    ('82600000-0000-4000-8000-0000000000a1', 'owner-826@example.test'),
    ('82600000-0000-4000-8000-0000000000a2', 'full-826@example.test'),
    ('82600000-0000-4000-8000-0000000000a3', 'edit-826@example.test'),
    ('82600000-0000-4000-8000-0000000000a4', 'comment-826@example.test'),
    ('82600000-0000-4000-8000-0000000000a5', 'view-826@example.test'),
    ('82600000-0000-4000-8000-0000000000a6', 'expired-826@example.test'),
    ('82600000-0000-4000-8000-0000000000a7', 'revoked-826@example.test');

-- Enable immediate/digest email prefs for email queue & digest tests.
update public.users
   set notification_preferences = jsonb_build_object(
       'email_enabled', true,
       'email_mentions', true,
       'email_replies', true,
       'email_content_changes', true,
       'email_frequency', 'daily'
   )
 where id in (
     '82600000-0000-4000-8000-0000000000a2',
     '82600000-0000-4000-8000-0000000000a6',
     '82600000-0000-4000-8000-0000000000a7'
 );

-- Schema constraints, generated column, and privilege isolation.
select throws_ok(
    $$insert into public.document_access (document_id, is_private, general_access)
      values ('82600000-0000-4000-8000-0000000000x1', false, 'bogus')$$,
    '23514', null,
    'document_access rejects invalid general_access value'
);

select throws_ok(
    $$insert into public.document_access (document_id, is_private, general_access)
      values ('82600000-0000-4000-8000-0000000000x2', true, 'edit')$$,
    '23514', null,
    'document_access lockstep CHECK rejects is_private=true with general_access=edit'
);

select throws_ok(
    $$insert into public.document_access (document_id, is_private, general_access)
      values ('82600000-0000-4000-8000-0000000000x3', false, 'invite')$$,
    '23514', null,
    'document_access lockstep CHECK rejects is_private=false with general_access=invite'
);

select is(
    has_table_privilege('anon', 'public.document_access_grants', 'SELECT'),
    false,
    'anon has no SELECT privilege on document_access_grants'
);

select is(
    has_table_privilege('authenticated', 'public.document_access_grants', 'SELECT'),
    false,
    'authenticated has no SELECT privilege on document_access_grants'
);

select is(
    has_function_privilege('anon', 'internal.can_post_in_document(character varying, uuid)', 'EXECUTE')
    or has_function_privilege('anon', 'internal.can_post_in_channel(character varying)', 'EXECUTE')
    or has_function_privilege('anon', 'internal.can_post_as_channel_member(character varying)', 'EXECUTE'),
    false,
    'anon cannot execute internal write-gate helpers'
);

select is(
    has_function_privilege('anon', 'internal.can_access_notification_target(uuid, character varying, character varying)', 'EXECUTE')
    or has_function_privilege('authenticated', 'internal.can_access_notification_target(uuid, character varying, character varying)', 'EXECUTE'),
    false,
    'browser roles cannot execute internal.can_access_notification_target'
);

select is(
    has_function_privilege('anon', 'internal.is_email_category_enabled(jsonb, public.notification_category)', 'EXECUTE')
    or has_function_privilege('authenticated', 'internal.is_email_category_enabled(jsonb, public.notification_category)', 'EXECUTE'),
    false,
    'browser roles cannot execute internal.is_email_category_enabled'
);

select is(
    has_function_privilege('service_role', 'internal.is_email_category_enabled(jsonb, public.notification_category)', 'EXECUTE'),
    true,
    'service_role holds EXECUTE on internal.is_email_category_enabled'
);

select is(
    has_table_privilege('anon', 'internal.accessible_channels', 'SELECT')
    or has_table_privilege('authenticated', 'internal.accessible_channels', 'SELECT'),
    false,
    'browser roles have no SELECT privilege on internal.accessible_channels'
);

-- Seed workspaces & channels: d1 invite, d2 view, d3 comment, d4 purge target.
insert into public.workspaces (id, name, slug) values
    ('82600000-0000-4000-8000-0000000000d1', 'Invite Doc', 'invite-doc-826'),
    ('82600000-0000-4000-8000-0000000000d2', 'View Doc', 'view-doc-826'),
    ('82600000-0000-4000-8000-0000000000d3', 'Comment Doc', 'comment-doc-826'),
    ('82600000-0000-4000-8000-0000000000d4', 'Purge Doc', 'purge-doc-826');

-- Workspace main channels (id = workspace_id so notify_document_content_change works).
insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000d1', 'ch-d1', 'Invite Main', '82600000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000d2', 'ch-d2', 'View Main', '82600000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000d3', 'ch-d3', 'Comment Main', '82600000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('82600000-0000-4000-8000-0000000000d4', '82600000-0000-4000-8000-0000000000d4', '82600000-0000-4000-8000-0000000000d4', 'ch-d4', 'Purge Main', '82600000-0000-4000-8000-0000000000a1', 'PUBLIC');

-- Seed messages, pre-existing media, bookmarks, and notifications BEFORE sealing d1 Invite only
-- so revoked/view/expired users have historical rows to test RLS hiding and write denial.
insert into public.messages (id, channel_id, user_id, content, type) values
    ('82600000-0000-4000-8000-0000000000e1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a1', 'owner msg on d1', 'text'),
    ('82600000-0000-4000-8000-0000000000e2', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a5', 'prior msg by view user', 'text'),
    ('82600000-0000-4000-8000-0000000000e3', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a4', 'prior msg by comment user', 'text'),
    ('82600000-0000-4000-8000-0000000000e4', '82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a1', 'owner msg on d2', 'text'),
    ('82600000-0000-4000-8000-0000000000e5', '82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a1', 'owner msg on d3', 'text');

-- Pre-seed reaction from a5 (who will become view-only) so we can verify remove_reaction is blocked.
update public.messages
   set reactions = '{"👍":[{"user_id":"82600000-0000-4000-8000-0000000000a5","created_at":"2026-12-01T00:00:00.000Z"}]}'::jsonb
 where id = '82600000-0000-4000-8000-0000000000e1';

-- Pre-seed storage objects owned by a2 (full), a5 (view), a6 (expired), a7 (revoked) in d1.
insert into storage.objects (bucket_id, name) values
    ('media', '82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-own.png'),
    ('media', '82600000-0000-4000-8000-0000000000a5/82600000-0000-4000-8000-0000000000d1/view-own.png'),
    ('media', '82600000-0000-4000-8000-0000000000a6/82600000-0000-4000-8000-0000000000d1/exp-own.png'),
    ('media', '82600000-0000-4000-8000-0000000000a7/82600000-0000-4000-8000-0000000000d1/rev-own.png');

-- Seed memberships for all users on d1 and d2/d3 where needed.
insert into public.workspace_members (workspace_id, member_id, follow_state) values
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a1', 'following'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a2', 'following'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a3', 'following'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a4', 'following'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a5', 'following'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a6', 'following'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a7', 'following'),
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a1', 'following'),
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a4', 'following'),
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a7', 'following'),
    ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a5', 'following')
on conflict (workspace_id, member_id) do nothing;

insert into public.channel_members (channel_id, member_id) values
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a2'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a3'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a4'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a5'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a6'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a7'),
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a4'),
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a7'),
    ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a5')
on conflict (channel_id, member_id) do nothing;

-- Seed bookmarks on d1 message e1 for every role tier.
insert into public.message_bookmarks (user_id, message_id) values
    ('82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000e1'),
    ('82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000e1'),
    ('82600000-0000-4000-8000-0000000000a5', '82600000-0000-4000-8000-0000000000e1'),
    ('82600000-0000-4000-8000-0000000000a6', '82600000-0000-4000-8000-0000000000e1'),
    ('82600000-0000-4000-8000-0000000000a7', '82600000-0000-4000-8000-0000000000e1');

-- Seed unread + read notifications on d1 BEFORE sealing so we test all 5 notification RPCs
-- for granted (a2 full, a5 view), expired (a6), and revoked (a7).
insert into public.notifications (id, receiver_user_id, sender_user_id, channel_id, message_id, type, message_preview, readed_at) values
    ('82600000-0000-4000-8000-0000000000f1', '82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000e1', 'mention', 'hi full', null),
    ('82600000-0000-4000-8000-0000000000f2', '82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000e1', 'reply', 'read reply full', now()),
    ('82600000-0000-4000-8000-0000000000f3', '82600000-0000-4000-8000-0000000000a5', '82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000e1', 'mention', 'hi view', null),
    ('82600000-0000-4000-8000-0000000000f4', '82600000-0000-4000-8000-0000000000a5', '82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000e1', 'reply', 'read reply view', now()),
    ('82600000-0000-4000-8000-0000000000f5', '82600000-0000-4000-8000-0000000000a6', '82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000e1', 'mention', 'hi expired', null),
    ('82600000-0000-4000-8000-0000000000f6', '82600000-0000-4000-8000-0000000000a7', '82600000-0000-4000-8000-0000000000a1', '82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000e1', 'mention', 'hi revoked', null);

-- Configure document_access and document_access_grants.
insert into public.document_access (document_id, is_private, general_access, owner_id, is_deleted) values
    ('82600000-0000-4000-8000-0000000000d1', true,  'invite',  '82600000-0000-4000-8000-0000000000a1', false),
    ('82600000-0000-4000-8000-0000000000d2', false, 'view',    '82600000-0000-4000-8000-0000000000a1', false),
    ('82600000-0000-4000-8000-0000000000d3', false, 'comment', '82600000-0000-4000-8000-0000000000a1', false),
    ('82600000-0000-4000-8000-0000000000d4', true,  'invite',  '82600000-0000-4000-8000-0000000000a1', false);

insert into public.document_access_grants (document_id, user_id, role, expires_at) values
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a2', 'full',    null),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a3', 'edit',    now() + interval '1 hour'),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a4', 'comment', null),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a5', 'view',    null),
    ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a6', 'full',    now() - interval '1 minute'),
    -- Orthogonal grants on public docs:
    -- a4 has comment grant on general_access='view' doc d2 -> max(view, comment) = comment (can post)
    ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a4', 'comment', null),
    -- a5 has view grant on general_access='comment' doc d3 -> max(comment, view) = comment (can post)
    ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a5', 'view',    null),
    -- Purge fixture grants on d4:
    ('82600000-0000-4000-8000-0000000000d4', '82600000-0000-4000-8000-0000000000a2', 'edit',    null),
    ('82600000-0000-4000-8000-0000000000d4', '82600000-0000-4000-8000-0000000000a5', 'view',    null);

-- Generated column can_post values.
select is(
    (select array_agg(role || ':' || can_post::text order by role)
       from public.document_access_grants
      where document_id = '82600000-0000-4000-8000-0000000000d1'
        and user_id in (
            '82600000-0000-4000-8000-0000000000a2',
            '82600000-0000-4000-8000-0000000000a3',
            '82600000-0000-4000-8000-0000000000a4',
            '82600000-0000-4000-8000-0000000000a5'
        )),
    array['comment:true', 'edit:true', 'full:true', 'view:false'],
    'generated can_post is true for full/edit/comment and false for view'
);

select is(
    internal.can_post_in_document('82600000-0000-4000-8000-0000000000d1', null::uuid),
    false,
    'can_post_in_document returns false for NULL caller'
);

-- Invite-only doc d1: full (a2) can write and see all notification RPCs.
set local storage.allow_delete_query to 'true';

set local role authenticated;
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select is(public.join_workspace('82600000-0000-4000-8000-0000000000d1'), true, 'full grantee joins Invite-only workspace');

select lives_ok(
    $$insert into public.channels (workspace_id, heading_id, created_by, name, slug)
      values ('82600000-0000-4000-8000-0000000000d1', 'h-full-826', '82600000-0000-4000-8000-0000000000a2', 'Full Heading', 'h-full-826')$$,
    'full grantee creates heading channel on Invite-only doc'
);

select lives_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a2', 'msg by full')$$,
    'full grantee inserts message on Invite-only doc'
);

select lives_ok(
    $$select public.add_reaction('82600000-0000-4000-8000-0000000000e1', '🎉')$$,
    'full grantee adds reaction on Invite-only doc'
);

select lives_ok(
    $$select public.remove_reaction('82600000-0000-4000-8000-0000000000e1', '🎉')$$,
    'full grantee removes reaction on Invite-only doc'
);

select results_eq(
    $$insert into storage.objects (bucket_id, name)
      values ('media', '82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-new.png')
      returning name$$,
    $$values ('82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-new.png'::text)$$,
    'full grantee uploads media on Invite-only doc'
);

select results_eq(
    $$update storage.objects
         set metadata = '{"updated":true}'::jsonb
       where bucket_id = 'media'
         and name = '82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-own.png'
      returning name$$,
    $$values ('82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-own.png'::text)$$,
    'full grantee updates own media on Invite-only doc'
);

select results_eq(
    $$delete from storage.objects
       where bucket_id = 'media'
         and name = '82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-own.png'
      returning name$$,
    $$values ('82600000-0000-4000-8000-0000000000a2/82600000-0000-4000-8000-0000000000d1/full-own.png'::text)$$,
    'full grantee deletes own media on Invite-only doc'
);

select is(
    (public.get_bookmark_stats('82600000-0000-4000-8000-0000000000d1')) ->> 'total',
    '1',
    'full grantee reads bookmark stats on Invite-only doc'
);

-- All 5 notification RPCs for full grantee (a2) on Invite-only doc d1:
select is(
    (public.notifications_summary('82600000-0000-4000-8000-0000000000d1')) ->> 'unread_count',
    '1',
    'full grantee notifications_summary sees Invite-only unread count'
);

select is(
    (public.notifications_summary('82600000-0000-4000-8000-0000000000d1')) ->> 'unread_mention_count',
    '1',
    'full grantee notifications_summary sees Invite-only unread mention count'
);

select is(
    (select count(*)::int from public.get_unread_notifications_paginated('82600000-0000-4000-8000-0000000000d1')),
    1,
    'full grantee get_unread_notifications_paginated sees Invite-only row'
);

select is(
    (select direct_unread_count from public.get_unread_notif_counts('82600000-0000-4000-8000-0000000000d1')),
    1::bigint,
    'full grantee get_unread_notif_counts sees Invite-only direct count'
);

select is(
    (select direct_unread_count from public.get_unread_counts_by_workspace(array['82600000-0000-4000-8000-0000000000d1'])),
    1::bigint,
    'full grantee get_unread_counts_by_workspace sees Invite-only direct count'
);

select is(
    (select count(*)::int from public.get_workspace_notifications(null, '82600000-0000-4000-8000-0000000000d1', 10, 0, false)),
    1,
    'full grantee get_workspace_notifications (unread) sees Invite-only row'
);

select is(
    (select count(*)::int from public.get_workspace_notifications(null, '82600000-0000-4000-8000-0000000000d1', 10, 0, true)),
    1,
    'full grantee get_workspace_notifications (read) sees Invite-only row'
);

select is(
    (select count(*)::int from public.get_workspace_notifications(null, '82600000-0000-4000-8000-0000000000d1', 10, 0, null)),
    1,
    'full grantee get_workspace_notifications (p_is_read=null) defaults to unread Invite-only row'
);

-- edit (a3, unexpired) and comment (a4) can write on Invite-only doc d1.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a3","role":"authenticated"}';

select lives_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a3', 'msg by edit')$$,
    'unexpired edit grantee inserts message on Invite-only doc'
);

select lives_ok(
    $$select public.add_reaction('82600000-0000-4000-8000-0000000000e1', '🔥')$$,
    'unexpired edit grantee adds reaction on Invite-only doc'
);

set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a4","role":"authenticated"}';

select lives_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a4', 'msg by comment')$$,
    'comment grantee inserts message on Invite-only doc'
);

select results_eq(
    $$update public.messages set content = 'edited by comment'
       where id = '82600000-0000-4000-8000-0000000000e3'
      returning content$$,
    $$values ('edited by comment'::text)$$,
    'comment grantee updates own message on Invite-only doc'
);

-- view grantee (a5) on d1: reads, cursor, bookmarks, and notifs allowed; all chat/media writes blocked.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a5","role":"authenticated"}';

select is(public.join_workspace('82600000-0000-4000-8000-0000000000d1'), true, 'view grantee can still join_workspace on Invite-only doc');

select is(
    (select count(*)::int from public.messages where id = '82600000-0000-4000-8000-0000000000e1'),
    1,
    'view grantee can read messages on Invite-only doc'
);

select is(
    (public.get_bookmark_stats('82600000-0000-4000-8000-0000000000d1')) ->> 'total',
    '1',
    'view grantee can read bookmark stats on Invite-only doc'
);

select is(
    (public.notifications_summary('82600000-0000-4000-8000-0000000000d1')) ->> 'unread_count',
    '1',
    'view grantee notifications_summary sees Invite-only unread count'
);

select is(
    (select count(*)::int from public.get_unread_notifications_paginated('82600000-0000-4000-8000-0000000000d1')),
    1,
    'view grantee get_unread_notifications_paginated sees Invite-only row'
);

select is(
    (select direct_unread_count from public.get_unread_notif_counts('82600000-0000-4000-8000-0000000000d1')),
    1::bigint,
    'view grantee get_unread_notif_counts sees Invite-only count'
);

select is(
    (select direct_unread_count from public.get_unread_counts_by_workspace(array['82600000-0000-4000-8000-0000000000d1'])),
    1::bigint,
    'view grantee get_unread_counts_by_workspace sees Invite-only count'
);

select is(
    (select count(*)::int from public.get_workspace_notifications(null, '82600000-0000-4000-8000-0000000000d1', 10, 0, true)),
    1,
    'view grantee get_workspace_notifications (read) sees Invite-only row'
);

select is(
    public.mark_workspace_notifications_as_read('82600000-0000-4000-8000-0000000000d1'),
    1,
    'view grantee can mark own Invite-only notification read via mark_workspace_notifications_as_read'
);

select lives_ok(
    $$select public.advance_read_cursor('82600000-0000-4000-8000-0000000000d1', 1)$$,
    'view grantee can advance read cursor on Invite-only doc'
);

select lives_ok(
    $$insert into public.channel_members (channel_id, member_id)
      select c.id, '82600000-0000-4000-8000-0000000000a5'::uuid
        from public.channels c
       where c.workspace_id = '82600000-0000-4000-8000-0000000000d1'
         and c.heading_id = 'h-full-826'$$,
    'view grantee can join a PUBLIC heading channel via channel_members_join_insert'
);

-- Write denials for view grantee (a5):
select throws_ok(
    $$insert into public.channels (workspace_id, heading_id, created_by, name, slug)
      values ('82600000-0000-4000-8000-0000000000d1', 'h-view-826', '82600000-0000-4000-8000-0000000000a5', 'View Heading', 'h-view-826')$$,
    '42501', null,
    'view grantee cannot insert heading channel'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a5', 'blocked view msg')$$,
    '42501', null,
    'view grantee cannot insert message'
);

update public.messages set content = 'blocked edit' where id = '82600000-0000-4000-8000-0000000000e2';

select throws_ok(
    $$select public.add_reaction('82600000-0000-4000-8000-0000000000e1', '❤️')$$,
    '42501', 'forbidden',
    'view grantee cannot add reaction'
);

select throws_ok(
    $$select public.remove_reaction('82600000-0000-4000-8000-0000000000e1', '👍')$$,
    '42501', 'forbidden',
    'view grantee cannot remove reaction'
);

select throws_ok(
    $$insert into storage.objects (bucket_id, name)
      values ('media', '82600000-0000-4000-8000-0000000000a5/82600000-0000-4000-8000-0000000000d1/blocked.png')$$,
    '42501', null,
    'view grantee cannot upload media'
);

update storage.objects
   set metadata = '{"hacked":true}'::jsonb
 where bucket_id = 'media'
   and name = '82600000-0000-4000-8000-0000000000a5/82600000-0000-4000-8000-0000000000d1/view-own.png';

delete from storage.objects
 where bucket_id = 'media'
   and name = '82600000-0000-4000-8000-0000000000a5/82600000-0000-4000-8000-0000000000d1/view-own.png';

reset role;
select is(
    (select content from public.messages where id = '82600000-0000-4000-8000-0000000000e2'),
    'prior msg by view user',
    'view grantee UPDATE on own message affects 0 rows'
);

select is(
    (select metadata from storage.objects
      where bucket_id = 'media'
        and name = '82600000-0000-4000-8000-0000000000a5/82600000-0000-4000-8000-0000000000d1/view-own.png'),
    null::jsonb,
    'view grantee UPDATE on own media affects 0 rows'
);

select is(
    (select count(*)::int from storage.objects
      where bucket_id = 'media'
        and name = '82600000-0000-4000-8000-0000000000a5/82600000-0000-4000-8000-0000000000d1/view-own.png'),
    1,
    'view grantee DELETE on own media affects 0 rows'
);

-- Expired grantee (a6) and revoked user (a7) on d1: all reads, writes, media, and notif RPCs blocked.
set local role authenticated;
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a6","role":"authenticated"}';

select throws_ok(
    $$select public.join_workspace('82600000-0000-4000-8000-0000000000d1')$$,
    '42501', 'Access denied',
    'expired grantee cannot join_workspace on Invite-only doc'
);

select is(
    (public.get_bookmark_stats('82600000-0000-4000-8000-0000000000d1')) ->> 'total',
    '0',
    'expired grantee sees zero bookmark stats on Invite-only doc'
);

select is(
    (public.notifications_summary('82600000-0000-4000-8000-0000000000d1')) ->> 'unread_count',
    '0',
    'expired grantee notifications_summary returns 0'
);

select is(
    (select count(*)::int from public.get_unread_notifications_paginated('82600000-0000-4000-8000-0000000000d1')),
    0,
    'expired grantee get_unread_notifications_paginated returns 0'
);

select is(
    (select direct_unread_count from public.get_unread_notif_counts('82600000-0000-4000-8000-0000000000d1')),
    0::bigint,
    'expired grantee get_unread_notif_counts returns 0'
);

select is(
    (select count(*)::int from public.get_unread_counts_by_workspace(array['82600000-0000-4000-8000-0000000000d1'])),
    0,
    'expired grantee get_unread_counts_by_workspace returns 0 rows'
);

select is(
    (select count(*)::int from public.get_workspace_notifications(null, '82600000-0000-4000-8000-0000000000d1', 10, 0, false)),
    0,
    'expired grantee get_workspace_notifications returns 0 rows'
);

select is(
    public.mark_workspace_notifications_as_read('82600000-0000-4000-8000-0000000000d1'),
    0,
    'expired grantee mark_workspace_notifications_as_read returns 0 on Invite-only doc'
);

select is(
    public.mark_workspace_notifications_as_read(null),
    0,
    'expired grantee global mark_workspace_notifications_as_read(null) returns 0'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a6', 'expired msg')$$,
    '42501', null,
    'expired grantee cannot insert message'
);

-- Revoked user (a7) cannot delete pre-existing media or see notifications.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a7","role":"authenticated"}';

delete from storage.objects
 where bucket_id = 'media'
   and name = '82600000-0000-4000-8000-0000000000a7/82600000-0000-4000-8000-0000000000d1/rev-own.png';

select is(
    (public.notifications_summary('82600000-0000-4000-8000-0000000000d1')) ->> 'unread_count',
    '0',
    'revoked user notifications_summary returns 0'
);

select is(
    public.mark_workspace_notifications_as_read('82600000-0000-4000-8000-0000000000d1'),
    0,
    'revoked user mark_workspace_notifications_as_read returns 0 on Invite-only doc'
);

select is(
    public.mark_workspace_notifications_as_read(null),
    0,
    'revoked user global mark_workspace_notifications_as_read(null) returns 0'
);

reset role;
select is(
    (select count(*)::int from public.notifications
      where id in ('82600000-0000-4000-8000-0000000000f5', '82600000-0000-4000-8000-0000000000f6')
        and readed_at is null),
    2,
    'expired and revoked Invite-only notifications stay unread after mark_workspace_notifications_as_read'
);
select is(
    (select count(*)::int from storage.objects
      where bucket_id = 'media'
        and name = '82600000-0000-4000-8000-0000000000a7/82600000-0000-4000-8000-0000000000d1/rev-own.png'),
    1,
    'revoked user DELETE on own media on Invite-only doc affects 0 rows'
);

-- Orthogonal general_access + personal grant (d2=view, d3=comment) and single-hop membership guards.
set local role authenticated;
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a7","role":"authenticated"}';

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a7', 'blocked on view doc')$$,
    '42501', null,
    'ungranted user cannot post on general_access=view doc'
);

select is(
    (select count(*)::int from public.messages where id = '82600000-0000-4000-8000-0000000000e4'),
    1,
    'ungranted user can read messages on general_access=view doc'
);

-- a4 has personal 'comment' grant on general_access='view' doc d2 -> CAN post.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select lives_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a4', 'comment grant beats view floor')$$,
    'personal comment grant allows posting on general_access=view doc'
);

-- Owner (a1) on general_access='view' doc d2 -> CAN post.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select lives_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d2', '82600000-0000-4000-8000-0000000000a1', 'owner posts on view doc')$$,
    'owner can post on general_access=view doc'
);

-- a5 has personal 'view' grant on general_access='comment' doc d3 -> max(comment, view)=comment -> CAN post.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a5","role":"authenticated"}';
select lives_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a5', 'general comment floor beats view grant')$$,
    'general_access=comment floor allows posting even with view personal grant'
);

-- Single-hop membership invariants: a7 is NOT a workspace/channel member of comment-floor doc d3
-- and must be refused on BOTH channels_member_insert and chat media upload.
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a7","role":"authenticated"}';
select throws_ok(
    $$insert into public.channels (workspace_id, heading_id, created_by, name, slug)
      values ('82600000-0000-4000-8000-0000000000d3', 'h-nonmember-826', '82600000-0000-4000-8000-0000000000a7', 'Blocked', 'h-nonmember-826')$$,
    '42501', null,
    'single-hop channels_member_insert refuses non-workspace-member even on general_access=comment doc'
);

select throws_ok(
    $$insert into storage.objects (bucket_id, name)
      values ('media', '82600000-0000-4000-8000-0000000000a7/82600000-0000-4000-8000-0000000000d3/nonmember.png')$$,
    '42501', null,
    'single-hop can_post_as_channel_member refuses non-channel-member upload on PUBLIC comment doc'
);

-- Departed workspace & channel member (left_at set) is also refused by both single-hop policies.
reset role;
insert into public.workspace_members (workspace_id, member_id, left_at)
values ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a7', now() - interval '1 hour');
insert into public.channel_members (channel_id, member_id, left_at)
values ('82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000a7', now() - interval '1 hour');

set local role authenticated;
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a7","role":"authenticated"}';
select throws_ok(
    $$insert into public.channels (workspace_id, heading_id, created_by, name, slug)
      values ('82600000-0000-4000-8000-0000000000d3', 'h-left-826', '82600000-0000-4000-8000-0000000000a7', 'Left', 'h-left-826')$$,
    '42501', null,
    'single-hop channels_member_insert refuses departed workspace member (left_at set)'
);

select throws_ok(
    $$insert into storage.objects (bucket_id, name)
      values ('media', '82600000-0000-4000-8000-0000000000a7/82600000-0000-4000-8000-0000000000d3/left.png')$$,
    '42501', null,
    'single-hop can_post_as_channel_member refuses departed channel member upload (left_at set)'
);

-- Content-change fan-out, email queue, digest compilation, and category allowlist.
reset role;

-- On Invite-only doc d1: owner a1, full a2, edit a3, comment a4, view a5 are active & following (5 users);
-- a6 is expired and a7 is revoked (must NOT be notified). Suppress a1 as actor/editor -> expect 4 rows.
select is(
    public.notify_document_content_change(
        '82600000-0000-4000-8000-0000000000d1',
        array['82600000-0000-4000-8000-0000000000a1'::uuid],
        null,
        '82600000-0000-4000-8000-0000000000a1'::uuid,
        'https://docs.plus/d1#history?compare=since',
        '{}'::uuid[]
    ),
    4,
    'notify_document_content_change (p_only_user=null) notifies 4 active grantees and skips expired/revoked'
);

select is(
    (select count(*)::int from public.notifications
      where channel_id = '82600000-0000-4000-8000-0000000000d1'
        and type = 'content_change'
        and receiver_user_id in ('82600000-0000-4000-8000-0000000000a6', '82600000-0000-4000-8000-0000000000a7')),
    0,
    'notify_document_content_change writes zero rows for expired/revoked users'
);

-- Re-arm 24h dedupe and verify legacy p_only_user = owner also fans out to active granted followers (4 + owner = 5, minus suppressed a2 = 4).
update public.notifications
   set readed_at = now()
 where channel_id = '82600000-0000-4000-8000-0000000000d1'
   and type = 'content_change';

select is(
    public.notify_document_content_change(
        '82600000-0000-4000-8000-0000000000d1',
        array['82600000-0000-4000-8000-0000000000a2'::uuid],
        '82600000-0000-4000-8000-0000000000a1'::uuid,
        '82600000-0000-4000-8000-0000000000a2'::uuid,
        'https://docs.plus/d1#history?compare=since',
        '{}'::uuid[]
    ),
    4,
    'notify_document_content_change (p_only_user=owner) reaches owner plus active granted followers'
);

-- Test send-time revocation & single-pass category skip in process_email_queue() and compile_digest_emails():
-- Queue due immediate + digest rows for a2 (active full) and a6 (expired) pointing at their d1 notifications,
-- plus a reaction notification for a2 (email_reactions defaults false) to prove single-pass mixed compile + skip.
insert into public.notifications (id, receiver_user_id, sender_user_id, channel_id, message_id, type, message_preview, readed_at, baseline_at)
values
    (
        '82600000-0000-4000-8000-0000000000f7',
        '82600000-0000-4000-8000-0000000000a2',
        '82600000-0000-4000-8000-0000000000a1',
        '82600000-0000-4000-8000-0000000000d1',
        '82600000-0000-4000-8000-0000000000e1',
        'reaction',
        '👍 hi full',
        null,
        null
    ),
    (
        '82600000-0000-4000-8000-0000000000f8',
        '82600000-0000-4000-8000-0000000000a2',
        '82600000-0000-4000-8000-0000000000a1',
        '82600000-0000-4000-8000-0000000000d1',
        null,
        'content_change',
        'Document updated',
        null,
        '2026-12-01T10:00:00Z'::timestamptz
    );

delete from public.email_queue
 where user_id in (
     '82600000-0000-4000-8000-0000000000a2',
     '82600000-0000-4000-8000-0000000000a6'
 );

insert into public.email_queue (id, notification_id, user_id, workspace_id, email_type, status, scheduled_for) values
    ('82600000-0000-4000-8000-000000000101', '82600000-0000-4000-8000-0000000000f1', '82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000d1', 'immediate', 'pending', now() - interval '1 minute'),
    ('82600000-0000-4000-8000-000000000102', '82600000-0000-4000-8000-0000000000f5', '82600000-0000-4000-8000-0000000000a6', '82600000-0000-4000-8000-0000000000d1', 'immediate', 'pending', now() - interval '1 minute'),
    ('82600000-0000-4000-8000-000000000103', '82600000-0000-4000-8000-0000000000f1', '82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000d1', 'digest',    'pending', now() - interval '1 minute'),
    ('82600000-0000-4000-8000-000000000104', '82600000-0000-4000-8000-0000000000f5', '82600000-0000-4000-8000-0000000000a6', '82600000-0000-4000-8000-0000000000d1', 'digest',    'pending', now() - interval '1 minute'),
    ('82600000-0000-4000-8000-000000000105', '82600000-0000-4000-8000-0000000000f7', '82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000d1', 'digest',    'pending', now() - interval '1 minute'),
    ('82600000-0000-4000-8000-000000000106', '82600000-0000-4000-8000-0000000000f8', '82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000d1', 'digest',    'pending', now() - interval '1 minute');

-- Stamp real avatar metadata on sender (a1) and recipient (a2) to verify pgmq avatar payload propagation.
update public.users
   set avatar_url = 'https://lh3.googleusercontent.com/a/sender-a1',
       avatar_updated_at = '2026-12-07T08:00:00Z'::timestamptz
 where id = '82600000-0000-4000-8000-0000000000a1';

update public.users
   set avatar_url = 'https://lh3.googleusercontent.com/a/recipient-a2',
       avatar_updated_at = '2026-12-07T09:00:00Z'::timestamptz
 where id = '82600000-0000-4000-8000-0000000000a2';

do $$
begin
    perform public.process_email_queue();
    perform public.compile_digest_emails();
end;
$$;

select is(
    (select status from public.email_queue where id = '82600000-0000-4000-8000-000000000101'),
    'processing',
    'process_email_queue enqueues immediate email for active Invite-only grantee'
);

select is(
    (select array[status, error_message] from public.email_queue where id = '82600000-0000-4000-8000-000000000102'),
    array['skipped', 'Access revoked'],
    'process_email_queue skips immediate email for expired Invite-only grantee'
);

select is(
    (select status from public.email_queue where id = '82600000-0000-4000-8000-000000000103'),
    'processing',
    'compile_digest_emails compiles digest for active Invite-only grantee'
);

select is(
    (select array[status, error_message] from public.email_queue where id = '82600000-0000-4000-8000-000000000104'),
    array['skipped', 'Access revoked'],
    'compile_digest_emails skips digest for expired Invite-only grantee'
);

select is(
    (select array[status, error_message] from public.email_queue where id = '82600000-0000-4000-8000-000000000105'),
    array['skipped', 'Notification type disabled by user'],
    'compile_digest_emails single-pass CTE skips disabled reaction category alongside compiled row'
);

select is(
    (select (item ->> 'baseline_at')::timestamptz
       from pgmq.q_email_notifications_queue q,
            lateral jsonb_array_elements(q.message -> 'notifications') item
      where q.message ->> 'type' = 'digest'
        and q.message ->> 'recipient_id' = '82600000-0000-4000-8000-0000000000a2'
        and item ->> 'queue_id' = '82600000-0000-4000-8000-000000000106'
      order by q.msg_id desc
      limit 1),
    '2026-12-01T10:00:00Z'::timestamptz,
    'compile_digest_emails exports frozen baseline_at into pgmq digest notification payload'
);

select is(
    (select array[
        q.message ->> 'recipient_avatar_url',
        ((q.message ->> 'recipient_avatar_updated_at')::timestamptz at time zone 'UTC')::text,
        item ->> 'sender_id',
        item ->> 'sender_avatar_url',
        ((item ->> 'sender_avatar_updated_at')::timestamptz at time zone 'UTC')::text
     ]
       from pgmq.q_email_notifications_queue q,
            lateral jsonb_array_elements(q.message -> 'notifications') item
      where q.message ->> 'type' = 'digest'
        and q.message ->> 'recipient_id' = '82600000-0000-4000-8000-0000000000a2'
        and item ->> 'queue_id' = '82600000-0000-4000-8000-000000000103'
      order by q.msg_id desc
      limit 1),
    array[
        'https://lh3.googleusercontent.com/a/recipient-a2',
        '2026-12-07 09:00:00',
        '82600000-0000-4000-8000-0000000000a1',
        'https://lh3.googleusercontent.com/a/sender-a1',
        '2026-12-07 08:00:00'
    ],
    'compile_digest_emails exports recipient and sender avatar fields into pgmq payload'
);

select is(
    (select ((q.message ->> 'sender_avatar_updated_at')::timestamptz at time zone 'UTC')::text
       from pgmq.q_email_notifications_queue q
      where q.message ->> 'queue_id' = '82600000-0000-4000-8000-000000000101'
      order by q.msg_id desc
      limit 1),
    '2026-12-07 08:00:00',
    'process_email_queue exports sender_avatar_updated_at into pgmq immediate payload'
);

select is(
    array[
        internal.is_email_category_enabled('{}'::jsonb, 'mention'),
        internal.is_email_category_enabled('{}'::jsonb, 'channel_event'),
        internal.is_email_category_enabled('{}'::jsonb, 'reply'),
        internal.is_email_category_enabled('{}'::jsonb, 'content_change'),
        internal.is_email_category_enabled('{}'::jsonb, 'reaction'),
        internal.is_email_category_enabled('{}'::jsonb, 'message'),
        internal.is_email_category_enabled('{}'::jsonb, 'system_alert')
    ],
    array[true, true, true, true, false, false, false],
    'is_email_category_enabled enforces exact category defaults and allowlist'
);

select is(
    array[
        internal.is_email_category_enabled('{"email_mentions":false,"email_reactions":true}'::jsonb, 'mention'),
        internal.is_email_category_enabled('{"email_mentions":false,"email_reactions":true}'::jsonb, 'reaction'),
        internal.is_email_category_enabled('{"email_mentions":true,"email_replies":true,"email_reactions":true,"email_content_changes":true}'::jsonb, 'message')
    ],
    array[false, true, false],
    'is_email_category_enabled honors per-category overrides while excluding non-allowlisted types'
);

-- Trashed (is_deleted=true) blocks even active full grantee (a2) everywhere.
update public.document_access
   set is_deleted = true
 where document_id = '82600000-0000-4000-8000-0000000000d1';

set local role authenticated;
set local request.jwt.claims to '{"sub":"82600000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('82600000-0000-4000-8000-0000000000d1', '82600000-0000-4000-8000-0000000000a2', 'blocked trashed msg')$$,
    '42501', null,
    'trashed is_deleted blocks message insert even for active full grantee'
);

select throws_ok(
    $$select public.add_reaction('82600000-0000-4000-8000-0000000000e1', '😢')$$,
    '42501', 'forbidden',
    'trashed is_deleted blocks reaction even for active full grantee'
);

select is(
    (public.get_bookmark_stats('82600000-0000-4000-8000-0000000000d1')) ->> 'total',
    '0',
    'trashed is_deleted hides bookmark stats even from active full grantee'
);

select is(
    (public.notifications_summary('82600000-0000-4000-8000-0000000000d1')) ->> 'unread_count',
    '0',
    'trashed is_deleted hides notifications_summary even from active full grantee'
);

select is(
    (select count(*)::int from public.get_unread_counts_by_workspace(array['82600000-0000-4000-8000-0000000000d1'])),
    0,
    'trashed is_deleted hides get_unread_counts_by_workspace even from active full grantee'
);

select is(
    (select count(*)::int from public.get_workspace_notifications(null, '82600000-0000-4000-8000-0000000000d1', 10, 0, false)),
    0,
    'trashed is_deleted hides get_workspace_notifications even from active full grantee'
);

select is(
    public.mark_workspace_notifications_as_read('82600000-0000-4000-8000-0000000000d1'),
    0,
    'trashed is_deleted blocks mark_workspace_notifications_as_read even for active full grantee'
);

select is(
    public.mark_workspace_notifications_as_read(null),
    0,
    'trashed is_deleted blocks global mark_workspace_notifications_as_read(null) even for active full grantee'
);

-- Direct edge-case checks for internal.can_access_notification_target (definer-only helper).
reset role;
select is(
    (select readed_at from public.notifications where id = '82600000-0000-4000-8000-0000000000f1'),
    null::timestamptz,
    'trashed doc notification remains unread after active full grantee mark_workspace_notifications_as_read'
);

select is(
    internal.can_access_notification_target('82600000-0000-4000-8000-0000000000a7', null, null),
    true,
    'can_access_notification_target allows account-wide rows (null channel and workspace)'
);

select is(
    internal.can_access_notification_target('82600000-0000-4000-8000-0000000000a7', null, '82600000-0000-4000-8000-0000000000d1'),
    false,
    'can_access_notification_target denies channel-less row scoped to closed/trashed workspace'
);

select is(
    internal.can_access_notification_target('82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-000000000999', null),
    false,
    'can_access_notification_target fails closed when channel does not exist'
);

select is(
    internal.can_access_notification_target('82600000-0000-4000-8000-0000000000a2', '82600000-0000-4000-8000-0000000000d3', '82600000-0000-4000-8000-0000000000d1'),
    false,
    'can_access_notification_target denies mismatched closed/trashed p_workspace_id on open channel'
);

-- purge_document_footprint deletes document_access_grants for the purged doc only.
reset role;
do $$
begin
    perform public.purge_document_footprint('82600000-0000-4000-8000-0000000000d4', 'purge-doc-826');
end;
$$;

select is(
    (select count(*)::int from public.document_access_grants where document_id = '82600000-0000-4000-8000-0000000000d4'),
    0,
    'purge_document_footprint removes all document_access_grants rows for purged document'
);

select is(
    (select count(*)::int from public.document_access_grants where document_id = '82600000-0000-4000-8000-0000000000d1'),
    5,
    'purge_document_footprint leaves other documents grants intact'
);

select * from finish();
rollback;
