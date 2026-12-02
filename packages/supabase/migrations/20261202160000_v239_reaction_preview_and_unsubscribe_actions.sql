-- ============================================================================
-- Migration: v2.3.9 Stage 2 (#860) — Reaction Preview & Granular Unsubscribe
-- ============================================================================
-- Purpose:
--   1. Include the reacted message snippet in create_reaction_notifications()
--      as "<emoji> <snippet>" (fallback 'media', capped at 80 chars), matching
--      #858's LIKE p_emoji || ' %' dedupe and remove_reaction cleanup.
--   2. Replace 2-arg public.apply_unsubscribe(uuid, text) with 4-arg
--      public.apply_unsubscribe(uuid, text, varchar default null, jsonb default null)
--      supporting 'unfollow_doc', 'weekly', and lossless 'undo' (returning prev
--      alongside masked email; service_role only).
--
-- Safety:
--   Idempotent; safe to re-apply. Drops the legacy 2-arg apply_unsubscribe
--   overload before creating the 4-arg replacement and re-applying grants.
--   Paired with scripts/10-func-notifications.sql and
--   scripts/07-5-email-notifications-pgmq.sql.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Reaction preview with reacted message snippet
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
'Creates notification when someone reacts to your message, requiring active non-muted membership and 5-minute deduplication.';

REVOKE ALL ON FUNCTION public.create_reaction_notifications() FROM PUBLIC, anon, authenticated;


-- ----------------------------------------------------------------------------
-- 2. Granular apply_unsubscribe ('unfollow_doc', 'weekly', lossless 'undo')
-- ----------------------------------------------------------------------------

drop function if exists public.apply_unsubscribe(uuid, text);

create or replace function public.apply_unsubscribe(
    p_user_id uuid,
    p_action text,
    p_document_id varchar default null,
    p_prev jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_email text;
    prefs jsonb;
    new_prefs jsonb;
    v_frequency text;
    v_prev jsonb := null;
    v_prev_muted_at timestamptz;
    v_restore_muted_at timestamptz;
    v_key text;
    v_val jsonb;
    action_description text;
    v_message text;
begin
    select email, coalesce(notification_preferences, '{}'::jsonb)
    into v_user_email, prefs
    from public.users
    where id = p_user_id;

    if v_user_email is null then
        return jsonb_build_object(
            'success', false,
            'error', 'user_not_found',
            'message', 'User account not found.'
        );
    end if;

    if p_action = 'unfollow_doc' then
        if p_document_id is null or trim(p_document_id) = '' then
            return jsonb_build_object(
                'success', false,
                'error', 'missing_document_id',
                'message', 'Missing document identifier.'
            );
        end if;

        select wm.content_email_muted_at
          into v_prev_muted_at
          from public.workspace_members wm
         where wm.workspace_id = p_document_id
           and wm.member_id = p_user_id
           and wm.left_at is null;

        v_prev := jsonb_build_object('content_email_muted_at', to_jsonb(v_prev_muted_at));

        -- UPDATE-only and never touches updated_at (roster "Last seen").
        update public.workspace_members
           set content_email_muted_at = now()
         where workspace_id = p_document_id
           and member_id = p_user_id
           and left_at is null;

        action_description := 'updates for this document';
        v_message := 'You have unfollowed updates for this document.';

        return jsonb_build_object(
            'success', true,
            'action', p_action,
            'action_description', action_description,
            'email', internal.mask_email(v_user_email),
            'message', v_message,
            'user_id', p_user_id,
            'prev', v_prev
        );
    end if;

    if p_action = 'undo' then
        if p_prev is null or jsonb_typeof(p_prev) <> 'object' or p_prev = '{}'::jsonb then
            return jsonb_build_object(
                'success', false,
                'error', 'invalid_prev',
                'message', 'Nothing to undo.'
            );
        end if;

        if p_prev ? 'content_email_muted_at' then
            if p_document_id is null or trim(p_document_id) = '' then
                return jsonb_build_object(
                    'success', false,
                    'error', 'missing_document_id',
                    'message', 'Missing document identifier.'
                );
            end if;

            if jsonb_typeof(p_prev->'content_email_muted_at') = 'null' then
                v_restore_muted_at := null;
            elsif jsonb_typeof(p_prev->'content_email_muted_at') = 'string' then
                begin
                    v_restore_muted_at := (p_prev->>'content_email_muted_at')::timestamptz;
                exception when data_exception then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end;
            else
                return jsonb_build_object(
                    'success', false,
                    'error', 'invalid_prev',
                    'message', 'Invalid undo payload.'
                );
            end if;

            update public.workspace_members
               set content_email_muted_at = v_restore_muted_at
             where workspace_id = p_document_id
               and member_id = p_user_id
               and left_at is null;

            return jsonb_build_object(
                'success', true,
                'action', p_action,
                'action_description', 'document update preferences',
                'email', internal.mask_email(v_user_email),
                'message', 'Your document update settings have been restored.',
                'user_id', p_user_id,
                'prev', null
            );
        end if;

        new_prefs := prefs;
        for v_key, v_val in select key, value from jsonb_each(p_prev) loop
            if v_key not in (
                'email_enabled',
                'email_mentions',
                'email_replies',
                'email_reactions',
                'email_content_changes',
                'email_frequency'
            ) then
                return jsonb_build_object(
                    'success', false,
                    'error', 'invalid_prev',
                    'message', 'Invalid undo payload.'
                );
            end if;

            if jsonb_typeof(v_val) = 'null' then
                new_prefs := new_prefs - v_key;
            elsif v_key = 'email_frequency' then
                if jsonb_typeof(v_val) <> 'string'
                   or (v_val #>> '{}') not in ('immediate', 'daily', 'weekly')
                then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
                new_prefs := jsonb_set(new_prefs, array[v_key], v_val, true);
            else
                if jsonb_typeof(v_val) <> 'boolean' then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
                new_prefs := jsonb_set(new_prefs, array[v_key], v_val, true);
            end if;
        end loop;

        update public.users
           set notification_preferences = new_prefs
         where id = p_user_id;

        return jsonb_build_object(
            'success', true,
            'action', p_action,
            'action_description', 'email notification preferences',
            'email', internal.mask_email(v_user_email),
            'message', 'Your email notification preferences have been restored.',
            'user_id', p_user_id,
            'prev', null
        );
    end if;

    case p_action
        when 'mentions' then
            v_prev := jsonb_build_object('email_mentions', prefs->'email_mentions');
            new_prefs := jsonb_set(prefs, '{email_mentions}', 'false'::jsonb, true);
            action_description := 'mention emails';
            v_message := 'You have been unsubscribed from mention emails.';
        when 'replies' then
            v_prev := jsonb_build_object('email_replies', prefs->'email_replies');
            new_prefs := jsonb_set(prefs, '{email_replies}', 'false'::jsonb, true);
            action_description := 'reply emails';
            v_message := 'You have been unsubscribed from reply emails.';
        when 'reactions' then
            v_prev := jsonb_build_object('email_reactions', prefs->'email_reactions');
            new_prefs := jsonb_set(prefs, '{email_reactions}', 'false'::jsonb, true);
            action_description := 'reaction emails';
            v_message := 'You have been unsubscribed from reaction emails.';
        when 'digest' then
            v_frequency := coalesce(prefs->>'email_frequency', 'daily');
            if v_frequency = 'immediate' then
                -- Keep immediate chat emails enabled; turn off document change digests only.
                v_prev := jsonb_build_object('email_content_changes', prefs->'email_content_changes');
                new_prefs := jsonb_set(prefs, '{email_content_changes}', 'false'::jsonb, true);
            else
                -- Daily/weekly users turn off email_enabled (never write legacy 'never').
                v_prev := jsonb_build_object('email_enabled', prefs->'email_enabled');
                new_prefs := jsonb_set(prefs, '{email_enabled}', 'false'::jsonb, true);
            end if;
            action_description := 'digest emails';
            v_message := 'You have been unsubscribed from digest emails.';
        when 'weekly' then
            v_prev := jsonb_build_object('email_frequency', prefs->'email_frequency');
            new_prefs := jsonb_set(prefs, '{email_frequency}', '"weekly"'::jsonb, true);
            action_description := 'weekly digest emails';
            v_message := 'You have been switched to weekly digest emails.';
        when 'all' then
            v_prev := jsonb_build_object('email_enabled', prefs->'email_enabled');
            new_prefs := jsonb_set(prefs, '{email_enabled}', 'false'::jsonb, true);
            action_description := 'all email notifications';
            v_message := 'You have been unsubscribed from all email notifications.';
        else
            return jsonb_build_object(
                'success', false,
                'error', 'invalid_action',
                'message', 'Invalid unsubscribe action.'
            );
    end case;

    update public.users
    set notification_preferences = new_prefs
    where id = p_user_id;

    if p_action = 'digest' then
        update public.email_queue
           set status = 'skipped',
               error_message = 'Unsubscribed from digest emails'
         where user_id = p_user_id
           and status = 'pending'
           and email_type = 'digest';
    elsif p_action = 'all' then
        update public.email_queue
           set status = 'skipped',
               error_message = 'Unsubscribed from all emails'
         where user_id = p_user_id
           and status = 'pending';
    end if;

    return jsonb_build_object(
        'success', true,
        'action', p_action,
        'action_description', action_description,
        'email', internal.mask_email(v_user_email),
        'message', v_message,
        'user_id', p_user_id,
        'prev', v_prev
    );
end;
$$;

revoke execute on function public.apply_unsubscribe(uuid, text, varchar, jsonb) from public, anon, authenticated;
grant  execute on function public.apply_unsubscribe(uuid, text, varchar, jsonb) to service_role;

comment on function public.apply_unsubscribe(uuid, text, varchar, jsonb) is
    'Applies an unsubscribe, weekly downgrade, unfollow_doc, or undo action for the named user '
    'and returns prev for lossless short-lived undo tokens. Performs NO identity check: '
    'the caller must verify the signed token first (see unsubscribeToken.ts). '
    'Granted to service_role only.';

commit;
