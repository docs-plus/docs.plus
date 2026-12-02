-- ============================================================================
-- Migration: v2.3.9 Stage 3 (#861 + #862) — Definer Notification Summary & Counts
-- ============================================================================
-- Purpose:
--   1. Update public.message_content_preview() to return 'Voice message' when
--      first_type = 'audio' and coalesce(first_name, '') LIKE 'voice-%'.
--   2. Convert public.notifications_summary() to SECURITY DEFINER pinned to
--      auth.uid() (revoking public/anon, granting authenticated only), raise
--      item limits from 6 to 10, return workspace_id and heading_id, and
--      collapse unread/mention counts into a single COUNT(*) FILTER pass
--      grouped by channel_id before inline LEFT JOIN document_access.
--   3. Convert public.get_unread_notifications_paginated() to SECURITY DEFINER
--      pinned to auth.uid() with inline document_access / channel visibility
--      filtering, returning workspace_id, heading_id, and readed_at (default
--      page size 10).
--   4. Add public.get_unread_notif_counts(p_workspace_id varchar default null)
--      returning (direct_unread_count, passive_unread_count) and
--      public.get_unread_counts_by_workspace(p_workspace_ids text[]) returning
--      (workspace_id, direct_unread_count, passive_unread_count), both
--      SECURITY DEFINER (authenticated only), driving from
--      idx_notifications_receiver_unread_cover and grouping by channel_id
--      before inline LEFT JOIN document_access.
--   5. Keep existing scalar public.get_unread_notif_count(_workspace_id)
--      returning BIGINT intact for zero-downtime rolling deploys.
--
-- Safety:
--   Idempotent; safe to re-apply. Every function uses CREATE OR REPLACE
--   without breaking existing signatures, re-applies grants, and asserts
--   authenticated-only EXECUTE privileges before committing.
--   Paired with scripts/10-0-func-helpers.sql, scripts/10-functions.sql,
--   scripts/29-lint-hardening.sql, and scripts/check-grants.sql.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Voice-note preview label in message_content_preview
-- ----------------------------------------------------------------------------

create or replace function public.message_content_preview(
    p_content text,
    p_medias jsonb,
    p_type public.message_type default 'text'
) returns text
language plpgsql
set search_path = public
as $$
declare
    media_count int;
    first_name text;
    first_type text;
begin
    if coalesce(trim(p_content), '') <> '' then
        return truncate_content(p_content);
    end if;

    if p_medias is null or jsonb_typeof(p_medias) <> 'array' then
        return truncate_content('');
    end if;

    media_count := jsonb_array_length(p_medias);
    if media_count = 0 then
        return truncate_content('');
    end if;

    first_name := p_medias->0->>'name';
    first_type := coalesce(p_medias->0->>'type', p_type::text);

    if media_count > 1 then
        return truncate_content(media_count || ' attachments');
    end if;

    if first_type = 'file' and coalesce(first_name, '') <> '' then
        return truncate_content(first_name);
    end if;

    return truncate_content(case
        when first_type = 'image' then 'Photo'
        when first_type = 'video' then 'Video'
        when first_type = 'audio' and coalesce(first_name, '') like 'voice-%' then 'Voice message'
        when first_type = 'audio' then 'Audio'
        when first_type = 'file' then 'File'
        else 'Attachment'
    end);
end;
$$;

comment on function public.message_content_preview(text, jsonb, public.message_type) is
'Generates sidebar/reply/notification preview text from message content or attachment metadata.';

-- ----------------------------------------------------------------------------
-- 2. SECURITY DEFINER notifications_summary (limit 10, workspace/heading, single count pass)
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
-- 3. SECURITY DEFINER get_unread_notifications_paginated (workspace/heading/readed_at)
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

revoke all on function public.get_unread_notifications_paginated(character varying, text, integer, integer) from public, anon;
grant execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Grouped direct/passive unread counts (single-workspace/account & batched)
-- ----------------------------------------------------------------------------

create or replace function public.get_unread_notif_counts(
    p_workspace_id varchar default null
)
returns table (
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then
        return query select 0::bigint, 0::bigint;
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where n.type in (
                    'mention'::public.notification_category,
                    'reply'::public.notification_category,
                    'channel_event'::public.notification_category,
                    'system_alert'::public.notification_category
                )
            ) as direct_count,
            count(*) filter (
                where n.type in (
                    'content_change'::public.notification_category,
                    'reaction'::public.notification_category,
                    'message'::public.notification_category
                )
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    left join public.channels as c on c.id = g.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    where (
            p_workspace_id is null
            or g.channel_id is null
            or c.workspace_id = p_workspace_id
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
end;
$$;

comment on function public.get_unread_notif_counts(varchar) is
'Returns direct (mention, reply, channel_event, system_alert) and passive (content_change, reaction, message) unread notification counts for auth.uid(), grouped by channel_id before inline document_access filtering. Includes channel_id IS NULL account-wide rows in every workspace.';

revoke all on function public.get_unread_notif_counts(character varying) from public, anon;
grant execute on function public.get_unread_notif_counts(character varying) to authenticated;

create or replace function public.get_unread_counts_by_workspace(
    p_workspace_ids text[]
)
returns table (
    workspace_id varchar,
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null
       or p_workspace_ids is null
       or coalesce(array_length(p_workspace_ids, 1), 0) = 0
    then
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where n.type in (
                    'mention'::public.notification_category,
                    'reply'::public.notification_category,
                    'channel_event'::public.notification_category,
                    'system_alert'::public.notification_category
                )
            ) as direct_count,
            count(*) filter (
                where n.type in (
                    'content_change'::public.notification_category,
                    'reaction'::public.notification_category,
                    'message'::public.notification_category
                )
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
          and n.channel_id is not null
        group by n.channel_id
    )
    select
        c.workspace_id,
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    join public.channels as c on c.id = g.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    where c.workspace_id = any(p_workspace_ids)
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
    group by c.workspace_id
    having coalesce(sum(g.direct_count), 0) + coalesce(sum(g.passive_count), 0) > 0;
end;
$$;

comment on function public.get_unread_counts_by_workspace(text[]) is
'Returns per-workspace direct and passive unread notification counts for auth.uid() across the requested workspace IDs, grouped by channel_id before inline document_access and channel visibility checks.';

revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;

-- ----------------------------------------------------------------------------
-- 5. Privilege assertion — confirm anon closed and authenticated granted
-- ----------------------------------------------------------------------------

do $$
declare
    f regprocedure;
    bad text[] := '{}';
begin
    foreach f in array array[
        'public.notifications_summary(character varying)'::regprocedure,
        'public.get_unread_notifications_paginated(character varying, text, integer, integer)'::regprocedure,
        'public.get_unread_notif_counts(character varying)'::regprocedure,
        'public.get_unread_counts_by_workspace(text[])'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon can still execute ' || f::text);
        end if;
        if not has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated cannot execute ' || f::text);
        end if;
    end loop;

    if cardinality(bad) > 0 then
        raise exception 'Stage 3 notification RPC grant check failed: %', bad;
    end if;
end;
$$;

commit;
