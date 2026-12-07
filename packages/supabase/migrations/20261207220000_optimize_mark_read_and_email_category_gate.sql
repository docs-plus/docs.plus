-- Forward migration: optimize mark_workspace_notifications_as_read and unify email category checks.
-- Objects: internal.is_email_category_enabled, queue_email_notification, process_email_queue,
-- compile_digest_emails, mark_workspace_notifications_as_read.
-- Safety: idempotent; keeps prior 20261207* migrations immutable; paired with scripts/07-5 and 10-functions.

begin;

set local lock_timeout = '5s';

-- 1. Single email category allowlist helper (IMMUTABLE, service_role only)

create schema if not exists internal;

create or replace function internal.is_email_category_enabled(
    p_prefs jsonb,
    p_type public.notification_category
)
returns boolean
language sql
immutable
set search_path = public
as $$
    select case
        when p_type::text in ('mention', 'channel_event') then coalesce((p_prefs->>'email_mentions')::boolean, true)
        when p_type::text = 'reply' then coalesce((p_prefs->>'email_replies')::boolean, true)
        when p_type::text = 'reaction' then coalesce((p_prefs->>'email_reactions')::boolean, false)
        when p_type::text = 'content_change' then coalesce((p_prefs->>'email_content_changes')::boolean, true)
        else false
    end;
$$;

comment on function internal.is_email_category_enabled(jsonb, public.notification_category) is
'Explicit email category allowlist and preference default resolver shared by queue_email_notification, process_email_queue, and compile_digest_emails.';

revoke all on function internal.is_email_category_enabled(jsonb, public.notification_category) from public, anon, authenticated;
grant execute on function internal.is_email_category_enabled(jsonb, public.notification_category) to service_role;

-- 2. Email pipeline category gate and single-pass digest classification

create or replace function public.queue_email_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    prefs jsonb;
    email_frequency text;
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

    if not internal.is_email_category_enabled(prefs, new.type) then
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
        if not internal.is_email_category_enabled(pending_email.recipient_prefs, pending_email.notification_type) then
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
        if not internal.can_access_notification_target(
            pending_email.user_id,
            pending_email.channel_id,
            doc_workspace_id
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

revoke execute on function public.process_email_queue() from public, anon, authenticated;
grant execute on function public.process_email_queue() to service_role;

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

        -- Evaluate each locked row once, mark skipped rows via UPDATE ... FROM,
        -- and aggregate surviving items for pgmq delivery.
        with evaluated as (
            select
                eq.id as queue_id,
                n.type as notification_type,
                n.sender_user_id,
                n.message_preview,
                n.channel_id,
                n.created_at,
                c.heading_id,
                c.name as channel_name,
                c.workspace_id as channel_workspace_id,
                c.slug as channel_slug,
                case
                    when n.id is null then 'Notification already read'
                    when not internal.can_access_notification_target(
                        eq.user_id,
                        n.channel_id,
                        eq.workspace_id
                    ) then 'Access revoked'
                    when n.message_id is not null and m.deleted_at is not null then 'Message deleted'
                    when exists (
                        select 1
                          from public.workspace_members wm
                         where wm.workspace_id = coalesce(eq.workspace_id, c.workspace_id)
                           and wm.member_id = eq.user_id
                           and wm.left_at is null
                           and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null)
                    ) then 'Document unfollowed'
                    when not internal.is_email_category_enabled(v_user.recipient_prefs, n.type) then 'Notification type disabled by user'
                    when n.readed_at is not null
                      or (
                          n.type <> 'reaction'
                          and n.message_id is not null
                          and exists (
                              select 1
                                from public.channel_members cm
                               where cm.channel_id = n.channel_id
                                 and cm.member_id = eq.user_id
                                 and cm.last_read_seq >= m.seq
                          )
                      ) then 'Notification already read'
                    else null
                end as skip_reason
            from public.email_queue eq
            left join public.notifications n on n.id = eq.notification_id
            left join public.messages m on m.id = n.message_id
            left join public.channels c on c.id = n.channel_id
            where eq.id = any(v_queue_ids)
        ),
        mark_skipped as (
            update public.email_queue eq
               set status = 'skipped',
                   error_message = e.skip_reason
              from evaluated e
             where eq.id = e.queue_id
               and e.skip_reason is not null
        )
        select
            array_agg(e.queue_id order by e.created_at),
            jsonb_agg(
                jsonb_build_object(
                    -- The server settles each mail's own rows by this, not the whole list.
                    'queue_id', e.queue_id,
                    'notification_type', e.notification_type,
                    'sender_name', coalesce(s.display_name, 'Someone'),
                    'sender_avatar_url', s.avatar_url,
                    'message_preview', coalesce(e.message_preview, ''),
                    'channel_id', e.channel_id,
                    -- The digest places a heading chat by this, not by channel_id (#402).
                    'heading_id', e.heading_id,
                    'channel_name', coalesce(e.channel_name, 'General'),
                    'workspace_id', e.channel_workspace_id,
                    'workspace_name', coalesce(w.name, e.channel_slug),
                    'workspace_slug', coalesce(w.slug, e.channel_slug),
                    'created_at', e.created_at
                )
                order by e.created_at
            )
        into v_compiled_queue_ids, v_notifications
        from evaluated e
        left join public.users s on s.id = e.sender_user_id
        left join public.workspaces w on w.id = e.channel_workspace_id
        where e.skip_reason is null;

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
grant execute on function public.compile_digest_emails() to service_role;

-- 3. Deduplicate unread channel_ids in mark_workspace_notifications_as_read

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

  -- Deduplicate unread channel_ids before joining internal.accessible_channels so
  -- access checks run once per distinct channel rather than once per notification row.
  with unread_channels as (
    select distinct n.channel_id
      from public.notifications n
     where n.receiver_user_id = v_uid
       and n.readed_at is null
       and n.channel_id is not null
  ),
  allowed_channels as (
    select ac.channel_id
      from unread_channels uc
      join internal.accessible_channels ac
        on ac.channel_id = uc.channel_id
     where p_workspace_id is null
        or ac.workspace_id = p_workspace_id
  )
  update public.notifications n
     set readed_at = now()
   where n.receiver_user_id = v_uid
     and n.readed_at is null
     and (
       n.channel_id is null
       or n.channel_id in (select channel_id from allowed_channels)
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

-- 4. Post-apply assertions

do $$
declare
    fn_category  regprocedure := 'internal.is_email_category_enabled(jsonb, public.notification_category)'::regprocedure;
    fn_queue     regprocedure := 'public.queue_email_notification()'::regprocedure;
    fn_process   regprocedure := 'public.process_email_queue()'::regprocedure;
    fn_digest    regprocedure := 'public.compile_digest_emails()'::regprocedure;
    fn_mark_read regprocedure := 'public.mark_workspace_notifications_as_read(character varying)'::regprocedure;
    v_src        text;
    bad          text[] := '{}';
begin
    -- 1. internal.is_email_category_enabled: IMMUTABLE, SECURITY INVOKER, search_path=public, service_role only.
    if not exists (
        select 1
          from pg_proc p
         where p.oid = fn_category
           and p.provolatile = 'i'
           and not p.prosecdef
           and coalesce('search_path=public' = any(p.proconfig), false)
    ) then
        bad := bad || 'internal.is_email_category_enabled missing IMMUTABLE, SECURITY INVOKER, or search_path=public';
    end if;

    if has_function_privilege('anon', fn_category, 'EXECUTE')
       or has_function_privilege('authenticated', fn_category, 'EXECUTE')
       or not has_function_privilege('service_role', fn_category, 'EXECUTE')
    then
        bad := bad || 'internal.is_email_category_enabled privilege mismatch';
    end if;

    -- 2. Email pipeline functions: SECURITY DEFINER, search_path=public, call internal.is_email_category_enabled.
    if exists (
        select 1
          from pg_proc p
         where p.oid in (fn_queue, fn_process, fn_digest, fn_mark_read)
           and (
               not p.prosecdef
               or not coalesce('search_path=public' = any(p.proconfig), false)
           )
    ) then
        bad := bad || 'one or more updated functions lack SECURITY DEFINER or search_path=public';
    end if;

    select prosrc into v_src from pg_proc where oid = fn_queue;
    if position('internal.is_email_category_enabled' in v_src) = 0 then
        bad := bad || 'queue_email_notification missing internal.is_email_category_enabled';
    end if;

    select prosrc into v_src from pg_proc where oid = fn_process;
    if position('internal.is_email_category_enabled' in v_src) = 0 then
        bad := bad || 'process_email_queue missing internal.is_email_category_enabled';
    end if;

    select prosrc into v_src from pg_proc where oid = fn_digest;
    if position('internal.is_email_category_enabled' in v_src) = 0
       or position('mark_skipped' in v_src) = 0
    then
        bad := bad || 'compile_digest_emails missing single-pass evaluated/mark_skipped CTE or internal.is_email_category_enabled';
    end if;

    -- 3. mark_workspace_notifications_as_read deduplicates unread_channels before internal.accessible_channels.
    select prosrc into v_src from pg_proc where oid = fn_mark_read;
    if position('unread_channels' in v_src) = 0
       or position('internal.accessible_channels' in v_src) = 0
    then
        bad := bad || 'mark_workspace_notifications_as_read missing unread_channels CTE or internal.accessible_channels';
    end if;

    -- 4. Verify EXECUTE privileges.
    if has_function_privilege('anon', fn_queue, 'EXECUTE')
       or has_function_privilege('authenticated', fn_queue, 'EXECUTE')
    then
        bad := bad || 'queue_email_notification exposed to browser roles';
    end if;

    if has_function_privilege('anon', fn_process, 'EXECUTE')
       or has_function_privilege('authenticated', fn_process, 'EXECUTE')
       or not has_function_privilege('service_role', fn_process, 'EXECUTE')
    then
        bad := bad || 'process_email_queue privilege mismatch';
    end if;

    if has_function_privilege('anon', fn_digest, 'EXECUTE')
       or has_function_privilege('authenticated', fn_digest, 'EXECUTE')
       or not has_function_privilege('service_role', fn_digest, 'EXECUTE')
    then
        bad := bad || 'compile_digest_emails privilege mismatch';
    end if;

    if has_function_privilege('anon', fn_mark_read, 'EXECUTE')
       or not has_function_privilege('authenticated', fn_mark_read, 'EXECUTE')
    then
        bad := bad || 'mark_workspace_notifications_as_read privilege mismatch';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'optimize mark_read and email category gate verification failed: %', bad;
    end if;
end;
$$;

commit;
