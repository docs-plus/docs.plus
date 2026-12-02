-- ============================================================================
-- Migration: v2.3.9 Stage 1 (#858) — Unified Ordered Trigger, Mutes & BULK_READ
-- ============================================================================
-- Purpose:
--   1. Add public.channels.last_everyone_at and backfill legacy
--      mute_in_app_notifications = true rows to notif_state = 'MUTED'.
--   2. Drop check_duplicate_member and all 9 retired trigger functions; add
--      WHEN (NEW.reply_to_message_id IS NOT NULL) on set_reply_message_preview;
--      skip OLD.type = 'notification' in message_counter delete triggers.
--   3. Consolidate messages AFTER INSERT into one ordered SECURITY DEFINER
--      trigger handle_message_insert_side_effects() with strict lock order
--      (channels FOR NO KEY UPDATE -> channel_members ORDER BY member_id ASC
--      FOR UPDATE), PUBLIC-only sender/@mention enrolment, atomic reply
--      metadata update, single-CTE notification fan-out (mention > reply >
--      channel_event > message), and message_counter enqueue.
--   4. Harden create_reaction_notifications (5-min dedupe, active non-muted
--      member, live user) and remove_reaction (delete matching unread reaction
--      notifications). Switch fetch_mentioned_users to workspace_members as
--      SECURITY DEFINER (revoke anon). Add notif_state to
--      get_channel_aggregate_data channel_member_info.
--   5. Suppress per-row broadcasts on BULK_READ and already-read DELETEs in
--      broadcast_notification_changes; update advance_read_cursor (exclude
--      notice rows, bare now(), mark read message-linked non-reaction rows,
--      emit BULK_READ); add mark_workspace_notifications_as_read(); fix lock
--      order and unread decrement in handle_message_soft_delete(); guard
--      update_message_preview_on_edit() against old/deleted messages.
--
-- Safety:
--   Idempotent; safe to re-apply. Deploy webapp BULK_READ listener BEFORE
--   applying this migration so live bell counts stay synced.
--   Drops check_duplicate_member and 9 retired trigger functions (no CASCADE).
--   Paired with scripts/04, 07-3, 09, 10-2, 10-3, 10-5, 10-func-notifications,
--   10-functions, 29-lint-hardening, check-grants, and 30-seed-car-conversation.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Schema, legacy mute backfill & retire old triggers/functions
-- ----------------------------------------------------------------------------

alter table public.channels
    add column if not exists last_everyone_at timestamp with time zone;

comment on column public.channels.last_everyone_at is
'Timestamp of the last @everyone ping in this channel; enforces a 15-minute cooldown.';

-- Backfill legacy channel mutes onto notif_state = 'MUTED' (#858).
update public.channel_members
   set notif_state = 'MUTED'::public.channel_notification_state,
       mute_in_app_notifications = false
 where mute_in_app_notifications = true;

-- Drop retired triggers before dropping their 9 functions (no CASCADE).
drop trigger if exists check_duplicate_member on public.channel_members;
drop trigger if exists create_mention_notifications on public.messages;
drop trigger if exists create_reply_notification on public.messages;
drop trigger if exists create_everyone_notifications on public.messages;
drop trigger if exists create_regular_message_notifications on public.messages;
drop trigger if exists increment_unread_count on public.messages;
drop trigger if exists update_channel_preview on public.messages;
drop trigger if exists trigger_on_message_insert on public.messages;
drop trigger if exists track_message_replies on public.messages;

drop function if exists public.prevent_duplicate_channel_member();
drop function if exists public.create_mention_notifications();
drop function if exists public.create_reply_notification();
drop function if exists public.create_everyone_notifications();
drop function if exists public.create_regular_message_notifications();
drop function if exists public.increment_unread_count_on_new_message();
drop function if exists public.update_channel_preview_on_new_message();
drop function if exists public.on_message_insert_queue();
drop function if exists public.update_original_message_metadata();

-- Gate set_reply_message_preview on reply inserts only.
CREATE OR REPLACE FUNCTION public.set_replied_message_preview()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    parent_channel_id public.messages.channel_id%TYPE;
    original_message_content TEXT;
    original_medias JSONB;
    original_type public.message_type;
    truncated_content TEXT;
BEGIN
    -- Only proceed if this message is a reply
    IF NEW.reply_to_message_id IS NOT NULL THEN
        -- A reply must stay in its parent's channel.
        SELECT channel_id
          INTO parent_channel_id
          FROM public.messages
         WHERE id = NEW.reply_to_message_id;

        IF FOUND AND parent_channel_id IS DISTINCT FROM NEW.channel_id THEN
            RAISE EXCEPTION 'Reply parent % is in another channel.', NEW.reply_to_message_id
                USING ERRCODE = '22023';
        END IF;

        -- Retrieve the content of the original message, only if not deleted
        SELECT content, medias, type
          INTO original_message_content, original_medias, original_type
          FROM public.messages
         WHERE id = NEW.reply_to_message_id AND deleted_at IS NULL;

        IF FOUND THEN
            truncated_content := message_content_preview(
                original_message_content,
                original_medias,
                original_type
            );
            NEW.replied_message_preview := truncated_content;
        ELSE
            -- Original message does not exist or has been deleted
            NEW.replied_message_preview := 'The original message is not available.';
        END IF;
    END IF;

    -- Proceed with the insert operation
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_replied_message_preview() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS set_reply_message_preview ON public.messages;
CREATE TRIGGER set_reply_message_preview
BEFORE INSERT ON public.messages
FOR EACH ROW
WHEN (NEW.reply_to_message_id IS NOT NULL)
EXECUTE FUNCTION public.set_replied_message_preview();

-- Skip notice rows in message_counter delete/soft-delete triggers.
CREATE OR REPLACE FUNCTION public.on_message_delete_queue()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_workspace_id text;
BEGIN
    IF OLD.type = 'notification' THEN
        RETURN OLD;
    END IF;

    SELECT workspace_id INTO v_workspace_id
    FROM public.channels WHERE id = OLD.channel_id;

    PERFORM pgmq.send(
      'message_counter',
      jsonb_build_object(
        'channel_id',   OLD.channel_id,
        'workspace_id', v_workspace_id,
        'op',           'decrement'
      )
    );
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.on_message_delete_queue() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_on_message_delete ON public.messages;
CREATE TRIGGER trigger_on_message_delete
AFTER DELETE ON public.messages
FOR EACH ROW
WHEN (OLD.type IS DISTINCT FROM 'notification')
EXECUTE FUNCTION public.on_message_delete_queue();

CREATE OR REPLACE FUNCTION public.on_message_soft_delete_queue()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_workspace_id text;
BEGIN
    IF OLD.type = 'notification' THEN
        RETURN NEW;
    END IF;

    SELECT workspace_id INTO v_workspace_id
    FROM public.channels WHERE id = OLD.channel_id;

    PERFORM pgmq.send(
      'message_counter',
      jsonb_build_object(
        'channel_id',   OLD.channel_id,
        'workspace_id', v_workspace_id,
        'op',           'decrement'
      )
    );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.on_message_soft_delete_queue() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_on_message_soft_delete ON public.messages;
CREATE TRIGGER trigger_on_message_soft_delete
AFTER UPDATE OF deleted_at ON public.messages
FOR EACH ROW
WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND OLD.type IS DISTINCT FROM 'notification')
EXECUTE FUNCTION public.on_message_soft_delete_queue();

-- ----------------------------------------------------------------------------
-- 2. Unified ordered AFTER INSERT trigger on public.messages
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_message_insert_side_effects()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_workspace_id    VARCHAR(36);
    v_channel_type    public.channel_type;
    v_channel_muted   BOOLEAN;
    v_last_everyone_at TIMESTAMPTZ;
    v_preview         TEXT;
    v_has_everyone    BOOLEAN := FALSE;
    v_allow_everyone  BOOLEAN := FALSE;
    v_mentioned_ids   UUID[] := '{}'::uuid[];
    v_reply_author_id UUID;
BEGIN
    -- 1. Lock channel row first and update preview / activity timestamp.
    SELECT c.workspace_id, c.type, COALESCE(c.mute_in_app_notifications, FALSE), c.last_everyone_at
      INTO v_workspace_id, v_channel_type, v_channel_muted, v_last_everyone_at
      FROM public.channels c
     WHERE c.id = NEW.channel_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    v_preview := public.message_content_preview(NEW.content, NEW.medias, NEW.type);

    UPDATE public.channels
       SET last_message_preview = v_preview,
           last_activity_at = now()
     WHERE id = NEW.channel_id;

    -- 2. Notice rows (type = 'notification') update channel preview only.
    IF NEW.type = 'notification' THEN
        RETURN NEW;
    END IF;

    -- 3. @everyone eligibility (document owner OR <= 50 active members) and 15-min cooldown.
    v_has_everyone := COALESCE(NEW.content, '') ~ '(^|[^A-Za-z0-9_-])@everyone($|[^A-Za-z0-9_-])';
    IF v_has_everyone
       AND (v_last_everyone_at IS NULL OR v_last_everyone_at <= now() - interval '15 minutes')
       AND (
           EXISTS (
               SELECT 1
                 FROM public.document_access da
                WHERE da.document_id = v_workspace_id
                  AND da.owner_id = NEW.user_id
           )
           OR (
               SELECT count(*)
                 FROM (
                     SELECT 1
                       FROM public.channel_members cm
                      WHERE cm.channel_id = NEW.channel_id
                        AND cm.left_at IS NULL
                      LIMIT 51
                 ) active_cap
           ) <= 50
       )
    THEN
        v_allow_everyone := TRUE;
        UPDATE public.channels
           SET last_everyone_at = now()
         WHERE id = NEW.channel_id;
    END IF;

    -- 4. Compute mentioned users. On PUBLIC channels only, enrol sender and eligible
    --    @mentioned active workspace members (no bulk passive enrolment, #330).
    IF COALESCE(NEW.content, '') LIKE '%@%'
       OR COALESCE(NEW.html, '') LIKE '%data-type="mention"%'
    THEN
        SELECT COALESCE(array_agg(m.id), '{}'::uuid[])
          INTO v_mentioned_ids
          FROM internal.mentioned_user_ids(NEW.content, NEW.html) AS m(id);
    END IF;

    IF v_channel_type = 'PUBLIC' AND v_workspace_id IS NOT NULL THEN
        INSERT INTO public.channel_members (
            channel_id,
            member_id,
            unread_message_count,
            last_read_seq,
            last_read_update_at
        )
        SELECT
            NEW.channel_id,
            candidates.member_id,
            0,
            CASE WHEN candidates.member_id = NEW.user_id THEN NEW.seq ELSE 0 END,
            CASE WHEN candidates.member_id = NEW.user_id THEN now() ELSE now() - interval '1 second' END
          FROM (
              SELECT u.id AS member_id
                FROM public.users u
               WHERE u.id = NEW.user_id
                 AND u.deleted_at IS NULL
                 AND internal.can_open_document(v_workspace_id, u.id)
              UNION
              SELECT wm.member_id
                FROM public.workspace_members wm
                JOIN public.users u ON u.id = wm.member_id
               WHERE wm.workspace_id = v_workspace_id
                 AND wm.left_at IS NULL
                 AND u.deleted_at IS NULL
                 AND wm.member_id = ANY(v_mentioned_ids)
                 AND internal.can_open_document(v_workspace_id, wm.member_id)
          ) candidates
         ORDER BY candidates.member_id ASC
        ON CONFLICT (channel_id, member_id) DO NOTHING;
    END IF;

    -- 5. Lock channel_members in strict member_id ASC order and increment unread counts.
    IF v_workspace_id IS NOT NULL THEN
        WITH locked AS (
            SELECT cm.id
              FROM public.channel_members cm
              JOIN public.workspace_members wm
                ON wm.workspace_id = v_workspace_id
               AND wm.member_id = cm.member_id
               AND wm.left_at IS NULL
             WHERE cm.channel_id = NEW.channel_id
               AND cm.member_id <> NEW.user_id
               AND cm.left_at IS NULL
               AND cm.last_read_seq < NEW.seq
               AND internal.can_open_document(v_workspace_id, cm.member_id)
             ORDER BY cm.member_id ASC
               FOR UPDATE OF cm
        )
        UPDATE public.channel_members cm
           SET unread_message_count = COALESCE(cm.unread_message_count, 0) + 1
          FROM locked
         WHERE cm.id = locked.id;
    END IF;

    -- 6. Atomically append reply id into parent messages.metadata->'replied'.
    IF NEW.reply_to_message_id IS NOT NULL THEN
        UPDATE public.messages
           SET metadata = CASE
                   WHEN metadata IS NULL THEN jsonb_build_object('replied', jsonb_build_array(NEW.id::text))
                   WHEN jsonb_typeof(metadata) = 'object' THEN jsonb_set(
                       metadata,
                       '{replied}',
                       (CASE
                           WHEN jsonb_typeof(metadata->'replied') = 'array' THEN metadata->'replied'
                           ELSE '[]'::jsonb
                        END) || to_jsonb(NEW.id::text),
                       TRUE
                   )
                   ELSE metadata
               END
         WHERE id = NEW.reply_to_message_id
           AND deleted_at IS NULL
        RETURNING user_id INTO v_reply_author_id;
    END IF;

    -- 7. Single-CTE notification fan-out: at most one row per (message_id, receiver_user_id)
    --    with strict priority mention > reply > channel_event > message.
    IF NOT v_channel_muted
       AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.user_id AND u.deleted_at IS NULL)
    THEN
        WITH ranked AS (
            SELECT
                cm.member_id AS receiver_user_id,
                CASE
                    WHEN cm.member_id = ANY(v_mentioned_ids) THEN 'mention'::public.notification_category
                    WHEN v_reply_author_id IS NOT NULL AND cm.member_id = v_reply_author_id THEN 'reply'::public.notification_category
                    WHEN v_allow_everyone THEN 'channel_event'::public.notification_category
                    WHEN cm.notif_state = 'ALL'::public.channel_notification_state
                         AND (
                             u.status IS DISTINCT FROM 'ONLINE'::public.user_status
                             OR u.online_at IS NULL
                             OR u.online_at <= now() - interval '2 minutes'
                         ) THEN 'message'::public.notification_category
                    ELSE NULL
                END AS notif_type
              FROM public.channel_members cm
              JOIN public.users u ON u.id = cm.member_id
             WHERE cm.channel_id = NEW.channel_id
               AND cm.member_id <> NEW.user_id
               AND cm.left_at IS NULL
               AND u.deleted_at IS NULL
               AND cm.notif_state IS DISTINCT FROM 'MUTED'::public.channel_notification_state
               AND COALESCE(cm.mute_in_app_notifications, FALSE) = FALSE
        )
        INSERT INTO public.notifications (
            receiver_user_id,
            sender_user_id,
            type,
            message_id,
            channel_id,
            message_preview,
            created_at
        )
        SELECT
            r.receiver_user_id,
            NEW.user_id,
            r.notif_type,
            NEW.id,
            NEW.channel_id,
            v_preview,
            now()
          FROM ranked r
         WHERE r.notif_type IS NOT NULL;
    END IF;

    -- 8. Enqueue message_counter increment.
    PERFORM pgmq.send(
        'message_counter',
        jsonb_build_object(
            'channel_id',   NEW.channel_id,
            'workspace_id', v_workspace_id,
            'op',           'increment'
        )
    );

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.handle_message_insert_side_effects() IS
'Consolidated ordered AFTER INSERT trigger on public.messages: locks channels then channel_members (member_id ASC), updates preview, enforces @everyone cooldown/eligibility, enrols sender and @mentioned members on PUBLIC channels only, increments unread counts, updates reply metadata, fans out at most one notification per receiver (mention > reply > channel_event > message), and enqueues message_counter increment.';

REVOKE ALL ON FUNCTION public.handle_message_insert_side_effects() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS handle_message_insert_side_effects ON public.messages;
CREATE TRIGGER handle_message_insert_side_effects
AFTER INSERT ON public.messages
FOR EACH ROW
EXECUTE FUNCTION public.handle_message_insert_side_effects();

-- ----------------------------------------------------------------------------
-- 3. Reactions, @ autocomplete & get_channel_aggregate_data
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_reaction_notifications()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    old_reactions     JSONB;
    new_reactions     JSONB;
    reaction_key      TEXT;
    new_reaction      JSONB;
    v_sender_user_id  UUID;
    is_channel_muted  BOOLEAN;
    v_is_muted        BOOLEAN;
BEGIN
    -- 1) Check if the channel exists and is not globally muted
    SELECT COALESCE(mute_in_app_notifications, FALSE)
      INTO is_channel_muted
      FROM public.channels
     WHERE id = NEW.channel_id;

    IF NOT FOUND OR is_channel_muted THEN
        RETURN NEW;
    END IF;

    -- 2) Verify the message owner exists and is not erased
    IF NOT EXISTS (
        SELECT 1
          FROM public.users u
         WHERE u.id = OLD.user_id
           AND u.deleted_at IS NULL
    ) THEN
        RETURN NEW;
    END IF;

    -- 3) Require an active, non-muted channel_members row for the message owner
    SELECT (
        cm.notif_state = 'MUTED'::public.channel_notification_state
        OR COALESCE(cm.mute_in_app_notifications, FALSE)
    )
      INTO v_is_muted
      FROM public.channel_members cm
     WHERE cm.channel_id = NEW.channel_id
       AND cm.member_id = OLD.user_id
       AND cm.left_at IS NULL;

    IF NOT FOUND OR COALESCE(v_is_muted, FALSE) THEN
        RETURN NEW;
    END IF;

    -- 4) Compare old and new reactions
    old_reactions := COALESCE(OLD.reactions, '{}'::jsonb);
    new_reactions := COALESCE(NEW.reactions, '{}'::jsonb);

    -- 5) Loop through each reaction type
    FOR reaction_key IN
        SELECT jsonb_object_keys(new_reactions)
    LOOP
        FOR new_reaction IN
            SELECT jsonb_array_elements(new_reactions -> reaction_key)
        LOOP
            v_sender_user_id := (new_reaction ->> 'user_id')::UUID;

            -- Skip if reacting to own message
            IF v_sender_user_id = OLD.user_id THEN
                CONTINUE;
            END IF;

            -- Skip if reaction already existed
            IF (old_reactions ? reaction_key)
               AND (old_reactions -> reaction_key) @> jsonb_build_array(new_reaction)
            THEN
                CONTINUE;
            END IF;

            -- Verify live sender and dedupe toggle spam over 5 minutes
            IF EXISTS (
                   SELECT 1
                     FROM public.users u
                    WHERE u.id = v_sender_user_id
                      AND u.deleted_at IS NULL
               )
               AND NOT EXISTS (
                   SELECT 1
                     FROM public.notifications n
                    WHERE n.message_id = NEW.id
                      AND n.sender_user_id = v_sender_user_id
                      AND n.type = 'reaction'::public.notification_category
                      AND (n.message_preview = reaction_key OR n.message_preview LIKE reaction_key || ' %')
                      AND n.created_at > now() - interval '5 minutes'
               )
            THEN
                INSERT INTO public.notifications (
                    receiver_user_id,
                    sender_user_id,
                    type,
                    message_id,
                    channel_id,
                    message_preview,
                    created_at
                ) VALUES (
                    OLD.user_id,
                    v_sender_user_id,
                    'reaction'::public.notification_category,
                    NEW.id,
                    NEW.channel_id,
                    reaction_key,
                    now()
                );
            END IF;
        END LOOP;
    END LOOP;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.create_reaction_notifications() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS create_reaction_notifications ON public.messages;
CREATE TRIGGER create_reaction_notifications
AFTER UPDATE OF reactions ON public.messages
FOR EACH ROW
WHEN (OLD.reactions IS DISTINCT FROM NEW.reactions)
EXECUTE FUNCTION public.create_reaction_notifications();

create or replace function public.remove_reaction(
  p_message_id uuid,
  p_emoji      text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_channel_id varchar(36);
  v_reactions jsonb;
  v_users jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select channel_id into v_channel_id
  from public.messages
  where id = p_message_id and deleted_at is null;
  if v_channel_id is null then
    raise exception 'message not found' using errcode = '42501';
  end if;
  if not internal.can_read_channel(v_channel_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(reactions, '{}'::jsonb) into v_reactions
  from public.messages where id = p_message_id for update;

  v_users := coalesce(v_reactions -> p_emoji, '[]'::jsonb);
  v_users := coalesce((
    select jsonb_agg(elt)
    from jsonb_array_elements(v_users) elt
    where elt->>'user_id' <> v_uid::text
  ), '[]'::jsonb);

  if jsonb_array_length(v_users) = 0 then
    v_reactions := v_reactions - p_emoji;
  else
    v_reactions := v_reactions || jsonb_build_object(p_emoji, v_users);
  end if;

  update public.messages set reactions = v_reactions where id = p_message_id;

  delete from public.notifications
   where message_id = p_message_id
     and sender_user_id = v_uid
     and type = 'reaction'::public.notification_category
     and readed_at is null
     and (message_preview = p_emoji or message_preview like p_emoji || ' %');

  return v_reactions;
end;
$$;

grant execute on function public.remove_reaction(uuid, text) to authenticated;
revoke execute on function public.remove_reaction(uuid, text) from anon, public;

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

revoke execute on function public.fetch_mentioned_users(character varying, text) from public, anon;
grant execute on function public.fetch_mentioned_users(character varying, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_channel_aggregate_data(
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

grant execute on function public.get_channel_aggregate_data(character varying, integer, uuid) to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Broadcast coalescing, advance_read_cursor, mark_workspace_notifications_as_read,
--    soft-delete lock order & preview edit guard
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.broadcast_notification_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  topic TEXT;
  user_id UUID;
  workspace_id_val VARCHAR(36);
  payload JSONB;
BEGIN
  -- Coalesced bulk mark-as-read (advance_read_cursor / mark_workspace_notifications_as_read)
  -- emits one BULK_READ event; skip per-row broadcasts and channel lookups (#858).
  -- Deleting an already-read notification does not change unread counts either.
  IF current_setting('app.suppress_notification_broadcast', true) = 'on'
     OR (TG_OP = 'DELETE' AND OLD.readed_at IS NOT NULL)
  THEN
    RETURN NULL;
  END IF;

  -- Determine the user ID based on the operation
  IF TG_OP = 'DELETE' THEN
    user_id := OLD.receiver_user_id;
  ELSE
    user_id := NEW.receiver_user_id;
  END IF;

  -- Get workspace_id from the channel (for workspace context)
  IF TG_OP = 'DELETE' THEN
    SELECT c.workspace_id INTO workspace_id_val
    FROM public.channels c
    WHERE c.id = OLD.channel_id;
  ELSE
    SELECT c.workspace_id INTO workspace_id_val
    FROM public.channels c
    WHERE c.id = NEW.channel_id;
  END IF;

  -- Build the topic for this user's notifications
  topic := 'notifications:' || user_id::TEXT;

  -- Build payload with workspace context
  payload := jsonb_build_object(
    'event', TG_OP,
    'workspace_id', workspace_id_val,
    'record', CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END,
    'old_record', CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END
  );

  -- Private broadcast: subscribers are authorized via the
  -- `notifications_topic_access` policy on realtime.messages below.
  -- Without `private := TRUE`, anyone who learns a user UUID (logs,
  -- attribution headers, public profile, invite links) can subscribe
  -- to `notifications:<uid>` and receive that user's notifications.
  PERFORM realtime.send(
    payload,
    TG_OP,      -- event name: INSERT, UPDATE, DELETE
    topic,      -- topic: notifications:{user_id}
    TRUE        -- private: true (auth-gated by RLS on realtime.messages)
  );

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.broadcast_notification_changes() FROM PUBLIC, anon, authenticated;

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

CREATE OR REPLACE FUNCTION public.handle_message_soft_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_channel_id VARCHAR(36);
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- Strict lock order matching handle_message_insert_side_effects():
        -- lock channels(id) first, then channel_members ordered by member_id ASC (#858).
        IF OLD.channel_id IS NOT NULL THEN
            SELECT id
              INTO v_channel_id
              FROM public.channels
             WHERE id = OLD.channel_id
               FOR NO KEY UPDATE;
        END IF;

        -- Delete pinned message
        DELETE FROM public.pinned_messages WHERE message_id = OLD.id;

        -- Decrement unread_message_count for active members whose cursor is behind OLD.seq.
        -- Symmetric inverse of handle_message_insert_side_effects() (skip notice rows).
        IF v_channel_id IS NOT NULL AND OLD.type IS DISTINCT FROM 'notification'::public.message_type THEN
            WITH locked AS (
                SELECT cm.id
                  FROM public.channel_members cm
                 WHERE cm.channel_id = OLD.channel_id
                   AND cm.member_id <> OLD.user_id
                   AND cm.left_at IS NULL
                   AND cm.last_read_seq < OLD.seq
                   AND COALESCE(cm.unread_message_count, 0) > 0
                 ORDER BY cm.member_id ASC
                   FOR UPDATE
            )
            UPDATE public.channel_members cm
               SET unread_message_count = GREATEST(0, COALESCE(cm.unread_message_count, 0) - 1)
              FROM locked
             WHERE cm.id = locked.id;
        END IF;

        -- Delete associated notifications
        DELETE FROM public.notifications WHERE message_id = OLD.id;

        -- Update reply previews
        UPDATE public.messages
           SET replied_message_preview = 'The message has been deleted'
         WHERE reply_to_message_id = OLD.id;

        -- Refresh the channel preview to the next-newest non-deleted message.
        IF v_channel_id IS NOT NULL THEN
            UPDATE public.channels
               SET last_message_preview = (
                       SELECT public.message_content_preview(m.content, m.medias, m.type)
                         FROM public.messages m
                        WHERE m.channel_id = OLD.channel_id
                          AND m.deleted_at IS NULL
                          AND m.id <> OLD.id
                        ORDER BY m.created_at DESC, m.id DESC
                        LIMIT 1
                   ),
                   last_activity_at = now()
             WHERE id = v_channel_id;
        END IF;

        -- Atomically remove the deleted reply ID from the parent's metadata.replied array.
        IF NEW.reply_to_message_id IS NOT NULL THEN
            UPDATE public.messages
               SET metadata = jsonb_set(
                       metadata,
                       '{replied}',
                       (metadata->'replied') - NEW.id::text,
                       FALSE
                   )
             WHERE id = NEW.reply_to_message_id
               AND jsonb_typeof(metadata) = 'object'
               AND jsonb_typeof(metadata->'replied') = 'array';
        END IF;

        -- Anon viewers can't observe soft-deletes via postgres_changes — the
        -- anon SELECT policy (messages_public_anon_select) filters
        -- `deleted_at IS NULL`, so the realtime layer drops the UPDATE event
        -- whose NEW row fails the policy. Emit a broadcast on the NULL → NOT
        -- NULL transition so subscribers prune locally. Payload is id +
        -- channel only; no content leak.
        IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
            PERFORM internal.delete_chat_media_paths(OLD.medias);
            PERFORM realtime.send(
                jsonb_build_object('id', NEW.id, 'channel_id', NEW.channel_id),
                'message:deleted',
                'chatroom:' || NEW.channel_id,
                FALSE
            );
        END IF;

        RETURN NEW;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_message_soft_delete() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_message_preview_on_edit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    truncated_content TEXT;
BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
        RETURN NEW;
    END IF;

    truncated_content := public.message_content_preview(NEW.content, NEW.medias, NEW.type);

    -- Update unread notification preview
    UPDATE public.notifications
       SET message_preview = truncated_content
     WHERE message_id = NEW.id AND readed_at IS NULL;

    -- Update previews for messages that are replies to the edited message
    UPDATE public.messages
       SET replied_message_preview = truncated_content
     WHERE reply_to_message_id = NEW.id;

    -- Update channel last_message_preview only if this live message is the latest in the channel (#858).
    IF NEW.channel_id IS NOT NULL THEN
        UPDATE public.channels
           SET last_message_preview = truncated_content
         WHERE id = NEW.channel_id
           AND NOT EXISTS (
               SELECT 1
                 FROM public.messages m
                WHERE m.channel_id = NEW.channel_id
                  AND m.deleted_at IS NULL
                  AND m.seq > NEW.seq
           );
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.update_message_preview_on_edit() FROM PUBLIC, anon, authenticated;

commit;
