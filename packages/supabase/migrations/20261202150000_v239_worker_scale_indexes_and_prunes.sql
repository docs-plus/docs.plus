-- ============================================================================
-- Migration: v2.3.9 Stage 2 (#859) — Worker Scale, HOT Indexes & Daily Prunes
-- ============================================================================
-- Purpose:
--   1. Return read_ct from consume_push_queue and consume_email_queue so pgmq
--      consumers can enforce maxReadCount caps; add atomic
--      public.record_push_subscription_failure(uuid, text) (service_role only).
--   2. Swap to HOT-safe, net-smaller indexes on email_queue, channel_members,
--      notifications (covering partial unread index + BRIN created_at), and
--      messages.
--   3. Fix cleanup_email_queue (expire 24h stale processing rows, prune 30d
--      failed rows in batches), batch compile_digest_emails (LIMIT 500 users
--      every 5 minutes + batched read-digest pre-pass), reschedule
--      cleanup-push-subscriptions to daily, and add 4 batched daily
--      internal.prune_* pg_cron helpers (revoked from all API roles).
--   4. Add OPERATOR and TRANSIENT buckets to get_email_failure_summary() and
--      rewrite get_workspace_notifications() as SECURITY DEFINER pinned to
--      auth.uid() with LEFT JOIN channels, workspace/heading context, and
--      inline channel/document access checks.
--
-- Safety:
--   Idempotent; safe to re-apply. Uses DROP FUNCTION IF EXISTS before changing
--   RETURNS TABLE / default parameter signatures, re-applying all grants.
--   Paired with scripts/07-1, 07-4, 07-5, 11-indexes, 16-cron-jobs, and 27.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. pgmq read_ct consumers & atomic push subscription failure strike RPC
-- ----------------------------------------------------------------------------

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

revoke all on function public.consume_push_queue(int, int) from public, anon, authenticated;
grant execute on function public.consume_push_queue(int, int) to service_role;


drop function if exists public.consume_email_queue(int, int);

create or replace function public.consume_email_queue(
    p_batch_size int default 50,
    p_visibility_timeout int default 60
)
returns table (
    msg_id bigint,
    read_ct integer,
    payload jsonb,
    enqueued_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
    return query
    select
        m.msg_id,
        m.read_ct,
        m.message as payload,
        m.enqueued_at
    from pgmq.read('email_notifications_queue', p_visibility_timeout, p_batch_size) m;
end;
$$;

comment on function public.consume_email_queue(int, int) is
'Reads email messages from pgmq queue including read_ct for poison-message caps. Called by backend consumer.';

revoke all on function public.consume_email_queue(integer, integer) from public, anon, authenticated;
grant execute on function public.consume_email_queue(integer, integer) to service_role;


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


-- ----------------------------------------------------------------------------
-- 2. HOT-safe Supabase indexes (email_queue, channel_members, notifications, messages)
-- ----------------------------------------------------------------------------

-- email_queue indexes: FK cascade coverage, composite pending schedule, retention, user rate-limit
create index if not exists idx_email_queue_notification_id
    on public.email_queue(notification_id);

create index if not exists idx_email_queue_pending_type_sched
    on public.email_queue(email_type, scheduled_for)
    where status = 'pending';

-- Superseded by idx_email_queue_pending_type_sched
drop index if exists public.idx_email_queue_pending;

create index if not exists idx_email_queue_status_created
    on public.email_queue(status, created_at);

create index if not exists idx_email_queue_user_sent_immediate
    on public.email_queue(user_id, sent_at desc)
    where status = 'sent' and email_type = 'immediate';

-- Drop HOT-breaking last_read_seq index and redundant / low-cardinality indexes
drop index if exists public.idx_channel_members_channel_member_lastread;
drop index if exists public.idx_notifications_receiver_user_id;
drop index if exists public.idx_notifications_type;
drop index if exists public.idx_notifications_receiver_readed;
drop index if exists public.idx_messages_type;

-- Covering partial unread index for bell counts and paginated unread lists
create index if not exists idx_notifications_receiver_unread_cover
    on public.notifications (receiver_user_id, created_at desc)
    include (type, channel_id)
    where readed_at is null;

-- Replace B-tree created_at index on notifications with compact BRIN for retention prunes
drop index if exists public.idx_notifications_created_at;

create index if not exists idx_notifications_created_at_brin
    on public.notifications using brin (created_at);


-- ----------------------------------------------------------------------------
-- 3. Cron scaling (compile_digest_emails, cleanup_email_queue) & daily prunes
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
                 and wm.content_email_muted_at is not null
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
                       and wm.content_email_muted_at is not null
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
'Compiles pending digest notifications per user (up to 500 users per 5-min run, with batched already-read pre-pass) into a single pgmq message. Run via pg_cron.';

revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant  execute on function public.compile_digest_emails() to service_role;


create or replace function public.cleanup_email_queue()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_loops integer := 0;
begin
    -- Expire rows stuck in processing > 24h past both creation and scheduled time
    -- (guarding scheduled_for avoids expiring freshly-compiled weekly digests).
    update public.email_queue
    set status = 'failed',
        error_message = coalesce(nullif(error_message, ''), 'Processing timed out after 24 hours')
    where status = 'processing'
      and created_at < now() - interval '24 hours'
      and scheduled_for < now() - interval '24 hours';

    -- Prune terminal rows (sent, skipped, failed) older than 30 days in bounded batches.
    loop
        with doomed as (
            select id
              from public.email_queue
             where status in ('sent', 'skipped', 'failed')
               and created_at < now() - interval '30 days'
             limit 5000
        )
        delete from public.email_queue eq
         using doomed d
         where eq.id = d.id;

        get diagnostics v_batch = row_count;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;
end;
$$;

revoke execute on function public.cleanup_email_queue() from public, anon, authenticated;
grant  execute on function public.cleanup_email_queue() to service_role;

comment on function internal.cleanup_push_subscriptions() is
'Cleans up stale push subscriptions. Run via pg_cron daily.';


-- Batched daily bloat prunes (pg_cron runs as postgres; revoke from all API roles)
create or replace function internal.prune_read_notifications()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_prev_suppress text;
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    v_prev_suppress := current_setting('app.suppress_notification_broadcast', true);
    perform set_config('app.suppress_notification_broadcast', 'on', true);

    loop
        with doomed as (
            select id
              from public.notifications
             where readed_at is not null
               and created_at < now() - interval '90 days'
             limit 5000
        )
        delete from public.notifications n
         using doomed d
         where n.id = d.id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    perform set_config('app.suppress_notification_broadcast', coalesce(v_prev_suppress, ''), true);
    return v_total;
end;
$$;

comment on function internal.prune_read_notifications() is
'Prunes read notifications older than 90 days in bounded batches while suppressing realtime broadcasts. Run daily via pg_cron.';

revoke all on function internal.prune_read_notifications() from public, anon, authenticated, service_role;


create or replace function internal.prune_email_bounces()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    loop
        with doomed as (
            select id
              from public.email_bounces
             where (bounce_type = 'soft' and created_at < now() - interval '90 days')
                or (bounce_type in ('hard', 'complaint') and created_at < now() - interval '365 days')
             limit 5000
        )
        delete from public.email_bounces eb
         using doomed d
         where eb.id = d.id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    return v_total;
end;
$$;

comment on function internal.prune_email_bounces() is
'Prunes email_bounces in bounded batches (90 days for soft bounces, 365 days for hard bounces and complaints). Run daily via pg_cron.';

revoke all on function internal.prune_email_bounces() from public, anon, authenticated, service_role;


create or replace function internal.prune_stale_push_subscriptions()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    loop
        with doomed as (
            select id
              from public.push_subscriptions
             where is_active = true
               and coalesce(last_used_at, updated_at, created_at) < now() - interval '180 days'
             limit 5000
        )
        delete from public.push_subscriptions ps
         using doomed d
         where ps.id = d.id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    return v_total;
end;
$$;

comment on function internal.prune_stale_push_subscriptions() is
'Prunes stale active push_subscriptions unused and unrefreshed for more than 180 days in bounded batches. Run daily via pg_cron.';

revoke all on function internal.prune_stale_push_subscriptions() from public, anon, authenticated, service_role;


create or replace function internal.prune_document_views_archive()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    if to_regclass('pgmq.a_document_views') is null then
        return 0;
    end if;

    loop
        with doomed as (
            select msg_id
              from pgmq.a_document_views
             where archived_at < now() - interval '30 days'
             limit 5000
        )
        delete from pgmq.a_document_views a
         using doomed d
         where a.msg_id = d.msg_id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    return v_total;
end;
$$;

comment on function internal.prune_document_views_archive() is
'Prunes pgmq.a_document_views archive rows older than 30 days in bounded batches. Run daily via pg_cron.';

revoke all on function internal.prune_document_views_archive() from public, anon, authenticated, service_role;


-- Reschedule digest + push cleanup and register daily bloat prunes (upsert preserves jobid)
do $$
begin
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
        perform cron.schedule(
            'compile_digest_emails',
            '*/5 * * * *',
            'select public.compile_digest_emails();'
        );
        perform cron.schedule(
            'cleanup-push-subscriptions',
            '0 4 * * *',
            'select internal.cleanup_push_subscriptions();'
        );
        perform cron.schedule(
            'prune-read-notifications',
            '10 4 * * *',
            'select internal.prune_read_notifications();'
        );
        perform cron.schedule(
            'prune-email-bounces',
            '20 4 * * *',
            'select internal.prune_email_bounces();'
        );
        perform cron.schedule(
            'prune-stale-push-subscriptions',
            '25 4 * * *',
            'select internal.prune_stale_push_subscriptions();'
        );
        perform cron.schedule(
            'prune-document-views-archive',
            '30 4 * * *',
            'select internal.prune_document_views_archive();'
        );
    end if;
end;
$$;


-- ----------------------------------------------------------------------------
-- 4. Email failure summary buckets & SECURITY DEFINER get_workspace_notifications
-- ----------------------------------------------------------------------------

create or replace function public.get_email_failure_summary()
returns table (
  source text,
  error_category text,
  failure_count bigint,
  affected_users bigint,
  last_failure_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
  select
    'queue' as source,
    case
      when eq.error_message ilike '%bounce%hard%' or eq.error_message ilike '%invalid%email%' then 'HARD_BOUNCE'
      when eq.error_message ilike '%bounce%soft%' or eq.error_message ilike '%mailbox%full%' then 'SOFT_BOUNCE'
      when eq.error_message ilike '%spam%' or eq.error_message ilike '%complaint%' then 'SPAM_COMPLAINT'
      when eq.error_message ilike '%rate%' or eq.error_message ilike '%limit%' then 'RATE_LIMITED'
      when eq.error_message ilike '%timeout%' or eq.error_message ilike '%timed out%' then 'TIMEOUT'
      when eq.error_message ilike '%operator failure%' or eq.error_message ilike '%eauth%' or eq.error_message ilike '%not configured%' then 'OPERATOR'
      when eq.error_message ilike '%permanent failure%' then 'PERMANENT_FAILURE'
      when eq.error_message ilike '%transient failure%' or eq.error_message ilike '%stalled%' then 'TRANSIENT'
      else 'OTHER'
    end as error_category,
    count(*) as failure_count,
    count(distinct eq.user_id) as affected_users,
    max(eq.created_at) as last_failure_at
  from public.email_queue eq
  where eq.status = 'failed'
  group by 1, 2

  union all

  select
    'bounce' as source,
    upper(eb.bounce_type) as error_category,
    count(*) as failure_count,
    count(distinct u.id) as affected_users,
    max(eb.created_at) as last_failure_at
  from public.email_bounces eb
  left join public.users u on lower(u.email) = lower(eb.email)
  group by 1, 2

  order by failure_count desc;
$$;

revoke all on function public.get_email_failure_summary() from public, anon, authenticated;
grant execute on function public.get_email_failure_summary() to service_role;


create or replace function internal.classify_push_platform(p_platform text, p_endpoint text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when nullif(trim(coalesce(p_platform, '')), '') is not null then lower(trim(p_platform))
    when p_endpoint ilike '%web.push.apple.com%' then 'ios'
    else 'web'
  end;
$$;

revoke all on function internal.classify_push_platform(text, text) from public, anon, authenticated;


create or replace function public.disable_failed_subscriptions(
  p_min_failures integer default 5,
  p_error_pattern text default '%',
  p_subscription_ids uuid[] default null
)
returns table (
  disabled_count integer,
  subscription_ids uuid[]
)
language sql
security definer
set search_path = public
as $$
  with updated as (
    update public.push_subscriptions
    set is_active = false, updated_at = now()
    where is_active = true
      and case
        when p_subscription_ids is not null and array_length(p_subscription_ids, 1) > 0 then
          id = any(p_subscription_ids)
        else
          failed_count >= p_min_failures
          and (p_error_pattern = '%' or last_error ilike p_error_pattern)
      end
    returning id
  )
  select
    count(*)::integer as disabled_count,
    coalesce(array_agg(id), array[]::uuid[]) as subscription_ids
  from updated;
$$;

revoke all on function public.disable_failed_subscriptions(integer, text, uuid[]) from public, anon, authenticated;
grant execute on function public.disable_failed_subscriptions(integer, text, uuid[]) to service_role;


drop function if exists public.get_workspace_notifications(uuid, varchar, int, int, boolean);

create or replace function public.get_workspace_notifications(
  p_user_id uuid default null,
  p_workspace_id varchar default null,
  p_limit int default 10,
  p_offset int default 0,
  p_is_read boolean default true
)
returns setof json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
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
      'sender', json_build_object(
        'id', u.id,
        'avatar_updated_at', u.avatar_updated_at,
        'avatar_url', u.avatar_url,
        'display_name', u.display_name,
        'full_name', u.full_name,
        'username', u.username
      )
    )
    from public.notifications n
    left join public.channels c on c.id = n.channel_id
    left join public.users u on n.sender_user_id = u.id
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
            (c.type = 'PUBLIC' and internal.can_open_document(c.workspace_id, v_uid))
            or internal.can_read_channel(c.id)
          )
        )
      )
    order by n.created_at desc
    limit p_limit offset p_offset;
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
      'sender', json_build_object(
        'id', u.id,
        'avatar_updated_at', u.avatar_updated_at,
        'avatar_url', u.avatar_url,
        'display_name', u.display_name,
        'full_name', u.full_name,
        'username', u.username
      )
    )
    from public.notifications n
    left join public.channels c on c.id = n.channel_id
    left join public.users u on n.sender_user_id = u.id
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
            (c.type = 'PUBLIC' and internal.can_open_document(c.workspace_id, v_uid))
            or internal.can_read_channel(c.id)
          )
        )
      )
    order by n.created_at desc
    limit p_limit offset p_offset;
  end if;
end;
$$;

comment on function public.get_workspace_notifications(uuid, varchar, int, int, boolean) is
'Returns notifications for the authenticated caller, optionally filtered by workspace, with workspace/heading context, pagination, read/unread filtering, and inline channel/document access checks.';

revoke execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) from public, anon;
grant execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) to authenticated;

commit;
