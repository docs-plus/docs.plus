-- Purpose: Export recipient and sender avatar fields (`avatar_url`, `avatar_updated_at`, `sender_id`)
-- into `process_email_queue()` and `compile_digest_emails()` pgmq payloads so email templates render
-- real user images (uploaded `user_avatars` and Google OAuth) instead of initial placeholders.
-- Affected objects: public.process_email_queue(), public.compile_digest_emails()
-- Safety: Additive nullable JSON keys; rolling deploys with older workers ignore unknown fields.

begin;
set local lock_timeout = '5s';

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
            s.avatar_url as sender_avatar_url,
            s.avatar_updated_at as sender_avatar_updated_at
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
                'sender_avatar_updated_at', pending_email.sender_avatar_updated_at,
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
            u.avatar_url as recipient_avatar_url,
            u.avatar_updated_at as recipient_avatar_updated_at,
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
                n.baseline_at,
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
                    'sender_id', e.sender_user_id::text,
                    'sender_avatar_url', s.avatar_url,
                    'sender_avatar_updated_at', s.avatar_updated_at,
                    'message_preview', coalesce(e.message_preview, ''),
                    'channel_id', e.channel_id,
                    -- The digest places a heading chat by this, not by channel_id (#402).
                    'heading_id', e.heading_id,
                    'channel_name', coalesce(e.channel_name, 'General'),
                    'workspace_id', e.channel_workspace_id,
                    'workspace_name', coalesce(w.name, e.channel_slug),
                    'workspace_slug', coalesce(w.slug, e.channel_slug),
                    'created_at', e.created_at,
                    'baseline_at', e.baseline_at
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
                'recipient_avatar_url', v_user.recipient_avatar_url,
                'recipient_avatar_updated_at', v_user.recipient_avatar_updated_at,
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

do $$
declare
    fn_immediate regprocedure := 'public.process_email_queue()'::regprocedure;
    fn_digest regprocedure := 'public.compile_digest_emails()'::regprocedure;
    v_src text;
    bad text[] := '{}';
begin
    select prosrc into v_src from pg_proc where oid = fn_immediate;
    if position('''sender_avatar_updated_at''' in v_src) = 0 then
        bad := bad || 'process_email_queue missing sender_avatar_updated_at payload field';
    end if;

    select prosrc into v_src from pg_proc where oid = fn_digest;
    if position('''recipient_avatar_url''' in v_src) = 0
       or position('''recipient_avatar_updated_at''' in v_src) = 0
       or position('''sender_avatar_updated_at''' in v_src) = 0
       or position('''sender_id''' in v_src) = 0
    then
        bad := bad || 'compile_digest_emails missing avatar payload fields';
    end if;

    if has_function_privilege('anon', fn_immediate, 'EXECUTE')
       or has_function_privilege('authenticated', fn_immediate, 'EXECUTE')
       or not has_function_privilege('service_role', fn_immediate, 'EXECUTE')
       or has_function_privilege('anon', fn_digest, 'EXECUTE')
       or has_function_privilege('authenticated', fn_digest, 'EXECUTE')
       or not has_function_privilege('service_role', fn_digest, 'EXECUTE')
    then
        bad := bad || 'email queue function privilege mismatch';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'email user avatars verification failed: %', bad;
    end if;
end;
$$;

commit;
