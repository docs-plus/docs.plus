-- ============================================================================
-- Migration: v2.3.9 Stage 1 (#857) — Email Routing, Bounce Recovery & Quiet Hours
-- ============================================================================
-- Purpose:
--   1. Add hidden public.users.email_reenabled_at, public.reenable_email_notifications(),
--      auth.users -> public.users email sync trigger, and public.users email-change
--      bounce-clear trigger; update internal.is_email_suppressed and rebuild
--      idx_email_bounces_email for hard bounces + complaints.
--   2. Add email_queue.workspace_id + idx_email_queue_workspace_sent_immediate,
--      replace 2-arg internal.check_email_rate_limit with 4-arg per-user + per-doc
--      rate cap (bare varchar grant for check-grant-allowlists.ts).
--   3. Harden queue_email_notification with explicit category allowlist, DST-safe
--      local 9:00 AM scheduling, and Quiet Hours rollover into digests.
--   4. Harden process_email_queue and compile_digest_emails (drop dead attempts < 3,
--      skip erased users / disabled prefs / soft-deleted messages inside loops,
--      resolve workspace_id before rate-limit check).
--   5. Migrate legacy email_frequency = 'never' rows and fix apply_unsubscribe
--      (masked email, safe digest unsubscribe, cancel pending rows immediately).
--
-- Safety:
--   Idempotent; safe to re-apply. Drops old 2-arg internal.check_email_rate_limit
--   overload before creating the 4-arg replacement.
--   Paired with scripts/02-users.sql, 07-5-email-notifications-pgmq.sql,
--   10-1-func-users.sql, 29-lint-hardening.sql, and check-grants.sql.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. email_reenabled_at (hidden), reenable_email_notifications & email sync
-- ----------------------------------------------------------------------------

alter table public.users
    add column if not exists email_reenabled_at timestamp with time zone;

comment on column public.users.email_reenabled_at is
'Timestamp when the user re-enabled email notifications or changed email. No anon or authenticated SELECT/UPDATE grant; lifts prior bounce suppression (#857).';

revoke select (email_reenabled_at), update (email_reenabled_at)
    on public.users from public, anon, authenticated;

do $$
begin
    if has_column_privilege('anon', 'public.users', 'email_reenabled_at', 'SELECT')
       or has_column_privilege('authenticated', 'public.users', 'email_reenabled_at', 'SELECT')
       or has_column_privilege('authenticated', 'public.users', 'email_reenabled_at', 'UPDATE')
    then
        raise exception 'email_reenabled_at is accessible to a client role; narrow public.users grants first';
    end if;
end $$;

create or replace function public.reenable_email_notifications()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_next jsonb;
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;

    update public.users
       set notification_preferences = (notification_preferences - 'email_bounce_info')
                                      || jsonb_build_object('email_enabled', true),
           email_reenabled_at = now()
     where id = v_user_id
       and deleted_at is null
     returning notification_preferences into v_next;

    return v_next;
end;
$$;

comment on function public.reenable_email_notifications() is
'Re-enables email notifications for the authenticated user, clears email_bounce_info, and stamps email_reenabled_at to lift older bounce suppression.';

revoke all on function public.reenable_email_notifications() from public, anon;
grant execute on function public.reenable_email_notifications() to authenticated;

create or replace function public.sync_auth_user_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.users
       set email = new.email
     where id = new.id
       and email is distinct from new.email;
    return new;
end;
$$;

revoke all on function public.sync_auth_user_email() from public, anon, authenticated;

drop trigger if exists on_auth_user_email_updated on auth.users;
create trigger on_auth_user_email_updated
    after update of email on auth.users
    for each row
    when (
        old.email is not null
        and new.email is not null
        and old.email is distinct from new.email
    )
    execute function public.sync_auth_user_email();

create or replace function public.handle_user_email_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    new.email_reenabled_at := now();
    if new.notification_preferences ? 'email_bounce_info' then
        new.notification_preferences := new.notification_preferences - 'email_bounce_info';
    end if;
    return new;
end;
$$;

revoke all on function public.handle_user_email_changed() from public, anon, authenticated;

drop trigger if exists on_user_email_changed on public.users;
create trigger on_user_email_changed
    before update of email on public.users
    for each row
    when (
        old.email is distinct from new.email
        and new.deleted_at is null
    )
    execute function public.handle_user_email_changed();

-- Rebuild bounce suppression index for both hard bounces and complaints.
drop index if exists public.idx_email_bounces_email;
create index idx_email_bounces_email
    on public.email_bounces(email, created_at desc)
    where bounce_type in ('hard', 'complaint');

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

revoke all on function internal.is_email_suppressed(text) from public, anon, authenticated;
grant execute on function internal.is_email_suppressed(text) to service_role;

-- ----------------------------------------------------------------------------
-- 2. Per-document email rate cap
-- ----------------------------------------------------------------------------

alter table public.email_queue
    add column if not exists workspace_id varchar(36);

create index if not exists idx_email_queue_workspace_sent_immediate
    on public.email_queue(workspace_id, sent_at desc)
    where status = 'sent' and email_type = 'immediate';

-- Drop old 2-arg overload before creating the 4-arg replacement to avoid ambiguity.
drop function if exists internal.check_email_rate_limit(uuid, int);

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

revoke all on function internal.check_email_rate_limit(uuid, int, varchar, int) from public, anon, authenticated;
grant execute on function internal.check_email_rate_limit(uuid, int, varchar, int) to service_role;

-- ----------------------------------------------------------------------------
-- 3. Explicit allowlist, DST-safe 9:00 AM math & Quiet Hours rollover
-- ----------------------------------------------------------------------------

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

-- ----------------------------------------------------------------------------
-- 4. process_email_queue, compile_digest_emails, legacy 'never' & apply_unsubscribe
-- ----------------------------------------------------------------------------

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

        -- Resolve documentId (channels.workspace_id, exact case) BEFORE rate-limit check.
        doc_workspace_id := coalesce(pending_email.eq_workspace_id, pending_email.channel_workspace_id);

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

revoke execute on function public.process_email_queue() from public, anon, authenticated;
grant  execute on function public.process_email_queue() to service_role;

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
    v_notifications jsonb;
    v_queue_ids uuid[];
    v_compiled_queue_ids uuid[];
begin
    -- Pre-pass: mark digest items with already-read notifications or soft-deleted messages as skipped
    update public.email_queue eq
    set status = 'skipped',
        error_message = case
            when n.message_id is not null and exists (
                select 1 from public.messages m
                 where m.id = n.message_id and m.deleted_at is not null
            ) then 'Message deleted'
            else 'Notification already read'
        end
    from public.notifications n
    where eq.notification_id = n.id
      and eq.status = 'pending'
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
      );

    -- Process each user with pending digest entries
    for v_user in
        select distinct
            eq.user_id,
            u.email as recipient_email,
            u.display_name as recipient_name,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            coalesce(
                u.notification_preferences->>'email_frequency',
                'daily'
            ) as frequency
        from public.email_queue eq
        join public.users u on u.id = eq.user_id
        where eq.status = 'pending'
          and eq.email_type = 'digest'
          and eq.scheduled_for <= now()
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

        -- Collect notification data for locked items (live messages only)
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
          and (n.message_id is null or m.deleted_at is null);

        -- Mark any locked rows filtered out (e.g. concurrently soft-deleted messages) as skipped.
        update public.email_queue
        set status = 'skipped',
            error_message = 'Message deleted'
        where id = any(v_queue_ids)
          and not (id = any(coalesce(v_compiled_queue_ids, '{}'::uuid[])));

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

revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant  execute on function public.compile_digest_emails() to service_role;

-- One-shot backfill: migrate legacy email_frequency = 'never' rows to email_enabled = false, daily.
update public.users
   set notification_preferences = notification_preferences || jsonb_build_object(
           'email_enabled', false,
           'email_frequency', 'daily'
       )
 where notification_preferences->>'email_frequency' = 'never';

create or replace function public.apply_unsubscribe(
    p_user_id uuid,
    p_action text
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
    action_description text;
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

    case p_action
        when 'mentions' then
            new_prefs := jsonb_set(prefs, '{email_mentions}', 'false'::jsonb);
            action_description := 'mention emails';
        when 'replies' then
            new_prefs := jsonb_set(prefs, '{email_replies}', 'false'::jsonb);
            action_description := 'reply emails';
        when 'reactions' then
            new_prefs := jsonb_set(prefs, '{email_reactions}', 'false'::jsonb);
            action_description := 'reaction emails';
        when 'digest' then
            v_frequency := coalesce(prefs->>'email_frequency', 'daily');
            if v_frequency = 'immediate' then
                -- Keep immediate chat emails enabled; turn off document change digests only.
                new_prefs := jsonb_set(prefs, '{email_content_changes}', 'false'::jsonb);
            else
                -- Daily/weekly users turn off email_enabled (never write legacy 'never').
                new_prefs := jsonb_set(prefs, '{email_enabled}', 'false'::jsonb);
            end if;
            action_description := 'digest emails';
        when 'all' then
            new_prefs := jsonb_set(prefs, '{email_enabled}', 'false'::jsonb);
            action_description := 'all email notifications';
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
        'message', 'You have been unsubscribed from ' || action_description || '.',
        'user_id', p_user_id
    );
end;
$$;

revoke execute on function public.apply_unsubscribe(uuid, text) from public, anon, authenticated;
grant  execute on function public.apply_unsubscribe(uuid, text) to service_role;

commit;
