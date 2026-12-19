-- ============================================================================
-- Migration: 20261219110000_message_agent_provenance.sql
-- Purpose:   Add non-Realtime public.message_agent_provenance for MCP chat
--            brand attribution ('Claude' | 'ChatGPT' | 'AI'), allow
--            show_ai_labels / mask_ai_app_name in update_notification_preferences,
--            add zero-oracle message-scoped RLS helper
--            internal.can_read_message_agent_provenance(uuid), and project
--            masked app_brand across all 5 chat read RPCs (#899).
-- Objects:   public.message_agent_provenance (table + RLS policies),
--            public.update_notification_preferences(jsonb),
--            internal.can_read_message_agent_provenance(uuid),
--            public.get_channel_aggregate_data(varchar, int, uuid),
--            public.fetch_message_window(varchar, text, text, int, int),
--            public.fetch_messages_since(varchar, bigint, int),
--            public.fetch_media_message_window(varchar, bigint, int),
--            public.fetch_media_messages_since(varchar, bigint, int)
-- Safety:    Idempotent. Paired with scripts/05-1-message_agent_provenance.sql,
--            07-0-notifications.sql, 10-0-func-helpers.sql, 10-functions.sql,
--            10-4-func-chat-media-features.sql, 13-RLS.sql, 29-lint-hardening.sql,
--            and check-grants.sql. Never exposes a user-ID-keyed mask oracle or
--            adds notification_preferences to any client grant.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Non-Realtime table: public.message_agent_provenance
-- ----------------------------------------------------------------------------
create table if not exists public.message_agent_provenance (
    message_id  uuid primary key references public.messages(id) on delete cascade,
    app_brand   text not null check (app_brand in ('Claude', 'ChatGPT', 'AI')),
    created_at  timestamp with time zone not null default now()
);

comment on table public.message_agent_provenance is
'Non-Realtime server-only brand provenance for MCP-posted chat messages. RLS hides branded rows from non-authors when the sender enables mask_ai_app_name.';

comment on column public.message_agent_provenance.message_id is
'FK to public.messages(id); cascades on message hard delete.';

comment on column public.message_agent_provenance.app_brand is
'Allowlisted AI brand label: Claude, ChatGPT, or AI (loopback/unknown/local clients).';

comment on column public.message_agent_provenance.created_at is
'Timestamp when provenance was recorded.';

alter table public.message_agent_provenance enable row level security;
revoke all on table public.message_agent_provenance from public, anon, authenticated;
grant select on table public.message_agent_provenance to anon, authenticated;
grant all on table public.message_agent_provenance to service_role;

-- ----------------------------------------------------------------------------
-- 2. Allow show_ai_labels and mask_ai_app_name in update_notification_preferences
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

-- ----------------------------------------------------------------------------
-- 3. Zero-oracle message-scoped RLS helper and policies
-- ----------------------------------------------------------------------------
create or replace function internal.can_read_message_agent_provenance(p_message_id uuid)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.message_agent_provenance mp
    join public.messages m on m.id = mp.message_id
    join public.channels c on c.id = m.channel_id
    join public.users u on u.id = m.user_id
    where mp.message_id = p_message_id
      and m.deleted_at is null
      and c.deleted_at is null
      and not exists (
        select 1 from public.document_access da
        where da.document_id = c.workspace_id
          and (
            da.is_deleted
            or (
              da.is_private
              and coalesce(da.owner_id = (select auth.uid()), false) = false
              and not exists (
                select 1 from public.document_access_grants g
                where g.document_id = da.document_id
                  and g.user_id = (select auth.uid())
                  and (g.expires_at is null or g.expires_at > now())
              )
            )
          )
      )
      and (
        c.type = 'PUBLIC'
        or (
          (select auth.uid()) is not null
          and exists (
            select 1 from public.channel_members cm
            where cm.channel_id = c.id
              and cm.member_id  = (select auth.uid())
              and cm.left_at is null
          )
        )
      )
      and (
        ((select auth.uid()) is not null and m.user_id = (select auth.uid()))
        or (
          mp.app_brand <> 'AI'
          and not coalesce(u.notification_preferences -> 'mask_ai_app_name' = 'true'::jsonb, false)
        )
      )
  );
$$;

comment on function internal.can_read_message_agent_provenance(uuid) is
'Message-scoped zero-oracle RLS predicate for public.message_agent_provenance. Grants read only on live provenance rows in readable channels; authors always see their own brand, while non-authors and anon only see unmasked non-AI brands.';

revoke all on function internal.can_read_message_agent_provenance(uuid) from public, anon, authenticated;
grant execute on function internal.can_read_message_agent_provenance(uuid) to anon, authenticated, service_role;

drop policy if exists message_agent_provenance_select on public.message_agent_provenance;
create policy message_agent_provenance_select on public.message_agent_provenance
  for select to authenticated
  using (internal.can_read_message_agent_provenance(message_id));

drop policy if exists message_agent_provenance_public_anon_select on public.message_agent_provenance;
create policy message_agent_provenance_public_anon_select on public.message_agent_provenance
  for select to anon
  using (internal.can_read_message_agent_provenance(message_id));

-- ----------------------------------------------------------------------------
-- 4. Update all 5 SECURITY INVOKER chat read RPCs to project masked app_brand
-- ----------------------------------------------------------------------------
create or replace function public.get_channel_aggregate_data(
    input_channel_id varchar(36),
    message_limit int default 20,
    anchor_message_id uuid default null
)
returns table(
    channel_info jsonb,
    last_messages jsonb,
    pinned_messages jsonb,
    is_user_channel_member boolean,
    channel_member_info jsonb,
    total_messages_since_last_read int,
    unread_message boolean,
    last_read_message_id uuid,
    last_read_message_timestamp timestamp with time zone,
    last_read_seq bigint,
    anchor_message_timestamp timestamp with time zone,
    older_cursor timestamp with time zone,
    newer_cursor timestamp with time zone,
    has_more_older boolean,
    has_more_newer boolean,
    peer_max_read_seq bigint
)
language plpgsql
stable
set search_path = public
as $$
declare
    channel_result jsonb;
    messages_result jsonb;
    pinned_result jsonb;
    is_member_result boolean;
    channel_member_info_result jsonb;
    total_messages_since_last_read int;
    last_read_message_id uuid;
    last_read_message_timestamp timestamp with time zone;
    last_read_seq_result bigint;
    unread_message boolean := false;
    anchor_message_timestamp timestamp with time zone;
    resolved_anchor_id uuid;
    before_n int;
    after_n int;
    older_cursor_result timestamp with time zone;
    newer_cursor_result timestamp with time zone;
    has_more_older_result boolean := false;
    has_more_newer_result boolean := false;
    peer_max_read_seq_result bigint;
begin
    select json_build_object(
               'id', c.id,
               'slug', c.slug,
               'name', c.name,
               'created_by', c.created_by,
               'description', c.description,
               'member_limit', c.member_limit,
               'is_avatar_set', c.is_avatar_set,
               'allow_emoji_reactions', c.allow_emoji_reactions,
               'mute_in_app_notifications', c.mute_in_app_notifications,
               'type', c.type,
               'member_count', c.member_count,
               'metadata', c.metadata
           ) into channel_result
    from public.channels c
    where c.id = input_channel_id and c.deleted_at is null;

    if channel_result is null then
        return query select
            null::jsonb                       as channel_info,
            '[]'::jsonb                       as last_messages,
            '[]'::jsonb                       as pinned_messages,
            false                             as is_user_channel_member,
            null::jsonb                       as channel_member_info,
            0                                 as total_messages_since_last_read,
            false                             as unread_message,
            null::uuid                        as last_read_message_id,
            null::timestamp with time zone    as last_read_message_timestamp,
            null::bigint                      as last_read_seq,
            null::timestamp with time zone    as anchor_message_timestamp,
            null::timestamp with time zone    as older_cursor,
            null::timestamp with time zone    as newer_cursor,
            false                             as has_more_older,
            false                             as has_more_newer,
            null::bigint                      as peer_max_read_seq;
        return;
    end if;

    if (channel_result->>'type') <> 'PUBLIC'
       and not exists (
           select 1
           from public.channel_members cm
           where cm.channel_id = input_channel_id
             and cm.member_id  = auth.uid()
             and cm.left_at is null
       )
    then
        raise exception 'Access denied: caller is not a member of channel %.', input_channel_id;
    end if;

    select json_build_object(
            'last_read_message_id', cm.last_read_message_id,
            'last_read_seq', cm.last_read_seq,
            'last_read_update_at', cm.last_read_update_at,
            'joined_at', cm.joined_at,
            'left_at', cm.left_at,
            'mute_in_app_notifications', cm.mute_in_app_notifications,
            'notif_state', cm.notif_state,
            'channel_member_role', cm.channel_member_role,
            'unread_message_count', cm.unread_message_count
        )
    into channel_member_info_result
    from public.channel_members cm
    where cm.channel_id = input_channel_id and cm.member_id = auth.uid();

    is_member_result := (channel_member_info_result is not null);

    if is_member_result then
      select max(cm.last_read_seq) into peer_max_read_seq_result
      from public.channel_members cm
      where cm.channel_id = input_channel_id
        and cm.member_id <> auth.uid()
        and cm.left_at is null;
    end if;

    if is_member_result then
        select cm.last_read_message_id, cm.last_read_seq
          into last_read_message_id, last_read_seq_result
        from public.channel_members cm
        where cm.channel_id = input_channel_id and cm.member_id = auth.uid();

        if last_read_message_id is not null then
            select created_at into last_read_message_timestamp
            from public.messages
            where id = last_read_message_id and deleted_at is null;
        end if;
    end if;

    select count(*) into total_messages_since_last_read
    from public.messages
    where channel_id = input_channel_id
        and deleted_at is null
        and created_at > coalesce(last_read_message_timestamp, 'epoch'::timestamp);

    unread_message := (total_messages_since_last_read > 0);

    resolved_anchor_id := null;
    anchor_message_timestamp := null;

    if anchor_message_id is not null then
        select created_at into anchor_message_timestamp
        from public.messages
        where id = anchor_message_id and channel_id = input_channel_id and deleted_at is null;

        if anchor_message_timestamp is null then
            raise exception 'Anchor message % does not exist or has been deleted.', anchor_message_id;
        end if;
        resolved_anchor_id := anchor_message_id;
    elsif last_read_message_id is not null then
        select created_at into anchor_message_timestamp
        from public.messages
        where id = last_read_message_id and channel_id = input_channel_id and deleted_at is null;

        if anchor_message_timestamp is not null then
            resolved_anchor_id := last_read_message_id;
        end if;
    end if;

    if resolved_anchor_id is null then
        select coalesce(json_agg(t), '[]'::json) into messages_result
        from (
            select m.*,
                json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'fullname', u.full_name,
                    'avatar_url', u.avatar_url,
                    'avatar_updated_at', u.avatar_updated_at
                ) as user_details,
                case
                    when m.reply_to_message_id is not null then
                        (select json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         from public.messages rm
                         left join public.users ru on rm.user_id = ru.id
                         where rm.id = m.reply_to_message_id and rm.deleted_at is null)
                    else null
                end as replied_message_details,
                (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
                mb.id as bookmark_id,
                case
                    when mp.app_brand is not null then mp.app_brand
                    when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
                    else null
                end as app_brand
            from public.messages m
            left join public.users u on m.user_id = u.id
            left join public.message_bookmarks mb on m.id = mb.message_id and mb.user_id = auth.uid()
            left join public.message_agent_provenance mp on mp.message_id = m.id
            where m.channel_id = input_channel_id
                and m.deleted_at is null
                and not (m.type = 'notification' and m.metadata->>'type' in ('user_join_channel', 'channel_created'))
            order by m.created_at desc, m.id desc
            limit message_limit
        ) t;
    else
        if anchor_message_id is null and total_messages_since_last_read > message_limit / 2 then
            before_n := greatest(message_limit / 5, 1);
            after_n := message_limit - before_n;
        else
            before_n := greatest(message_limit / 2, 1);
            after_n := message_limit - before_n;
        end if;

        with messages_before as (
            select m.*,
                json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'fullname', u.full_name,
                    'avatar_url', u.avatar_url,
                    'avatar_updated_at', u.avatar_updated_at
                ) as user_details,
                case
                    when m.reply_to_message_id is not null then
                        (select json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         from public.messages rm
                         left join public.users ru on rm.user_id = ru.id
                         where rm.id = m.reply_to_message_id and rm.deleted_at is null)
                    else null
                end as replied_message_details,
                (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
                mb.id as bookmark_id,
                case
                    when mp.app_brand is not null then mp.app_brand
                    when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
                    else null
                end as app_brand
            from public.messages m
            left join public.users u on m.user_id = u.id
            left join public.message_bookmarks mb on m.id = mb.message_id and mb.user_id = auth.uid()
            left join public.message_agent_provenance mp on mp.message_id = m.id
            where m.channel_id = input_channel_id
                and m.deleted_at is null
                and not (m.type = 'notification' and m.metadata->>'type' in ('user_join_channel', 'channel_created'))
                and m.created_at <= anchor_message_timestamp
            order by m.created_at desc, m.id desc
            limit before_n
        ),
        messages_after as (
            select m.*,
                json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'fullname', u.full_name,
                    'avatar_url', u.avatar_url,
                    'avatar_updated_at', u.avatar_updated_at
                ) as user_details,
                case
                    when m.reply_to_message_id is not null then
                        (select json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         from public.messages rm
                         left join public.users ru on rm.user_id = ru.id
                         where rm.id = m.reply_to_message_id and rm.deleted_at is null)
                    else null
                end as replied_message_details,
                (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
                mb.id as bookmark_id,
                case
                    when mp.app_brand is not null then mp.app_brand
                    when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
                    else null
                end as app_brand
            from public.messages m
            left join public.users u on m.user_id = u.id
            left join public.message_bookmarks mb on m.id = mb.message_id and mb.user_id = auth.uid()
            left join public.message_agent_provenance mp on mp.message_id = m.id
            where m.channel_id = input_channel_id
                and m.deleted_at is null
                and not (m.type = 'notification' and m.metadata->>'type' in ('user_join_channel', 'channel_created'))
                and m.created_at > anchor_message_timestamp
            order by m.created_at asc, m.id asc
            limit after_n
        ),
        combined_messages as (
            select * from messages_before
            union all
            select * from (select * from messages_after order by created_at desc) as sorted_after
        )
        select coalesce(json_agg(cm), '[]'::json) into messages_result
        from (
            select * from combined_messages
            order by created_at desc, id desc
            limit message_limit
        ) cm;
    end if;

    select
        min((m->>'created_at')::timestamptz),
        max((m->>'created_at')::timestamptz)
    into older_cursor_result, newer_cursor_result
    from jsonb_array_elements(messages_result) as m;

    if older_cursor_result is not null then
        select exists (
            select 1
            from public.messages
            where channel_id = input_channel_id
              and deleted_at is null
              and not (type = 'notification' and metadata->>'type' in ('user_join_channel', 'channel_created'))
              and created_at < older_cursor_result
        ) into has_more_older_result;
    end if;

    if newer_cursor_result is not null then
        select exists (
            select 1
            from public.messages
            where channel_id = input_channel_id
              and deleted_at is null
              and not (type = 'notification' and metadata->>'type' in ('user_join_channel', 'channel_created'))
              and created_at > newer_cursor_result
        ) into has_more_newer_result;
    end if;

    select coalesce(json_agg(pm), '[]'::json) into pinned_result
    from public.pinned_messages pm
    join public.messages m on pm.message_id = m.id
    where pm.channel_id = input_channel_id
      and m.deleted_at is null;

    return query select
        channel_result,
        messages_result,
        pinned_result,
        is_member_result,
        channel_member_info_result,
        coalesce(total_messages_since_last_read, 0),
        unread_message,
        last_read_message_id,
        last_read_message_timestamp,
        last_read_seq_result,
        anchor_message_timestamp,
        older_cursor_result,
        newer_cursor_result,
        has_more_older_result,
        has_more_newer_result,
        peer_max_read_seq_result;
end;
$$;

grant execute on function public.get_channel_aggregate_data(character varying, integer, uuid)
  to anon, authenticated, service_role;

create or replace function public.fetch_message_window(
  p_channel_id   varchar(36),
  p_anchor_kind  text,
  p_anchor_value text default null,
  p_before_limit int default 40,
  p_after_limit  int default 40
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_anchor_seq bigint;
  v_response_anchor bigint;
  v_rows jsonb;
  v_has_more_before boolean;
  v_has_more_after boolean;
  v_target_msg_id uuid;
  v_target_channel varchar(36);
begin
  if p_anchor_kind = 'tail' then
    select coalesce(max(seq), 0) into v_anchor_seq
    from public.messages
    where channel_id = p_channel_id and deleted_at is null;
    v_response_anchor := v_anchor_seq;

  elsif p_anchor_kind = 'first_unread' then
    if v_uid is null then
      select coalesce(max(seq), 0) into v_anchor_seq
      from public.messages
      where channel_id = p_channel_id and deleted_at is null;
      v_response_anchor := null;
    else
      select min(m.seq) into v_anchor_seq
      from public.messages m
      join public.channel_members cm on cm.channel_id = m.channel_id
      where m.channel_id = p_channel_id
        and m.deleted_at is null
        and cm.member_id = v_uid
        and m.seq > cm.last_read_seq;
      if v_anchor_seq is null then
        select coalesce(max(seq), 0) into v_anchor_seq
        from public.messages
        where channel_id = p_channel_id and deleted_at is null;
        v_response_anchor := null;
      else
        v_response_anchor := v_anchor_seq;
      end if;
    end if;

  elsif p_anchor_kind = 'message_id' then
    v_target_msg_id := p_anchor_value::uuid;
    select channel_id, seq into v_target_channel, v_anchor_seq
    from public.messages
    where id = v_target_msg_id and deleted_at is null;
    if v_target_channel is null or v_target_channel <> p_channel_id then
      raise exception 'message not found or not in channel' using errcode = '42501';
    end if;
    v_response_anchor := v_anchor_seq;

  elsif p_anchor_kind = 'before_seq' then
    v_anchor_seq := (p_anchor_value::bigint) - 1;
    v_response_anchor := v_anchor_seq;
    select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
      into v_rows
      from (
        select m.*,
          json_build_object(
            'id', u.id,
            'username', u.username,
            'fullname', u.full_name,
            'avatar_url', u.avatar_url,
            'avatar_updated_at', u.avatar_updated_at
          ) as user_details,
          (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
          mb.id as bookmark_id,
          case
            when mp.app_brand is not null then mp.app_brand
            when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
            else null
          end as app_brand
        from public.messages m
        left join public.users u on u.id = m.user_id
        left join public.message_bookmarks mb
          on mb.message_id = m.id and mb.user_id = (select auth.uid())
        left join public.message_agent_provenance mp
          on mp.message_id = m.id
        where m.channel_id = p_channel_id
          and m.deleted_at is null
          and m.seq < (p_anchor_value::bigint)
        order by m.seq desc
        limit p_before_limit
      ) t;
    v_has_more_before := exists (
      select 1 from public.messages
      where channel_id = p_channel_id and deleted_at is null
        and seq < coalesce(
          (select min((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
          (p_anchor_value::bigint)
        )
    );
    v_has_more_after := true;
    return jsonb_build_object(
      'rows', v_rows,
      'anchor_seq', v_response_anchor,
      'has_more_before', v_has_more_before,
      'has_more_after', v_has_more_after
    );

  else
    raise exception 'invalid anchor_kind: %', p_anchor_kind using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  into v_rows
  from (
    (
      select m.*,
        json_build_object(
          'id', u.id,
          'username', u.username,
          'fullname', u.full_name,
          'avatar_url', u.avatar_url,
          'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
        mb.id as bookmark_id,
        case
          when mp.app_brand is not null then mp.app_brand
          when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
          else null
        end as app_brand
      from public.messages m
      left join public.users u on u.id = m.user_id
      left join public.message_bookmarks mb
        on mb.message_id = m.id and mb.user_id = (select auth.uid())
      left join public.message_agent_provenance mp
        on mp.message_id = m.id
      where m.channel_id = p_channel_id and m.deleted_at is null and m.seq <= v_anchor_seq
      order by m.seq desc limit p_before_limit + 1
    )
    union all
    (
      select m.*,
        json_build_object(
          'id', u.id,
          'username', u.username,
          'fullname', u.full_name,
          'avatar_url', u.avatar_url,
          'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
        mb.id as bookmark_id,
        case
          when mp.app_brand is not null then mp.app_brand
          when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
          else null
        end as app_brand
      from public.messages m
      left join public.users u on u.id = m.user_id
      left join public.message_bookmarks mb
        on mb.message_id = m.id and mb.user_id = (select auth.uid())
      left join public.message_agent_provenance mp
        on mp.message_id = m.id
      where m.channel_id = p_channel_id and m.deleted_at is null and m.seq > v_anchor_seq
      order by m.seq asc limit p_after_limit
    )
  ) t;

  select exists (
    select 1 from public.messages
    where channel_id = p_channel_id and deleted_at is null
      and seq < coalesce(
        (select min((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
        v_anchor_seq + 1
      )
  ) into v_has_more_before;

  select exists (
    select 1 from public.messages
    where channel_id = p_channel_id and deleted_at is null
      and seq > coalesce(
        (select max((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
        v_anchor_seq - 1
      )
  ) into v_has_more_after;

  return jsonb_build_object(
    'rows', v_rows,
    'anchor_seq', v_response_anchor,
    'has_more_before', v_has_more_before,
    'has_more_after', v_has_more_after
  );
end;
$$;

grant execute on function public.fetch_message_window(varchar, text, text, int, int)
  to authenticated, anon;

create or replace function public.fetch_messages_since(
  p_channel_id varchar(36),
  p_since_seq  bigint,
  p_limit      int default 100
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  from (
    select m.*,
      json_build_object(
        'id', u.id,
        'username', u.username,
        'fullname', u.full_name,
        'avatar_url', u.avatar_url,
        'avatar_updated_at', u.avatar_updated_at
      ) as user_details,
      (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
      mb.id as bookmark_id,
      case
        when mp.app_brand is not null then mp.app_brand
        when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
        else null
      end as app_brand
    from public.messages m
    left join public.users u on u.id = m.user_id
    left join public.message_bookmarks mb
      on mb.message_id = m.id and mb.user_id = (select auth.uid())
    left join public.message_agent_provenance mp
      on mp.message_id = m.id
    where m.channel_id = p_channel_id
      and m.seq > p_since_seq
      and m.deleted_at is null
    order by m.seq asc
    limit p_limit
  ) t;
$$;

grant execute on function public.fetch_messages_since(varchar, bigint, int)
  to authenticated, anon;

create or replace function public.fetch_media_message_window(
  p_channel_id varchar,
  p_before_seq bigint default null,
  p_limit int default 40
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_rows jsonb;
  v_min_seq bigint;
  v_has_more_before boolean;
begin
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
    into v_rows
    from (
      select m.*,
        json_build_object(
          'id', u.id,
          'username', u.username,
          'fullname', u.full_name,
          'avatar_url', u.avatar_url,
          'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
        mb.id as bookmark_id,
        case
          when mp.app_brand is not null then mp.app_brand
          when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
          else null
        end as app_brand
      from public.messages m
      left join public.users u on u.id = m.user_id
      left join public.message_bookmarks mb
        on mb.message_id = m.id and mb.user_id = (select auth.uid())
      left join public.message_agent_provenance mp
        on mp.message_id = m.id
      where m.channel_id = p_channel_id
        and m.deleted_at is null
        and m.medias is not null
        and jsonb_typeof(m.medias) = 'array'
        and jsonb_array_length(m.medias) > 0
        and (p_before_seq is null or m.seq < p_before_seq)
      order by m.seq desc
      limit greatest(p_limit, 1)
    ) t;

  if v_rows = '[]'::jsonb then
    return jsonb_build_object(
      'rows', '[]'::jsonb,
      'anchor_seq', null,
      'has_more_before', false,
      'has_more_after', false
    );
  end if;

  select min((elem->>'seq')::bigint)
    into v_min_seq
    from jsonb_array_elements(v_rows) elem;

  v_has_more_before := exists (
    select 1
    from public.messages m
    where m.channel_id = p_channel_id
      and m.deleted_at is null
      and m.medias is not null
      and jsonb_typeof(m.medias) = 'array'
      and jsonb_array_length(m.medias) > 0
      and m.seq < v_min_seq
  );

  return jsonb_build_object(
    'rows', v_rows,
    'anchor_seq', null,
    'has_more_before', v_has_more_before,
    'has_more_after', false
  );
end;
$$;

grant execute on function public.fetch_media_message_window(varchar, bigint, int)
  to authenticated, anon;

create or replace function public.fetch_media_messages_since(
  p_channel_id varchar(36),
  p_since_seq bigint,
  p_limit int default 100
) returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  from (
    select m.*,
      json_build_object(
        'id', u.id,
        'username', u.username,
        'fullname', u.full_name,
        'avatar_url', u.avatar_url,
        'avatar_updated_at', u.avatar_updated_at
      ) as user_details,
      (mb.id is not null and mb.archived_at is null and mb.marked_at is null) as is_bookmarked,
      mb.id as bookmark_id,
      case
        when mp.app_brand is not null then mp.app_brand
        when m.metadata -> 'via_agent' = 'true'::jsonb then 'AI'
        else null
      end as app_brand
    from public.messages m
    left join public.users u on u.id = m.user_id
    left join public.message_bookmarks mb
      on mb.message_id = m.id and mb.user_id = (select auth.uid())
    left join public.message_agent_provenance mp
      on mp.message_id = m.id
    where m.channel_id = p_channel_id
      and m.seq > p_since_seq
      and m.deleted_at is null
      and m.medias is not null
      and jsonb_typeof(m.medias) = 'array'
      and jsonb_array_length(m.medias) > 0
    order by m.seq asc
    limit p_limit
  ) t;
$$;

grant execute on function public.fetch_media_messages_since(varchar, bigint, int)
  to authenticated, anon;

-- ----------------------------------------------------------------------------
-- 5. Post-apply RLS, privilege, and non-Realtime assertions
-- ----------------------------------------------------------------------------
do $$
declare
  v_helper oid := 'internal.can_read_message_agent_provenance(uuid)'::regprocedure;
  bad text[] := '{}';
begin
  if not exists (
    select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'message_agent_provenance'
       and c.relrowsecurity
  ) then
    bad := bad || 'public.message_agent_provenance RLS is disabled';
  end if;

  if has_table_privilege('anon', 'public.message_agent_provenance', 'INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated', 'public.message_agent_provenance', 'INSERT,UPDATE,DELETE') then
    bad := bad || 'browser roles must not hold write privileges on public.message_agent_provenance';
  end if;

  if not has_table_privilege('anon', 'public.message_agent_provenance', 'SELECT')
     or not has_table_privilege('authenticated', 'public.message_agent_provenance', 'SELECT') then
    bad := bad || 'browser roles must hold SELECT on public.message_agent_provenance';
  end if;

  if exists (
    select 1
      from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'message_agent_provenance'
  ) then
    bad := bad || 'public.message_agent_provenance must not be in supabase_realtime publication';
  end if;

  if not has_function_privilege('anon', v_helper, 'EXECUTE')
     or not has_function_privilege('authenticated', v_helper, 'EXECUTE')
     or not has_function_privilege('service_role', v_helper, 'EXECUTE') then
    bad := bad || 'internal.can_read_message_agent_provenance missing required EXECUTE grants';
  end if;

  if has_column_privilege('anon', 'public.users', 'notification_preferences', 'SELECT')
     or has_column_privilege('authenticated', 'public.users', 'notification_preferences', 'SELECT') then
    bad := bad || 'notification_preferences must remain hidden from browser roles';
  end if;

  if cardinality(bad) > 0 then
    raise exception 'message_agent_provenance verification failed: %', bad;
  end if;
end;
$$;

commit;
