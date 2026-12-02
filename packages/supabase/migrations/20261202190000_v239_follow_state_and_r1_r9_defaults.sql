-- ============================================================================
-- Migration: 20261202190000_v239_follow_state_and_r1_r9_defaults.sql
-- Purpose:   v2.3.9 Stage 5 (#863):
--            1. Add 3-state participation-based public.workspace_members.follow_state
--               ('none' | 'following' | 'muted', default 'none'), keeping
--               content_email_muted_at synced during rollout.
--            2. Idempotent SQL backfill:
--               - content_email_muted_at IS NOT NULL -> 'muted'
--               - active non-notice chatters -> 'following' (WHERE follow_state = 'none')
--               - passive visitors stay 'none' (editors/owners promoted by
--                 apps/hocuspocus.server/scripts/backfill-follow-state.ts).
--            3. Update join_workspace, set_document_follow, get_document_follow_state,
--               and apply_unsubscribe ('unfollow_doc' + backwards-compatible 'undo')
--               without ever writing left_at (R4) or updated_at (roster "Last seen").
--            4. Promote active participants ('none' -> 'following', preserving sticky
--               'muted' and taking zero row locks on already-following rows) in
--               handle_message_insert_side_effects, create_reaction_notifications, and
--               6-arg notify_document_content_change (p_editor_ids promotes + suppresses;
--               p_occupant_ids suppresses only; preserves Stage 4A baseline_at on both
--               arms; drops 5-arg signature so no overload exists).
--            5. Stamp R1 + R9 notification_preferences defaults inside handle_new_user()
--               for brand-new accounts only; legacy '{}' accounts stay opted out because
--               internal.is_email_enabled() keeps its false fallback.
-- Objects:   public.workspace_members (new column follow_state + CHECK constraint)
--            public.join_workspace(varchar)
--            public.set_document_follow(varchar, boolean)
--            public.get_document_follow_state(varchar)
--            public.apply_unsubscribe(uuid, text, varchar, jsonb)
--            public.handle_new_user()
--            public.handle_message_insert_side_effects()
--            public.create_reaction_notifications()
--            public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
-- Safety:    Idempotent (safe to re-apply). Drops 5-arg notify_document_content_change
--            before creating 6-arg replacement with trailing p_occupant_ids default '{}'
--            for rolling-deploy compatibility. Preserves and asserts exact EXECUTE grants.
--            Paired with scripts/{03-1-workspace_members,07-5-email-notifications-pgmq,
--            10-1-func-users,10-8-func-workspace_members,10-func-notifications,
--            10-functions}.sql.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. public.workspace_members.follow_state
-- ----------------------------------------------------------------------------

alter table public.workspace_members
    add column if not exists follow_state text not null default 'none';

do $$
begin
    if not exists (
        select 1
          from pg_constraint
         where conrelid = 'public.workspace_members'::regclass
           and conname = 'workspace_members_follow_state_check'
    ) then
        alter table public.workspace_members
            add constraint workspace_members_follow_state_check
            check (follow_state in ('none', 'following', 'muted'));
    end if;
end;
$$;

comment on column public.workspace_members.follow_state is
'Participation-based content-change follow state for this document: ''none'' (passive visit, not following), ''following'' (active participant or explicit Follow), or ''muted'' (sticky opt-out; automatic activity never re-enables). Orthogonal to access and left_at — never trust for privacy or write left_at when muting Follow.';

comment on column public.workspace_members.content_email_muted_at is
'Rollout mirror of follow_state = ''muted'': non-null when the member explicitly muted content-change notifications for this document, null for ''following'' and ''none''. Never trust this column for privacy: it is a delivery preference, not an access control, and it grants and removes no read rights.';

create index if not exists idx_workspace_members_following
    on public.workspace_members (workspace_id)
    where left_at is null and follow_state = 'following';

-- ----------------------------------------------------------------------------
-- 2. Idempotent SQL backfill (muted first, then active non-notice chatters)
-- ----------------------------------------------------------------------------
-- Passive visitor rows remain 'none'. Never writes updated_at or left_at.
-- Excludes synthetic type = 'notification' rows (e.g. user_join_workspace) so
-- passive joins are never mistaken for chat participation.

update public.workspace_members
   set follow_state = 'muted'
 where content_email_muted_at is not null
   and follow_state <> 'muted';

update public.workspace_members wm
   set follow_state = 'following'
 where wm.left_at is null
   and wm.follow_state = 'none'
   and wm.content_email_muted_at is null
   and exists (
       select 1
         from public.messages m
         join public.channels c on c.id = m.channel_id
        where c.workspace_id = wm.workspace_id
          and m.user_id = wm.member_id
          and m.type is distinct from 'notification'::public.message_type
   );

-- ----------------------------------------------------------------------------
-- 3. public.join_workspace — passive 'none' on insert and post-left_at re-join
-- ----------------------------------------------------------------------------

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
    IF EXISTS (
        SELECT 1 FROM public.workspace_members
        WHERE workspace_id = _workspace_id AND member_id = user_id
    ) THEN
        -- Refresh "last visit" so the member roster shows a real last-seen time.
        -- A passive re-join after leaving (left_at IS NOT NULL) restores active
        -- membership in passive 'none' state without inheriting stale follow/mute flags (#863).
        UPDATE public.workspace_members
        SET updated_at = timezone('utc', now()),
            left_at = NULL,
            follow_state = CASE WHEN left_at IS NOT NULL THEN 'none' ELSE follow_state END,
            content_email_muted_at = CASE WHEN left_at IS NOT NULL THEN NULL ELSE content_email_muted_at END
        WHERE workspace_id = _workspace_id AND member_id = user_id;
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

-- ----------------------------------------------------------------------------
-- 4. public.set_document_follow & public.get_document_follow_state
-- ----------------------------------------------------------------------------

create or replace function public.set_document_follow(
    p_document_id varchar(36),
    p_follow boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    -- An explicit null would fall to the else arm and mute. Fail loudly
    -- instead of stopping someone's mail without them asking.
    if p_follow is null then
        raise exception 'follow_must_be_boolean' using errcode = '22004';
    end if;

    update public.workspace_members
       set follow_state = case when p_follow then 'following' else 'muted' end,
           content_email_muted_at = case when p_follow then null else timezone('utc', now()) end
     where workspace_id = p_document_id
       and member_id = v_user_id
       and left_at is null;

    return found;
end;
$$;

comment on function public.set_document_follow(varchar, boolean) is
'Sets the caller''s content-change follow state for one document (''following'' when true, sticky ''muted'' when false) and keeps content_email_muted_at synced. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id and workspaces.id, never workspaces.slug. UPDATE-only; never writes left_at or updated_at. Returns true when an active membership row matched, false otherwise.';

create or replace function public.get_document_follow_state(p_document_id varchar(36))
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select wm.follow_state = 'following'
    from public.workspace_members wm
    where wm.workspace_id = p_document_id
      and wm.member_id = auth.uid()
      and wm.left_at is null;
$$;

comment on function public.get_document_follow_state(varchar) is
'Returns the caller''s content-change follow state for one document: true when follow_state = ''following'', false when ''none'' (passive) or ''muted'', null when the caller has no active membership. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id, never workspaces.slug.';

revoke execute on function public.set_document_follow(varchar, boolean) from public, anon;
grant execute on function public.set_document_follow(varchar, boolean) to authenticated;
revoke execute on function public.get_document_follow_state(varchar) from public, anon;
grant execute on function public.get_document_follow_state(varchar) to authenticated;

-- ----------------------------------------------------------------------------
-- 5. public.apply_unsubscribe — sync 'unfollow_doc' and 'undo' with follow_state
-- ----------------------------------------------------------------------------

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
    v_prev_follow_state text;
    v_prev_muted_at timestamptz;
    v_restore_follow_state text;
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

        select wm.follow_state, wm.content_email_muted_at
          into v_prev_follow_state, v_prev_muted_at
          from public.workspace_members wm
         where wm.workspace_id = p_document_id
           and wm.member_id = p_user_id
           and wm.left_at is null;

        v_prev := jsonb_build_object(
            'follow_state', to_jsonb(coalesce(v_prev_follow_state, 'none')),
            'content_email_muted_at', to_jsonb(v_prev_muted_at)
        );

        -- UPDATE-only, never writes left_at (R4), and never touches updated_at (roster "Last seen").
        update public.workspace_members
           set follow_state = 'muted',
               content_email_muted_at = now()
         where workspace_id = p_document_id
           and member_id = p_user_id
           and left_at is null;

        -- Cancel already-queued pending digest rows for this document immediately.
        update public.email_queue eq
           set status = 'skipped',
               error_message = 'Unfollowed document'
         where eq.user_id = p_user_id
           and eq.status = 'pending'
           and eq.email_type = 'digest'
           and (
               eq.workspace_id = p_document_id
               or (
                   eq.workspace_id is null
                   and exists (
                       select 1
                         from public.notifications n
                         join public.channels c on c.id = n.channel_id
                        where n.id = eq.notification_id
                          and c.workspace_id = p_document_id
                   )
               )
           );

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

        if p_prev ? 'content_email_muted_at' or p_prev ? 'follow_state' then
            if p_document_id is null or trim(p_document_id) = '' then
                return jsonb_build_object(
                    'success', false,
                    'error', 'missing_document_id',
                    'message', 'Missing document identifier.'
                );
            end if;

            if exists (
                select 1
                  from jsonb_object_keys(p_prev) as k
                 where k not in ('follow_state', 'content_email_muted_at')
            ) then
                return jsonb_build_object(
                    'success', false,
                    'error', 'invalid_prev',
                    'message', 'Invalid undo payload.'
                );
            end if;

            if p_prev ? 'content_email_muted_at' then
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
            else
                v_restore_muted_at := null;
            end if;

            if p_prev ? 'follow_state' then
                if jsonb_typeof(p_prev->'follow_state') <> 'string'
                   or (p_prev->>'follow_state') not in ('none', 'following', 'muted')
                then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
                v_restore_follow_state := p_prev->>'follow_state';
            else
                -- Backwards compatibility for 15-minute undo tokens minted before follow_state existed:
                -- null muted_at meant following; non-null muted_at meant muted.
                v_restore_follow_state := case when v_restore_muted_at is null then 'following' else 'muted' end;
            end if;

            -- Keep rollout mirror consistent with restored follow_state.
            if v_restore_follow_state = 'muted' and v_restore_muted_at is null then
                v_restore_muted_at := now();
            elsif v_restore_follow_state <> 'muted' then
                v_restore_muted_at := null;
            end if;

            update public.workspace_members
               set follow_state = v_restore_follow_state,
                   content_email_muted_at = v_restore_muted_at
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

-- ----------------------------------------------------------------------------
-- 5b. public.compile_digest_emails — skip muted docs (follow_state) & disabled categories
-- ----------------------------------------------------------------------------

create or replace function public.compile_digest_emails()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user record;
    v_compiled int := 0;
    v_skipped int := 0;
    v_prepass_batch int := 0;
    v_prepass_loops int := 0;
    v_notifications jsonb;
    v_queue_ids uuid[];
    v_compiled_queue_ids uuid[];
begin
    -- Batched pre-pass: mark due digest items whose notification is already read
    -- or whose message was soft-deleted as skipped without taking one giant write lock.
    loop
        with to_skip as (
            select
                eq.id,
                case
                    when n.message_id is not null and exists (
                        select 1 from public.messages m
                         where m.id = n.message_id and m.deleted_at is not null
                    ) then 'Message deleted'
                    else 'Notification already read'
                end as skip_reason
            from public.email_queue eq
            join public.notifications n on n.id = eq.notification_id
            where eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
              and (
                  n.readed_at is not null
                  or (n.message_id is not null and exists (
                      select 1 from public.messages m
                       where m.id = n.message_id and m.deleted_at is not null
                  ))
                  or (n.type <> 'reaction' and exists (
                      select 1
                        from public.channel_members cm
                        join public.messages m on m.id = n.message_id
                       where cm.channel_id = n.channel_id
                         and cm.member_id = eq.user_id
                         and cm.last_read_seq >= m.seq
                  ))
              )
            order by eq.scheduled_for
            limit 1000
            for update of eq skip locked
        )
        update public.email_queue eq
           set status = 'skipped',
               error_message = ts.skip_reason
          from to_skip ts
         where eq.id = ts.id;

        get diagnostics v_prepass_batch = row_count;
        v_prepass_loops := v_prepass_loops + 1;
        exit when v_prepass_batch < 1000 or v_prepass_loops >= 5;
    end loop;

    -- Process up to 500 users per run (earliest due first) so 9:00 AM spikes stay bounded.
    for v_user in
        with due_users as (
            select
                eq.user_id,
                min(eq.scheduled_for) as earliest_scheduled_for
            from public.email_queue eq
            where eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
            group by eq.user_id
            order by earliest_scheduled_for asc
            limit 500
        )
        select
            du.user_id,
            u.email as recipient_email,
            u.display_name as recipient_name,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            coalesce(
                u.notification_preferences->>'email_frequency',
                'daily'
            ) as frequency
        from due_users du
        join public.users u on u.id = du.user_id
        order by du.earliest_scheduled_for asc
    loop
        -- Skip erased recipients inside the loop so rows never stay stuck pending.
        if v_user.recipient_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Recipient account deleted'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Skip if user disabled email or still has legacy email_frequency = 'never'.
        if not coalesce((v_user.recipient_prefs->>'email_enabled')::boolean, false)
           or v_user.frequency = 'never'
        then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email disabled by user'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Skip if email suppressed (hard bounce or complaint)
        if internal.is_email_suppressed(v_user.recipient_email) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email address suppressed (hard bounce)'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Lock and collect queue item IDs
        select array_agg(id)
        into v_queue_ids
        from (
            select eq.id
            from public.email_queue eq
            where eq.user_id = v_user.user_id
              and eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
            for update of eq skip locked
        ) locked_items;

        if v_queue_ids is null or array_length(v_queue_ids, 1) = 0 then
            continue;
        end if;

        -- Collect notification data for locked items (unread, live messages, unmuted docs, enabled categories)
        select
            array_agg(eq.id order by n.created_at),
            jsonb_agg(
                jsonb_build_object(
                    -- The server settles each mail's own rows by this, not the whole list.
                    'queue_id', eq.id,
                    'notification_type', n.type,
                    'sender_name', coalesce(s.display_name, 'Someone'),
                    'sender_avatar_url', s.avatar_url,
                    'message_preview', coalesce(n.message_preview, ''),
                    'channel_id', n.channel_id,
                    -- The digest places a heading chat by this, not by channel_id (#402).
                    'heading_id', c.heading_id,
                    'channel_name', coalesce(c.name, 'General'),
                    'workspace_id', c.workspace_id,
                    'workspace_name', coalesce(w.name, c.slug),
                    'workspace_slug', coalesce(w.slug, c.slug),
                    'created_at', n.created_at
                )
                order by n.created_at
            )
        into v_compiled_queue_ids, v_notifications
        from public.email_queue eq
        join public.notifications n on n.id = eq.notification_id
        left join public.messages m on m.id = n.message_id
        left join public.users s on s.id = n.sender_user_id
        left join public.channels c on c.id = n.channel_id
        left join public.workspaces w on w.id = c.workspace_id
        where eq.id = any(v_queue_ids)
          and n.readed_at is null
          and (n.message_id is null or m.deleted_at is null)
          and not (
              n.type <> 'reaction'
              and n.message_id is not null
              and exists (
                  select 1
                    from public.channel_members cm
                   where cm.channel_id = n.channel_id
                     and cm.member_id = eq.user_id
                     and cm.last_read_seq >= m.seq
              )
          )
          and not exists (
              select 1
                from public.workspace_members wm
               where wm.workspace_id = coalesce(eq.workspace_id, c.workspace_id)
                 and wm.member_id = eq.user_id
                 and wm.left_at is null
                 and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null)
          )
          and (case
              when n.type::text in ('mention', 'channel_event') then coalesce((v_user.recipient_prefs->>'email_mentions')::boolean, true)
              when n.type::text = 'reply' then coalesce((v_user.recipient_prefs->>'email_replies')::boolean, true)
              when n.type::text = 'reaction' then coalesce((v_user.recipient_prefs->>'email_reactions')::boolean, false)
              when n.type::text = 'content_change' then coalesce((v_user.recipient_prefs->>'email_content_changes')::boolean, true)
              else false
          end);

        -- Mark any locked rows filtered out (deleted, muted doc, disabled category, or already read) as skipped.
        update public.email_queue eq
        set status = 'skipped',
            error_message = case
                when exists (
                    select 1
                      from public.notifications n
                      join public.messages m on m.id = n.message_id
                     where n.id = eq.notification_id
                       and m.deleted_at is not null
                ) then 'Message deleted'
                when exists (
                    select 1
                      from public.notifications n
                      left join public.channels c on c.id = n.channel_id
                      join public.workspace_members wm
                        on wm.workspace_id = coalesce(eq.workspace_id, c.workspace_id)
                       and wm.member_id = eq.user_id
                       and wm.left_at is null
                     where n.id = eq.notification_id
                       and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null)
                ) then 'Document unfollowed'
                when exists (
                    select 1
                      from public.notifications n
                     where n.id = eq.notification_id
                       and not (case
                           when n.type::text in ('mention', 'channel_event') then coalesce((v_user.recipient_prefs->>'email_mentions')::boolean, true)
                           when n.type::text = 'reply' then coalesce((v_user.recipient_prefs->>'email_replies')::boolean, true)
                           when n.type::text = 'reaction' then coalesce((v_user.recipient_prefs->>'email_reactions')::boolean, false)
                           when n.type::text = 'content_change' then coalesce((v_user.recipient_prefs->>'email_content_changes')::boolean, true)
                           else false
                       end)
                ) then 'Notification type disabled by user'
                else 'Notification already read'
            end
        where eq.id = any(v_queue_ids)
          and not (eq.id = any(coalesce(v_compiled_queue_ids, '{}'::uuid[])));

        -- Skip if nothing to compile
        if v_notifications is null or jsonb_array_length(v_notifications) = 0 then
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Mark compiled items as processing
        update public.email_queue
        set status = 'processing',
            attempts = attempts + 1
        where id = any(v_compiled_queue_ids);

        -- Send compiled digest to pgmq as a single message
        perform pgmq.send(
            'email_notifications_queue',
            jsonb_build_object(
                'type', 'digest',
                'recipient_email', v_user.recipient_email,
                'recipient_name', coalesce(v_user.recipient_name, ''),
                'recipient_id', v_user.user_id::text,
                'frequency', v_user.frequency,
                'queue_ids', to_jsonb(v_compiled_queue_ids),
                'notifications', v_notifications,
                'enqueued_at', now()::text
            )
        );

        v_compiled := v_compiled + 1;
    end loop;

    return jsonb_build_object(
        'compiled', v_compiled,
        'skipped', v_skipped,
        'timestamp', now()
    );
end;
$$;

comment on function public.compile_digest_emails() is
'Compiles pending digest notifications per user (up to 500 users per 5-min run, with batched already-read pre-pass and muted-doc/category opt-out filtering) into a single pgmq message. Run via pg_cron.';

revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant  execute on function public.compile_digest_emails() to service_role;

-- ----------------------------------------------------------------------------
-- 6. public.handle_new_user — R1 + R9 defaults for brand-new accounts only
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  raw_username TEXT;
  sanitized_username TEXT;
  final_username TEXT;
  name_suffix INT := 0;
  user_full_name TEXT;
  user_avatar_url TEXT;
BEGIN
  -- Skip profile creation for anonymous users entirely.
  -- Anonymous users (created by Supabase Anonymous Auth for document view tracking)
  -- don't need public.users entries — they have no email, no profile.
  -- The webapp's useOnAuthStateChange also skips getUserProfile for anonymous users.
  IF new.is_anonymous = true THEN
    RETURN new;
  END IF;

  -- Extract full_name from metadata (Google uses 'name', others might use 'full_name')
  user_full_name := COALESCE(
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'name',
    NULL
  );

  -- Extract avatar_url from metadata
  user_avatar_url := COALESCE(
    new.raw_user_meta_data->>'avatar_url',
    new.raw_user_meta_data->>'picture',
    NULL
  );

  -- Extract initial username from meta-data or email
  -- Note: trim() is not in pg_catalog, so we use btrim() or unqualified trim()
  IF user_full_name IS NOT NULL THEN
    raw_username := pg_catalog.lower(pg_catalog.btrim(user_full_name));
  ELSIF new.email IS NOT NULL THEN
    raw_username := pg_catalog.lower(pg_catalog.split_part(new.email, '@', 1));
  ELSE
    -- Fallback: generate username from UUID if no email/name
    raw_username := 'user_' || pg_catalog.replace(pg_catalog.substr(new.id::text, 1, 8), '-', '');
  END IF;

  -- Sanitize username: replace invalid chars with underscores
  sanitized_username := pg_catalog.regexp_replace(raw_username, '[^a-z0-9_-]', '_', 'g');

  -- Prefix usernames that do not start with a letter
  IF sanitized_username !~ '^[a-z]' THEN
    sanitized_username := 'user_' || sanitized_username;
  END IF;

  -- Apply length constraints (max 30 chars)
  sanitized_username := pg_catalog.left(sanitized_username, 30);

  -- Pad usernames shorter than 3 chars
  IF pg_catalog.char_length(sanitized_username) < 3 THEN
    sanitized_username := sanitized_username || '_usr';
  END IF;

  -- Deduplicate username against existing rows
  final_username := sanitized_username;
  WHILE EXISTS (SELECT 1 FROM public.users WHERE public.users.username = final_username) LOOP
    name_suffix := name_suffix + 1;
    final_username := pg_catalog.left(sanitized_username || '_' || name_suffix::TEXT, 30);
  END LOOP;

  -- Require non-NULL email (enforced by public.users constraint)
  IF new.email IS NULL THEN
    RAISE EXCEPTION 'Email is required for user creation';
  END IF;

  -- The conversion trigger re-enters this function for an id that may already
  -- have a profile; a raise here would abort GoTrue's transaction and break sign-up.
  -- Brand-new accounts receive R1 + R9 defaults (#863); legacy '{}' accounts remain
  -- opted out because internal.is_email_enabled() keeps its false fallback.
  INSERT INTO public.users (id, full_name, avatar_url, email, username, notification_preferences)
  VALUES (
    new.id,
    user_full_name,
    user_avatar_url,
    new.email,
    final_username,
    '{"email_enabled":true,"email_frequency":"immediate","email_mentions":true,"email_replies":true,"email_content_changes":true,"push_reactions":false}'::jsonb
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN new;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 7. public.handle_message_insert_side_effects — promote acting chatter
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

-- ----------------------------------------------------------------------------
-- 8. public.create_reaction_notifications — promote acting reactor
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

-- ----------------------------------------------------------------------------
-- 9. public.notify_document_content_change — 6-arg signature (drop 5-arg first)
-- ----------------------------------------------------------------------------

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
        union all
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
     -- One home for self-suppression: skips both editors and live passive occupants.
     where not (r.receiver_user_id = any (v_suppressed_ids))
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

revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    to service_role;

-- ----------------------------------------------------------------------------
-- 10. Privilege and overload assertion
-- ----------------------------------------------------------------------------

do $$
declare
    f regprocedure;
    v_overload_count int;
    bad text[] := '{}';
begin
    select count(*)
      into v_overload_count
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'notify_document_content_change';

    if v_overload_count <> 1 then
        bad := bad || ('expected exactly 1 notify_document_content_change overload, found ' || v_overload_count::text);
    end if;

    foreach f in array array[
        'public.join_workspace(character varying)'::regprocedure,
        'public.set_document_follow(character varying, boolean)'::regprocedure,
        'public.get_document_follow_state(character varying)'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon can still execute ' || f::text);
        end if;
        if not has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated cannot execute ' || f::text);
        end if;
    end loop;

    foreach f in array array[
        'public.notify_document_content_change(character varying, uuid[], uuid, uuid, text, uuid[])'::regprocedure,
        'public.apply_unsubscribe(uuid, text, character varying, jsonb)'::regprocedure,
        'public.compile_digest_emails()'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon can execute ' || f::text);
        end if;
        if has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated can execute ' || f::text);
        end if;
        if not has_function_privilege('service_role', f, 'EXECUTE') then
            bad := bad || ('service_role cannot execute ' || f::text);
        end if;
    end loop;

    if cardinality(bad) > 0 then
        raise exception 'Stage 5 follow_state migration grant/overload check failed: %', bad;
    end if;
end;
$$;

commit;
