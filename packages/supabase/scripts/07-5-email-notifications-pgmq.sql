-- =============================================================================
-- Email Notifications Schema (pgmq Architecture)
-- =============================================================================
--
-- ARCHITECTURE:
--   Notification Insert → email_queue table → pgmq queue → Backend Consumer → SMTP
--
-- WHY pgmq INSTEAD OF pg_net?
--   ✅ Never lose messages (queue persists even if backend is down)
--   ✅ No exposed HTTP endpoint (security improvement)
--   ✅ Auto-retry built into queue semantics
--   ✅ Same pattern as push notifications (consistency)
--   ✅ $0 cost at any scale
--
-- REQUIRES:
--   - 14-realtime-replica.sql (pgmq extension)
--
-- @see docs/NOTIFICATION_ARCHITECTURE_COMPARISON.md
-- =============================================================================


-- =============================================================================
-- 1. Email Queue Table (source of truth for scheduled emails)
-- =============================================================================

create table if not exists public.email_queue (
    id uuid default gen_random_uuid() primary key,
    notification_id uuid references public.notifications(id) on delete cascade,
    user_id uuid not null references public.users(id) on delete cascade,
    workspace_id varchar(36),
    email_type text not null check (email_type in ('immediate', 'digest', 'fallback')),
    status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'skipped')),
    scheduled_for timestamptz not null default now(),
    attempts int default 0 not null,
    sent_at timestamptz,
    error_message text,
    created_at timestamptz default now() not null
);

create index if not exists idx_email_queue_notification_id
    on public.email_queue(notification_id);

create index if not exists idx_email_queue_pending_type_sched
    on public.email_queue(email_type, scheduled_for)
    where status = 'pending';

create index if not exists idx_email_queue_status_created
    on public.email_queue(status, created_at);

create index if not exists idx_email_queue_user
    on public.email_queue(user_id, status);

create index if not exists idx_email_queue_user_sent_immediate
    on public.email_queue(user_id, sent_at desc)
    where status = 'sent' and email_type = 'immediate';

create index if not exists idx_email_queue_workspace_sent_immediate
    on public.email_queue(workspace_id, sent_at desc)
    where status = 'sent' and email_type = 'immediate';

alter table public.email_queue enable row level security;

drop policy if exists "Users can view own email queue" on public.email_queue;
create policy "Users can view own email queue" on public.email_queue
    for select using ((select auth.uid()) = user_id);

comment on table public.email_queue is 'Queue for email notifications with scheduling support';


-- =============================================================================
-- 1b. Email Bounces Table (deliverability tracking)
-- =============================================================================
-- Tracks hard/soft bounces and complaints from email providers.
-- Hard bounces auto-suppress future sends to that address.

create table if not exists public.email_bounces (
    id uuid default gen_random_uuid() primary key,
    email text not null,
    bounce_type text not null check (bounce_type in ('hard', 'soft', 'complaint')),
    provider text,
    reason text,
    created_at timestamptz default now() not null
);

create index if not exists idx_email_bounces_email
    on public.email_bounces(email, created_at desc)
    where bounce_type in ('hard', 'complaint');

alter table public.email_bounces enable row level security;

comment on table public.email_bounces is 'Tracks email bounces and complaints for deliverability management';


-- =============================================================================
-- 2. Create pgmq Queue for Email
-- =============================================================================

select pgmq.create_non_partitioned('email_notifications_queue');

comment on table pgmq.q_email_notifications_queue is
'pgmq queue for email notification delivery. Consumed by hocuspocus-worker.';


-- =============================================================================
-- 3. Helper Functions
-- =============================================================================

create or replace function internal.is_email_enabled(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select coalesce(
        (notification_preferences->>'email_enabled')::boolean,
        false
    )
    from public.users
    where id = p_user_id;
$$;

create or replace function internal.get_email_preferences(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
    select notification_preferences
    from public.users
    where id = p_user_id;
$$;


-- Check if an email address is suppressed due to hard bounces or complaints
-- (last 90 days, ignoring bounces older than the user's latest email_reenabled_at).
create or replace function internal.is_email_suppressed(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists(
        select 1 from public.email_bounces
        where email = lower(p_email)
          and bounce_type in ('hard', 'complaint')
          and created_at > greatest(
              now() - interval '90 days',
              coalesce(
                  (select max(u.email_reenabled_at)
                     from public.users u
                    where lower(u.email) = lower(p_email)),
                  '-infinity'::timestamptz
              )
          )
    );
$$;


-- Per-user and per-document daily email rate limit check
create or replace function internal.check_email_rate_limit(
    p_user_id uuid,
    p_max_per_day int default 50,
    p_workspace_id varchar default null,
    p_max_per_doc_per_day int default 200
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    -- Counts immediate rows only. One digest marks one row per notification
    -- 'sent', so counting every row made a 60-notification digest read as 60
    -- emails. Enforces both per-user (50/day) and per-document (200/day) caps.
    select coalesce(
        (select count(*) < p_max_per_day
         from public.email_queue
         where user_id = p_user_id
           and status = 'sent'
           and email_type = 'immediate'
           and sent_at > now() - interval '24 hours'),
        true
    )
    and (
        p_workspace_id is null
        or coalesce(
            (select count(*) < p_max_per_doc_per_day
             from public.email_queue
             where workspace_id = p_workspace_id
               and status = 'sent'
               and email_type = 'immediate'
               and sent_at > now() - interval '24 hours'),
            true
        )
    );
$$;


-- Mask an email address for display: john.doe@example.com → j***@example.com
create or replace function internal.mask_email(p_email text)
returns text
language sql
immutable
as $$
    select
        case
            when p_email is null or p_email = '' then ''
            when position('@' in p_email) = 0 then '***'
            else left(split_part(p_email, '@', 1), 1) || '***@' || split_part(p_email, '@', 2)
        end;
$$;

comment on function internal.mask_email(text) is
'Masks an email address for display, showing only first char and domain.';


-- Clear bounce info from a user's notification preferences
create or replace function internal.clear_email_bounce_info(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.users
    set notification_preferences = notification_preferences - 'email_bounce_info'
    where id = p_user_id
      and notification_preferences ? 'email_bounce_info';
end;
$$;

comment on function internal.clear_email_bounce_info(uuid) is
'Removes email_bounce_info from user notification preferences after re-enable or email update.';

-- Only definer code and the service role call these helpers (#469).
revoke all on function internal.is_email_enabled(uuid) from public, anon, authenticated;
revoke all on function internal.get_email_preferences(uuid) from public, anon, authenticated;
revoke all on function internal.mask_email(text) from public, anon, authenticated;
revoke all on function internal.is_email_suppressed(text) from public, anon, authenticated;
revoke all on function internal.check_email_rate_limit(uuid, int, varchar, int) from public, anon, authenticated;
revoke all on function internal.clear_email_bounce_info(uuid) from public, anon, authenticated;
grant execute on function internal.is_email_suppressed(text) to service_role;
grant execute on function internal.check_email_rate_limit(uuid, int, varchar, int) to service_role;
grant execute on function internal.clear_email_bounce_info(uuid) to service_role;


-- Record a bounce event and auto-suppress on hard bounce
create or replace function public.record_email_bounce(
    p_email text,
    p_bounce_type text,
    p_provider text default null,
    p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_id uuid;
    v_user_id uuid;
    v_masked_email text;
begin
    if p_bounce_type not in ('hard', 'soft', 'complaint') then
        raise exception 'Invalid bounce_type: %. Must be hard, soft, or complaint.', p_bounce_type;
    end if;

    insert into public.email_bounces (email, bounce_type, provider, reason)
    values (lower(p_email), p_bounce_type, p_provider, p_reason)
    returning id into v_id;

    -- Auto-disable email notifications and notify user on hard bounce / complaint
    if p_bounce_type in ('hard', 'complaint') then
        -- Find the user
        select id into v_user_id
        from public.users
        where lower(email) = lower(p_email);

        if v_user_id is not null then
            v_masked_email := internal.mask_email(p_email);

            -- Disable email + store bounce info in preferences
            update public.users
            set notification_preferences = notification_preferences || jsonb_build_object(
                'email_enabled', false,
                'email_bounce_info', jsonb_build_object(
                    'email', v_masked_email,
                    'reason', coalesce(p_reason, 'Email delivery failed'),
                    'bounced_at', now()::text
                )
            )
            where id = v_user_id;

            -- Insert system_alert notification so user sees it in-app.
            -- There is no /settings route: a path would open a pad named
            -- "settings". The hash opens the Settings panel, like the email footer.
            insert into public.notifications (
                receiver_user_id,
                sender_user_id,
                type,
                message_preview,
                action_url,
                created_at
            ) values (
                v_user_id,
                null,
                'system_alert',
                'Email delivery to ' || v_masked_email || ' failed. Your email notifications have been paused. Tap to review.',
                '/#settings?tab=notifications',
                now()
            );
        end if;
    end if;

    return v_id;
end;
$$;

comment on function public.record_email_bounce(text, text, text, text) is
'Records an email bounce/complaint. Hard bounces auto-disable email, store bounce info, and notify user.';


-- =============================================================================
-- 4. Queue Email on Notification Insert
-- =============================================================================

create or replace function public.queue_email_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    prefs jsonb;
    email_frequency text;
    should_queue boolean := false;
    queue_type text;
    schedule_time timestamptz;
    user_tz text;
    v_now_local timestamp;
    v_sched_local timestamp;
    v_quiet_end_at timestamptz;
    v_workspace_id varchar(36);
begin
    if tg_op != 'INSERT' then
        return new;
    end if;

    prefs := internal.get_email_preferences(new.receiver_user_id);

    if not coalesce((prefs->>'email_enabled')::boolean, false) then
        return new;
    end if;

    -- Explicit allowlist: excludes system_alert and future v2.4.0 sharing types (#857).
    case new.type::text
        when 'mention', 'channel_event' then
            should_queue := coalesce((prefs->>'email_mentions')::boolean, true);
        when 'reply' then
            should_queue := coalesce((prefs->>'email_replies')::boolean, true);
        when 'reaction' then
            should_queue := coalesce((prefs->>'email_reactions')::boolean, false);
        when 'content_change' then
            should_queue := coalesce((prefs->>'email_content_changes')::boolean, true);
        when 'message' then
            should_queue := false;
        else
            return new;
    end case;

    if not should_queue then
        return new;
    end if;

    email_frequency := coalesce(prefs->>'email_frequency', 'daily');
    user_tz := coalesce(nullif(prefs->>'timezone', ''), 'UTC');

    -- Compute local wall-clock timestamp before AT TIME ZONE so DST shifts never move 9:00 AM.
    begin
        v_now_local := now() at time zone user_tz;
    exception when data_exception then
        user_tz := 'UTC';
        v_now_local := now() at time zone 'UTC';
    end;

    if email_frequency = 'weekly' then
        queue_type := 'digest';
        v_sched_local := date_trunc('week', v_now_local) + interval '9 hours';
        if v_sched_local <= v_now_local then
            v_sched_local := v_sched_local + interval '7 days';
        end if;
        schedule_time := v_sched_local at time zone user_tz;
    elsif email_frequency = 'daily'
       or (email_frequency = 'immediate' and new.type::text = 'content_change')
    then
        -- content_change is pinned to digest (preserving weekly above when chosen).
        queue_type := 'digest';
        v_sched_local := date_trunc('day', v_now_local) + interval '9 hours';
        if v_sched_local <= v_now_local then
            v_sched_local := v_sched_local + interval '1 day';
        end if;
        schedule_time := v_sched_local at time zone user_tz;
    elsif email_frequency = 'immediate' then
        queue_type := 'immediate';
        schedule_time := now() + interval '15 minutes';
    else
        return new;
    end if;

    -- Quiet Hours for immediate emails: evaluate against scheduled local time and roll
    -- hits into a digest scheduled at the next local quiet_end instead of dropping (#857).
    if queue_type = 'immediate' then
        v_quiet_end_at := internal.quiet_hours_end_at(prefs, schedule_time);
        if v_quiet_end_at is not null then
            queue_type := 'digest';
            schedule_time := v_quiet_end_at;
        end if;
    end if;

    if new.channel_id is not null then
        select c.workspace_id
          into v_workspace_id
          from public.channels c
         where c.id = new.channel_id;
    end if;

    insert into public.email_queue (
        notification_id,
        user_id,
        workspace_id,
        email_type,
        scheduled_for
    ) values (
        new.id,
        new.receiver_user_id,
        v_workspace_id,
        queue_type,
        schedule_time
    );

    return new;
end;
$$;

revoke all on function public.queue_email_notification() from public, anon, authenticated;

drop trigger if exists trigger_queue_email_notification on public.notifications;
create trigger trigger_queue_email_notification
    after insert on public.notifications
    for each row execute function public.queue_email_notification();


-- =============================================================================
-- 5. Process Email Queue → Enqueue to pgmq (pg_cron)
-- =============================================================================
-- This function moves due emails from email_queue to pgmq for backend processing

create or replace function public.process_email_queue()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    pending_email record;
    enqueued int := 0;
    skipped int := 0;
    doc_workspace_id varchar(36);
begin
    for pending_email in
        select
            eq.id as queue_id,
            eq.notification_id,
            eq.user_id,
            eq.workspace_id as eq_workspace_id,
            eq.email_type,
            n.type as notification_type,
            n.message_preview,
            n.channel_id,
            n.message_id,
            n.sender_user_id,
            n.readed_at,
            c.workspace_id as channel_workspace_id,
            c.type as channel_type,
            m.deleted_at as message_deleted_at,
            u.email as recipient_email,
            u.id as recipient_id,
            u.display_name as recipient_name,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            s.display_name as sender_name,
            s.id as sender_id,
            s.avatar_url as sender_avatar_url
        from public.email_queue eq
        join public.notifications n on n.id = eq.notification_id
        join public.users u on u.id = eq.user_id
        left join public.channels c on c.id = n.channel_id
        left join public.messages m on m.id = n.message_id
        left join public.users s on s.id = n.sender_user_id
        where eq.status = 'pending'
          and eq.email_type = 'immediate'
          and eq.scheduled_for <= now()
        order by eq.scheduled_for
        limit 100
        for update of eq skip locked
    loop
        -- Skip erased recipients inside the loop so rows never stay stuck pending.
        if pending_email.recipient_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Recipient account deleted'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if user disabled email after queuing.
        if not coalesce((pending_email.recipient_prefs->>'email_enabled')::boolean, false) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email disabled by user'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if user disabled this notification category after queuing.
        if (case
            when pending_email.notification_type::text in ('mention', 'channel_event') then not coalesce((pending_email.recipient_prefs->>'email_mentions')::boolean, true)
            when pending_email.notification_type::text = 'reply' then not coalesce((pending_email.recipient_prefs->>'email_replies')::boolean, true)
            when pending_email.notification_type::text = 'reaction' then not coalesce((pending_email.recipient_prefs->>'email_reactions')::boolean, false)
            when pending_email.notification_type::text = 'content_change' then not coalesce((pending_email.recipient_prefs->>'email_content_changes')::boolean, true)
            else true
        end) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Notification type disabled by user'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if the underlying message was soft-deleted.
        if pending_email.message_id is not null and pending_email.message_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Message deleted'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if already read: in the bell, or in the channel (the read cursor passed the message)
        -- A reaction row points at the receiver's own message, so the cursor test would always hit.
        if pending_email.readed_at is not null
           or (pending_email.notification_type <> 'reaction' and exists (
               select 1
                 from public.channel_members cm
                 join public.messages m on m.id = pending_email.message_id
                where cm.channel_id = pending_email.channel_id
                  and cm.member_id = pending_email.user_id
                  and cm.last_read_seq >= m.seq
           )) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Notification already read'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if email address is suppressed (hard bounce or complaint)
        if internal.is_email_suppressed(pending_email.recipient_email) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email address suppressed (hard bounce)'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Resolve documentId (channels.workspace_id, exact case) BEFORE access and rate-limit checks.
        doc_workspace_id := coalesce(pending_email.eq_workspace_id, pending_email.channel_workspace_id);

        -- Skip if recipient lost access to the document (revoked/expired grant, Invite only, or trashed)
        -- or is no longer an active member of a non-PUBLIC channel (#826).
        if (doc_workspace_id is not null and not internal.can_open_document(doc_workspace_id, pending_email.user_id))
           or (
               pending_email.channel_id is not null
               and pending_email.channel_type is distinct from 'PUBLIC'
               and not exists (
                   select 1
                     from public.channel_members cm
                    where cm.channel_id = pending_email.channel_id
                      and cm.member_id = pending_email.user_id
                      and cm.left_at is null
               )
           ) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Access revoked'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if user (50/day) or document (200/day) exceeded daily immediate rate limit.
        if not internal.check_email_rate_limit(pending_email.user_id, 50, doc_workspace_id, 200) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Daily email rate limit exceeded'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Mark as processing
        update public.email_queue
        set status = 'processing',
            attempts = attempts + 1
        where id = pending_email.queue_id;

        -- Enqueue to pgmq for backend consumption
        perform pgmq.send(
            'email_notifications_queue',
            jsonb_build_object(
                'queue_id', pending_email.queue_id::text,
                'to', pending_email.recipient_email,
                'recipient_name', coalesce(pending_email.recipient_name, ''),
                'recipient_id', pending_email.recipient_id::text,
                'sender_name', coalesce(pending_email.sender_name, 'Someone'),
                'sender_id', pending_email.sender_id::text,
                'sender_avatar_url', pending_email.sender_avatar_url,
                'notification_type', pending_email.notification_type,
                'message_preview', coalesce(pending_email.message_preview, ''),
                'channel_id', pending_email.channel_id,
                'workspace_id', doc_workspace_id,
                'message_id', pending_email.message_id::text,
                'enqueued_at', now()::text
            )
        );

        enqueued := enqueued + 1;
    end loop;

    return jsonb_build_object(
        'enqueued', enqueued,
        'skipped', skipped,
        'timestamp', now()
    );
end;
$$;

comment on function public.process_email_queue() is
'Moves due immediate emails from email_queue to pgmq for backend consumption. Run via pg_cron.';


-- =============================================================================
-- 5b. Compile Digest Emails → Enqueue to pgmq (pg_cron)
-- =============================================================================
-- Groups pending digest items per user into a single pgmq message.
-- Backend consumer transforms the flat list into Document→Channel→Notification hierarchy.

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
          and (
              coalesce(eq.workspace_id, c.workspace_id) is null
              or internal.can_open_document(coalesce(eq.workspace_id, c.workspace_id), eq.user_id)
          )
          and (
              n.channel_id is null
              or c.type = 'PUBLIC'
              or exists (
                  select 1
                    from public.channel_members cm
                   where cm.channel_id = n.channel_id
                     and cm.member_id = eq.user_id
                     and cm.left_at is null
              )
          )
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

        -- Mark any locked rows filtered out (revoked access, deleted, muted doc, disabled category, or already read) as skipped.
        update public.email_queue eq
        set status = 'skipped',
            error_message = case
                when exists (
                    select 1
                      from public.notifications n
                      left join public.channels c on c.id = n.channel_id
                     where n.id = eq.notification_id
                       and (
                           (
                               coalesce(eq.workspace_id, c.workspace_id) is not null
                               and not internal.can_open_document(coalesce(eq.workspace_id, c.workspace_id), eq.user_id)
                           )
                           or (
                               n.channel_id is not null
                               and c.type is distinct from 'PUBLIC'
                               and not exists (
                                   select 1
                                     from public.channel_members cm
                                    where cm.channel_id = n.channel_id
                                      and cm.member_id = eq.user_id
                                      and cm.left_at is null
                               )
                           )
                       )
                ) then 'Access revoked'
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


-- =============================================================================
-- 6. Consumer Helper: Read Email Queue
-- =============================================================================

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


-- =============================================================================
-- 7. Consumer Helper: Acknowledge Message
-- =============================================================================

create or replace function public.ack_email_message(p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    return pgmq.delete('email_notifications_queue', p_msg_id);
end;
$$;

comment on function public.ack_email_message(bigint) is
'Acknowledges (deletes) a processed email message from pgmq.';


-- =============================================================================
-- 8. Update Email Queue Status (called by backend after sending)
-- =============================================================================

create or replace function public.update_email_status(
    p_queue_id uuid,
    p_status text,
    p_error_message text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.email_queue
    set status = p_status,
        sent_at = case when p_status = 'sent' then now() else sent_at end,
        error_message = p_error_message
    where id = p_queue_id;

    return found;
end;
$$;

comment on function public.update_email_status(uuid, text, text) is
'Updates email queue status after processing. Called by backend.';


-- =============================================================================
-- 9. Schedule Email Queue Processing (pg_cron)
-- =============================================================================

-- No unschedule before schedule: cron.schedule() upserts on (jobname, username)
-- and keeps the existing jobid. Unscheduling first mints a new jobid, and
-- cron.job_run_details has no FK to cron.job, so the run history that
-- get_cron_job_health joins on goes orphaned and reports last_success_at NULL.
do $$
begin
    perform cron.schedule(
        'process_email_queue',
        '*/2 * * * *',  -- Every 2 minutes (immediate emails only)
        'select public.process_email_queue();'
    );
exception when others then
    raise notice 'pg_cron not available, skipping email queue scheduling';
end;
$$;

-- Schedule digest compilation (every 5 minutes; 500-user batches drain timezone 9am spikes)
do $$
begin
    perform cron.schedule(
        'compile_digest_emails',
        '*/5 * * * *',
        'select public.compile_digest_emails();'
    );
exception when others then
    raise notice 'pg_cron not available, skipping digest compilation scheduling';
end;
$$;


-- =============================================================================
-- 10. Cleanup Functions
-- =============================================================================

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

do $$
begin
    perform cron.schedule(
        'cleanup_email_queue',
        '0 3 * * *',
        'select public.cleanup_email_queue();'
    );
exception when others then
    raise notice 'pg_cron not available, skipping email cleanup scheduling';
end;
$$;


-- =============================================================================
-- 11. Stats Function (removed — unused)
-- =============================================================================

drop function if exists public.get_email_notification_stats();


-- =============================================================================
-- 12. Unsubscribe
-- =============================================================================
-- Token signing and verification moved to the Node worker
-- (`apps/hocuspocus.server/src/lib/unsubscribeToken.ts`). A hosted Supabase
-- project's `postgres` role cannot set a custom parameter with ALTER DATABASE
-- or ALTER ROLE — both raise 42501 — so `app.unsubscribe_secret` could never be
-- provisioned, and every footer link shipped without a token. Postgres also
-- wraps `encode(…, 'base64')` at 76 characters, which the old signer never
-- stripped, so a long payload carried an embedded newline.
--
-- What remains here is the write. The caller has already proved identity.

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


-- =============================================================================
-- 13. Drop Deprecated Functions
-- =============================================================================

drop function if exists internal.get_email_gateway_config() cascade;
drop function if exists internal.http_post_signed(text, jsonb, jsonb, text) cascade;

-- Token signing moved to Node. See section 12.
drop function if exists public.process_unsubscribe(text) cascade;
drop function if exists public.get_email_footer_links(uuid, text) cascade;
drop function if exists public.get_unsubscribe_url(uuid, text, text) cascade;
drop function if exists public.generate_unsubscribe_token(uuid, text) cascade;
drop function if exists internal.verify_unsubscribe_token(text) cascade;
drop function if exists internal.get_unsubscribe_secret() cascade;


-- =============================================================================
-- 14. Security: lock email/queue/admin functions to service_role
-- =============================================================================
-- This file shipped with no explicit GRANT/REVOKE lines, which means every
-- SECURITY DEFINER function below is callable by `public` (Postgres default).
-- That includes the bounce-recording RPC, the queue consumer/ack RPCs, the
-- digest compiler, and the admin stats RPC. Lock them all to service_role; the Hocuspocus worker
-- and admin controller invoke them with the service_role key.
--
-- `apply_unsubscribe(uuid, text)` needs this lock more than the function it
-- replaced. That one took a signed token and checked it, so the token was the
-- credential. This one takes a user id and turns email off for whoever it names,
-- with no proof of identity. The proof happens in Node, in
-- `unsubscribeToken.ts`, before the call. Granting this to anon or authenticated
-- would let anyone unsubscribe anyone.

-- Bounce ingestion (called by email worker)
revoke execute on function public.record_email_bounce(text, text, text, text) from public, anon, authenticated;
grant  execute on function public.record_email_bounce(text, text, text, text) to service_role;

-- pgmq queue producer (cron)
revoke execute on function public.process_email_queue() from public, anon, authenticated;
grant  execute on function public.process_email_queue() to service_role;

-- Digest compiler (cron)
revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant  execute on function public.compile_digest_emails() to service_role;

-- Queue consumer + ack (worker)
revoke execute on function public.consume_email_queue(integer, integer) from public, anon, authenticated;
grant  execute on function public.consume_email_queue(integer, integer) to service_role;

revoke execute on function public.ack_email_message(bigint) from public, anon, authenticated;
grant  execute on function public.ack_email_message(bigint) to service_role;

-- Worker callbacks (status writeback)
revoke execute on function public.update_email_status(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.update_email_status(uuid, text, text) to service_role;

-- Cleanup (cron)
revoke execute on function public.cleanup_email_queue() from public, anon, authenticated;
grant  execute on function public.cleanup_email_queue() to service_role;

-- Unsubscribe write. Called from the /unsubscribe route with service_role,
-- after Node has verified the token.
revoke execute on function public.apply_unsubscribe(uuid, text, varchar, jsonb) from public, anon, authenticated;
grant  execute on function public.apply_unsubscribe(uuid, text, varchar, jsonb) to service_role;
comment on function public.apply_unsubscribe(uuid, text, varchar, jsonb) is
    'Applies an unsubscribe, weekly downgrade, unfollow_doc, or undo action for the named user '
    'and returns prev for lossless short-lived undo tokens. Performs NO identity check: '
    'the caller must verify the signed token first (see unsubscribeToken.ts). '
    'Granted to service_role only.';



-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run). supabase_admin-owned functions
-- (mask_email, is_email_suppressed, check_email_rate_limit,
-- clear_email_bounce_info, ack_email_message, compile_digest_emails,
-- consume_email_queue, record_email_bounce) are pinned by
-- 29-lint-hardening.sql under the appropriate role context.
-- ============================================================
ALTER FUNCTION internal.is_email_enabled(p_user_id uuid) SET search_path = public;
ALTER FUNCTION internal.get_email_preferences(p_user_id uuid) SET search_path = public;
ALTER FUNCTION public.queue_email_notification() SET search_path = public;
ALTER FUNCTION public.process_email_queue() SET search_path = public;
ALTER FUNCTION public.cleanup_email_queue() SET search_path = public;
ALTER FUNCTION public.apply_unsubscribe(p_user_id uuid, p_action text, p_document_id varchar, p_prev jsonb) SET search_path = public;
