-- Owner-only gating on public.get_document_members & public.get_document_member_previews
-- and Invite-only owner fallback in public.notify_document_content_change.
-- Runs in one transaction and rolls back so the shared local stack stays untouched.
begin;
create extension if not exists pgtap with schema extensions;

-- 29-lint-hardening.sql §9 takes PUBLIC EXECUTE from new functions that postgres owns.
-- Grant pgTAP helpers to authenticated inside this rolled-back transaction.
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

select plan(27);

-- ============================================================================
-- Fixture users (832 prefix)
--   a1: document owner
--   a2: full grantee
--   a3: edit grantee
--   a4: view grantee
--   a5: ungranted active workspace visitor / revoked follower
-- ============================================================================
insert into auth.users (id, email) values
    ('83200000-0000-4000-8000-0000000000a1', 'owner-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a2', 'full-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a3', 'edit-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a4', 'view-832@example.test'),
    ('83200000-0000-4000-8000-0000000000a5', 'visitor-832@example.test');

-- ============================================================================
-- Seed documents
--   d1: Invite-only doc owned by a1; a1..a4 are active workspace_members
--   d2: Public doc owned by a1; only visitor a5 is in workspace_members (owner not joined)
--   d3: Ownerless public doc (no document_access row); a5 is in workspace_members
--   d4: Invite-only doc owned by a1 with active grants for a2/a3; owner a1 has NO workspace_members row
-- ============================================================================
insert into public.workspaces (id, name, slug) values
    ('83200000-0000-4000-8000-0000000000d1', 'Owned Invite Doc', 'owned-invite-832'),
    ('83200000-0000-4000-8000-0000000000d2', 'Owned Public Doc', 'owned-public-832'),
    ('83200000-0000-4000-8000-0000000000d3', 'Ownerless Public Doc', 'ownerless-public-832'),
    ('83200000-0000-4000-8000-0000000000d4', 'Owner Fallback Doc', 'owner-fallback-832');

insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000d1', 'ch-832-d1', 'Main d1', '83200000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('83200000-0000-4000-8000-0000000000d2', '83200000-0000-4000-8000-0000000000d2', '83200000-0000-4000-8000-0000000000d2', 'ch-832-d2', 'Main d2', '83200000-0000-4000-8000-0000000000a1', 'PUBLIC'),
    ('83200000-0000-4000-8000-0000000000d3', '83200000-0000-4000-8000-0000000000d3', '83200000-0000-4000-8000-0000000000d3', 'ch-832-d3', 'Main d3', '83200000-0000-4000-8000-0000000000a5', 'PUBLIC'),
    ('83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000d4', 'ch-832-d4', 'Main d4', '83200000-0000-4000-8000-0000000000a1', 'PUBLIC');

insert into public.workspace_members (workspace_id, member_id, follow_state) values
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a1', 'following'),
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a2', 'following'),
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a3', 'following'),
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a4', 'none'),
    ('83200000-0000-4000-8000-0000000000d2', '83200000-0000-4000-8000-0000000000a5', 'none'),
    ('83200000-0000-4000-8000-0000000000d3', '83200000-0000-4000-8000-0000000000a5', 'none'),
    -- d4: granted followers a2 & a3 + revoked/ungranted follower a5; owner a1 intentionally absent.
    ('83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000a2', 'following'),
    ('83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000a3', 'following'),
    ('83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000a5', 'following');

insert into public.document_access (document_id, is_private, general_access, owner_id, is_deleted) values
    ('83200000-0000-4000-8000-0000000000d1', true,  'invite', '83200000-0000-4000-8000-0000000000a1', false),
    ('83200000-0000-4000-8000-0000000000d2', false, 'edit',   '83200000-0000-4000-8000-0000000000a1', false),
    ('83200000-0000-4000-8000-0000000000d4', true,  'invite', '83200000-0000-4000-8000-0000000000a1', false);

insert into public.document_access_grants (document_id, user_id, role, expires_at) values
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a2', 'full', null),
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a3', 'edit', null),
    ('83200000-0000-4000-8000-0000000000d1', '83200000-0000-4000-8000-0000000000a4', 'view', null),
    ('83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000a2', 'full', null),
    ('83200000-0000-4000-8000-0000000000d4', '83200000-0000-4000-8000-0000000000a3', 'edit', null);

-- ============================================================================
-- 1-2. Privilege isolation: anon has no EXECUTE on either roster RPC
-- ============================================================================
select is(
    has_function_privilege('anon', 'public.get_document_members(text)', 'EXECUTE'),
    false,
    'anon cannot execute get_document_members'
);

select is(
    has_function_privilege('anon', 'public.get_document_member_previews(text[])', 'EXECUTE'),
    false,
    'anon cannot execute get_document_member_previews'
);

-- ============================================================================
-- 3-6. Owner receives member rows and previews on owned docs (and 0 on ownerless d3)
-- ============================================================================
set local role authenticated;
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d1')),
    4,
    'owner calling get_document_members receives all 4 active member rows'
);

select is(
    (select is_caller from public.get_document_members('83200000-0000-4000-8000-0000000000d1') limit 1),
    true,
    'owner calling get_document_members sorts caller first with is_caller = true'
);

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d2')),
    1,
    'owner without a workspace_members row still receives member rows on owned doc d2'
);

select is(
    (select array_agg(document_id || ':' || member_count::text order by document_id)
       from public.get_document_member_previews(array[
           '83200000-0000-4000-8000-0000000000d1',
           '83200000-0000-4000-8000-0000000000d2',
           '83200000-0000-4000-8000-0000000000d3'
       ])),
    array[
        '83200000-0000-4000-8000-0000000000d1:4',
        '83200000-0000-4000-8000-0000000000d2:1'
    ],
    'owner calling get_document_member_previews receives previews for owned docs only and skips ownerless doc'
);

-- ============================================================================
-- 7-15. Non-owners (full, edit, view, and public-doc visitor) receive 0 rows
-- ============================================================================
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a2","role":"authenticated"}';

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d1')),
    0,
    'full grantee calling get_document_members receives 0 rows'
);

select is(
    (select count(*)::int from public.get_document_member_previews(array['83200000-0000-4000-8000-0000000000d1'])),
    0,
    'full grantee calling get_document_member_previews receives 0 rows'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a3","role":"authenticated"}';

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d1')),
    0,
    'edit grantee calling get_document_members receives 0 rows'
);

select is(
    (select count(*)::int from public.get_document_member_previews(array['83200000-0000-4000-8000-0000000000d1'])),
    0,
    'edit grantee calling get_document_member_previews receives 0 rows'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a4","role":"authenticated"}';

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d1')),
    0,
    'view grantee calling get_document_members receives 0 rows'
);

select is(
    (select count(*)::int from public.get_document_member_previews(array['83200000-0000-4000-8000-0000000000d1'])),
    0,
    'view grantee calling get_document_member_previews receives 0 rows'
);

set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a5","role":"authenticated"}';

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d2')),
    0,
    'active workspace visitor on public doc calling get_document_members receives 0 rows'
);

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d3')),
    0,
    'active workspace visitor on ownerless doc calling get_document_members receives 0 rows'
);

select is(
    (select count(*)::int from public.get_document_member_previews(array[
        '83200000-0000-4000-8000-0000000000d2',
        '83200000-0000-4000-8000-0000000000d3'
    ])),
    0,
    'active workspace visitor calling get_document_member_previews receives 0 rows'
);

-- ============================================================================
-- 16-17. Soft-deleted document (is_deleted = true) returns 0 rows even for owner
-- ============================================================================
reset role;
update public.document_access
   set is_deleted = true
 where document_id = '83200000-0000-4000-8000-0000000000d1';

set local role authenticated;
set local request.jwt.claims to '{"sub":"83200000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select is(
    (select count(*)::int from public.get_document_members('83200000-0000-4000-8000-0000000000d1')),
    0,
    'soft-deleted document returns 0 rows from get_document_members even for owner'
);

select is(
    (select count(*)::int from public.get_document_member_previews(array['83200000-0000-4000-8000-0000000000d1'])),
    0,
    'soft-deleted document returns 0 rows from get_document_member_previews even for owner'
);

-- ============================================================================
-- 18-27. Invite-only owner fallback in notify_document_content_change (p_only_user IS NULL)
-- ============================================================================
reset role;

-- 18-20. Owner a1 has NO workspace_members row on Invite-only doc d4 with active grants (a2, a3).
--        a2 edits (suppressed); expect 2 rows: a3 (granted follower) + a1 (owner fallback).
--        Ungranted follower a5 must receive 0 rows.
select is(
    public.notify_document_content_change(
        '83200000-0000-4000-8000-0000000000d4',
        array['83200000-0000-4000-8000-0000000000a2'::uuid],
        null,
        '83200000-0000-4000-8000-0000000000a2'::uuid,
        'https://docs.plus/d4#history?compare=since',
        '{}'::uuid[]
    ),
    2,
    'notify_document_content_change (p_only_user=null) reaches unjoined Invite-only owner plus active granted follower'
);

select is(
    (select count(*)::int
       from public.notifications
      where channel_id = '83200000-0000-4000-8000-0000000000d4'
        and type = 'content_change'
        and receiver_user_id = '83200000-0000-4000-8000-0000000000a1'
        and baseline_at is null),
    1,
    'unjoined owner receives exactly 1 content_change row with null baseline_at'
);

select is(
    (select count(*)::int
       from public.notifications
      where channel_id = '83200000-0000-4000-8000-0000000000d4'
        and type = 'content_change'
        and receiver_user_id = '83200000-0000-4000-8000-0000000000a5'),
    0,
    'ungranted workspace_members follower receives 0 rows on Invite-only doc'
);

-- 21-22. Re-arm 24h dedupe and add an active following workspace_members row with Last left for a1.
--        Owner must get exactly 1 row (no duplicate from fallback arm) preserving baseline_at.
update public.notifications
   set readed_at = now()
 where channel_id = '83200000-0000-4000-8000-0000000000d4'
   and type = 'content_change';

insert into public.workspace_members (workspace_id, member_id, follow_state, last_connection_closed_at)
values (
    '83200000-0000-4000-8000-0000000000d4',
    '83200000-0000-4000-8000-0000000000a1',
    'following',
    '2026-12-05T12:00:00Z'::timestamptz
);

select is(
    public.notify_document_content_change(
        '83200000-0000-4000-8000-0000000000d4',
        array['83200000-0000-4000-8000-0000000000a2'::uuid],
        null,
        '83200000-0000-4000-8000-0000000000a2'::uuid,
        'https://docs.plus/d4#history?compare=since',
        '{}'::uuid[]
    ),
    2,
    'already-following owner with workspace_members row gets no duplicate notification'
);

select is(
    (select array_agg(baseline_at order by created_at)
       from public.notifications
      where channel_id = '83200000-0000-4000-8000-0000000000d4'
        and type = 'content_change'
        and receiver_user_id = '83200000-0000-4000-8000-0000000000a1'
        and readed_at is null),
    array['2026-12-05T12:00:00Z'::timestamptz],
    'already-following owner receives single unread row with preserved Last left baseline_at'
);

-- 23-24. Passive follow_state='none' owner on Invite-only doc with grants is still reached with Last left.
update public.notifications
   set readed_at = now()
 where channel_id = '83200000-0000-4000-8000-0000000000d4'
   and type = 'content_change';

update public.workspace_members
   set follow_state = 'none',
       last_connection_closed_at = '2026-12-06T09:00:00Z'::timestamptz
 where workspace_id = '83200000-0000-4000-8000-0000000000d4'
   and member_id = '83200000-0000-4000-8000-0000000000a1';

select is(
    public.notify_document_content_change(
        '83200000-0000-4000-8000-0000000000d4',
        array['83200000-0000-4000-8000-0000000000a2'::uuid],
        null,
        '83200000-0000-4000-8000-0000000000a2'::uuid,
        'https://docs.plus/d4#history?compare=since',
        '{}'::uuid[]
    ),
    2,
    'passive follow_state=none owner on Invite-only doc with grants is reached'
);

select is(
    (select baseline_at
       from public.notifications
      where channel_id = '83200000-0000-4000-8000-0000000000d4'
        and type = 'content_change'
        and receiver_user_id = '83200000-0000-4000-8000-0000000000a1'
        and readed_at is null),
    '2026-12-06T09:00:00Z'::timestamptz,
    'passive owner fallback freezes Last left baseline_at'
);

-- 25-26. Explicitly muted owner is NOT notified via the fallback arm.
update public.notifications
   set readed_at = now()
 where channel_id = '83200000-0000-4000-8000-0000000000d4'
   and type = 'content_change';

update public.workspace_members
   set follow_state = 'muted',
       content_email_muted_at = now()
 where workspace_id = '83200000-0000-4000-8000-0000000000d4'
   and member_id = '83200000-0000-4000-8000-0000000000a1';

select is(
    public.notify_document_content_change(
        '83200000-0000-4000-8000-0000000000d4',
        array['83200000-0000-4000-8000-0000000000a2'::uuid],
        null,
        '83200000-0000-4000-8000-0000000000a2'::uuid,
        'https://docs.plus/d4#history?compare=since',
        '{}'::uuid[]
    ),
    1,
    'muted owner is skipped by owner fallback arm (only granted follower a3 notified)'
);

select is(
    (select count(*)::int
       from public.notifications
      where channel_id = '83200000-0000-4000-8000-0000000000d4'
        and type = 'content_change'
        and receiver_user_id = '83200000-0000-4000-8000-0000000000a1'
        and readed_at is null),
    0,
    'muted owner receives 0 unread content_change rows'
);

-- 27. Soft-deleted document (is_deleted = true) skips even an unjoined owner.
update public.notifications
   set readed_at = now()
 where channel_id = '83200000-0000-4000-8000-0000000000d4'
   and type = 'content_change';

delete from public.workspace_members
 where workspace_id = '83200000-0000-4000-8000-0000000000d4'
   and member_id = '83200000-0000-4000-8000-0000000000a1';

update public.document_access
   set is_deleted = true
 where document_id = '83200000-0000-4000-8000-0000000000d4';

select is(
    public.notify_document_content_change(
        '83200000-0000-4000-8000-0000000000d4',
        array['83200000-0000-4000-8000-0000000000a2'::uuid],
        null,
        '83200000-0000-4000-8000-0000000000a2'::uuid,
        'https://docs.plus/d4#history?compare=since',
        '{}'::uuid[]
    ),
    0,
    'soft-deleted Invite-only document notifies 0 users including unjoined owner'
);

select * from finish();
rollback;
