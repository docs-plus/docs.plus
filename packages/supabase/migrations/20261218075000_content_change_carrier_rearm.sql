-- Purpose: Allow notify_document_content_change to re-arm a new content_change carrier
-- once the previous carrier's email_queue row leaves 'pending' ('processing', 'sent',
-- 'skipped', or 'failed'), and enforce a 2-hour cadence floor per reader + document in
-- queue_email_notification (#451, maintainer ruling 2026-10-07).
-- Affected objects:
--   - public.idx_email_queue_notification_id (idempotent belt-and-braces)
--   - public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
--   - public.queue_email_notification()
-- Safety: Idempotent (safe to re-apply). Preserves security definer, search_path,
-- internal.is_email_category_enabled, and revoke/grant clauses; does not drop/recreate
-- triggers or take an ACCESS EXCLUSIVE lock on public.notifications. Paired with
-- scripts/10-func-notifications.sql and scripts/07-5-email-notifications-pgmq.sql.

begin;

set local lock_timeout = '5s';

create index if not exists idx_email_queue_notification_id
    on public.email_queue(notification_id);

-- 1. Re-arm content_change carrier fan-out once prior carrier's email_queue row leaves 'pending'

create or replace function public.notify_document_content_change(
    p_document_id varchar(36),
    p_editor_ids uuid[] default '{}',
    p_only_user uuid default null,
    p_actor_id uuid default null,
    p_action_url text default null,
    p_occupant_ids uuid[] default '{}'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    -- A null inside the array makes `= any(...)` yield null, which rejects every
    -- candidate and fans out to nobody. Every REST write path sends [null].
    v_editor_ids uuid[] := array_remove(coalesce(p_editor_ids, '{}'::uuid[]), null::uuid);
    v_occupant_ids uuid[] := array_remove(coalesce(p_occupant_ids, '{}'::uuid[]), null::uuid);
    v_suppressed_ids uuid[] := v_editor_ids || v_occupant_ids;
    v_sender_user_id uuid;
    v_count integer := 0;
begin
    -- Ruled: a document no signed-in person has ever opened has no workspaces
    -- row, notifies nobody, and this read path must not create that row.
    if not exists (
        select 1
          from public.workspaces
         where id = p_document_id
           and deleted_at is null
    ) then
        return 0;
    end if;

    -- Same rule as the workspace guard above: this read path creates nothing.
    -- A workspaces row implies a channels row, because join_workspace is the
    -- only writer of workspaces and always follows it with a member insert,
    -- whose trigger mints the channel. A null here means a broken document.
    if not exists (select 1 from public.channels where id = p_document_id) then
        return 0;
    end if;

    -- Promote confirmed editors from passive 'none' to 'following' (#863).
    -- Never promote p_occupant_ids (passive open-tab readers), never override
    -- sticky 'muted', and never touch updated_at (roster "Last seen").
    if cardinality(v_editor_ids) > 0 then
        update public.workspace_members
           set follow_state = 'following',
               content_email_muted_at = null
         where workspace_id = p_document_id
           and member_id = any (v_editor_ids)
           and left_at is null
           and follow_state = 'none';
    end if;

    -- Insert a null sender, do not skip the row and do not abort the call.
    -- A REST write has no acting person, and the FK would fail the insert.
    v_sender_user_id := (select u.id from public.users u where u.id = p_actor_id);

    with recipients as (
        select
            wm.member_id as receiver_user_id,
            wm.last_connection_closed_at as baseline_at
          from public.workspace_members wm
         where p_only_user is null
           and wm.workspace_id = p_document_id
           and wm.left_at is null
           and wm.follow_state = 'following'
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union
        -- When a legacy or owner-pinned caller passes p_only_user on an Invite-only
        -- document, active granted followers still receive content_change carriers (#826).
        select
            wm.member_id as receiver_user_id,
            wm.last_connection_closed_at as baseline_at
          from public.workspace_members wm
          join public.document_access_grants g
            on g.document_id = wm.workspace_id
           and g.user_id = wm.member_id
           and (g.expires_at is null or g.expires_at > now())
         where p_only_user is not null
           and wm.workspace_id = p_document_id
           and wm.member_id <> p_only_user
           and wm.left_at is null
           and wm.follow_state = 'following'
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union
        -- Membership is not required on this branch. An owner who opened the
        -- document but never joined the workspace (or sits in passive 'none')
        -- must still be reached. A member who explicitly muted it, or who left
        -- it, is not.
        select
            p_only_user as receiver_user_id,
            (
                select wm.last_connection_closed_at
                  from public.workspace_members wm
                 where wm.workspace_id = p_document_id
                   and wm.member_id = p_only_user
                   and wm.left_at is null
                 limit 1
            ) as baseline_at
         where p_only_user is not null
           and exists (
               select 1
                 from public.users u
                where u.id = p_only_user
                  and u.deleted_at is null
           )
           and not exists (
               select 1
                 from public.workspace_members wm
                where wm.workspace_id = p_document_id
                  and wm.member_id = p_only_user
                  and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null or wm.left_at is not null)
           )
        union
        -- When p_only_user is null on an Invite-only document (for example when
        -- active grants trigger full fan-out), still reach an eligible owner who
        -- has no workspace_members row or sits in passive 'none', without
        -- duplicating an already-following owner from the first branch (#826).
        select
            da.owner_id as receiver_user_id,
            (
                select wm.last_connection_closed_at
                  from public.workspace_members wm
                 where wm.workspace_id = p_document_id
                   and wm.member_id = da.owner_id
                   and wm.left_at is null
                 limit 1
            ) as baseline_at
          from public.document_access da
         where p_only_user is null
           and da.document_id = p_document_id
           and da.is_private
           and not da.is_deleted
           and da.owner_id is not null
           and exists (
               select 1
                 from public.users u
                where u.id = da.owner_id
                  and u.deleted_at is null
           )
           and not exists (
               select 1
                 from public.workspace_members wm
                where wm.workspace_id = p_document_id
                  and wm.member_id = da.owner_id
                  and (
                      wm.follow_state in ('following', 'muted')
                      or wm.content_email_muted_at is not null
                      or wm.left_at is not null
                  )
           )
    )
    insert into public.notifications (
        receiver_user_id,
        sender_user_id,
        type,
        message_id,
        channel_id,
        message_preview,
        action_url,
        baseline_at,
        created_at
    )
    -- The window keys on an unread carrier whose email_queue row has not left
    -- 'pending' (or has no queue row when email is off), so reading it or
    -- settling/starting its digest re-arms fan-out inside the same day (#451).
    select
        r.receiver_user_id,
        v_sender_user_id,
        'content_change'::notification_category,
        null::uuid,
        p_document_id,
        'Document content updated',
        p_action_url,
        r.baseline_at,
        timezone('utc', now())
      from recipients r
     -- One home for self-suppression: skips both editors and live passive occupants,
     -- and gates every candidate on internal.can_open_document (#826).
     where not (r.receiver_user_id = any (v_suppressed_ids))
       and internal.can_open_document(p_document_id, r.receiver_user_id)
       and not exists (
         select 1
           from public.notifications n
          where n.receiver_user_id = r.receiver_user_id
            and n.type = 'content_change'
            and n.channel_id = p_document_id
            and n.readed_at is null
            and n.created_at > now() - interval '24 hours'
            and not exists (
              select 1
                from public.email_queue eq
               where eq.notification_id = n.id
                 and eq.status <> 'pending'
            )
     );

    get diagnostics v_count = row_count;
    return v_count;
end;
$$;

comment on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[]) is
'Service-role only fan-out of document content changes. Promotes confirmed p_editor_ids from follow_state ''none'' to ''following'' (never p_occupant_ids, never sticky ''muted''), inserts one content_change notification per eligible follower (preserving Last left as baseline_at) and returns the row count. Suppresses self-alerts for both p_editor_ids and p_occupant_ids, and skips anyone already holding an unread carrier from the last 24 hours whose email_queue row is still pending (or absent when email is off). Returns 0 when the document has no workspaces row or no channels row.';

revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    to service_role;

-- 2. Enforce 2-hour cadence floor for content_change digests in queue_email_notification

create or replace function public.queue_email_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    prefs jsonb;
    email_frequency text;
    queue_type text;
    schedule_time timestamptz;
    user_tz text;
    v_now_local timestamp;
    v_sched_local timestamp;
    v_quiet_end_at timestamptz;
    v_workspace_id varchar(36);
begin
    if tg_op != 'INSERT' then
        return new;
    end if;

    prefs := internal.get_email_preferences(new.receiver_user_id);

    if not coalesce((prefs->>'email_enabled')::boolean, false) then
        return new;
    end if;

    if not internal.is_email_category_enabled(prefs, new.type) then
        return new;
    end if;

    email_frequency := coalesce(prefs->>'email_frequency', 'daily');
    user_tz := coalesce(nullif(prefs->>'timezone', ''), 'UTC');

    -- Compute local wall-clock timestamp before AT TIME ZONE so DST shifts never move 9:00 AM.
    begin
        v_now_local := now() at time zone user_tz;
    exception when data_exception then
        user_tz := 'UTC';
        v_now_local := now() at time zone 'UTC';
    end;

    if email_frequency = 'weekly' then
        queue_type := 'digest';
        v_sched_local := date_trunc('week', v_now_local) + interval '9 hours';
        if v_sched_local <= v_now_local then
            v_sched_local := v_sched_local + interval '7 days';
        end if;
        schedule_time := v_sched_local at time zone user_tz;
    elsif email_frequency = 'daily'
       or (email_frequency = 'immediate' and new.type::text = 'content_change')
    then
        -- content_change is pinned to digest (preserving weekly above when chosen).
        queue_type := 'digest';
        v_sched_local := date_trunc('day', v_now_local) + interval '9 hours';
        if v_sched_local <= v_now_local then
            v_sched_local := v_sched_local + interval '1 day';
        end if;
        schedule_time := v_sched_local at time zone user_tz;
    elsif email_frequency = 'immediate' then
        queue_type := 'immediate';
        schedule_time := now() + interval '15 minutes';
    else
        return new;
    end if;

    -- Enforce at least a 2-hour gap between sent or processing content_change digests
    -- for the same reader and document (#451, maintainer ruling 2026-10-07).
    -- Protects delayed sends and any future cadence change; greatest() ignores null.
    if new.type::text = 'content_change' then
        schedule_time := greatest(schedule_time, (
            select max(coalesce(eq.sent_at, now())) + interval '2 hours'
              from public.email_queue eq
              join public.notifications n on n.id = eq.notification_id
             where eq.user_id = new.receiver_user_id
               and eq.status in ('processing', 'sent')
               and n.type = 'content_change'
               and n.channel_id = new.channel_id
        ));
    end if;

    -- Quiet Hours for immediate emails: evaluate against scheduled local time and roll
    -- hits into a digest scheduled at the next local quiet_end instead of dropping (#857).
    if queue_type = 'immediate' then
        v_quiet_end_at := internal.quiet_hours_end_at(prefs, schedule_time);
        if v_quiet_end_at is not null then
            queue_type := 'digest';
            schedule_time := v_quiet_end_at;
        end if;
    end if;

    if new.channel_id is not null then
        select c.workspace_id
          into v_workspace_id
          from public.channels c
         where c.id = new.channel_id;
    end if;

    insert into public.email_queue (
        notification_id,
        user_id,
        workspace_id,
        email_type,
        scheduled_for
    ) values (
        new.id,
        new.receiver_user_id,
        v_workspace_id,
        queue_type,
        schedule_time
    );

    return new;
end;
$$;

revoke all on function public.queue_email_notification() from public, anon, authenticated;

commit;
