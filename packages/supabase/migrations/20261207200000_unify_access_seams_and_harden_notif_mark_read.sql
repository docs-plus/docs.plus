-- ============================================================================
-- Migration: 20261207200000_unify_access_seams_and_harden_notif_mark_read.sql
-- Purpose:   1. Add single-hop internal.can_post_as_channel_member(varchar) and
--               eliminate double SECURITY DEFINER hops in channels_member_insert
--               (inline active workspace_members EXISTS + can_post_in_document)
--               and "User can upload own channel chat media" (storage.objects).
--            2. Add shared non-hot-path internal.can_access_notification_target
--               (SECURITY INVOKER) and consolidate the 4 duplicated access checks
--               across process_email_queue, compile_digest_emails (SELECT +
--               skip-reason UPDATE), and internal.skip_unopenable_notification.
--            3. Add shared security_invoker view internal.accessible_channels
--               and consolidate all 5 notification read RPCs onto it, collapsing
--               get_workspace_notifications's duplicate if p_is_read branch into
--               one MergeAppend-safe query.
--            4. Close security bypass in public.mark_workspace_notifications_as_read
--               by gating updates on internal.accessible_channels (both scoped
--               and global calls) so revoked, expired, trashed, or non-member
--               notifications stay untouched and never leak v_marked counts.
--            5. Refresh stale owner-only comments on public.join_workspace.
-- Objects:   internal.can_post_as_channel_member(varchar)
--            internal.can_access_notification_target(uuid, varchar, varchar)
--            internal.accessible_channels (view)
--            public.channels (policy channels_member_insert)
--            storage.objects (policy "User can upload own channel chat media")
--            internal.skip_unopenable_notification()
--            public.process_email_queue()
--            public.compile_digest_emails()
--            public.get_workspace_notifications(uuid, varchar, int, int, boolean)
--            public.notifications_summary(varchar)
--            public.get_unread_notifications_paginated(varchar, text, int, int)
--            public.get_unread_notif_counts(varchar)
--            public.get_unread_counts_by_workspace(text[])
--            public.mark_workspace_notifications_as_read(varchar)
-- Safety:    Idempotent (safe to re-apply). Paired with scripts/07-1, 07-5,
--            10-0, 10-func-notifications, 10-functions, 12-buckets, 13-RLS,
--            and check-grants.sql. Re-states exact privileges and verifies
--            them post-apply.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Single-hop media upload write-gate primitive + shared non-hot-path seams
-- ----------------------------------------------------------------------------

create schema if not exists internal;
grant usage on schema internal to anon, authenticated, service_role;

create or replace function internal.can_post_as_channel_member(p_channel_id varchar)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.channel_members cm
      join public.channels c on c.id = cm.channel_id
      where cm.channel_id = p_channel_id
        and cm.member_id  = auth.uid()
        and cm.left_at is null
        and not exists (
          select 1 from public.document_access da
          where da.document_id = c.workspace_id
            and (
              da.is_deleted
              or (
                da.general_access not in ('edit', 'comment')
                and coalesce(da.owner_id = auth.uid(), false) = false
                and not exists (
                  select 1 from public.document_access_grants g
                  where g.document_id = da.document_id
                    and g.user_id = auth.uid()
                    and g.can_post = true
                    and (g.expires_at is null or g.expires_at > now())
                )
              )
            )
        )
    );
$$;

comment on function internal.can_post_as_channel_member(varchar) is
'Single-hop active channel member + post-eligibility predicate (for chat media uploads): authenticated active channel member (left_at IS NULL), not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

revoke all on function internal.can_post_as_channel_member(varchar) from public, anon, authenticated;
grant execute on function internal.can_post_as_channel_member(varchar) to authenticated, service_role;

create or replace function internal.can_access_notification_target(
  p_user_id uuid,
  p_channel_id varchar,
  p_workspace_id varchar default null
)
returns boolean
language sql stable
security invoker
set search_path = public
as $$
  select case
    when p_channel_id is null then
      p_workspace_id is null
      or internal.can_open_document(p_workspace_id, p_user_id)
    else
      exists (
        select 1
          from public.channels c
         where c.id = p_channel_id
           and (
             c.workspace_id is null
             or internal.can_open_document(c.workspace_id, p_user_id)
           )
           and (
             p_workspace_id is null
             or p_workspace_id = c.workspace_id
             or internal.can_open_document(p_workspace_id, p_user_id)
           )
           and (
             c.type = 'PUBLIC'
             or exists (
               select 1
                 from public.channel_members cm
                where cm.channel_id = c.id
                  and cm.member_id = p_user_id
                  and cm.left_at is null
             )
           )
      )
  end;
$$;

comment on function internal.can_access_notification_target(uuid, varchar, varchar) is
'Shared notification target access check for definer email-queue workers and skip_unopenable_notification. Allows account-wide rows (null channel and workspace); otherwise requires openable document(s) and PUBLIC or active channel membership.';

revoke all on function internal.can_access_notification_target(uuid, varchar, varchar) from public, anon, authenticated;

create or replace view internal.accessible_channels
with (security_invoker = true) as
select
  c.id as channel_id,
  c.workspace_id,
  c.heading_id
from public.channels as c
left join public.document_access as da
  on da.document_id = c.workspace_id
where (select auth.uid()) is not null
  and (
    da.document_id is null
    or (
      not da.is_deleted
      and (
        not da.is_private
        or coalesce(da.owner_id = (select auth.uid()), false)
        or exists (
          select 1
          from public.document_access_grants as dag
          where dag.document_id = da.document_id
            and dag.user_id = (select auth.uid())
            and (dag.expires_at is null or dag.expires_at > now())
        )
      )
    )
  )
  and (
    c.type = 'PUBLIC'
    or exists (
      select 1
      from public.channel_members as cm
      where cm.channel_id = c.id
        and cm.member_id = (select auth.uid())
        and cm.left_at is null
    )
  );

comment on view internal.accessible_channels is
'Channels readable by the authenticated caller (security_invoker). Used by SECURITY DEFINER notification RPCs so document_access, document_access_grants, and channel visibility live in one inlined SQL seam.';

revoke all on internal.accessible_channels from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Single-hop write RLS policies (channels_member_insert & media upload)
-- ----------------------------------------------------------------------------

drop policy if exists channels_member_insert on public.channels;
create policy channels_member_insert on public.channels
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = channels.workspace_id
        and wm.member_id = (select auth.uid())
        and wm.left_at is null
    )
    and internal.can_post_in_document(workspace_id, (select auth.uid()))
  );

drop policy if exists "User can upload own channel chat media" on storage.objects;
create policy "User can upload own channel chat media" on storage.objects
    for insert to authenticated with check (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_as_channel_member((storage.foldername(objects.name))[2])
    );

-- ----------------------------------------------------------------------------
-- 3. Consolidate email-queue & trigger access checks onto shared helper
-- ----------------------------------------------------------------------------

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
    if new.channel_id is not null
       and not internal.can_access_notification_target(new.receiver_user_id, new.channel_id)
    then
        return null;
    end if;
    return new;
end;
$$;

revoke all on function internal.skip_unopenable_notification() from public, anon, authenticated;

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
          and internal.can_access_notification_target(
              eq.user_id,
              n.channel_id,
              eq.workspace_id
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
                     where n.id = eq.notification_id
                       and not internal.can_access_notification_target(
                           eq.user_id,
                           n.channel_id,
                           eq.workspace_id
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

revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant execute on function public.compile_digest_emails() to service_role;

-- ----------------------------------------------------------------------------
-- 4. Consolidate all 5 notification read RPCs + harden mark_workspace_notifications_as_read
-- ----------------------------------------------------------------------------

create or replace function public.get_workspace_notifications(
  p_user_id uuid default null,
  p_workspace_id varchar default null,
  p_limit int default 10,
  p_offset int default 0,
  p_is_read boolean default true
)
returns setof json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
begin
  if v_uid is null then
    return;
  end if;

  -- Preserve prior RLS contract: passing another user's id returns 0 rows.
  if p_user_id is not null and p_user_id <> v_uid then
    return;
  end if;

  -- Return filtered notifications based on workspace, read status, and channel access.
  -- Gated UNION ALL arms with per-branch ORDER BY preserve MergeAppend + One-Time Filter
  -- so unread reads hit partial idx_notifications_receiver_unread_cover in generic plans too.
  return query
  select json_build_object(
    'id', n.id,
    'type', n.type,
    'sender_user_id', n.sender_user_id,
    'receiver_user_id', n.receiver_user_id,
    'message_id', n.message_id,
    'channel_id', n.channel_id,
    'workspace_id', ac.workspace_id,
    'heading_id', ac.heading_id,
    'message_preview', n.message_preview,
    'created_at', n.created_at,
    'readed_at', n.readed_at,
    'action_url', n.action_url,
    'baseline_at', n.baseline_at,
    'sender', json_build_object(
      'id', u.id,
      'avatar_updated_at', u.avatar_updated_at,
      'avatar_url', u.avatar_url,
      'display_name', u.display_name,
      'full_name', u.full_name,
      'username', u.username
    )
  )
  from (
    (
      select n_read.*
      from public.notifications as n_read
      where p_is_read is true
        and n_read.receiver_user_id = v_uid
        and n_read.readed_at is not null
      order by n_read.created_at desc
    )
    union all
    (
      select n_unread.*
      from public.notifications as n_unread
      where p_is_read is not true
        and n_unread.receiver_user_id = v_uid
        and n_unread.readed_at is null
      order by n_unread.created_at desc
    )
  ) as n
  left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
  left join public.users as u on n.sender_user_id = u.id
  where (n.channel_id is null or ac.channel_id is not null)
    and (
      p_workspace_id is null
      or n.channel_id is null
      or ac.workspace_id = p_workspace_id
    )
  order by n.created_at desc
  limit v_limit offset v_offset;
end;
$$;

comment on function public.get_workspace_notifications(uuid, varchar, int, int, boolean) is
'Returns notifications for the authenticated caller, optionally filtered by workspace, with workspace/heading context, pagination, read/unread filtering, and channel/document access checks via internal.accessible_channels.';

revoke execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) from public, anon;
grant execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) to authenticated;

create or replace function public.notifications_summary(
    _workspace_id varchar(36) default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid                   uuid   := auth.uid();
    v_unread_count          bigint := 0;
    v_unread_mention_count  bigint := 0;
    v_last_unread           jsonb  := '[]'::jsonb;
    v_last_unread_mention   jsonb  := '[]'::jsonb;
begin
    if v_uid is null then
        return jsonb_build_object(
            'unread_count',         0,
            'unread_mention_count', 0,
            'last_unread',          '[]'::jsonb,
            'last_unread_mention',  '[]'::jsonb
        );
    end if;

    /*
       If _workspace_id is not NULL, filter notifications by channels in that workspace.
       Otherwise, no workspace filter. A row with no channel (a system alert) is
       account-wide, so it passes in every workspace.
    */

    -- 1) Single COUNT(*) FILTER pass over the partial unread index, grouped by channel_id
    --    before joining internal.accessible_channels so access checks run once per channel.
    with grouped as (
        select
            n.channel_id,
            count(*) as unread_count,
            count(*) filter (
                where n.type = 'mention'::public.notification_category
            ) as unread_mention_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.unread_count), 0)::bigint,
        coalesce(sum(g.unread_mention_count), 0)::bigint
    into v_unread_count, v_unread_mention_count
    from grouped as g
    left join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where (
            g.channel_id is null
            or ac.channel_id is not null
          )
      and (
            _workspace_id is null
            or g.channel_id is null
            or ac.workspace_id = _workspace_id
          );

    -- 2) Last 10 unread notifications (with workspace/heading context and embedded sender data)
    if v_unread_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                ac.workspace_id,
                ac.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              and (
                  n.channel_id is null
                  or ac.channel_id is not null
              )
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or ac.workspace_id = _workspace_id
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    -- 3) Last 10 unread "mention" notifications (with workspace/heading context and embedded sender data)
    if v_unread_mention_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread_mention
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                ac.workspace_id,
                ac.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.type = 'mention'::public.notification_category
              and n.readed_at is null
              and (
                  n.channel_id is null
                  or ac.channel_id is not null
              )
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or ac.workspace_id = _workspace_id
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    return jsonb_build_object(
        'unread_count',         v_unread_count,
        'unread_mention_count', v_unread_mention_count,
        'last_unread',          v_last_unread,
        'last_unread_mention',  v_last_unread_mention
    );
end;
$$;

comment on function public.notifications_summary(varchar) is
'Returns unread counts (via a single channel-grouped COUNT(*) FILTER pass) and the latest 10 unread / mention notifications with workspace/heading context for auth.uid(), enforcing channel/document access via internal.accessible_channels.';

revoke all on function public.notifications_summary(character varying) from public, anon;
grant execute on function public.notifications_summary(character varying) to authenticated;

create or replace function public.get_unread_notifications_paginated(
    _workspace_id varchar(36) default null,
    _type         text        default null,
    _page         int         default 1,
    _page_size    int         default 10
)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_limit  int  := greatest(coalesce(_page_size, 10), 0);
    v_offset int  := greatest(coalesce(_page, 1) - 1, 0) * v_limit;
begin
    if v_uid is null or v_limit = 0 then
        return;
    end if;

    return query
        select to_jsonb(sub.*)
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                ac.workspace_id,
                ac.heading_id,
                n.message_preview,
                n.action_url,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              -- If _type is NULL, allow any type. Otherwise, match it.
              and (
                  _type is null
                  or n.type::text = _type
              )
              and (
                  n.channel_id is null
                  or ac.channel_id is not null
              )
              -- If _workspace_id is NULL, no workspace filter; otherwise match.
              -- System notifications (no channel) are always included.
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or ac.workspace_id = _workspace_id
              )
            order by n.created_at desc
            limit v_limit
            offset v_offset
        ) as sub;
end;
$$;

comment on function public.get_unread_notifications_paginated(varchar, text, int, int) is
'Returns paginated unread notifications with workspace/heading context for auth.uid(), enforcing channel/document access via internal.accessible_channels.';

revoke execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) from public, anon;
grant execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) to authenticated;

create or replace function public.get_unread_notif_counts(
    p_workspace_id varchar default null
)
returns table (
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then
        return query select 0::bigint, 0::bigint;
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where n.type in (
                    'mention'::public.notification_category,
                    'reply'::public.notification_category,
                    'channel_event'::public.notification_category,
                    'system_alert'::public.notification_category
                )
            ) as direct_count,
            count(*) filter (
                where n.type in (
                    'content_change'::public.notification_category,
                    'reaction'::public.notification_category,
                    'message'::public.notification_category
                )
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    left join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where (
            g.channel_id is null
            or ac.channel_id is not null
          )
      and (
            p_workspace_id is null
            or g.channel_id is null
            or ac.workspace_id = p_workspace_id
          );
end;
$$;

comment on function public.get_unread_notif_counts(varchar) is
'Returns direct (mention, reply, channel_event, system_alert) and passive (content_change, reaction, message) unread notification counts for auth.uid(), grouped by channel_id before filtering via internal.accessible_channels. Includes channel_id IS NULL account-wide rows in every workspace.';

revoke all on function public.get_unread_notif_counts(character varying) from public, anon;
grant execute on function public.get_unread_notif_counts(character varying) to authenticated;

create or replace function public.get_unread_counts_by_workspace(
    p_workspace_ids text[]
)
returns table (
    workspace_id varchar,
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null
       or p_workspace_ids is null
       or coalesce(array_length(p_workspace_ids, 1), 0) = 0
    then
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where n.type in (
                    'mention'::public.notification_category,
                    'reply'::public.notification_category,
                    'channel_event'::public.notification_category,
                    'system_alert'::public.notification_category
                )
            ) as direct_count,
            count(*) filter (
                where n.type in (
                    'content_change'::public.notification_category,
                    'reaction'::public.notification_category,
                    'message'::public.notification_category
                )
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
          and n.channel_id is not null
        group by n.channel_id
    )
    select
        ac.workspace_id,
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where ac.workspace_id = any(p_workspace_ids)
    group by ac.workspace_id
    having coalesce(sum(g.direct_count), 0) + coalesce(sum(g.passive_count), 0) > 0;
end;
$$;

comment on function public.get_unread_counts_by_workspace(text[]) is
'Returns per-workspace direct and passive unread notification counts for auth.uid() across the requested workspace IDs, grouped by channel_id before filtering via internal.accessible_channels.';

revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;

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

  update public.notifications n
     set readed_at = now()
   where n.receiver_user_id = v_uid
     and n.readed_at is null
     and (
       n.channel_id is null
       or exists (
         select 1
           from internal.accessible_channels ac
          where ac.channel_id = n.channel_id
            and (p_workspace_id is null or ac.workspace_id = p_workspace_id)
       )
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

-- ----------------------------------------------------------------------------
-- 5. Refresh stale owner-only comment on public.join_workspace
-- ----------------------------------------------------------------------------

comment on function public.join_workspace(varchar(36)) is
'Adds the currently authenticated user to the specified workspace.
Returns TRUE if successful or if user is already a member.
Raises 42501 when the document is trashed or Invite-only and the caller is neither owner nor active grantee.';

-- ----------------------------------------------------------------------------
-- 6. Post-apply schema, policy, view, and privilege assertions
-- ----------------------------------------------------------------------------

do $$
declare
    fn_member_post  regprocedure := 'internal.can_post_as_channel_member(character varying)'::regprocedure;
    fn_target       regprocedure := 'internal.can_access_notification_target(uuid, character varying, character varying)'::regprocedure;
    fn_skip         regprocedure := 'internal.skip_unopenable_notification()'::regprocedure;
    fn_mark_read    regprocedure := 'public.mark_workspace_notifications_as_read(character varying)'::regprocedure;
    f               regprocedure;
    v_with_check    text;
    v_src           text;
    v_relopts       text[];
    bad             text[] := '{}';
begin
    -- 1. Verify internal.can_post_as_channel_member is SECURITY DEFINER + search_path=public,
    --    granted to authenticated + service_role only (not anon/public).
    if not exists (
        select 1
          from pg_proc p
         where p.oid = fn_member_post
           and p.prosecdef
           and coalesce('search_path=public' = any(p.proconfig), false)
    ) then
        bad := bad || 'internal.can_post_as_channel_member missing SECURITY DEFINER or search_path=public';
    end if;

    if has_function_privilege('anon', fn_member_post, 'EXECUTE')
       or not has_function_privilege('authenticated', fn_member_post, 'EXECUTE')
       or not has_function_privilege('service_role', fn_member_post, 'EXECUTE')
    then
        bad := bad || 'internal.can_post_as_channel_member privilege mismatch';
    end if;

    -- 2. Verify internal.can_access_notification_target is SECURITY INVOKER + search_path=public,
    --    closed to anon and authenticated.
    if not exists (
        select 1
          from pg_proc p
         where p.oid = fn_target
           and not p.prosecdef
           and coalesce('search_path=public' = any(p.proconfig), false)
    ) then
        bad := bad || 'internal.can_access_notification_target missing SECURITY INVOKER or search_path=public';
    end if;

    if has_function_privilege('anon', fn_target, 'EXECUTE')
       or has_function_privilege('authenticated', fn_target, 'EXECUTE')
    then
        bad := bad || 'internal.can_access_notification_target exposed to anon or authenticated';
    end if;

    -- 3. Verify internal.accessible_channels view has security_invoker=true and zero client grants.
    select c.reloptions
      into v_relopts
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'internal'
       and c.relname = 'accessible_channels'
       and c.relkind = 'v';

    if v_relopts is null or not ('security_invoker=true' = any(v_relopts)) then
        bad := bad || 'internal.accessible_channels missing security_invoker=true';
    end if;

    if has_table_privilege('anon', 'internal.accessible_channels', 'SELECT')
       or has_table_privilege('authenticated', 'internal.accessible_channels', 'SELECT')
    then
        bad := bad || 'internal.accessible_channels exposed to anon or authenticated';
    end if;

    -- 4. Verify single-hop RLS policies on channels and storage.objects.
    select pg_get_expr(pol.polwithcheck, pol.polrelid)
      into v_with_check
      from pg_policy pol
     where pol.polrelid = 'public.channels'::regclass
       and pol.polname = 'channels_member_insert';

    if v_with_check is null
       or position('can_post_in_document' in v_with_check) = 0
       or position('workspace_members' in v_with_check) = 0
       or position('is_workspace_member' in v_with_check) > 0
    then
        bad := bad || 'channels_member_insert is not single-hop (workspace_members + can_post_in_document)';
    end if;

    select pg_get_expr(pol.polwithcheck, pol.polrelid)
      into v_with_check
      from pg_policy pol
     where pol.polrelid = 'storage.objects'::regclass
       and pol.polname = 'User can upload own channel chat media';

    if v_with_check is null
       or position('can_post_as_channel_member' in v_with_check) = 0
       or position('is_channel_member' in v_with_check) > 0
       or position('can_post_in_channel' in v_with_check) > 0
    then
        bad := bad || 'media upload policy is not single-hop (can_post_as_channel_member)';
    end if;

    -- 5. Verify mark_workspace_notifications_as_read gates on internal.accessible_channels.
    select prosrc into v_src from pg_proc where oid = fn_mark_read;
    if position('internal.accessible_channels' in v_src) = 0 then
        bad := bad || 'mark_workspace_notifications_as_read missing internal.accessible_channels gate';
    end if;

    -- 6. Verify notification RPC privileges (authenticated only, never anon).
    foreach f in array array[
        'public.notifications_summary(character varying)'::regprocedure,
        'public.get_unread_notifications_paginated(character varying, text, integer, integer)'::regprocedure,
        'public.get_unread_notif_counts(character varying)'::regprocedure,
        'public.get_unread_counts_by_workspace(text[])'::regprocedure,
        'public.get_workspace_notifications(uuid, character varying, integer, integer, boolean)'::regprocedure,
        fn_mark_read
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon unexpectedly holds EXECUTE on ' || f::text);
        end if;
        if not has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated lost EXECUTE on ' || f::text);
        end if;
    end loop;

    -- 7. Verify service_role-only / trigger definer functions stay closed to browser roles.
    foreach f in array array[
        'public.process_email_queue()'::regprocedure,
        'public.compile_digest_emails()'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE')
           or has_function_privilege('authenticated', f, 'EXECUTE')
           or not has_function_privilege('service_role', f, 'EXECUTE')
        then
            bad := bad || ('service_role-only privilege mismatch on ' || f::text);
        end if;
    end loop;

    if has_function_privilege('anon', fn_skip, 'EXECUTE')
       or has_function_privilege('authenticated', fn_skip, 'EXECUTE')
    then
        bad := bad || 'internal.skip_unopenable_notification exposed to browser role';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'unify access seams migration verification failed: %', bad;
    end if;
end;
$$;

commit;
