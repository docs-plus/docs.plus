-- Chat host moderation: document_chat_bans, all 3 write-gate helpers,
-- join_workspace ban enforcement, moderator_hide_message, and purge cleanup (#832).
-- Runs in one transaction and rolls back cleanly.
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

select plan(34);

-- Users:
-- a1 = document owner
-- a2 = active Full access collaborator
-- a3 = Can edit collaborator (non-moderator)
-- a4 = expired Full access collaborator
-- a5 = public chatter (will be moderated & banned)
-- a6 = erased Full access collaborator (users.deleted_at IS NOT NULL)
insert into auth.users (id, email) values
    ('83200000-0000-4000-8000-0000000000a1', 'mod-owner-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a2', 'mod-full-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a3', 'mod-edit-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a4', 'mod-expired-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a5', 'mod-visitor-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a6', 'mod-erased-832@example.test');

update public.users
   set created_at = now() - interval '1 day',
       deleted_at = now()
 where id = '83200000-0000-4000-8000-0000000000a6';

-- Workspaces:
-- c1 = owned public edit doc
-- c2 = open ownerless doc
-- c3 = owned trashed doc
insert into public.workspaces (id, name, slug) values
    ('83200000-0000-4000-8000-0000000000c1', 'Test 832 owned', 'test-832-owned'),
    ('83200000-0000-4000-8000-0000000000c2', 'Test 832 open', 'test-832-open'),
    ('83200000-0000-4000-8000-0000000000c3', 'Test 832 trashed', 'test-832-trashed');

insert into public.document_access (document_id, is_private, general_access, owner_id, is_deleted) values
    ('83200000-0000-4000-8000-0000000000c1', false, 'edit', '83200000-0000-4000-8000-0000000000a1', false),
    ('83200000-0000-4000-8000-0000000000c3', false, 'edit', '83200000-0000-4000-8000-0000000000a1', true);

insert into public.document_access_grants (document_id, user_id, role, expires_at) values
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a2', 'full', null),
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a3', 'edit', null),
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a4', 'full', now() - interval '1 minute'),
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a6', 'full', null);

insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000c1',
     '83200000-0000-4000-8000-0000000000d1', 'test-832-owned-ch', 'Owned', '83200000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('83200000-0000-4000-8000-0000000000d2', '83200000-0000-4000-8000-0000000000c2',
     '83200000-0000-4000-8000-0000000000d2', 'test-832-open-ch', 'Open', '83200000-0000-4000-8000-0000000000a5', 'PUBLIC'),
    ('83200000-0000-4000-8000-0000000000d3', '83200000-0000-4000-8000-0000000000c3',
     '83200000-0000-4000-8000-0000000000d3', 'test-832-trashed-ch', 'Trashed', '83200000-0000-4000-8000-0000000000a1', 'PUBLIC');

-- Enrol visitor a5 in owned doc workspace + channel so media upload helper can be tested pre/post ban.
insert into public.workspace_members (workspace_id, member_id) values
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a5');
insert into public.channel_members (channel_id, member_id) values
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a5')
on conflict (channel_id, member_id) do nothing;

-- Seed messages:
-- e1: visitor message on owned doc (with comment metadata + pinned row)
-- e2: owner message on owned doc
-- e3: notification message on owned doc
-- e4: visitor message on open doc
-- e5: visitor message on trashed doc
-- e6: visitor second message on owned doc (for owner moderation check)
insert into public.messages (id, channel_id, user_id, content, html, type, metadata) values
    ('83200000-0000-4000-8000-0000000000e1', '83200000-0000-4000-8000-0000000000d1',
     '83200000-0000-4000-8000-0000000000a5', 'spam message', '<p>spam</p>', 'comment', '{"comment":{"content":"quote"}}'::jsonb),
    ('83200000-0000-4000-8000-0000000000e2', '83200000-0000-4000-8000-0000000000d1',
     '83200000-0000-4000-8000-0000000000a1', 'owner message', '<p>owner</p>', 'text', null),
    ('83200000-0000-4000-8000-0000000000e3', '83200000-0000-4000-8000-0000000000d1',
     '83200000-0000-4000-8000-0000000000a5', 'system notice', null, 'notification', '{"type":"title_changed"}'::jsonb),
    ('83200000-0000-4000-8000-0000000000e4', '83200000-0000-4000-8000-0000000000d2',
     '83200000-0000-4000-8000-0000000000a5', 'open doc msg', '<p>open</p>', 'text', null),
    ('83200000-0000-4000-8000-0000000000e5', '83200000-0000-4000-8000-0000000000d3',
     '83200000-0000-4000-8000-0000000000a5', 'trashed doc msg', '<p>trashed</p>', 'text', null),
    ('83200000-0000-4000-8000-0000000000e6', '83200000-0000-4000-8000-0000000000d1',
     '83200000-0000-4000-8000-0000000000a5', 'second spam', '<p>spam2</p>', 'text', null);

insert into public.pinned_messages (channel_id, message_id, pinned_by, content) values
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000e1', '83200000-0000-4000-8000-0000000000a1', 'spam message');

-- 1-3. Privilege checks on document_chat_bans and moderator_hide_message.
select is(
    has_table_privilege('anon', 'public.document_chat_bans', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'public.document_chat_bans', 'SELECT,INSERT,UPDATE,DELETE'),
    false,
    'browser roles have zero privileges on public.document_chat_bans'
);

select is(
    has_function_privilege('anon', 'public.moderator_hide_message(uuid)'::regprocedure, 'EXECUTE'),
    false,
    'anon cannot execute moderator_hide_message'
);

select is(
    has_function_privilege('authenticated', 'public.moderator_hide_message(uuid)'::regprocedure, 'EXECUTE'),
    true,
    'authenticated can execute moderator_hide_message'
);

-- 4-11. moderator_hide_message authorization rejections.
set local role authenticated;
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a3","role":"authenticated"}';

select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e1')$$,
    '42501', null,
    'Can edit collaborator cannot call moderator_hide_message'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e1')$$,
    '42501', null,
    'expired Full access grant cannot call moderator_hide_message'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a6","role":"authenticated"}';
select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e1')$$,
    '42501', null,
    'erased Full access user cannot call moderator_hide_message'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e2')$$,
    '42501', null,
    'Full access cannot moderate the Owner message'
);

select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e3')$$,
    '42501', null,
    'Full access cannot moderate notification messages'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e2')$$,
    '42501', null,
    'Owner cannot moderate own message through moderator_hide_message'
);

select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e4')$$,
    '42501', null,
    'moderator_hide_message rejects open ownerless documents'
);

select throws_ok(
    $$select public.moderator_hide_message('83200000-0000-4000-8000-0000000000e5')$$,
    '42501', null,
    'moderator_hide_message rejects trashed documents'
);

-- 12-16. Full access moderates visitor message e1 -> triggers clear text/html/comment and unpin.
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(
    public.moderator_hide_message('83200000-0000-4000-8000-0000000000e1'),
    true,
    'Full access deletes visitor message via moderator_hide_message'
);

select is(
    public.moderator_hide_message('83200000-0000-4000-8000-0000000000e1'),
    false,
    'second moderator_hide_message call on already-deleted message returns false idempotently'
);

reset role;
select is(
    (select deleted_at is not null and content is null and html is null and not (coalesce(metadata, '{}'::jsonb) ? 'comment')
       from public.messages where id = '83200000-0000-4000-8000-0000000000e1'),
    true,
    'clear_deleted_message_text wiped content, html, and metadata.comment'
);

select is(
    (select count(*)::int from public.pinned_messages where message_id = '83200000-0000-4000-8000-0000000000e1'),
    0,
    'handle_message_soft_delete removed pinned_messages row'
);

-- Owner moderates visitor message e6.
set local role authenticated;
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(
    public.moderator_hide_message('83200000-0000-4000-8000-0000000000e6'),
    true,
    'Owner deletes visitor message via moderator_hide_message'
);

-- 17-20. Pre-ban: visitor a5 passes all 3 write-gate helpers and can post/react/upload media.
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a5","role":"authenticated"}';

select is(
    internal.can_post_in_document('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a5'),
    true,
    'pre-ban visitor passes internal.can_post_in_document'
);

select is(
    internal.can_post_in_channel('83200000-0000-4000-8000-0000000000d1'),
    true,
    'pre-ban visitor passes internal.can_post_in_channel'
);

select is(
    internal.can_post_as_channel_member('83200000-0000-4000-8000-0000000000d1'),
    true,
    'pre-ban visitor passes internal.can_post_as_channel_member'
);

select lives_ok(
    $$insert into storage.objects (bucket_id, name)
      values ('media', '83200000-0000-4000-8000-0000000000a5/83200000-0000-4000-8000-0000000000d1/before-ban.png')$$,
    'pre-ban visitor can upload chat media'
);

-- Ban visitor a5 on public edit doc c1 (service_role / postgres insert).
reset role;
insert into public.document_chat_bans (document_id, user_id, banned_by) values
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a5', '83200000-0000-4000-8000-0000000000a2');

-- 21-30. Post-ban: all 3 helpers, join_workspace, messages, reactions, and media uploads fail; reads stay open.
set local role authenticated;
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a5","role":"authenticated"}';

select is(
    internal.can_post_in_document('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a5'),
    false,
    'banned visitor fails internal.can_post_in_document even on general_access = edit'
);

select is(
    internal.can_post_in_channel('83200000-0000-4000-8000-0000000000d1'),
    false,
    'banned visitor fails internal.can_post_in_channel'
);

select is(
    internal.can_post_as_channel_member('83200000-0000-4000-8000-0000000000d1'),
    false,
    'banned visitor fails internal.can_post_as_channel_member (chat media upload gate)'
);

select throws_ok(
    $$select public.join_workspace('83200000-0000-4000-8000-0000000000c1')$$,
    '42501', 'Removed from chat',
    'banned visitor cannot rejoin via join_workspace'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content)
      values ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a5', 'blocked')$$,
    '42501', null,
    'banned visitor cannot insert messages'
);

select throws_ok(
    $$select public.add_reaction('83200000-0000-4000-8000-0000000000e2', '👍')$$,
    '42501', null,
    'banned visitor cannot add_reaction'
);

select throws_ok(
    $$select public.remove_reaction('83200000-0000-4000-8000-0000000000e2', '👍')$$,
    '42501', null,
    'banned visitor cannot remove_reaction'
);

select throws_ok(
    $$insert into storage.objects (bucket_id, name)
      values ('media', '83200000-0000-4000-8000-0000000000a5/83200000-0000-4000-8000-0000000000d1/after-ban.png')$$,
    '42501', null,
    'banned visitor cannot upload chat media to storage.objects'
);

select is(
    internal.can_open_document('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a5'),
    true,
    'banned visitor can still open the public document'
);

select is(
    internal.can_read_channel('83200000-0000-4000-8000-0000000000d1'),
    true,
    'banned visitor can still read the PUBLIC channel'
);

-- 31-33. Unbanning restores posting and join_workspace cleanly.
reset role;
delete from public.document_chat_bans
 where document_id = '83200000-0000-4000-8000-0000000000c1'
   and user_id = '83200000-0000-4000-8000-0000000000a5';

set local role authenticated;
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a5","role":"authenticated"}';

select is(
    internal.can_post_in_channel('83200000-0000-4000-8000-0000000000d1'),
    true,
    'unbanned visitor regains internal.can_post_in_channel'
);

select is(
    internal.can_post_as_channel_member('83200000-0000-4000-8000-0000000000d1'),
    true,
    'unbanned visitor regains internal.can_post_as_channel_member'
);

select is(
    public.join_workspace('83200000-0000-4000-8000-0000000000c1'),
    true,
    'unbanned visitor can call join_workspace again'
);

-- 34. purge_document_footprint removes document_chat_bans rows verbatim.
reset role;
insert into public.document_chat_bans (document_id, user_id, banned_by) values
    ('83200000-0000-4000-8000-0000000000c1', '83200000-0000-4000-8000-0000000000a5', '83200000-0000-4000-8000-0000000000a1');

select public.purge_document_footprint('83200000-0000-4000-8000-0000000000c1', 'test-832-owned');

select is(
    (select count(*)::int from public.document_chat_bans where document_id = '83200000-0000-4000-8000-0000000000c1'),
    0,
    'purge_document_footprint deletes document_chat_bans rows for documentId verbatim'
);

select * from finish();
rollback;
