-- 3-state participation-based follow_state, editor/occupant split, apply_unsubscribe sync,
-- and R1 + R9 handle_new_user() defaults (#863, migration 20261202190000).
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

select plan(27);

-- Seed 5 users:
-- a1 = passive visitor / later chatter, a2 = passive occupant, a3 = editor,
-- a4 = explicit sticky-muted user, a5 = private doc owner (unjoined) + legacy '{}' check.
insert into auth.users (id, email) values
    ('86300000-0000-4000-8000-0000000000a1', 'follow-a1-863@example.test'),
    ('86300000-0000-4000-8000-0000000000a2', 'follow-a2-863@example.test'),
    ('86300000-0000-4000-8000-0000000000a3', 'follow-a3-863@example.test'),
    ('86300000-0000-4000-8000-0000000000a4', 'follow-a4-863@example.test'),
    ('86300000-0000-4000-8000-0000000000a5', 'follow-a5-863@example.test');

-- 1-2. R1 + R9 defaults on brand-new accounts vs legacy '{}' staying opted out.
select is(
    (select notification_preferences from public.users where id = '86300000-0000-4000-8000-0000000000a1'),
    '{"email_enabled":true,"email_frequency":"immediate","email_mentions":true,"email_replies":true,"email_content_changes":true,"push_reactions":false}'::jsonb,
    'handle_new_user stamps R1 + R9 notification_preferences defaults for new accounts'
);

update public.users
   set notification_preferences = '{}'::jsonb
 where id = '86300000-0000-4000-8000-0000000000a5';

select is(
    internal.is_email_enabled('86300000-0000-4000-8000-0000000000a5'),
    false,
    'legacy empty-object accounts remain opted out via internal.is_email_enabled false fallback'
);

-- 3-5. Passive join_workspace creates follow_state='none' and get_document_follow_state returns false.
set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(
    public.join_workspace('86300000-0000-4000-8000-0000000000d1'),
    true,
    'a1 passively joins workspace'
);
select is(
    public.get_document_follow_state('86300000-0000-4000-8000-0000000000d1'),
    false,
    'passive follow_state=none reads as false from get_document_follow_state'
);

reset role;
select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a1'),
    'none',
    'passive join_workspace writes follow_state=none (and synthetic join notice does not promote)'
);

-- Join a2, a3, a4 passively as well.
set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select public.join_workspace('86300000-0000-4000-8000-0000000000d1');
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select public.join_workspace('86300000-0000-4000-8000-0000000000d1');
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select public.join_workspace('86300000-0000-4000-8000-0000000000d1');

-- 6-7. set_document_follow(false) writes sticky 'muted', syncs content_email_muted_at, never writes left_at.
select is(
    public.set_document_follow('86300000-0000-4000-8000-0000000000d1', false),
    true,
    'a4 explicitly mutes follow'
);
reset role;
select is(
    (select array[follow_state, (content_email_muted_at is not null)::text, (left_at is null)::text]
       from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a4'),
    array['muted', 'true', 'true'],
    'set_document_follow(false) writes muted + timestamp and leaves left_at null (R4)'
);

-- 8-10. Chat insert promotes passive a1 to 'following', while sticky-muted a4 stays 'muted'.
insert into public.messages (id, channel_id, user_id, content, type) values
    ('86300000-0000-4000-8000-0000000000e1', '86300000-0000-4000-8000-0000000000d1',
     '86300000-0000-4000-8000-0000000000a1', 'hello from a1', 'text'),
    ('86300000-0000-4000-8000-0000000000e2', '86300000-0000-4000-8000-0000000000d1',
     '86300000-0000-4000-8000-0000000000a4', 'hello from muted a4', 'text');

select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a1'),
    'following',
    'chat message promotes passive follow_state=none to following'
);
select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a4'),
    'muted',
    'chat message never overrides sticky muted'
);

-- 11-12. Active revisit preserves following/muted; post-left_at re-join resets to passive 'none'.
set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select public.join_workspace('86300000-0000-4000-8000-0000000000d1');
reset role;
select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a1'),
    'following',
    'active revisit via join_workspace preserves follow_state=following'
);

update public.workspace_members
   set left_at = now() - interval '1 hour'
 where workspace_id = '86300000-0000-4000-8000-0000000000d1'
   and member_id = '86300000-0000-4000-8000-0000000000a4';

set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select public.join_workspace('86300000-0000-4000-8000-0000000000d1');
reset role;
select is(
    (select array[follow_state, (content_email_muted_at is null)::text, (left_at is null)::text]
       from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a4'),
    array['none', 'true', 'true'],
    'passive re-join after left_at IS NOT NULL clears left_at and resets follow_state to none'
);

-- Re-mute a4 so we can test reaction & editor sticky-mute behavior next.
set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select public.set_document_follow('86300000-0000-4000-8000-0000000000d1', false);

-- 13-14. Reaction promotes passive reactor a2 (even if message owner muted channel), while a4 stays muted.
reset role;
update public.channel_members
   set notif_state = 'MUTED'::public.channel_notification_state
 where channel_id = '86300000-0000-4000-8000-0000000000d1'
   and member_id = '86300000-0000-4000-8000-0000000000a1';

set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select public.add_reaction('86300000-0000-4000-8000-0000000000e1', '👍');
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select public.add_reaction('86300000-0000-4000-8000-0000000000e1', '🔥');

reset role;
select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a2'),
    'following',
    'add_reaction promotes passive reactor follow_state=none to following even when message owner muted channel'
);
select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a4'),
    'muted',
    'add_reaction never overrides sticky muted'
);

-- Reset a2 back to passive 'none' and verify remove_reaction does NOT promote.
update public.workspace_members
   set follow_state = 'none',
       content_email_muted_at = null
 where workspace_id = '86300000-0000-4000-8000-0000000000d1'
   and member_id = '86300000-0000-4000-8000-0000000000a2';

set local role authenticated;
set local request.jwt.claims to '{"sub":"86300000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select public.remove_reaction('86300000-0000-4000-8000-0000000000e1', '👍');
reset role;

select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a2'),
    'none',
    'remove_reaction does not promote follow_state=none'
);

-- Stamp Last left on follower a1 so we can verify baseline_at preservation.
update public.workspace_members
   set last_connection_closed_at = '2026-12-01T10:00:00Z'::timestamptz
 where workspace_id = '86300000-0000-4000-8000-0000000000d1'
   and member_id = '86300000-0000-4000-8000-0000000000a1';

-- 15-19. 6-arg notify_document_content_change:
-- a1 is 'following' (should get notified with baseline_at = 2026-12-01T10:00:00Z)
-- a2 is 'none' AND in p_occupant_ids (must stay 'none', never promoted, not notified)
-- a3 is 'none' AND in p_editor_ids (promoted to 'following', suppressed on this save)
-- a4 is 'muted' AND in p_editor_ids (must stay 'muted', suppressed)
select is(
    public.notify_document_content_change(
        '86300000-0000-4000-8000-0000000000d1',
        array['86300000-0000-4000-8000-0000000000a3'::uuid, '86300000-0000-4000-8000-0000000000a4'::uuid],
        null,
        '86300000-0000-4000-8000-0000000000a3'::uuid,
        'https://docs.plus/d1#history?compare=since',
        array['86300000-0000-4000-8000-0000000000a2'::uuid]
    ),
    1,
    'notify_document_content_change notifies only active following non-suppressed member a1'
);

select is(
    (select baseline_at from public.notifications
      where channel_id = '86300000-0000-4000-8000-0000000000d1'
        and receiver_user_id = '86300000-0000-4000-8000-0000000000a1'
        and type = 'content_change'),
    '2026-12-01T10:00:00Z'::timestamptz,
    'Arm 1 freezes Last left into notifications.baseline_at'
);

select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a3'),
    'following',
    'confirmed editor in p_editor_ids is promoted from none to following'
);

select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a2'),
    'none',
    'passive open-tab reader in p_occupant_ids is NEVER promoted'
);

select is(
    (select follow_state from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a4'),
    'muted',
    'editor in p_editor_ids with sticky muted stays muted'
);

-- 20. Following member in p_occupant_ids is suppressed on that save.
select is(
    public.notify_document_content_change(
        '86300000-0000-4000-8000-0000000000d1',
        '{}'::uuid[],
        null,
        null,
        'https://docs.plus/d1#history?compare=since',
        array['86300000-0000-4000-8000-0000000000a3'::uuid]
    ),
    0,
    'following member a3 currently in p_occupant_ids is self-suppressed'
);

-- 21-22. Arm 2 (p_only_user): unjoined private owner a5 still receives notification,
-- and once joined with Last left + 'none', still receives notification with frozen baseline_at.
select is(
    public.notify_document_content_change(
        '86300000-0000-4000-8000-0000000000d1',
        '{}'::uuid[],
        '86300000-0000-4000-8000-0000000000a5'::uuid,
        '86300000-0000-4000-8000-0000000000a3'::uuid,
        'https://docs.plus/d1#history?compare=since',
        '{}'::uuid[]
    ),
    1,
    'Arm 2 still notifies unjoined private owner p_only_user'
);

update public.notifications
   set readed_at = now()
 where receiver_user_id = '86300000-0000-4000-8000-0000000000a5'
   and type = 'content_change';

insert into public.workspace_members (workspace_id, member_id, follow_state, last_connection_closed_at)
values ('86300000-0000-4000-8000-0000000000d1', '86300000-0000-4000-8000-0000000000a5', 'none', '2026-12-01T11:30:00Z'::timestamptz);

select is(
    public.notify_document_content_change(
        '86300000-0000-4000-8000-0000000000d1',
        '{}'::uuid[],
        '86300000-0000-4000-8000-0000000000a5'::uuid,
        null,
        null,
        '{}'::uuid[]
    ),
    1,
    'Arm 2 reaches follow_state=none private owner'
);

select is(
    (select baseline_at from public.notifications
      where receiver_user_id = '86300000-0000-4000-8000-0000000000a5'
        and type = 'content_change'
        and readed_at is null),
    '2026-12-01T11:30:00Z'::timestamptz,
    'Arm 2 freezes baseline_at from Last left on workspace_members'
);

-- 23-26. apply_unsubscribe 'unfollow_doc' + 'undo' (new prev & legacy prev without follow_state).
with res as (
    select public.apply_unsubscribe(
        '86300000-0000-4000-8000-0000000000a3'::uuid,
        'unfollow_doc',
        '86300000-0000-4000-8000-0000000000d1',
        null
    ) as payload
)
select is(
    (select payload->'prev'->>'follow_state' from res),
    'following',
    'apply_unsubscribe unfollow_doc records prior follow_state in prev'
);

select is(
    (select array[follow_state, (content_email_muted_at is not null)::text, (left_at is null)::text]
       from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a3'),
    array['muted', 'true', 'true'],
    'apply_unsubscribe unfollow_doc writes muted + timestamp without setting left_at'
);

select public.apply_unsubscribe(
    '86300000-0000-4000-8000-0000000000a3'::uuid,
    'undo',
    '86300000-0000-4000-8000-0000000000d1',
    '{"follow_state":"following","content_email_muted_at":null}'::jsonb
);

select is(
    (select array[follow_state, (content_email_muted_at is null)::text]
       from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a3'),
    array['following', 'true'],
    'apply_unsubscribe undo restores follow_state and clears content_email_muted_at'
);

-- Legacy in-flight undo token with only content_email_muted_at: null -> restores 'following'.
select public.apply_unsubscribe(
    '86300000-0000-4000-8000-0000000000a3'::uuid,
    'unfollow_doc',
    '86300000-0000-4000-8000-0000000000d1',
    null
);
select public.apply_unsubscribe(
    '86300000-0000-4000-8000-0000000000a3'::uuid,
    'undo',
    '86300000-0000-4000-8000-0000000000d1',
    '{"content_email_muted_at":null}'::jsonb
);

select is(
    (select array[follow_state, (content_email_muted_at is null)::text]
       from public.workspace_members
      where workspace_id = '86300000-0000-4000-8000-0000000000d1'
        and member_id = '86300000-0000-4000-8000-0000000000a3'),
    array['following', 'true'],
    'apply_unsubscribe undo remains compatible with legacy tokens carrying only content_email_muted_at'
);

select * from finish();
rollback;
