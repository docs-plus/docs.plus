-- -----------------------------------------------------------------------------
-- Push Notifications Schema (pgmq Consumer Architecture)
-- -----------------------------------------------------------------------------
-- Production-ready push notification system using pgmq for reliability.
--
-- ARCHITECTURE (v2 - pgmq Consumer):
--   Database Trigger → pgmq queue → Backend Consumer → BullMQ → Web Push API
--
-- WHY pgmq INSTEAD OF pg_net?
--   ✅ Never lose messages (queue persists even if backend is down)
--   ✅ No exposed HTTP endpoint (security improvement)
--   ✅ Auto-retry built into queue semantics
--   ✅ Same pattern as document_views and message_counter (consistency)
--   ✅ $0 cost at any scale
--   ⚠️ 2-5 second delay (acceptable for push notifications)
--
-- MIGRATION FROM v1 (pg_net):
--   - Old trigger replaced with enqueue_push_notification
--   - Backend consumer polls queue every 2 seconds
--   - HTTP endpoint (/api/push/send) has been removed
--
-- DEPLOYMENT CHECKLIST:
--   1. Run this migration
--   2. Deploy backend with pgmq consumer
--   3. Verify queue is being consumed (check queue depth)
--   4. Remove pg_net dependency after 1 week of stable operation
--
-- @see docs/PUSH_NOTIFICATION_PGMQ.md for detailed architecture
-- -----------------------------------------------------------------------------

-- =============================================================================
-- 1. Create pgmq Queue for Push Notifications
-- =============================================================================
-- Queue stores notification events until backend consumes them

select from pgmq.create('push_notifications');

comment on table pgmq.q_push_notifications is
'Queue for push notification events. Consumed by hocuspocus.server backend.
Events are processed in order and archived after successful processing.';

-- =============================================================================
-- 2. Push Subscriptions Table
-- =============================================================================
-- Stores browser/device push subscription credentials per user

create table if not exists public.push_subscriptions (
    id uuid default gen_random_uuid() primary key,
    user_id uuid not null references public.users(id) on delete cascade,
    device_id text not null,
    device_name text,
    platform text check (platform in ('web', 'ios', 'android', 'desktop')),
    push_credentials jsonb not null,
    is_active boolean default true not null,
    failed_count int default 0 not null,
    last_error text,
    last_used_at timestamptz,
    created_at timestamptz default now() not null,
    updated_at timestamptz default now() not null,

    constraint unique_user_device unique (user_id, device_id),
    constraint push_subscriptions_endpoint_https check (coalesce(push_credentials->>'endpoint', '') ~ '^https://')
);

create index if not exists idx_push_subscriptions_user_active
    on public.push_subscriptions(user_id)
    where is_active = true;

create index if not exists idx_push_subscriptions_cleanup
    on public.push_subscriptions(is_active, failed_count)
    where is_active = false or failed_count > 3;

alter table public.push_subscriptions enable row level security;

-- FOR ALL with no WITH CHECK reuses USING for INSERT, so an erased account
-- (users.deleted_at set) can neither read nor write a row with its live token (#579).
drop policy if exists "Users can manage own subscriptions" on public.push_subscriptions;
create policy "Users can manage own subscriptions" on public.push_subscriptions
    for all using (
        (select auth.uid()) = user_id
        and exists (
            select 1
              from public.users u
             where u.id = (select auth.uid())
               and u.deleted_at is null
        )
    );

comment on table public.push_subscriptions is
'Browser/device push notification subscriptions per user';

-- Updated_at trigger
create or replace function update_push_subscriptions_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

drop trigger if exists trigger_push_subscriptions_updated_at on public.push_subscriptions;
create trigger trigger_push_subscriptions_updated_at
    before update on public.push_subscriptions
    for each row execute function update_push_subscriptions_updated_at();


-- =============================================================================
-- 3. Helper Functions
-- =============================================================================

-- Check if user has push notifications enabled
create or replace function internal.is_push_enabled(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select coalesce(
        (notification_preferences->>'push_enabled')::boolean,
        true  -- Default to enabled
    )
    from public.users
    where id = p_user_id;
$$;

-- Get user's notification preferences
create or replace function internal.get_push_preferences(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
    select notification_preferences
    from public.users
    where id = p_user_id;
$$;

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

-- Check if current time is within user's quiet hours (delegates to shared half-open helper).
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

-- Same rule as internal.is_user_online in 10-1-func-users.sql. Seed runs 10-1 later, so its body wins. Edit both.
create or replace function internal.is_user_online(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select exists (
        select 1
        from public.users
        where id = p_user_id
        and status = 'ONLINE'
        and online_at > now() - interval '2 minutes'
    );
$$;

-- Only definer code and the service role call these helpers (#469).
revoke all on function internal.is_push_enabled(uuid) from public, anon, authenticated;
revoke all on function internal.get_push_preferences(uuid) from public, anon, authenticated;
revoke all on function internal.quiet_hours_end_at(jsonb, timestamptz) from public, anon, authenticated;
revoke all on function internal.is_quiet_hours(uuid) from public, anon, authenticated;
revoke all on function internal.is_user_online(uuid) from public, anon, authenticated;


-- =============================================================================
-- 4. Enqueue Push Notification (replaces pg_net HTTP call)
-- =============================================================================
-- Trigger function that enqueues notification to pgmq instead of HTTP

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

    -- =========================================================================
    -- ENQUEUE TO pgmq (instead of pg_net HTTP call)
    -- Backend consumer will process this and send via Web Push API
    -- =========================================================================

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

comment on function public.enqueue_push_notification() is
'Enqueues push notification to pgmq queue for backend consumption.
Replaces pg_net HTTP approach for better reliability and security.';

-- Drop old trigger and create new one
drop trigger if exists trigger_send_push_notification on public.notifications;
drop trigger if exists trigger_enqueue_push_notification on public.notifications;
create trigger trigger_enqueue_push_notification
    after insert on public.notifications
    for each row execute function public.enqueue_push_notification();


-- =============================================================================
-- 5. Consumer RPC Functions (called by backend)
-- =============================================================================
-- Backend calls this RPC to read and process queue messages

drop function if exists public.consume_push_queue(int, int);

create or replace function public.consume_push_queue(
    p_batch_size int default 50,
    p_visibility_timeout int default 30
)
returns table (
    msg_id bigint,
    read_ct integer,
    payload jsonb,
    enqueued_at timestamptz
)
language sql
security definer
set search_path = public
as $$
    select
        m.msg_id,
        m.read_ct,
        m.message as payload,
        m.enqueued_at
    from pgmq.read(
        queue_name := 'push_notifications',
        vt := p_visibility_timeout,
        qty := p_batch_size
    ) m;
$$;

comment on function public.consume_push_queue(int, int) is
'Reads push notification messages from pgmq queue including read_ct for poison-message caps.
Called by backend consumer service. Returns batch of messages with visibility timeout.';

-- Service role only (the backend uses the service key).
revoke all on function public.consume_push_queue(int, int) from public, anon, authenticated;
grant execute on function public.consume_push_queue(int, int) to service_role;


-- Acknowledge processed message (delete from queue so archive does not grow unbounded)
create or replace function public.ack_push_message(p_msg_id bigint)
returns boolean
language sql
security definer
set search_path = public
as $$
    select pgmq.delete('push_notifications', p_msg_id);
$$;

comment on function public.ack_push_message(bigint) is
'Acknowledges a push notification message was processed successfully and deletes it from the queue.';

revoke all on function public.ack_push_message(bigint) from public, anon, authenticated;
grant execute on function public.ack_push_message(bigint) to service_role;


-- Atomic strike counter for push delivery failures (#859).
-- Increments failed_count, saves truncated last_error, and flips is_active = false at >= 5
-- in one locked UPDATE so concurrent sends cannot race lost increments or double-count metrics.
create or replace function public.record_push_subscription_failure(
    p_subscription_id uuid,
    p_error text
)
returns table (
    failed_count int,
    is_active boolean,
    deactivated boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_was_active boolean;
    v_failed_count int;
    v_is_active boolean;
begin
    select ps.is_active
      into v_was_active
      from public.push_subscriptions ps
     where ps.id = p_subscription_id
       for update;

    if not found then
        return;
    end if;

    update public.push_subscriptions ps
       set failed_count = ps.failed_count + 1,
           last_error = left(coalesce(p_error, ''), 500),
           is_active = case when ps.failed_count + 1 >= 5 then false else ps.is_active end,
           updated_at = now()
     where ps.id = p_subscription_id
    returning ps.failed_count, ps.is_active
         into v_failed_count, v_is_active;

    return query select v_failed_count, v_is_active, (v_was_active and not v_is_active);
end;
$$;

comment on function public.record_push_subscription_failure(uuid, text) is
'Atomically increments failed_count, stores truncated last_error, and deactivates a push subscription at >= 5 failures. Service role only.';

revoke all on function public.record_push_subscription_failure(uuid, text) from public, anon, authenticated;
grant execute on function public.record_push_subscription_failure(uuid, text) to service_role;


-- =============================================================================
-- 6. Subscription Management Functions
-- =============================================================================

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

comment on function public.register_push_subscription(text, text, text, jsonb) is
'Registers or updates a push subscription for the current user.';


create or replace function public.unregister_push_subscription(p_device_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.push_subscriptions
    set is_active = false, updated_at = now()
    where user_id = auth.uid() and device_id = p_device_id;

    return found;
end;
$$;

comment on function public.unregister_push_subscription(text) is
'Deactivates a push subscription for the current user.';

revoke all on function public.register_push_subscription(text, text, text, jsonb) from public, anon;
revoke all on function public.unregister_push_subscription(text) from public, anon;
grant execute on function public.register_push_subscription(text, text, text, jsonb) to authenticated, service_role;
grant execute on function public.unregister_push_subscription(text) to authenticated, service_role;


-- =============================================================================
-- 7. Admin/Monitoring Functions
-- =============================================================================

-- 7a. Push queue stats (pipeline health via pgmq.metrics — no archive table scan)
create or replace function public.get_push_queue_stats()
returns jsonb
language sql
security definer
set search_path = public
as $$
    with queue_metrics as (
        select
            coalesce(queue_length, 0) as queue_length,
            coalesce(oldest_msg_age_sec, 0) as oldest_msg_age_sec,
            coalesce(total_messages, 0) as total_messages
        from pgmq.metrics('push_notifications')
    ),
    subscription_stats as (
        select
            count(*) filter (where is_active) as active_subscriptions,
            count(*) filter (where not is_active) as inactive_subscriptions,
            count(*) filter (where failed_count > 0 or last_error is not null) as failed_subscriptions,
            max(last_used_at) as last_push_sent
        from public.push_subscriptions
    )
    select jsonb_build_object(
        'queue_length', coalesce((select queue_length from queue_metrics), 0),
        'oldest_message_age_seconds', coalesce((select oldest_msg_age_sec from queue_metrics), 0),
        'active_subscriptions', coalesce(s.active_subscriptions, 0),
        'inactive_subscriptions', coalesce(s.inactive_subscriptions, 0),
        'failed_subscriptions', coalesce(s.failed_subscriptions, 0),
        'messages_processed', greatest(
            coalesce((select total_messages from queue_metrics), 0)
            - coalesce((select queue_length from queue_metrics), 0),
            0
        ),
        'last_push_sent', s.last_push_sent,
        'consumer_status', case
            when coalesce((select queue_length from queue_metrics), 0) = 0 then 'idle'
            when coalesce((select queue_length from queue_metrics), 0) < 100 then 'healthy'
            when coalesce((select queue_length from queue_metrics), 0) < 1000 then 'backlog'
            else 'critical'
        end
    )
    from subscription_stats s;
$$;

comment on function public.get_push_queue_stats() is
'Returns push notification system health including queue status, archive stats, and subscription stats.';

-- Admin-only: queue depth + global subscription stats are not for any
-- authenticated user. Admin gating happens at the Hocuspocus controller
-- (service_role key); revoke the default public grant so the explicit
-- service_role grant is exclusive.
revoke execute on function public.get_push_queue_stats() from public, anon, authenticated;
grant  execute on function public.get_push_queue_stats() to service_role;


-- 7c. Admin: recent push activity across all users (bypasses RLS)
create or replace function public.admin_get_recent_push_activity(p_limit int default 10)
returns table (
    id uuid,
    user_id uuid,
    username text,
    device_name text,
    platform text,
    is_active boolean,
    failed_count int,
    last_error text,
    last_used_at timestamptz,
    created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_admin(auth.uid()) then
        raise exception 'Access denied: user is not an admin.';
    end if;

    return query
    select
        ps.id,
        ps.user_id,
        u.username,
        ps.device_name,
        ps.platform,
        ps.is_active,
        ps.failed_count,
        ps.last_error,
        ps.last_used_at,
        ps.created_at
    from public.push_subscriptions ps
    join public.users u on ps.user_id = u.id
    where ps.is_active = true
    order by ps.last_used_at desc nulls last
    limit p_limit;
end;
$$;

comment on function public.admin_get_recent_push_activity(int) is
'Returns recent push subscription activity across all users. Admin-only, bypasses RLS.';

revoke execute on function public.admin_get_recent_push_activity(int) from public, anon;
grant execute on function public.admin_get_recent_push_activity(int) to authenticated;


-- 7d. Admin: failed push subscriptions across all users (bypasses RLS)
create or replace function public.admin_get_failed_push_subs(p_limit int default 10)
returns table (
    id uuid,
    user_id uuid,
    username text,
    device_name text,
    platform text,
    is_active boolean,
    failed_count int,
    last_error text,
    last_used_at timestamptz,
    created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_admin(auth.uid()) then
        raise exception 'Access denied: user is not an admin.';
    end if;

    return query
    select
        ps.id,
        ps.user_id,
        u.username,
        ps.device_name,
        ps.platform,
        ps.is_active,
        ps.failed_count,
        ps.last_error,
        ps.last_used_at,
        ps.created_at
    from public.push_subscriptions ps
    join public.users u on ps.user_id = u.id
    where ps.failed_count > 0 or ps.last_error is not null
    order by ps.failed_count desc, ps.updated_at desc
    limit p_limit;
end;
$$;

comment on function public.admin_get_failed_push_subs(int) is
'Returns failed push subscriptions across all users. Admin-only, bypasses RLS.';

revoke execute on function public.admin_get_failed_push_subs(int) from public, anon;
grant execute on function public.admin_get_failed_push_subs(int) to authenticated;


-- 7e. All-queue pgmq metrics (push + email) for the observability exporter
create or replace function public.get_pgmq_queue_metrics()
returns table (
    queue_name text,
    queue_length bigint,
    oldest_msg_age_sec integer,
    total_messages bigint
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
    return query
    select
        m.queue_name,
        m.queue_length,
        m.oldest_msg_age_sec,
        m.total_messages
    from pgmq.metrics_all() m;
end;
$$;

comment on function public.get_pgmq_queue_metrics() is
'Returns per-queue pgmq depth, oldest message age, and lifetime message count for monitoring.';

-- Queue depth is infrastructure state, not user data. Admin gating happens at
-- the Hocuspocus controller (service_role key); revoke the default public
-- grant so the explicit service_role grant is exclusive.
revoke execute on function public.get_pgmq_queue_metrics() from public, anon, authenticated;
grant  execute on function public.get_pgmq_queue_metrics() to service_role;


-- =============================================================================
-- 8. Cleanup Stale Subscriptions (pg_cron job)
-- =============================================================================

create or replace function internal.cleanup_push_subscriptions()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
    v_deleted int;
begin
    -- Deactivate subscriptions that have failed too many times
    update public.push_subscriptions
    set is_active = false
    where is_active = true and failed_count >= 5;

    -- Delete very old inactive subscriptions
    delete from public.push_subscriptions
    where is_active = false
    and updated_at < now() - interval '30 days';

    get diagnostics v_deleted = row_count;

    -- Prune legacy archived push messages so pgmq.a_push_notifications stays bounded
    delete from pgmq.a_push_notifications
    where archived_at < now() - interval '30 days';

    return v_deleted;
end;
$$;

comment on function internal.cleanup_push_subscriptions() is
'Cleans up stale push subscriptions. Run via pg_cron daily.';

revoke all on function internal.cleanup_push_subscriptions() from public, anon, authenticated;
grant execute on function internal.cleanup_push_subscriptions() to service_role;


-- =============================================================================
-- 9. Drop Deprecated Functions (from pg_net architecture)
-- =============================================================================
-- These functions are no longer needed with pgmq Consumer architecture

drop function if exists public.send_push_notification() cascade;
drop function if exists internal.get_push_config() cascade;
drop function if exists public.set_push_config(text, text) cascade;

-- Prod-only leftovers that no repo file creates (#320). Schema public only:
-- internal.cleanup_push_subscriptions() runs the live cron job and must stay.
-- No CASCADE: a dependent object must stop this, not vanish with it.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array['cleanup_push_subscriptions',
        'get_push_notification_stats','get_push_subscriptions',
        'reset_workspace_unread_counts'])
  loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;

drop table if exists public."PushSentLog";


-- =============================================================================
-- 10. Enable Realtime for Notification Tables
-- =============================================================================
-- NOTE: `notifications` is delivered to clients via the per-user broadcast
-- trigger in 07-3-notification-broadcast.sql (`realtime.send` -> topic
-- `notifications:<user_id>`). Do not also add it to `supabase_realtime`;
-- that double-fans every notification through both postgres_changes and
-- broadcast. Drop it defensively here in case an earlier run added it.

do $$
begin
    if exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and tablename = 'notifications'
    ) then
        alter publication supabase_realtime drop table notifications;
    end if;

    -- No client subscribes to push_subscriptions over Realtime.
    if exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and tablename = 'push_subscriptions'
    ) then
        alter publication supabase_realtime drop table push_subscriptions;
    end if;
end $$;

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run). supabase_admin-owned functions
-- (enqueue_push_notification, consume_push_queue) are pinned by
-- 29-lint-hardening.sql under the appropriate role context.
-- ============================================================
ALTER FUNCTION public.update_push_subscriptions_updated_at() SET search_path = public;
ALTER FUNCTION public.ack_push_message(p_msg_id bigint) SET search_path = public;
ALTER FUNCTION public.register_push_subscription(p_device_id text, p_device_name text, p_platform text, p_push_credentials jsonb) SET search_path = public;
ALTER FUNCTION public.unregister_push_subscription(p_device_id text) SET search_path = public;
ALTER FUNCTION public.get_push_queue_stats() SET search_path = public;
ALTER FUNCTION public.admin_get_recent_push_activity(p_limit integer) SET search_path = public;
ALTER FUNCTION public.admin_get_failed_push_subs(p_limit integer) SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.update_push_subscriptions_updated_at() SECURITY DEFINER;
