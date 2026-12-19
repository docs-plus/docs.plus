-- Notification pipeline:
--   07-0  this file — notifications table & enums
--   07-1  notification read RPCs (used by FE)
--   07-3  in-app realtime broadcast (private topic per user)
--   07-4  web-push PGMQ producer (consumer in hocuspocus.server)
--   07-5  email PGMQ producer (consumer in hocuspocus.server)
-- Fan-out triggers live in 10-func-notifications.sql.

create table public.notifications (
    id                  uuid default uuid_generate_v4() not null primary key,
    type                notification_category not null, -- Type of the notification (e.g., message, invite, mention).
    sender_user_id      uuid references public.users(id) on delete set null, -- ID of the user who sent the notification (if applicable).
    receiver_user_id    uuid not null references public.users(id) on delete cascade, -- The ID of the user who will receive the notification.
    message_id          uuid references public.messages(id) on delete cascade,  -- ID of the associated message, if the notification is message-related.
    channel_id          varchar(36) references public.channels(id) on delete cascade, -- ID of the associated channel, if the notification is channel-related.
    message_preview     text, -- Preview of the content related to the notification (if applicable).
    created_at          timestamp with time zone default timezone('utc', now()) not null, -- Timestamp when the notification was created.
    readed_at           timestamp with time zone, -- Timestamp when the notification was marked as read by the user.
    action_url          text, -- URL or deep link to direct the user to a specific page or action in the application.
    baseline_at         timestamp with time zone -- Immutable comparison baseline (member's last_connection_closed_at at fan-out time) for content_change notifications.
);

comment on table public.notifications is 'Table to store and manage notifications for various user interactions and activities within the application.';

-- Column comments for better documentation
comment on column public.notifications.id is 'Unique identifier for the notification';
comment on column public.notifications.type is 'Category of notification based on its purpose and context';
comment on column public.notifications.sender_user_id is 'Reference to the user who triggered the notification, if applicable';
comment on column public.notifications.receiver_user_id is 'Reference to the user who should receive this notification';
comment on column public.notifications.message_id is 'Reference to the associated message, if this notification is message-related';
comment on column public.notifications.channel_id is 'Reference to the associated channel, if this notification is channel-related';
comment on column public.notifications.message_preview is 'Short preview of the relevant content for display in notifications';
comment on column public.notifications.created_at is 'Timestamp when this notification was created';
comment on column public.notifications.readed_at is 'Timestamp when the user viewed/read this notification, null if unread';
comment on column public.notifications.action_url is 'Link to navigate to the relevant content when the notification is clicked';
comment on column public.notifications.baseline_at is 'Immutable comparison baseline frozen from workspace_members.last_connection_closed_at when a content_change notification is inserted; null for other notification types or when the recipient had no prior Last left timestamp';

-- update_notification_preferences — partial JSONB merge into
-- public.users.notification_preferences. Collapses per-toggle PATCHes into
-- one debounced RPC. `||` is last-write-wins across tabs and devices; the
-- users_profile_changed trigger then tells the owner's other clients.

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
            'quiet_hours_start', 'quiet_hours_end', 'timezone',
            'show_ai_labels', 'mask_ai_app_name'
        ) then
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
        -- Null clears an allowed key; the readers coalesce it.
        continue when jsonb_typeof(v_value) = 'null';
        v_ok := case
            when v_key in (
                'push_enabled', 'push_mentions', 'push_replies', 'push_reactions', 'push_content_changes',
                'quiet_hours_enabled',
                'email_enabled', 'email_mentions', 'email_replies', 'email_reactions', 'email_content_changes',
                'show_ai_labels', 'mask_ai_app_name'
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

-- get_notification_preferences — the owner's only read path. The column has
-- no client SELECT grant, because users_select lets anyone read any row.

create or replace function public.get_notification_preferences()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    return (select notification_preferences from public.users where id = v_user_id);
end;
$$;

revoke all on function public.get_notification_preferences() from public, anon;
grant execute on function public.get_notification_preferences() to authenticated;
