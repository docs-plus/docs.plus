-- ============================================================================
-- Migration: v2.3.9 Stage 1 (#856) — Access Mirror, RLS, Prefs & Push Caps
-- ============================================================================
-- Purpose:
--   1. Add public.document_access.is_deleted and gate all four internal.*
--      policy primitives identically on trashed documents.
--   2. Restrict join_workspace channel enrolment to PUBLIC channels, tighten
--      workspace_members_select to own row, restrict notifications UPDATE to
--      readed_at (and active users), gate non-PUBLIC channels in
--      skip_unopenable_notification, and skip erased users in
--      notify_document_content_change.
--   3. Enforce strict allowlist and 4096-byte cap in
--      update_notification_preferences (silently stripping legacy
--      {"email_bounce_info": null} during rolling deploy before #857 webapp).
--   4. Fix messages.created_at default to now(), cap mentioned_user_ids at 20,
--      replace idx_messages_user_id with idx_messages_user_created_at, and add
--      authenticated-only 20 msg/min check_message_rate_limit trigger.
--   5. Harden push_subscriptions (null-safe https:// CHECK, 20 active devices
--      cap), rewrite internal.is_quiet_hours in plpgsql catching data_exception,
--      and consolidate enqueue_push_notification with explicit CASE allowlist,
--      message_id payload field, and 'docs.plus' sender fallback.
--
-- Safety:
--   Idempotent; safe to re-apply. Destructive cleanup deletes only invalid
--   non-https push_subscriptions rows that Web Push cannot deliver to anyway.
--   Paired with scripts/03-2, 05-0, 07-0, 07-4, 10-0, 10-func-notifications,
--   10-functions, 11-indexes, and 13-RLS.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. document_access.is_deleted and four identical internal.* policy primitives
-- ----------------------------------------------------------------------------

alter table public.document_access
    add column if not exists is_deleted boolean not null default false;

comment on table public.document_access is
'Private/deleted access mirror copied from Prisma by Hocuspocus with the service role. A missing row means public and live. Clients have no access.';

CREATE OR REPLACE FUNCTION internal.can_open_document(p_document_id varchar, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.document_access da
    WHERE da.document_id = p_document_id
      AND (
        da.is_deleted
        OR (
          da.is_private
          AND coalesce(da.owner_id = p_user_id, false) = false
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.can_open_document(varchar, uuid) IS
'False when the document is soft-deleted or is Private and the user is not its owner. Reads public.document_access.';

CREATE OR REPLACE FUNCTION internal.is_workspace_member(p_workspace_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = p_workspace_id
      AND member_id    = auth.uid()
      AND left_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.document_access da
    WHERE da.document_id = p_workspace_id
      AND (
        da.is_deleted
        OR (
          da.is_private
          AND coalesce(da.owner_id = auth.uid(), false) = false
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.is_workspace_member(varchar) IS
'Active workspace membership predicate for RLS policies. False on a trashed document or a Private document the caller does not own.';

CREATE OR REPLACE FUNCTION internal.is_channel_member(p_channel_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.channel_members cm
    JOIN public.channels c ON c.id = cm.channel_id
    WHERE cm.channel_id = p_channel_id
      AND cm.member_id  = auth.uid()
      AND cm.left_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.document_access da
        WHERE da.document_id = c.workspace_id
          AND (
            da.is_deleted
            OR (
              da.is_private
              AND coalesce(da.owner_id = auth.uid(), false) = false
            )
          )
      )
  );
$$;

COMMENT ON FUNCTION internal.is_channel_member(varchar) IS
'Active channel membership predicate for RLS policies. False on a trashed document or a Private document the caller does not own.';

CREATE OR REPLACE FUNCTION internal.can_read_channel(p_channel_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.channels c
    WHERE c.id = p_channel_id
      AND NOT EXISTS (
        SELECT 1 FROM public.document_access da
        WHERE da.document_id = c.workspace_id
          AND (
            da.is_deleted
            OR (
              da.is_private
              AND coalesce(da.owner_id = auth.uid(), false) = false
            )
          )
      )
      AND (
        c.type = 'PUBLIC'
        OR EXISTS (
          SELECT 1 FROM public.channel_members cm
          WHERE cm.channel_id = c.id
            AND cm.member_id  = auth.uid()
            AND cm.left_at IS NULL
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.can_read_channel(varchar) IS
'PUBLIC bypass + active channel membership; read-eligibility predicate. False on a trashed document or a Private document the caller does not own.';

-- ----------------------------------------------------------------------------
-- 2. Channel access, RLS, notifications column grant & receiver gates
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
        UPDATE public.workspace_members
        SET updated_at = timezone('utc', now())
        WHERE workspace_id = _workspace_id AND member_id = user_id;
        -- Return true if the user is already a member
        RETURN TRUE;
    END IF;

    -- Insert new workspace member record
    INSERT INTO public.workspace_members (workspace_id, member_id)
    VALUES (_workspace_id, user_id);

    -- For new workspace members, create channel_members entries for PUBLIC channels only.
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

REVOKE ALL ON FUNCTION public.join_workspace(VARCHAR(36)) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_workspace(VARCHAR(36)) TO authenticated, service_role;

DROP POLICY IF EXISTS workspace_members_select ON public.workspace_members;
CREATE POLICY workspace_members_select ON public.workspace_members
  FOR SELECT TO authenticated
  USING (member_id = (select auth.uid()));

GRANT SELECT ON public.notifications TO authenticated;
REVOKE UPDATE ON public.notifications FROM authenticated;
GRANT UPDATE (readed_at) ON public.notifications TO authenticated;

DROP POLICY IF EXISTS notifications_self_update ON public.notifications;
CREATE POLICY notifications_self_update ON public.notifications
  FOR UPDATE TO authenticated
  USING (
    receiver_user_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.users u
       WHERE u.id = (select auth.uid())
         AND u.deleted_at IS NULL
    )
  )
  WITH CHECK (
    receiver_user_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.users u
       WHERE u.id = (select auth.uid())
         AND u.deleted_at IS NULL
    )
  );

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
        select wm.member_id as receiver_user_id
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
        select p_only_user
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

revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text)
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text)
    to service_role;

-- ----------------------------------------------------------------------------
-- 3. Preference allowlist & 4096-byte cap
-- ----------------------------------------------------------------------------

create or replace function public.update_notification_preferences(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_clean_patch jsonb := p_patch;
    v_next jsonb;
    v_key text;
    v_value jsonb;
    v_ok boolean;
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
        raise exception 'patch_must_be_object' using errcode = '22023';
    end if;
    if octet_length(p_patch::text) > 4096 then
        raise exception 'patch_too_large' using errcode = '22023';
    end if;
    for v_key, v_value in select key, value from jsonb_each(p_patch) loop
        -- Legacy rolling-deploy shim: older webapp sends {"email_bounce_info": null}
        -- on Re-enable before #857's reenable_email_notifications() ships. Strip it
        -- silently instead of mutating email_bounce_info; reject any non-null value.
        if v_key = 'email_bounce_info' then
            if jsonb_typeof(v_value) = 'null' then
                v_clean_patch := v_clean_patch - 'email_bounce_info';
                continue;
            end if;
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
        if v_key not in (
            'push_enabled', 'push_mentions', 'push_replies', 'push_reactions', 'push_content_changes',
            'quiet_hours_enabled',
            'email_enabled', 'email_mentions', 'email_replies', 'email_reactions', 'email_content_changes',
            'email_frequency',
            'quiet_hours_start', 'quiet_hours_end', 'timezone'
        ) then
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
        -- Null clears an allowed key; the readers coalesce it.
        continue when jsonb_typeof(v_value) = 'null';
        v_ok := case
            when v_key in (
                'push_enabled', 'push_mentions', 'push_replies', 'push_reactions', 'push_content_changes',
                'quiet_hours_enabled',
                'email_enabled', 'email_mentions', 'email_replies', 'email_reactions', 'email_content_changes'
            ) then jsonb_typeof(v_value) = 'boolean'
            when v_key = 'email_frequency' then
                jsonb_typeof(v_value) = 'string'
                and v_value #>> '{}' in ('immediate', 'daily', 'weekly', 'never')
            when v_key in ('quiet_hours_start', 'quiet_hours_end', 'timezone') then jsonb_typeof(v_value) = 'string'
            else false
        end;
        -- Run the same cast the readers run, so we accept exactly what will not crash them.
        if v_ok and v_key in ('quiet_hours_start', 'quiet_hours_end', 'timezone') then
            begin
                if v_key = 'timezone' then
                    perform now() at time zone (v_value #>> '{}');
                else
                    perform (v_value #>> '{}')::time;
                end if;
            exception when data_exception then
                v_ok := false;
            end;
        end if;
        if not v_ok then
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
    end loop;
    update public.users
       set notification_preferences = notification_preferences || v_clean_patch
     where id = v_user_id
       and deleted_at is null  -- definer skips RLS; an erased account writes nothing (#579)
     returning notification_preferences into v_next;
    return v_next;
end;
$$;

revoke all on function public.update_notification_preferences(jsonb) from public, anon;
grant execute on function public.update_notification_preferences(jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Message rate cap, mention cap & messages index
-- ----------------------------------------------------------------------------

alter table public.messages
    alter column created_at set default now();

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

create index if not exists idx_messages_user_created_at
    on public.messages (user_id, created_at desc);

drop index if exists public.idx_messages_user_id;

create or replace function public.check_message_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.type = 'notification'
       or coalesce(nullif(current_setting('role', true), 'none'), session_user) <> 'authenticated'
    then
        return new;
    end if;

    if exists (
        select 1
          from public.messages
         where user_id = new.user_id
           and type is distinct from 'notification'
           and created_at > now() - interval '1 minute'
         order by created_at desc
         offset 19
         limit 1
    ) then
        raise exception 'rate_limit_exceeded' using errcode = '22023';
    end if;

    return new;
end;
$$;

revoke all on function public.check_message_rate_limit() from public, anon, authenticated;

drop trigger if exists check_message_rate_limit on public.messages;
create trigger check_message_rate_limit
    before insert on public.messages
    for each row
    when (new.type is distinct from 'notification' and current_user = 'authenticated')
    execute function public.check_message_rate_limit();

-- ----------------------------------------------------------------------------
-- 5. Stage 1 07-4 push SQL hardening
-- ----------------------------------------------------------------------------

-- Remove legacy rows without a valid https:// endpoint before adding CHECK.
delete from public.push_subscriptions
 where coalesce(push_credentials->>'endpoint', '') !~ '^https://';

alter table public.push_subscriptions
    drop constraint if exists push_subscriptions_endpoint_https;
alter table public.push_subscriptions
    add constraint push_subscriptions_endpoint_https
    check (coalesce(push_credentials->>'endpoint', '') ~ '^https://');

-- Shared half-open [start, end) quiet-hours evaluator (empty when start = end).
-- Returns the timestamptz when the active quiet window ends, or null outside quiet hours.
create or replace function internal.quiet_hours_end_at(
    p_prefs jsonb,
    p_at timestamptz default now()
)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
    v_quiet_enabled boolean := false;
    v_tz text;
    v_local timestamp;
    v_time time;
    v_start time;
    v_end time;
begin
    if p_prefs is null then
        return null;
    end if;

    begin
        v_quiet_enabled := coalesce((p_prefs->>'quiet_hours_enabled')::boolean, false);
    exception when data_exception then
        return null;
    end;

    if not v_quiet_enabled then
        return null;
    end if;

    v_tz := coalesce(nullif(p_prefs->>'timezone', ''), 'UTC');
    begin
        v_local := p_at at time zone v_tz;
    exception when data_exception then
        v_tz := 'UTC';
        v_local := p_at at time zone 'UTC';
    end;

    begin
        v_start := coalesce(nullif(p_prefs->>'quiet_hours_start', ''), '22:00')::time;
    exception when data_exception then
        v_start := '22:00'::time;
    end;

    begin
        v_end := coalesce(nullif(p_prefs->>'quiet_hours_end', ''), '08:00')::time;
    exception when data_exception then
        v_end := '08:00'::time;
    end;

    v_time := v_local::time;
    if (v_start < v_end and v_time >= v_start and v_time < v_end)
       or (v_start > v_end and (v_time >= v_start or v_time < v_end))
    then
        return (
            date_trunc('day', v_local) + v_end
            + case
                  when date_trunc('day', v_local) + v_end <= v_local
                  then interval '1 day'
                  else interval '0'
              end
        ) at time zone v_tz;
    end if;

    return null;
end;
$$;

revoke all on function internal.quiet_hours_end_at(jsonb, timestamptz) from public, anon, authenticated;

create or replace function internal.is_quiet_hours(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select coalesce(
        (select internal.quiet_hours_end_at(u.notification_preferences, now()) is not null
           from public.users u
          where u.id = p_user_id),
        false
    );
$$;

revoke all on function internal.is_quiet_hours(uuid) from public, anon, authenticated;

create or replace function public.enqueue_push_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_receiver_id uuid;
    v_sender_name text;
    v_sender_avatar text;
    v_prefs jsonb;
    v_status public.user_status;
    v_online_at timestamptz;
    v_deleted_at timestamptz;
    v_notify_type text;
    v_has_subscriptions boolean;
    v_action_url text;
begin
    v_receiver_id := new.receiver_user_id;

    -- Don't notify self
    if v_receiver_id = new.sender_user_id then
        return new;
    end if;

    -- Single receiver lookup: erasure, push_enabled, online lease, quiet hours, per-type prefs.
    select u.notification_preferences, u.status, u.online_at, u.deleted_at
      into v_prefs, v_status, v_online_at, v_deleted_at
      from public.users u
     where u.id = v_receiver_id;

    if not found or v_deleted_at is not null then
        return new;
    end if;

    -- Check if user has push enabled (default true)
    if not coalesce((v_prefs->>'push_enabled')::boolean, true) then
        return new;
    end if;

    -- Same online lease as internal.is_user_online: ONLINE and heartbeat < 2 minutes old.
    if v_status = 'ONLINE' and v_online_at is not null and v_online_at > now() - interval '2 minutes' then
        return new;
    end if;

    -- Half-open [start, end) quiet hours shared with email rollover.
    if internal.quiet_hours_end_at(v_prefs, now()) is not null then
        return new;
    end if;

    v_notify_type := new.type::text;

    -- Explicit allowlist: ungated notification categories do not push by accident.
    case v_notify_type
        when 'mention', 'channel_event' then
            if not coalesce((v_prefs->>'push_mentions')::boolean, true) then
                return new;
            end if;
        when 'reply' then
            if not coalesce((v_prefs->>'push_replies')::boolean, true) then
                return new;
            end if;
        when 'reaction' then
            if not coalesce((v_prefs->>'push_reactions')::boolean, false) then
                return new;
            end if;
        when 'content_change' then
            if not coalesce((v_prefs->>'push_content_changes')::boolean, false) then
                return new;
            end if;
        when 'message', 'system_alert' then
            null;
        else
            return new;
    end case;

    -- Check if user has any active push subscriptions
    select exists(
        select 1 from public.push_subscriptions
        where user_id = v_receiver_id and is_active = true
    ) into v_has_subscriptions;

    if not v_has_subscriptions then
        return new;
    end if;

    -- Get sender info (system / REST notifications have null sender_user_id)
    if new.sender_user_id is not null then
        select
            coalesce(full_name, username, 'Someone'),
            avatar_url
        into v_sender_name, v_sender_avatar
        from public.users
        where id = new.sender_user_id;
    end if;

    v_sender_name := coalesce(v_sender_name, 'docs.plus');

    -- Build action URL
    v_action_url := coalesce(new.action_url, '');

    perform pgmq.send(
        queue_name := 'push_notifications',
        msg := jsonb_build_object(
            'notification_id', new.id,
            'message_id', new.message_id,
            'user_id', v_receiver_id,
            'type', v_notify_type,
            'sender_name', v_sender_name,
            'sender_avatar', v_sender_avatar,
            'message_preview', coalesce(new.message_preview, ''),
            'action_url', v_action_url,
            'channel_id', new.channel_id,
            'enqueued_at', now()
        )
    );

    return new;
end;
$$;

revoke all on function public.enqueue_push_notification() from public, anon, authenticated;

create or replace function public.register_push_subscription(
    p_device_id text,
    p_device_name text,
    p_platform text,
    p_push_credentials jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_subscription_id uuid;
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;

    -- Definer skips the policy, so refuse an erased account first (#579).
    if exists (
        select 1
          from public.users u
         where u.id = v_user_id
           and u.deleted_at is not null
    ) then
        return null;
    end if;

    if coalesce(p_push_credentials->>'endpoint', '') !~ '^https://' then
        raise exception 'invalid_push_endpoint' using errcode = '22023';
    end if;

    insert into public.push_subscriptions (
        user_id, device_id, device_name, platform, push_credentials, is_active
    ) values (
        v_user_id, p_device_id, p_device_name, p_platform, p_push_credentials, true
    )
    on conflict (user_id, device_id) do update set
        device_name = excluded.device_name,
        platform = excluded.platform,
        push_credentials = excluded.push_credentials,
        is_active = true,
        failed_count = 0,
        last_error = null,
        updated_at = now()
    returning id into v_subscription_id;

    -- Cap active push devices at 20 per user; deactivate oldest beyond 20 (#856).
    update public.push_subscriptions
       set is_active = false,
           updated_at = now()
     where id in (
         select id
           from public.push_subscriptions
          where user_id = v_user_id
            and is_active = true
            and id <> v_subscription_id
          order by coalesce(last_used_at, updated_at, created_at) desc, created_at desc, id desc
          offset 19
     );

    return v_subscription_id;
end;
$$;

revoke all on function public.register_push_subscription(text, text, text, jsonb) from public, anon;
grant execute on function public.register_push_subscription(text, text, text, jsonb) to authenticated, service_role;

commit;
