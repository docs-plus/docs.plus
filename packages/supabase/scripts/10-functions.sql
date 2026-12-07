-- Test
-- SELECT * FROM get_channel_aggregate_data('99634205-5238-4ffc-90ec-c64be3ad25cf');

-- Helper function to get standardized user details as JSON
CREATE OR REPLACE FUNCTION user_details_json(u public.users)
RETURNS JSONB AS $$
BEGIN
  RETURN json_build_object(
    'id', u.id,
    'username', u.username,
    'fullname', u.full_name,
    'avatar_url', u.avatar_url,
    'avatar_updated_at', u.avatar_updated_at
  );
END;
$$ LANGUAGE plpgsql IMMUTABLE;

COMMENT ON FUNCTION user_details_json(public.users) IS
'Returns a standardized JSON object with user details. Immutable function
for consistent user representation across different contexts.';

-- Drop the existing function first to allow changing the return type
DROP FUNCTION IF EXISTS get_channel_aggregate_data(VARCHAR(36), INT, UUID);

CREATE OR REPLACE FUNCTION get_channel_aggregate_data(
    input_channel_id VARCHAR(36),
    message_limit INT DEFAULT 20,
    anchor_message_id UUID DEFAULT NULL
)
RETURNS TABLE(
    channel_info JSONB,
    last_messages JSONB,
    pinned_messages JSONB,
    is_user_channel_member BOOLEAN,
    channel_member_info JSONB,
    total_messages_since_last_read INT,
    unread_message BOOLEAN,
    last_read_message_id UUID,
    last_read_message_timestamp TIMESTAMP WITH TIME ZONE,
    last_read_seq BIGINT,
    anchor_message_timestamp TIMESTAMP WITH TIME ZONE,
    older_cursor TIMESTAMP WITH TIME ZONE,
    newer_cursor TIMESTAMP WITH TIME ZONE,
    has_more_older BOOLEAN,
    has_more_newer BOOLEAN,
    peer_max_read_seq BIGINT
)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    channel_result JSONB;
    messages_result JSONB;
    pinned_result JSONB;
    is_member_result BOOLEAN;
    channel_member_info_result JSONB;
    total_messages_since_last_read INT;
    last_read_message_id UUID;
    last_read_message_timestamp TIMESTAMP WITH TIME ZONE;
    last_read_seq_result BIGINT;
    unread_message BOOLEAN := FALSE;
    anchor_message_timestamp TIMESTAMP WITH TIME ZONE;
    resolved_anchor_id UUID;
    before_n INT;
    after_n INT;
    older_cursor_result TIMESTAMP WITH TIME ZONE;
    newer_cursor_result TIMESTAMP WITH TIME ZONE;
    has_more_older_result BOOLEAN := FALSE;
    has_more_newer_result BOOLEAN := FALSE;
    peer_max_read_seq_result BIGINT;
BEGIN
    -- Check if the channel exists and is not deleted
    SELECT json_build_object(
               'id', c.id,
               'slug', c.slug,
               'name', c.name,
               'created_by', c.created_by,
               'description', c.description,
               'member_limit', c.member_limit,
               'is_avatar_set', c.is_avatar_set,
               'allow_emoji_reactions', c.allow_emoji_reactions,
               'mute_in_app_notifications', c.mute_in_app_notifications,
               'type', c.type,
               'member_count', c.member_count,
               'metadata', c.metadata
           ) INTO channel_result
    FROM public.channels c
    WHERE c.id = input_channel_id AND c.deleted_at IS NULL;

    -- Empty-room signal: a chatroom is heading-keyed and is created
    -- lazily by the first authenticated chatter. Anonymous visitors and
    -- authenticated visitors who land before any author has chatted in
    -- this heading hit the missing-channel case. Treat it as a normal
    -- empty state, not an error: return one row with channel_info NULL
    -- so the FE wrapper's `.single()` succeeds and the caller can render
    -- the "no messages yet" view instead of the failure badge.
    IF channel_result IS NULL THEN
        RETURN QUERY SELECT
            NULL::JSONB                       AS channel_info,
            '[]'::JSONB                       AS last_messages,
            '[]'::JSONB                       AS pinned_messages,
            FALSE                             AS is_user_channel_member,
            NULL::JSONB                       AS channel_member_info,
            0                                 AS total_messages_since_last_read,
            FALSE                             AS unread_message,
            NULL::UUID                        AS last_read_message_id,
            NULL::TIMESTAMP WITH TIME ZONE    AS last_read_message_timestamp,
            NULL::BIGINT                      AS last_read_seq,
            NULL::TIMESTAMP WITH TIME ZONE    AS anchor_message_timestamp,
            NULL::TIMESTAMP WITH TIME ZONE    AS older_cursor,
            NULL::TIMESTAMP WITH TIME ZONE    AS newer_cursor,
            FALSE                             AS has_more_older,
            FALSE                             AS has_more_newer,
            NULL::BIGINT                      AS peer_max_read_seq;
        RETURN;
    END IF;

    -- Authorization: PUBLIC channels are readable by anyone; everything
    -- else requires explicit channel membership. Without this gate, the
    -- function streams full message history + sender PII to anyone who
    -- learns a channel id (the schema currently has no live RLS on
    -- `messages` / `channel_members`).
    IF (channel_result->>'type') <> 'PUBLIC'
       AND NOT EXISTS (
           SELECT 1
           FROM public.channel_members cm
           WHERE cm.channel_id = input_channel_id
             AND cm.member_id  = auth.uid()
             AND cm.left_at IS NULL
       )
    THEN
        RAISE EXCEPTION 'Access denied: caller is not a member of channel %.', input_channel_id;
    END IF;

    -- Attempt to get channel member details. v2: include last_read_seq as the
    -- new cursor source; last_read_message_id is kept for deploy-4 cleanup.
    SELECT json_build_object(
            'last_read_message_id', cm.last_read_message_id,
            'last_read_seq', cm.last_read_seq,
            'last_read_update_at', cm.last_read_update_at,
            'joined_at', cm.joined_at,
            'left_at', cm.left_at,
            'mute_in_app_notifications', cm.mute_in_app_notifications,
            'notif_state', cm.notif_state,
            'channel_member_role', cm.channel_member_role,
            'unread_message_count', cm.unread_message_count
        )
    INTO channel_member_info_result
    FROM public.channel_members cm
    WHERE cm.channel_id = input_channel_id AND cm.member_id = auth.uid();

    -- Set is_member_result based on whether channel_member_info_result is null
    is_member_result := (channel_member_info_result IS NOT NULL);

    -- Bootstrap seed for the sender-side check-mark; later advances
    -- arrive via the `read:advanced` broadcast in advance_read_cursor.
    -- Members only: leaks peer activity (online-status recon) otherwise.
    IF is_member_result THEN
      SELECT MAX(cm.last_read_seq) INTO peer_max_read_seq_result
      FROM public.channel_members cm
      WHERE cm.channel_id = input_channel_id
        AND cm.member_id <> auth.uid()
        AND cm.left_at IS NULL;
    END IF;

    -- Get the last_read_message_id, last_read_seq, and timestamp for the current
    -- user in the channel. last_read_seq is the v2 cursor used by useReadCursor.
    IF is_member_result THEN
        SELECT cm.last_read_message_id, cm.last_read_seq
          INTO last_read_message_id, last_read_seq_result
        FROM public.channel_members cm
        WHERE cm.channel_id = input_channel_id AND cm.member_id = auth.uid();

        -- Get the timestamp of the last read message
        IF last_read_message_id IS NOT NULL THEN
            SELECT created_at INTO last_read_message_timestamp
            FROM public.messages
            WHERE id = last_read_message_id AND deleted_at IS NULL;
        END IF;
    END IF;

    -- Count messages strictly after the last-read cursor (TOC badge / unread line).
    SELECT COUNT(*) INTO total_messages_since_last_read
    FROM public.messages
    WHERE channel_id = input_channel_id
        AND deleted_at IS NULL
        AND created_at > COALESCE(last_read_message_timestamp, 'epoch'::timestamp);

    unread_message := (total_messages_since_last_read > 0);

    -- Initial window anchor: explicit msg_id deep-link, else member last-read row (bounded window — never inflate LIMIT to full unread count).
    resolved_anchor_id := NULL;
    anchor_message_timestamp := NULL;

    IF anchor_message_id IS NOT NULL THEN
        SELECT created_at INTO anchor_message_timestamp
        FROM public.messages
        WHERE id = anchor_message_id AND channel_id = input_channel_id AND deleted_at IS NULL;

        IF anchor_message_timestamp IS NULL THEN
            RAISE EXCEPTION 'Anchor message % does not exist or has been deleted.', anchor_message_id;
        END IF;
        resolved_anchor_id := anchor_message_id;
    ELSIF last_read_message_id IS NOT NULL THEN
        SELECT created_at INTO anchor_message_timestamp
        FROM public.messages
        WHERE id = last_read_message_id AND channel_id = input_channel_id AND deleted_at IS NULL;

        IF anchor_message_timestamp IS NOT NULL THEN
            resolved_anchor_id := last_read_message_id;
        END IF;
    END IF;

    IF resolved_anchor_id IS NULL THEN
        -- Newest tail: anon, non-member PUBLIC read, no last-read row, or deleted last-read message.
        SELECT COALESCE(json_agg(t), '[]'::json) INTO messages_result
        FROM (
            SELECT m.*,
                json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'fullname', u.full_name,
                    'avatar_url', u.avatar_url,
                    'avatar_updated_at', u.avatar_updated_at
                ) AS user_details,
                CASE
                    WHEN m.reply_to_message_id IS NOT NULL THEN
                        (SELECT json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         FROM public.messages rm
                         LEFT JOIN public.users ru ON rm.user_id = ru.id
                         WHERE rm.id = m.reply_to_message_id AND rm.deleted_at IS NULL)
                    ELSE NULL
                END AS replied_message_details,
                (mb.id IS NOT NULL AND mb.archived_at IS NULL AND mb.marked_at IS NULL) AS is_bookmarked,
                mb.id AS bookmark_id
            FROM public.messages m
            LEFT JOIN public.users u ON m.user_id = u.id
            LEFT JOIN public.message_bookmarks mb ON m.id = mb.message_id AND mb.user_id = auth.uid()
            WHERE m.channel_id = input_channel_id
                AND m.deleted_at IS NULL
                AND NOT (m.type = 'notification' AND m.metadata->>'type' IN ('user_join_channel', 'channel_created'))
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT message_limit
        ) t;
    ELSE
        -- Implicit last-read (large unread): bias toward newer rows so newer_cursor/has_more_newer match pagination.
        IF anchor_message_id IS NULL AND total_messages_since_last_read > message_limit / 2 THEN
            before_n := GREATEST(message_limit / 5, 1);
            after_n := message_limit - before_n;
        ELSE
            before_n := GREATEST(message_limit / 2, 1);
            after_n := message_limit - before_n;
        END IF;

        WITH messages_before AS (
            -- Get messages before or at the anchor
            SELECT m.*,
                json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'fullname', u.full_name,
                    'avatar_url', u.avatar_url,
                    'avatar_updated_at', u.avatar_updated_at
                ) AS user_details,
                CASE
                    WHEN m.reply_to_message_id IS NOT NULL THEN
                        (SELECT json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         FROM public.messages rm
                         LEFT JOIN public.users ru ON rm.user_id = ru.id
                         WHERE rm.id = m.reply_to_message_id AND rm.deleted_at IS NULL)
                    ELSE NULL
                END AS replied_message_details,
                -- Bookmark information
                (mb.id IS NOT NULL AND mb.archived_at IS NULL AND mb.marked_at IS NULL) AS is_bookmarked,
                mb.id AS bookmark_id
            FROM public.messages m
            LEFT JOIN public.users u ON m.user_id = u.id
            LEFT JOIN public.message_bookmarks mb ON m.id = mb.message_id AND mb.user_id = auth.uid()
            WHERE m.channel_id = input_channel_id
                AND m.deleted_at IS NULL
                AND NOT (m.type = 'notification' AND m.metadata->>'type' IN ('user_join_channel', 'channel_created'))
                AND m.created_at <= anchor_message_timestamp
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT before_n
        ),
        messages_after AS (
            -- Get messages after the anchor
            SELECT m.*,
                json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'fullname', u.full_name,
                    'avatar_url', u.avatar_url,
                    'avatar_updated_at', u.avatar_updated_at
                ) AS user_details,
                CASE
                    WHEN m.reply_to_message_id IS NOT NULL THEN
                        (SELECT json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         FROM public.messages rm
                         LEFT JOIN public.users ru ON rm.user_id = ru.id
                         WHERE rm.id = m.reply_to_message_id AND rm.deleted_at IS NULL)
                    ELSE NULL
                END AS replied_message_details,
                -- Bookmark information
                (mb.id IS NOT NULL AND mb.archived_at IS NULL AND mb.marked_at IS NULL) AS is_bookmarked,
                mb.id AS bookmark_id
            FROM public.messages m
            LEFT JOIN public.users u ON m.user_id = u.id
            LEFT JOIN public.message_bookmarks mb ON m.id = mb.message_id AND mb.user_id = auth.uid()
            WHERE m.channel_id = input_channel_id
                AND m.deleted_at IS NULL
                AND NOT (m.type = 'notification' AND m.metadata->>'type' IN ('user_join_channel', 'channel_created'))
                AND m.created_at > anchor_message_timestamp
            ORDER BY m.created_at ASC, m.id ASC
            LIMIT after_n
        ),
        combined_messages AS (
            -- Combine the before and after messages
            SELECT * FROM messages_before
            UNION ALL
            SELECT * FROM (SELECT * FROM messages_after ORDER BY created_at DESC) as sorted_after
        )
        SELECT COALESCE(json_agg(cm), '[]'::json) INTO messages_result
        FROM (
            SELECT * FROM combined_messages
            ORDER BY created_at DESC, id DESC
            LIMIT message_limit
        ) cm;
    END IF;

    -- Derive pagination cursors from the materialized messages_result
    SELECT
        MIN((m->>'created_at')::TIMESTAMPTZ),
        MAX((m->>'created_at')::TIMESTAMPTZ)
    INTO older_cursor_result, newer_cursor_result
    FROM jsonb_array_elements(messages_result) AS m;

    IF older_cursor_result IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.messages
            WHERE channel_id = input_channel_id
              AND deleted_at IS NULL
              AND NOT (type = 'notification' AND metadata->>'type' IN ('user_join_channel', 'channel_created'))
              AND created_at < older_cursor_result
        ) INTO has_more_older_result;
    END IF;

    IF newer_cursor_result IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.messages
            WHERE channel_id = input_channel_id
              AND deleted_at IS NULL
              AND NOT (type = 'notification' AND metadata->>'type' IN ('user_join_channel', 'channel_created'))
              AND created_at > newer_cursor_result
        ) INTO has_more_newer_result;
    END IF;

    -- Query for the pinned messages
    SELECT COALESCE(json_agg(pm), '[]'::json) INTO pinned_result
    FROM public.pinned_messages pm
    JOIN public.messages m ON pm.message_id = m.id
    WHERE pm.channel_id = input_channel_id
      AND m.deleted_at IS NULL;

    -- Return the results including the user data
    RETURN QUERY SELECT
        channel_result,
        messages_result,
        pinned_result,
        is_member_result,
        channel_member_info_result,
        COALESCE(total_messages_since_last_read, 0),
        unread_message,
        last_read_message_id,
        last_read_message_timestamp,
        last_read_seq_result,
        anchor_message_timestamp,
        older_cursor_result,
        newer_cursor_result,
        has_more_older_result,
        has_more_newer_result,
        peer_max_read_seq_result;
END;
$$;
-------------------------------
-------------------------------
-- Dropped (#319): no caller, and its access check let any user add any user to a DM.
drop function if exists public.create_direct_message_channel(varchar, uuid);


---------------------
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
                        and (
                            not da.is_private
                            or coalesce(da.owner_id = v_uid, false)
                            or exists (
                                select 1
                                from public.document_access_grants as dag
                                where dag.document_id = da.document_id
                                  and dag.user_id = v_uid
                                  and (dag.expires_at is null or dag.expires_at > now())
                            )
                        )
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
                              and (
                                  not da.is_private
                                  or coalesce(da.owner_id = v_uid, false)
                                  or exists (
                                      select 1
                                      from public.document_access_grants as dag
                                      where dag.document_id = da.document_id
                                        and dag.user_id = v_uid
                                        and (dag.expires_at is null or dag.expires_at > now())
                                  )
                              )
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
                              and (
                                  not da.is_private
                                  or coalesce(da.owner_id = v_uid, false)
                                  or exists (
                                      select 1
                                      from public.document_access_grants as dag
                                      where dag.document_id = da.document_id
                                        and dag.user_id = v_uid
                                        and (dag.expires_at is null or dag.expires_at > now())
                                  )
                              )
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
-----------------------------------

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
                              and (
                                  not da.is_private
                                  or coalesce(da.owner_id = v_uid, false)
                                  or exists (
                                      select 1
                                      from public.document_access_grants as dag
                                      where dag.document_id = da.document_id
                                        and dag.user_id = v_uid
                                        and (dag.expires_at is null or dag.expires_at > now())
                                  )
                              )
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

-------------------------

CREATE OR REPLACE FUNCTION public.fetch_mentioned_users(
  _workspace_id VARCHAR,
  _username TEXT
)
RETURNS TABLE (
  id UUID,
  username TEXT,
  full_name TEXT,
  display_name TEXT,
  avatar_url TEXT,
  avatar_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Authorization: workspace mention lists must not enumerate users across workspaces.
  -- Caller must be an active workspace member on an openable document (#858).
  IF auth.uid() IS NULL
     OR NOT internal.can_open_document(_workspace_id, auth.uid())
     OR NOT EXISTS (
       SELECT 1 FROM public.workspace_members wm
       WHERE wm.workspace_id = _workspace_id
         AND wm.member_id    = auth.uid()
         AND wm.left_at IS NULL
     )
  THEN
    RAISE EXCEPTION 'Access denied: caller is not a member of workspace %.', _workspace_id;
  END IF;

  IF _username IS NULL OR _username = '' THEN
    -- If no username is provided, return the 6 most recent active workspace members
    RETURN QUERY
      SELECT
             u.id,
             u.username,
             u.full_name,
             u.display_name,
             u.avatar_url,
             u.avatar_updated_at,
             u.created_at
        FROM public.workspace_members wm
        JOIN public.users u ON u.id = wm.member_id
       WHERE wm.workspace_id = _workspace_id
         AND wm.left_at IS NULL
         AND u.deleted_at IS NULL
         AND u.username <> 'system'
       ORDER BY u.created_at DESC
       LIMIT 6;

  ELSE
    -- If a username is provided, perform a partial match across active workspace members
    RETURN QUERY
      SELECT
             u.id,
             u.username,
             u.full_name,
             u.display_name,
             u.avatar_url,
             u.avatar_updated_at,
             u.created_at
        FROM public.workspace_members wm
        JOIN public.users u ON u.id = wm.member_id
       WHERE wm.workspace_id = _workspace_id
         AND wm.left_at IS NULL
         AND u.deleted_at IS NULL
         AND u.username <> 'system'
         AND u.username ILIKE '%' || _username || '%'
       ORDER BY u.username
       LIMIT 10;
  END IF;
END;
$$;


-----------------------------------
CREATE OR REPLACE FUNCTION public.get_unread_notif_count(
    _workspace_id VARCHAR(36) DEFAULT NULL
)
RETURNS BIGINT
LANGUAGE plpgsql
AS $$
DECLARE
    v_unread_count BIGINT;
BEGIN
    SELECT COUNT(*)
    INTO v_unread_count
    FROM public.notifications AS n
    LEFT JOIN public.channels AS c ON c.id = n.channel_id
    WHERE n.receiver_user_id = auth.uid()
      AND n.readed_at IS NULL
      AND (
          _workspace_id IS NULL
          OR n.channel_id IS NULL
          OR c.workspace_id = _workspace_id
      );

    RETURN v_unread_count;
END;
$$;

-- ALTER FUNCTION public.get_unread_notif_count(VARCHAR(36))
-- SET parallel_safe = true;

-----------------------------------
-- Calm interrupt-vs-passive unread bell counts (#862, R10 Part B).
-- Keeps scalar public.get_unread_notif_count intact above for rolling deploys.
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
                        and (
                            not da.is_private
                            or coalesce(da.owner_id = v_uid, false)
                            or exists (
                                select 1
                                from public.document_access_grants as dag
                                where dag.document_id = da.document_id
                                  and dag.user_id = v_uid
                                  and (dag.expires_at is null or dag.expires_at > now())
                            )
                        )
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

-----------------------------------
-- Per-workspace direct/passive unread counts for Home & Settings document rows (#862).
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
              and (
                  not da.is_private
                  or coalesce(da.owner_id = v_uid, false)
                  or exists (
                      select 1
                      from public.document_access_grants as dag
                      where dag.document_id = da.document_id
                        and dag.user_id = v_uid
                        and (dag.expires_at is null or dag.expires_at > now())
                  )
              )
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

-----------------------------------
CREATE OR REPLACE FUNCTION public.get_channel_notif_state(
  _channel_id VARCHAR(36)
)
RETURNS public.channel_notification_state
LANGUAGE plpgsql
AS $$
DECLARE
    v_notif_state public.channel_notification_state;
BEGIN
    SELECT notif_state
    INTO v_notif_state
    FROM public.channel_members cm
   WHERE cm.channel_id = _channel_id
     AND cm.member_id = auth.uid()
   LIMIT 1;

    RETURN v_notif_state;
END;
$$;

-----------------------------------
-- Function to add the current user to a workspace.
--
-- Product invariant: docs.plus workspaces are document slugs. Opening any doc
-- auto-bootstraps the workspace and joins the caller. Membership is self-service
-- on a public document. A Private document refuses everyone but its owner (#396).
CREATE OR REPLACE FUNCTION public.join_workspace(
    _workspace_id VARCHAR(36)
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    user_id UUID;
    v_was_left BOOLEAN;
BEGIN
    -- Get the current user ID
    user_id := auth.uid();

    -- Check if the user ID is valid
    IF user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required. User ID is NULL.';
    END IF;

    -- Refuse before the lazy workspace row, the joined notice and the channel enrolment.
    IF NOT internal.can_open_document(_workspace_id, user_id) THEN
        RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
    END IF;

    -- Check if the workspace exists and is not deleted, create if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM public.workspaces
        WHERE id = _workspace_id AND deleted_at IS NULL
    ) THEN
        -- Create the workspace with the given ID
        INSERT INTO public.workspaces (id, name, slug, created_by)
        VALUES (_workspace_id, _workspace_id, lower(_workspace_id), user_id);
    END IF;

    -- Check if user is already a member of this workspace
    SELECT (wm.left_at IS NOT NULL)
    INTO v_was_left
    FROM public.workspace_members wm
    WHERE wm.workspace_id = _workspace_id AND wm.member_id = user_id;

    IF FOUND THEN
        -- Refresh "last visit" so the member roster shows a real last-seen time.
        -- A passive re-join after leaving (left_at IS NOT NULL) restores active
        -- membership in passive 'none' state without inheriting stale follow/mute flags (#863).
        UPDATE public.workspace_members
        SET updated_at = timezone('utc', now()),
            left_at = NULL,
            follow_state = CASE WHEN left_at IS NOT NULL THEN 'none' ELSE follow_state END,
            content_email_muted_at = CASE WHEN left_at IS NOT NULL THEN NULL ELSE content_email_muted_at END
        WHERE workspace_id = _workspace_id AND member_id = user_id;

        IF v_was_left THEN
            UPDATE public.channel_members cm
            SET left_at = NULL,
                updated_at = timezone('utc', now())
            FROM public.channels c
            WHERE cm.channel_id = c.id
              AND c.workspace_id = _workspace_id
              AND c.deleted_at IS NULL
              AND c.type = 'PUBLIC'
              AND cm.member_id = user_id
              AND cm.left_at IS NOT NULL;
        END IF;

        -- Return true if the user is already a member
        RETURN TRUE;
    END IF;

    -- Insert new workspace member record in passive 'none' follow state (#863)
    INSERT INTO public.workspace_members (workspace_id, member_id, follow_state)
    VALUES (_workspace_id, user_id, 'none');

        -- For new workspace members, create channel_members entries for all channels in this workspace
    -- Use a single INSERT with CTEs for optimal performance
    INSERT INTO public.channel_members (
        channel_id,
        member_id,
        unread_message_count,
        last_read_message_id,
        last_read_update_at
    )
    WITH channel_data AS (
        SELECT
            cmc.channel_id,
            cmc.message_count,
            c.created_at as channel_created_at
        FROM public.channel_message_counts cmc
        JOIN public.channels c ON c.id = cmc.channel_id
        WHERE cmc.workspace_id = _workspace_id
          AND c.deleted_at IS NULL
          AND c.type = 'PUBLIC'
    ),
    first_messages AS (
        SELECT DISTINCT ON (m.channel_id)
            m.channel_id,
            m.id as first_message_id
        FROM public.messages m
        WHERE m.channel_id IN (SELECT channel_id FROM channel_data)
          AND m.deleted_at IS NULL
        ORDER BY m.channel_id, m.created_at ASC
    )
    SELECT
        cd.channel_id,
        user_id,
        cd.message_count,
        fm.first_message_id,
        cd.channel_created_at
    FROM channel_data cd
    LEFT JOIN first_messages fm ON fm.channel_id = cd.channel_id
    ON CONFLICT (channel_id, member_id) DO NOTHING;

    RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.join_workspace(VARCHAR(36)) IS
'Adds the currently authenticated user to the specified workspace.
Returns TRUE if successful or if user is already a member.
Raises 42501 for a Private document the caller does not own.';

REVOKE ALL ON FUNCTION public.join_workspace(VARCHAR(36)) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_workspace(VARCHAR(36)) TO authenticated, service_role;

-----------------------------------
-- Function to get channel members by last read update timestamp
CREATE OR REPLACE FUNCTION public.get_channel_members_by_last_read_update(
    _channel_id VARCHAR(36),
    _timestamp TIMESTAMP WITH TIME ZONE
)
RETURNS TABLE (
    avatar_updated_at TIMESTAMP WITH TIME ZONE,
    avatar_url TEXT,
    display_name TEXT,
    full_name TEXT,
    last_read_update_at TIMESTAMP WITH TIME ZONE,
    username TEXT,
    user_id UUID
)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    -- Validate input parameters
    IF _channel_id IS NULL THEN
        RAISE EXCEPTION 'channel_id cannot be NULL';
    END IF;

    IF _timestamp IS NULL THEN
        RAISE EXCEPTION 'timestamp cannot be NULL';
    END IF;

    -- Check if channel exists and is not deleted
    IF NOT EXISTS (
        SELECT 1 FROM public.channels
        WHERE id = _channel_id AND deleted_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Channel % does not exist or has been deleted', _channel_id;
    END IF;

    -- Authorization: read-receipts are not public-readable, even on
    -- PUBLIC channels. Members only.
    IF NOT EXISTS (
        SELECT 1 FROM public.channel_members cm
        WHERE cm.channel_id = _channel_id
          AND cm.member_id  = auth.uid()
          AND cm.left_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Access denied: caller is not a member of channel %.', _channel_id;
    END IF;

    RETURN QUERY
    SELECT
        u.avatar_updated_at,
        u.avatar_url,
        u.display_name,
        u.full_name,
        cm.last_read_update_at,
        u.username,
        u.id
    FROM public.channel_members cm
    JOIN public.users u ON u.id = cm.member_id
    WHERE cm.channel_id = _channel_id
      AND cm.last_read_update_at >= _timestamp
      AND u.deleted_at IS NULL
      AND cm.left_at IS NULL  -- Only active members
    ORDER BY cm.last_read_update_at DESC, u.username ASC;
END;
$$;

COMMENT ON FUNCTION public.get_channel_members_by_last_read_update(VARCHAR(36), TIMESTAMP WITH TIME ZONE) IS
'Returns channel members whose last_read_update_at is equal to or greater than the specified timestamp.
Only returns active members (not left) and non-deleted users.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.user_details_json(u users) SET search_path = public;
ALTER FUNCTION public.get_channel_aggregate_data(input_channel_id character varying, message_limit integer, anchor_message_id uuid) SET search_path = public;
ALTER FUNCTION public.notifications_summary(_workspace_id character varying) SET search_path = public;
ALTER FUNCTION public.get_unread_notifications_paginated(_workspace_id character varying, _type text, _page integer, _page_size integer) SET search_path = public;
ALTER FUNCTION public.fetch_mentioned_users(_workspace_id character varying, _username text) SET search_path = public;
ALTER FUNCTION public.get_unread_notif_count(_workspace_id character varying) SET search_path = public;
ALTER FUNCTION public.get_channel_notif_state(_channel_id character varying) SET search_path = public;
ALTER FUNCTION public.join_workspace(_workspace_id character varying) SET search_path = public;
ALTER FUNCTION public.get_channel_members_by_last_read_update(_channel_id character varying, _timestamp timestamp with time zone) SET search_path = public;

-- Invoker RPCs the browser calls, guests included. Name the grants, so access
-- does not rest on default privileges (#316).
grant execute on function public.get_channel_aggregate_data(character varying, integer, uuid) to anon, authenticated, service_role;

-- Signed-in only: close public and anon.
revoke execute on function public.get_channel_members_by_last_read_update(character varying, timestamp with time zone) from public, anon;
grant execute on function public.get_channel_members_by_last_read_update(character varying, timestamp with time zone) to authenticated, service_role;
revoke execute on function public.get_unread_notif_count(character varying) from public, anon;
grant execute on function public.get_unread_notif_count(character varying) to authenticated, service_role;
revoke execute on function public.fetch_mentioned_users(character varying, text) from public, anon;
grant execute on function public.fetch_mentioned_users(character varying, text) to authenticated, service_role;

-- Signed-in only (#755, #861, #862): close public and anon.
revoke all on function public.notifications_summary(character varying) from public, anon;
grant execute on function public.notifications_summary(character varying) to authenticated;
revoke execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) from public, anon;
grant execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) to authenticated;
revoke all on function public.get_unread_notif_counts(character varying) from public, anon;
grant execute on function public.get_unread_notif_counts(character varying) to authenticated;
revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;
revoke execute on function public.get_channel_notif_state(character varying) from public, anon;
grant execute on function public.get_channel_notif_state(character varying) to authenticated;

-- ============================================================
-- v2 chatroom RPCs (paired with migrations 20260513140500..20260513142000).
-- ============================================================

-- fetch_message_window: anchor-aware window. Four anchor kinds:
--   'tail', 'first_unread', 'message_id' (raises 42501 if forbidden),
--   'before_seq' (loadOlder cursor). Returns
--   { rows, anchor_seq, has_more_before, has_more_after }.
create or replace function public.fetch_message_window(
  p_channel_id   varchar(36),
  p_anchor_kind  text,
  p_anchor_value text default null,
  p_before_limit int default 40,
  p_after_limit  int default 40
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_anchor_seq bigint;
  -- v_anchor_seq drives the local before/after window query; v_response_anchor
  -- is what the FE sees. They diverge for 'first_unread' when no real unread
  -- exists (anon viewers, or authed users caught up to tail) — we still need
  -- a seq to center the window on (tail), but the FE must NOT render the
  -- "Unread messages" sentinel since there's nothing to flag.
  v_response_anchor bigint;
  v_rows jsonb;
  v_has_more_before boolean;
  v_has_more_after boolean;
  v_target_msg_id uuid;
  v_target_channel varchar(36);
begin
  if p_anchor_kind = 'tail' then
    select coalesce(max(seq), 0) into v_anchor_seq
    from public.messages
    where channel_id = p_channel_id and deleted_at is null;
    v_response_anchor := v_anchor_seq;

  elsif p_anchor_kind = 'first_unread' then
    if v_uid is null then
      -- Anon has no per-user read cursor; window around tail but null out
      -- the response anchor so the FE skips the sentinel.
      select coalesce(max(seq), 0) into v_anchor_seq
      from public.messages
      where channel_id = p_channel_id and deleted_at is null;
      v_response_anchor := null;
    else
      select min(m.seq) into v_anchor_seq
      from public.messages m
      join public.channel_members cm on cm.channel_id = m.channel_id
      where m.channel_id = p_channel_id
        and m.deleted_at is null
        and cm.member_id = v_uid
        and m.seq > cm.last_read_seq;
      if v_anchor_seq is null then
        -- Authed user is caught up; same treatment as anon.
        select coalesce(max(seq), 0) into v_anchor_seq
        from public.messages
        where channel_id = p_channel_id and deleted_at is null;
        v_response_anchor := null;
      else
        v_response_anchor := v_anchor_seq;
      end if;
    end if;

  elsif p_anchor_kind = 'message_id' then
    v_target_msg_id := p_anchor_value::uuid;
    select channel_id, seq into v_target_channel, v_anchor_seq
    from public.messages
    where id = v_target_msg_id and deleted_at is null;
    if v_target_channel is null or v_target_channel <> p_channel_id then
      raise exception 'message not found or not in channel' using errcode = '42501';
    end if;
    v_response_anchor := v_anchor_seq;

  elsif p_anchor_kind = 'before_seq' then
    v_anchor_seq := (p_anchor_value::bigint) - 1;
    v_response_anchor := v_anchor_seq;
    -- Inline json_build_object instead of public.user_details_json(u): the
    -- composite-row form requires SELECT on every users column (including
    -- `email`, which is excluded from anon + authenticated column grants),
    -- so security-invoker callers get "permission denied for table users".
    select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
      into v_rows
      from (
        select m.*,
          json_build_object(
            'id', u.id,
            'username', u.username,
            'fullname', u.full_name,
            'avatar_url', u.avatar_url,
            'avatar_updated_at', u.avatar_updated_at
          ) as user_details,
          (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
          mb.id as bookmark_id
        from public.messages m
        left join public.users u on u.id = m.user_id
        left join public.message_bookmarks mb
          on mb.message_id = m.id and mb.user_id = (select auth.uid())
        where m.channel_id = p_channel_id
          and m.deleted_at is null
          and m.seq < (p_anchor_value::bigint)
        order by m.seq desc
        limit p_before_limit
      ) t;
    v_has_more_before := exists (
      select 1 from public.messages
      where channel_id = p_channel_id and deleted_at is null
        and seq < coalesce(
          (select min((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
          (p_anchor_value::bigint)
        )
    );
    v_has_more_after := true;
    return jsonb_build_object(
      'rows', v_rows,
      'anchor_seq', v_response_anchor,
      'has_more_before', v_has_more_before,
      'has_more_after', v_has_more_after
    );

  else
    raise exception 'invalid anchor_kind: %', p_anchor_kind using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  into v_rows
  from (
    (
      select m.*,
        json_build_object(
          'id', u.id,
          'username', u.username,
          'fullname', u.full_name,
          'avatar_url', u.avatar_url,
          'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
        mb.id as bookmark_id
      from public.messages m
      left join public.users u on u.id = m.user_id
      left join public.message_bookmarks mb
        on mb.message_id = m.id and mb.user_id = (select auth.uid())
      where m.channel_id = p_channel_id and m.deleted_at is null and m.seq <= v_anchor_seq
      order by m.seq desc limit p_before_limit + 1
    )
    union all
    (
      select m.*,
        json_build_object(
          'id', u.id,
          'username', u.username,
          'fullname', u.full_name,
          'avatar_url', u.avatar_url,
          'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
        mb.id as bookmark_id
      from public.messages m
      left join public.users u on u.id = m.user_id
      left join public.message_bookmarks mb
        on mb.message_id = m.id and mb.user_id = (select auth.uid())
      where m.channel_id = p_channel_id and m.deleted_at is null and m.seq > v_anchor_seq
      order by m.seq asc limit p_after_limit
    )
  ) t;

  select exists (
    select 1 from public.messages
    where channel_id = p_channel_id and deleted_at is null
      and seq < coalesce(
        (select min((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
        v_anchor_seq + 1
      )
  ) into v_has_more_before;

  select exists (
    select 1 from public.messages
    where channel_id = p_channel_id and deleted_at is null
      and seq > coalesce(
        (select max((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
        v_anchor_seq - 1
      )
  ) into v_has_more_after;

  return jsonb_build_object(
    'rows', v_rows,
    'anchor_seq', v_response_anchor,
    'has_more_before', v_has_more_before,
    'has_more_after', v_has_more_after
  );
end;
$$;

grant execute on function public.fetch_message_window(varchar, text, text, int, int)
  to authenticated, anon;

-- fetch_messages_since: connection-event refetch. Returns a jsonb array of
-- message rows (each row enriched with user_details via user_details_json)
-- with seq > p_since_seq, ordered ascending. Returning jsonb instead of
-- setof public.messages lets us inline user_details for display parity
-- with fetch_message_window without changing the base messages rowtype.
drop function if exists public.fetch_messages_since(varchar, bigint, int);
create or replace function public.fetch_messages_since(
  p_channel_id varchar(36),
  p_since_seq  bigint,
  p_limit      int default 100
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  from (
    select m.*,
      json_build_object(
        'id', u.id,
        'username', u.username,
        'fullname', u.full_name,
        'avatar_url', u.avatar_url,
        'avatar_updated_at', u.avatar_updated_at
      ) as user_details,
      (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
      mb.id as bookmark_id
    from public.messages m
    left join public.users u on u.id = m.user_id
    left join public.message_bookmarks mb
      on mb.message_id = m.id and mb.user_id = (select auth.uid())
    where m.channel_id = p_channel_id
      and m.seq > p_since_seq
      and m.deleted_at is null
    order by m.seq asc
    limit p_limit
  ) t;
$$;

grant execute on function public.fetch_messages_since(varchar, bigint, int)
  to authenticated, anon;

-- advance_read_cursor: single-row UPDATE on channel_members.last_read_seq,
-- recomputes unread_message_count (excluding notice rows), stamps last_read_update_at,
-- marks read message-linked non-reaction notifications up to v_new_seq (sparing
-- content_change and reaction), and emits one coalesced BULK_READ broadcast (#858).
create or replace function public.advance_read_cursor(
  p_channel_id varchar(36),
  p_up_to_seq  bigint
) returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_new_seq bigint;
  v_unread int;
  v_prev_suppress text;
  v_marked integer := 0;
  v_workspace_id varchar(36);
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- A past member of a Private document keeps a row, but must not learn its unread count.
  if not internal.can_read_channel(p_channel_id) then
    return;
  end if;

  -- FOR UPDATE locks the row so concurrent advances (open tab + mobile)
  -- cannot interleave SELECT/UPDATE and flap unread_message_count.
  select greatest(last_read_seq, p_up_to_seq) into v_new_seq
  from public.channel_members
  where channel_id = p_channel_id and member_id = v_uid
  for update;

  if v_new_seq is null then
    return;
  end if;

  -- Exclude the reader's own messages and notice rows: the insert trigger
  -- never counts either as unread.
  select coalesce(count(*), 0) into v_unread
  from public.messages
  where channel_id = p_channel_id
    and deleted_at is null
    and type is distinct from 'notification'::public.message_type
    and seq > v_new_seq
    and user_id <> v_uid;

  update public.channel_members
  set last_read_seq = v_new_seq,
      unread_message_count = v_unread,
      last_read_update_at = now()
  where channel_id = p_channel_id and member_id = v_uid;

  -- Mark message-linked non-reaction bell notifications read in bulk with per-row
  -- broadcasts suppressed, sparing content_change (message_id IS NULL) and reaction.
  v_prev_suppress := current_setting('app.suppress_notification_broadcast', true);
  perform set_config('app.suppress_notification_broadcast', 'on', true);

  update public.notifications n
     set readed_at = now()
    from public.messages m
   where n.receiver_user_id = v_uid
     and n.channel_id = p_channel_id
     and n.readed_at is null
     and n.message_id is not null
     and n.type <> 'reaction'::public.notification_category
     and m.id = n.message_id
     and m.seq <= v_new_seq;

  get diagnostics v_marked = row_count;

  perform set_config('app.suppress_notification_broadcast', coalesce(v_prev_suppress, ''), true);

  if v_marked > 0 then
    select c.workspace_id into v_workspace_id
      from public.channels c
     where c.id = p_channel_id;

    begin
      perform realtime.send(
        jsonb_build_object(
          'event', 'BULK_READ',
          'workspace_id', v_workspace_id,
          'channel_id', p_channel_id,
          'count', v_marked
        ),
        'BULK_READ',
        'notifications:' || v_uid::text,
        true
      );
    exception when others then
      raise warning 'notifications BULK_READ broadcast failed: %', sqlerrm;
    end;
  end if;

  -- Private topic `chatroom-read:{id}` gated by chatroom_read_topic_access
  -- on realtime.messages (members-only). The cursor write is the durable
  -- contract; broadcast failure (broker hiccup, missing extension) must
  -- not roll back the UPDATE.
  begin
    perform realtime.send(
      jsonb_build_object('user_id', v_uid, 'seq', v_new_seq),
      'read:advanced',
      'chatroom-read:' || p_channel_id,
      true
    );
  exception when others then
    raise warning 'read:advanced broadcast failed: %', sqlerrm;
  end;
end;
$$;

grant execute on function public.advance_read_cursor(varchar, bigint) to authenticated;
revoke execute on function public.advance_read_cursor(varchar, bigint) from anon, public;

-- mark_workspace_notifications_as_read: bulk-marks unread notifications for a
-- workspace (or all workspaces when p_workspace_id IS NULL), including account-wide
-- rows (channel_id IS NULL), suppressing per-row broadcasts and emitting one BULK_READ (#858).
create or replace function public.mark_workspace_notifications_as_read(
  p_workspace_id varchar default null
) returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_prev_suppress text;
  v_marked integer := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.users u
     where u.id = v_uid
       and u.deleted_at is null
  ) then
    return 0;
  end if;

  v_prev_suppress := current_setting('app.suppress_notification_broadcast', true);
  perform set_config('app.suppress_notification_broadcast', 'on', true);

  update public.notifications n
     set readed_at = now()
   where n.receiver_user_id = v_uid
     and n.readed_at is null
     and (
       p_workspace_id is null
       or n.channel_id is null
       or exists (
         select 1
           from public.channels c
          where c.id = n.channel_id
            and c.workspace_id = p_workspace_id
       )
     );

  get diagnostics v_marked = row_count;

  perform set_config('app.suppress_notification_broadcast', coalesce(v_prev_suppress, ''), true);

  if v_marked > 0 then
    begin
      perform realtime.send(
        jsonb_build_object(
          'event', 'BULK_READ',
          'workspace_id', p_workspace_id,
          'channel_id', null,
          'count', v_marked
        ),
        'BULK_READ',
        'notifications:' || v_uid::text,
        true
      );
    exception when others then
      raise warning 'notifications BULK_READ broadcast failed: %', sqlerrm;
    end;
  end if;

  return v_marked;
end;
$$;

revoke all on function public.mark_workspace_notifications_as_read(varchar) from public, anon;
grant execute on function public.mark_workspace_notifications_as_read(varchar) to authenticated;

-- ---------------------------------------------------------------------------
-- Authorization for `chatroom-read:{channel_id}` private topic.
--   - internal.is_channel_member admits active members only, and on a Private
--     document only its owner.
--   - `realtime.messages` RLS is already enabled by 07-3-notification-broadcast.
--   - 14-char prefix `chatroom-read:` -> substring starts at position 15.
-- ---------------------------------------------------------------------------

drop policy if exists "chatroom_read_topic_access" on realtime.messages;

create policy "chatroom_read_topic_access"
on realtime.messages
for select
to authenticated
using (
  realtime.messages.topic like 'chatroom-read:%'
  and internal.is_channel_member(substr(realtime.messages.topic, 15))
);

-- A line comment, not comment on policy: that statement needs ownership of
-- realtime.messages and the seeding postgres role does not have it.
--
-- chatroom_read_topic_access: members-only subscription to
-- chatroom-read:{channel_id}. Pairs with advance_read_cursor, which fans out
-- read:advanced with private := TRUE.
