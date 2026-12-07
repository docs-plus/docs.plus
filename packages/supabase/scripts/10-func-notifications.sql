-- Fan-out triggers for message-driven notifications (mentions, @everyone,
-- replies, reactions, regular sends) and unread-count maintenance.

-- One receiver gate for every notification row (#396, #856). It drops a row for an erased
-- (soft-deleted) receiver, one who cannot open the channel's document, or one without an
-- active channel_members row on a non-PUBLIC channel. So the bell, push and email (all
-- AFTER INSERT) never fire. A row with no channel skips the channel/document check only.
create or replace function internal.skip_unopenable_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if exists (
        select 1
          from public.users u
         where u.id = new.receiver_user_id
           and u.deleted_at is not null
    ) then
        return null;
    end if;
    if exists (
        select 1
          from public.channels c
         where c.id = new.channel_id
           and (
               not internal.can_open_document(c.workspace_id, new.receiver_user_id)
               or (
                   c.type is distinct from 'PUBLIC'
                   and not exists (
                       select 1
                         from public.channel_members cm
                        where cm.channel_id = c.id
                          and cm.member_id = new.receiver_user_id
                          and cm.left_at is null
                   )
               )
           )
    ) then
        return null;
    end if;
    return new;
end;
$$;

revoke all on function internal.skip_unopenable_notification() from public, anon, authenticated;

drop trigger if exists skip_unopenable_notification on public.notifications;
create trigger skip_unopenable_notification
    before insert on public.notifications
    for each row
    execute function internal.skip_unopenable_notification();

-- A picked mention node names its user by data-id, so a rename keeps it (#415). A typed token
-- is @ plus the longest run of [A-Za-z0-9_-], at the start or after a character outside that set.
-- It names the exact username holder, unless it equals a node's data-label in the same message.
-- A junk or 'everyone' id drops out. Capped at 20 distinct users (#856).
create or replace function internal.mentioned_user_ids(p_content text, p_html text)
returns setof uuid
language sql
stable
set search_path = ''
as $$
    with nodes as (
        select substring(tag[1] from '\sdata-id="([^"]*)"') as id,
               substring(tag[1] from '\sdata-label="([^"]*)"') as label
          from regexp_matches(coalesce(p_html, ''), '<span\s[^>]*>', 'g') as tag
         where tag[1] ~ '\sdata-type="mention"'
    )
    select id
      from (
          select n.id::uuid as id
            from nodes n
           where n.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          union
          select u.id
            from regexp_matches(coalesce(p_content, ''), '(?:^|[^A-Za-z0-9_-])@([A-Za-z0-9_-]+)', 'g') as token
            join public.users u on u.username = token[1]
           where token[1] <> 'everyone'
             and not exists (select 1 from nodes n where n.label = token[1])
      ) mentioned
     limit 20;
$$;

revoke all on function internal.mentioned_user_ids(text, text) from public, anon, authenticated;

-- Single ordered AFTER INSERT trigger on public.messages (#858).
-- Replaces create_mention_notifications, create_reply_notification,
-- create_everyone_notifications, create_regular_message_notifications,
-- increment_unread_count_on_new_message, update_channel_preview_on_new_message,
-- update_original_message_metadata, and on_message_insert_queue.
-- Strict lock order: channels (FOR NO KEY UPDATE) -> channel_members (ORDER BY member_id ASC FOR UPDATE).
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

    -- 2b. Promote acting chatter from passive 'none' to 'following' (#863).
    --     AND follow_state = 'none' avoids row locks on already-following members
    --     and preserves sticky 'muted'. Never touches updated_at (roster "Last seen").
    IF v_workspace_id IS NOT NULL AND NEW.user_id IS NOT NULL THEN
        UPDATE public.workspace_members
           SET follow_state = 'following',
               content_email_muted_at = NULL
         WHERE workspace_id = v_workspace_id
           AND member_id = NEW.user_id
           AND left_at IS NULL
           AND follow_state = 'none';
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

COMMENT ON TRIGGER handle_message_insert_side_effects ON public.messages IS
'Consolidated ordered side-effect trigger for message inserts (#858).';

-- Reactions are high-signal: promote acting reactor from passive 'none' to
-- 'following' (#863) and notify active, non-muted message owners per new
-- reaction entry, deduped over 5 minutes to curb toggle spam (#858).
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
    v_workspace_id    VARCHAR(36);
    is_channel_muted  BOOLEAN;
    v_is_muted        BOOLEAN;
    v_can_notify      BOOLEAN := FALSE;
BEGIN
    -- 1) Fetch channel workspace and global mute state
    SELECT c.workspace_id, COALESCE(c.mute_in_app_notifications, FALSE)
      INTO v_workspace_id, is_channel_muted
      FROM public.channels c
     WHERE c.id = NEW.channel_id;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    -- 2) Determine whether the message owner is eligible for a reaction notification
    IF NOT is_channel_muted
       AND EXISTS (
           SELECT 1
             FROM public.users u
            WHERE u.id = OLD.user_id
              AND u.deleted_at IS NULL
       )
    THEN
        SELECT (
            cm.notif_state = 'MUTED'::public.channel_notification_state
            OR COALESCE(cm.mute_in_app_notifications, FALSE)
        )
          INTO v_is_muted
          FROM public.channel_members cm
         WHERE cm.channel_id = NEW.channel_id
           AND cm.member_id = OLD.user_id
           AND cm.left_at IS NULL;

        IF FOUND AND NOT COALESCE(v_is_muted, FALSE) THEN
            v_can_notify := TRUE;
        END IF;
    END IF;

    -- 3) Compare old and new reactions
    old_reactions := COALESCE(OLD.reactions, '{}'::jsonb);
    new_reactions := COALESCE(NEW.reactions, '{}'::jsonb);

    -- 4) Loop through each reaction type
    FOR reaction_key IN
        SELECT jsonb_object_keys(new_reactions)
    LOOP
        FOR new_reaction IN
            SELECT jsonb_array_elements(new_reactions -> reaction_key)
        LOOP
            -- Skip if reaction already existed (covers remove_reaction and unchanged keys)
            IF (old_reactions ? reaction_key)
               AND (old_reactions -> reaction_key) @> jsonb_build_array(new_reaction)
            THEN
                CONTINUE;
            END IF;

            v_sender_user_id := (new_reaction ->> 'user_id')::UUID;

            -- Promote acting reactor from passive 'none' to 'following' (#863).
            -- AND follow_state = 'none' avoids row locks on already-following members
            -- and preserves sticky 'muted'. Never touches updated_at (roster "Last seen").
            IF v_workspace_id IS NOT NULL AND v_sender_user_id IS NOT NULL THEN
                UPDATE public.workspace_members
                   SET follow_state = 'following',
                       content_email_muted_at = NULL
                 WHERE workspace_id = v_workspace_id
                   AND member_id = v_sender_user_id
                   AND left_at IS NULL
                   AND follow_state = 'none';
            END IF;

            -- Skip notification when owner cannot be notified or reactor reacted to own message
            IF NOT v_can_notify OR v_sender_user_id = OLD.user_id THEN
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
                    reaction_key || ' ' || left(coalesce(nullif(trim(NEW.content), ''), 'media'), 80),
                    now()
                );
            END IF;
        END LOOP;
    END LOOP;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.create_reaction_notifications() IS
'Promotes acting reactors from passive follow_state ''none'' to ''following'' and creates reaction notifications for active non-muted message owners with 5-minute deduplication.';

REVOKE ALL ON FUNCTION public.create_reaction_notifications() FROM PUBLIC, anon, authenticated;

-- Trigger: create_reaction_notifications
DROP TRIGGER IF EXISTS create_reaction_notifications ON public.messages;
CREATE TRIGGER create_reaction_notifications
AFTER UPDATE OF reactions ON public.messages
FOR EACH ROW
WHEN (OLD.reactions IS DISTINCT FROM NEW.reactions)
EXECUTE FUNCTION public.create_reaction_notifications();

COMMENT ON TRIGGER create_reaction_notifications ON public.messages IS 'Creates notifications when a message receives new reactions.';

-- Drop deprecated functions/triggers if present on older databases.
DROP TRIGGER IF EXISTS update_unread_count_on_soft_delete ON public.messages;
DROP TRIGGER IF EXISTS update_unread_count_on_hard_delete ON public.messages;
DROP FUNCTION IF EXISTS update_unread_count_on_message_delete();


-- Service-role fan-out for document content changes. It writes one
-- content_change carrier per follower into public.notifications. The digest
-- computes the real diff at send time, so extra carriers add no information.
drop function if exists public.notify_document_content_change(varchar, uuid[], uuid, uuid, text);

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
     );

    get diagnostics v_count = row_count;
    return v_count;
end;
$$;

comment on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[]) is
'Service-role only fan-out of document content changes. Promotes confirmed p_editor_ids from follow_state ''none'' to ''following'' (never p_occupant_ids, never sticky ''muted''), inserts one content_change notification per eligible follower (preserving Last left as baseline_at) and returns the row count. Suppresses self-alerts for both p_editor_ids and p_occupant_ids, and skips anyone already holding an unread carrier from the last 24 hours. Returns 0 when the document has no workspaces row or no channels row.';

-- Server-side only: the hocuspocus worker fans out with the service_role key.
-- The webapp must never call it, so the browser roles stay revoked here too.
-- §5 of 29-lint-hardening revokes from public, anon and authenticated only,
-- so the service_role grant below survives that sweep.
revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    to service_role;


-- Service-role writer for a Pad title rename. Inserts one workspace-chat
-- notice. History reads the latest live row; it does not mint a version.
create or replace function public.notify_document_title_change(
    p_document_id varchar(36),
    p_actor_id uuid,
    p_title_from text,
    p_title_to text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_username text;
begin
    select u.username
      into v_username
      from public.users u
     where u.id = p_actor_id;

    if v_username is null then
        return 0;
    end if;

    -- A document nobody has joined has no workspaces row. Do not mint one.
    if not exists (
        select 1
          from public.workspaces w
         where w.id = p_document_id
           and w.deleted_at is null
    ) then
        return 0;
    end if;

    -- A workspaces row implies a channels row. A miss is a broken document.
    -- Return 0 rather than insert the channel or raise on the messages FK.
    if not exists (
        select 1
          from public.channels c
         where c.id = p_document_id
    ) then
        return 0;
    end if;

    insert into public.messages (
        user_id,
        channel_id,
        type,
        content,
        metadata
    )
    values (
        p_actor_id,
        p_document_id,
        'notification',
        'Document renamed',
        jsonb_build_object(
            'type', 'title_changed',
            'title_from', p_title_from,
            'title_to', p_title_to,
            'user_id', p_actor_id,
            'user_name', v_username
        )
    );

    return 1;
end;
$$;

comment on function public.notify_document_title_change(varchar, uuid, text, text) is
'Service-role only. Inserts one workspace-chat notice after a Pad title rename. Returns 1 when a row was inserted, or 0 when the actor is not in public.users, the document has no live workspaces row, or it has no channels row. Creates neither a workspace nor a channel. content is a short fallback with no @ token and no titles.';

-- Server-side only: REST posts the notice with the service-role key.
-- The webapp must never call it, so the browser roles stay revoked here too.
-- §5 of 29-lint-hardening revokes from public, anon and authenticated only,
-- so the service_role grant below survives that sweep.
revoke execute on function public.notify_document_title_change(varchar, uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.notify_document_title_change(varchar, uuid, text, text)
    to service_role;
