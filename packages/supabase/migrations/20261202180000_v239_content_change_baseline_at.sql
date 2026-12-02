-- ============================================================================
-- Migration: 20261202180000_v239_content_change_baseline_at.sql
-- Purpose:   v2.3.9 Stage 4 (#864 R7): Freeze an immutable comparison baseline
--            (baseline_at) on content_change notifications from
--            workspace_members.last_connection_closed_at at fan-out time so
--            brief reconnects never erase the History Compare window, and
--            expose baseline_at in all three notification read RPCs.
-- Objects:   public.notifications (new nullable column baseline_at)
--            public.notify_document_content_change(varchar, uuid[], uuid, uuid, text)
--            public.notifications_summary(varchar)
--            public.get_unread_notifications_paginated(varchar, text, int, int)
--            public.get_workspace_notifications(uuid, varchar, int, int, boolean)
-- Safety:    Idempotent (ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE FUNCTION).
--            Nullable column with no default/backfill (instant metadata-only DDL).
--            Existing signatures and grants are preserved and asserted.
--            Rolling-deploy safe: older clients ignore the extra JSON key, and
--            new clients fall back to last_connection_closed_at when null.
--            Paired with scripts/{07-0-notifications,07-1-notification-functions,
--            10-func-notifications,10-functions}.sql.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. public.notifications.baseline_at
-- ----------------------------------------------------------------------------

alter table public.notifications
    add column if not exists baseline_at timestamp with time zone;

comment on column public.notifications.baseline_at is
    'Immutable comparison baseline frozen from workspace_members.last_connection_closed_at when a content_change notification is inserted; null for other notification types or when the recipient had no prior Last left timestamp';

-- ----------------------------------------------------------------------------
-- 2. public.notify_document_content_change — stamp baseline_at from Last left
-- ----------------------------------------------------------------------------

create or replace function public.notify_document_content_change(
    p_document_id varchar(36),
    p_editor_ids uuid[] default '{}',
    p_only_user uuid default null,
    p_actor_id uuid default null,
    p_action_url text default null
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
           and wm.content_email_muted_at is null
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union all
        -- Membership is not required on this branch. An owner who opened the
        -- document but never joined the workspace must still be reached. A
        -- member who muted it, or who left it, is not: both arms read the mute
        -- column the same way, and it only means anything while left_at is null.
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
                  and (wm.content_email_muted_at is not null or wm.left_at is not null)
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
    -- The window keys on an unread carrier, so reading one re-arms it and the
    -- same person can be told again inside the same day.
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
     -- One home for the self-suppression rule, rather than one copy per arm.
     where not (r.receiver_user_id = any (v_editor_ids))
       and not exists (
         select 1
           from public.notifications n
          where n.receiver_user_id = r.receiver_user_id
            and n.type = 'content_change'
            and n.channel_id = p_document_id
            and n.readed_at is null
            and n.created_at > now() - interval '24 hours'
     );

    get diagnostics v_count = row_count;
    return v_count;
end;
$$;

comment on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text) is
'Service-role only fan-out of document content changes. Inserts one content_change notification per eligible follower and returns the row count. Editors, members who muted the document, and anyone already holding an unread carrier from the last 24 hours are skipped. Writes nothing but notifications: it returns 0 when the document has no workspaces row or no channels row.';

revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text)
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text)
    to service_role;

-- ----------------------------------------------------------------------------
-- 3. public.notifications_summary — expose baseline_at
-- ----------------------------------------------------------------------------

create or replace function public.notifications_summary(
    _workspace_id varchar(36) default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid                   uuid   := auth.uid();
    v_unread_count          bigint := 0;
    v_unread_mention_count  bigint := 0;
    v_last_unread           jsonb  := '[]'::jsonb;
    v_last_unread_mention   jsonb  := '[]'::jsonb;
begin
    if v_uid is null then
        return jsonb_build_object(
            'unread_count',         0,
            'unread_mention_count', 0,
            'last_unread',          '[]'::jsonb,
            'last_unread_mention',  '[]'::jsonb
        );
    end if;

    /*
       If _workspace_id is not NULL, filter notifications by channels in that workspace.
       Otherwise, no workspace filter. A row with no channel (a system alert) is
       account-wide, so it passes in every workspace.
    */

    -- 1) Single COUNT(*) FILTER pass over the partial unread index, grouped by channel_id
    --    before joining channels and document_access so access checks run once per channel.
    with grouped as (
        select
            n.channel_id,
            count(*) as unread_count,
            count(*) filter (
                where n.type = 'mention'::public.notification_category
            ) as unread_mention_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.unread_count), 0)::bigint,
        coalesce(sum(g.unread_mention_count), 0)::bigint
    into v_unread_count, v_unread_mention_count
    from grouped as g
    left join public.channels as c on c.id = g.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    where (
            _workspace_id is null
            or g.channel_id is null
            or c.workspace_id = _workspace_id
          )
      and (
            g.channel_id is null
            or (
                c.id is not null
                and (
                    da.document_id is null
                    or (
                        not da.is_deleted
                        and (not da.is_private or coalesce(da.owner_id = v_uid, false))
                    )
                )
                and (
                    c.type = 'PUBLIC'
                    or exists (
                        select 1
                        from public.channel_members as cm
                        where cm.channel_id = c.id
                          and cm.member_id = v_uid
                          and cm.left_at is null
                    )
                )
            )
          );

    -- 2) Last 10 unread notifications (with workspace/heading context and embedded sender data)
    if v_unread_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                c.workspace_id,
                c.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join public.channels as c on c.id = n.channel_id
            left join public.document_access as da on da.document_id = c.workspace_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or c.workspace_id = _workspace_id
              )
              and (
                  n.channel_id is null
                  or (
                      c.id is not null
                      and (
                          da.document_id is null
                          or (
                              not da.is_deleted
                              and (not da.is_private or coalesce(da.owner_id = v_uid, false))
                          )
                      )
                      and (
                          c.type = 'PUBLIC'
                          or exists (
                              select 1
                              from public.channel_members as cm
                              where cm.channel_id = c.id
                                and cm.member_id = v_uid
                                and cm.left_at is null
                          )
                      )
                  )
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    -- 3) Last 10 unread "mention" notifications (with workspace/heading context and embedded sender data)
    if v_unread_mention_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread_mention
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                c.workspace_id,
                c.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join public.channels as c on c.id = n.channel_id
            left join public.document_access as da on da.document_id = c.workspace_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.type = 'mention'::public.notification_category
              and n.readed_at is null
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or c.workspace_id = _workspace_id
              )
              and (
                  n.channel_id is null
                  or (
                      c.id is not null
                      and (
                          da.document_id is null
                          or (
                              not da.is_deleted
                              and (not da.is_private or coalesce(da.owner_id = v_uid, false))
                          )
                      )
                      and (
                          c.type = 'PUBLIC'
                          or exists (
                              select 1
                              from public.channel_members as cm
                              where cm.channel_id = c.id
                                and cm.member_id = v_uid
                                and cm.left_at is null
                          )
                      )
                  )
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    return jsonb_build_object(
        'unread_count',         v_unread_count,
        'unread_mention_count', v_unread_mention_count,
        'last_unread',          v_last_unread,
        'last_unread_mention',  v_last_unread_mention
    );
end;
$$;

comment on function public.notifications_summary(varchar) is
'Returns unread counts (via a single channel-grouped COUNT(*) FILTER pass) and the latest 10 unread / mention notifications with workspace/heading context for auth.uid(), enforcing inline document_access and channel visibility.';

revoke all on function public.notifications_summary(character varying) from public, anon;
grant execute on function public.notifications_summary(character varying) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. public.get_unread_notifications_paginated — expose baseline_at
-- ----------------------------------------------------------------------------

create or replace function public.get_unread_notifications_paginated(
    _workspace_id varchar(36) default null,
    _type         text        default null,
    _page         int         default 1,
    _page_size    int         default 10
)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_limit  int  := greatest(coalesce(_page_size, 10), 0);
    v_offset int  := greatest(coalesce(_page, 1) - 1, 0) * v_limit;
begin
    if v_uid is null or v_limit = 0 then
        return;
    end if;

    return query
        select to_jsonb(sub.*)
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                c.workspace_id,
                c.heading_id,
                n.message_preview,
                n.action_url,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join public.channels as c on c.id = n.channel_id
            left join public.document_access as da on da.document_id = c.workspace_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              -- If _type is NULL, allow any type. Otherwise, match it.
              and (
                  _type is null
                  or n.type::text = _type
              )
              -- If _workspace_id is NULL, no workspace filter; otherwise match.
              -- System notifications (no channel) are always included.
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or c.workspace_id = _workspace_id
              )
              and (
                  n.channel_id is null
                  or (
                      c.id is not null
                      and (
                          da.document_id is null
                          or (
                              not da.is_deleted
                              and (not da.is_private or coalesce(da.owner_id = v_uid, false))
                          )
                      )
                      and (
                          c.type = 'PUBLIC'
                          or exists (
                              select 1
                              from public.channel_members as cm
                              where cm.channel_id = c.id
                                and cm.member_id = v_uid
                                and cm.left_at is null
                          )
                      )
                  )
              )
            order by n.created_at desc
            limit v_limit
            offset v_offset
        ) as sub;
end;
$$;

comment on function public.get_unread_notifications_paginated(varchar, text, int, int) is
'Returns paginated unread notifications with workspace/heading context for auth.uid(), enforcing inline document_access and channel visibility.';

revoke execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) from public, anon;
grant execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- 5. public.get_workspace_notifications — expose baseline_at in both branches
-- ----------------------------------------------------------------------------

create or replace function public.get_workspace_notifications(
  p_user_id uuid default null,
  p_workspace_id varchar default null,
  p_limit int default 10,
  p_offset int default 0,
  p_is_read boolean default true
)
returns setof json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
begin
  if v_uid is null then
    return;
  end if;

  -- Preserve prior RLS contract: passing another user's id returns 0 rows.
  if p_user_id is not null and p_user_id <> v_uid then
    return;
  end if;

  -- Return filtered notifications based on workspace, read status, and inline access
  if p_is_read then
    return query
    select json_build_object(
      'id', n.id,
      'type', n.type,
      'sender_user_id', n.sender_user_id,
      'receiver_user_id', n.receiver_user_id,
      'message_id', n.message_id,
      'channel_id', n.channel_id,
      'workspace_id', c.workspace_id,
      'heading_id', c.heading_id,
      'message_preview', n.message_preview,
      'created_at', n.created_at,
      'readed_at', n.readed_at,
      'action_url', n.action_url,
      'baseline_at', n.baseline_at,
      'sender', json_build_object(
        'id', u.id,
        'avatar_updated_at', u.avatar_updated_at,
        'avatar_url', u.avatar_url,
        'display_name', u.display_name,
        'full_name', u.full_name,
        'username', u.username
      )
    )
    from public.notifications as n
    left join public.channels as c on c.id = n.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    left join public.users as u on n.sender_user_id = u.id
    where n.receiver_user_id = v_uid
      and n.readed_at is not null
      and (
        p_workspace_id is null
        or n.channel_id is null
        or c.workspace_id = p_workspace_id
      )
      and (
        n.channel_id is null
        or (
          c.id is not null
          and (
            da.document_id is null
            or (
              not da.is_deleted
              and (not da.is_private or coalesce(da.owner_id = v_uid, false))
            )
          )
          and (
            c.type = 'PUBLIC'
            or exists (
              select 1
              from public.channel_members as cm
              where cm.channel_id = c.id
                and cm.member_id = v_uid
                and cm.left_at is null
            )
          )
        )
      )
    order by n.created_at desc
    limit v_limit offset v_offset;
  else
    return query
    select json_build_object(
      'id', n.id,
      'type', n.type,
      'sender_user_id', n.sender_user_id,
      'receiver_user_id', n.receiver_user_id,
      'message_id', n.message_id,
      'channel_id', n.channel_id,
      'workspace_id', c.workspace_id,
      'heading_id', c.heading_id,
      'message_preview', n.message_preview,
      'created_at', n.created_at,
      'readed_at', n.readed_at,
      'action_url', n.action_url,
      'baseline_at', n.baseline_at,
      'sender', json_build_object(
        'id', u.id,
        'avatar_updated_at', u.avatar_updated_at,
        'avatar_url', u.avatar_url,
        'display_name', u.display_name,
        'full_name', u.full_name,
        'username', u.username
      )
    )
    from public.notifications as n
    left join public.channels as c on c.id = n.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    left join public.users as u on n.sender_user_id = u.id
    where n.receiver_user_id = v_uid
      and n.readed_at is null
      and (
        p_workspace_id is null
        or n.channel_id is null
        or c.workspace_id = p_workspace_id
      )
      and (
        n.channel_id is null
        or (
          c.id is not null
          and (
            da.document_id is null
            or (
              not da.is_deleted
              and (not da.is_private or coalesce(da.owner_id = v_uid, false))
            )
          )
          and (
            c.type = 'PUBLIC'
            or exists (
              select 1
              from public.channel_members as cm
              where cm.channel_id = c.id
                and cm.member_id = v_uid
                and cm.left_at is null
            )
          )
        )
      )
    order by n.created_at desc
    limit v_limit offset v_offset;
  end if;
end;
$$;

comment on function public.get_workspace_notifications(uuid, varchar, int, int, boolean) is
'Returns notifications for the authenticated caller, optionally filtered by workspace, with workspace/heading context, pagination, read/unread filtering, and inline channel/document access checks.';

revoke execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) from public, anon;
grant execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- 6. Privilege assertion — confirm exact EXECUTE grants
-- ----------------------------------------------------------------------------

do $$
declare
    f regprocedure;
    bad text[] := '{}';
begin
    foreach f in array array[
        'public.notifications_summary(character varying)'::regprocedure,
        'public.get_unread_notifications_paginated(character varying, text, integer, integer)'::regprocedure,
        'public.get_workspace_notifications(uuid, character varying, integer, integer, boolean)'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon can still execute ' || f::text);
        end if;
        if not has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated cannot execute ' || f::text);
        end if;
    end loop;

    f := 'public.notify_document_content_change(character varying, uuid[], uuid, uuid, text)'::regprocedure;
    if has_function_privilege('anon', f, 'EXECUTE') then
        bad := bad || ('anon can execute ' || f::text);
    end if;
    if has_function_privilege('authenticated', f, 'EXECUTE') then
        bad := bad || ('authenticated can execute ' || f::text);
    end if;
    if not has_function_privilege('service_role', f, 'EXECUTE') then
        bad := bad || ('service_role cannot execute ' || f::text);
    end if;

    if cardinality(bad) > 0 then
        raise exception 'Stage 4 notification RPC grant check failed: %', bad;
    end if;
end;
$$;

commit;
