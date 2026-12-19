-- Consolidates message hydration into internal.hydrated_messages (security_invoker),
-- drops public.user_details_json(public.users) after inlining its sole bookmark caller,
-- and introduces internal.notification_salience(public.notification_category) so both
-- unread-count RPCs classify every enum label (fixing the silent 'direct_message' drop).
-- Pairs with scripts/10-0-func-helpers.sql, 07-bookmark-functions.sql,
-- 10-4-func-chat-media-features.sql, and 10-functions.sql.

begin;

create schema if not exists internal;
grant usage on schema internal to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. Shared security_invoker message hydration view
-- ---------------------------------------------------------------------------
-- PostgreSQL expands `m.*` at CREATE VIEW time; any future `ALTER TABLE
-- public.messages ADD COLUMN` that chat read RPCs must return needs a
-- `CREATE OR REPLACE VIEW internal.hydrated_messages` (one view instead of
-- nine query blocks). `replied_message_details` stays out of this view
-- because only get_channel_aggregate_data projects it.
create or replace view internal.hydrated_messages
with (security_invoker = true) as
select
  m.*,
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
from public.messages as m
left join public.users as u
  on u.id = m.user_id
left join public.message_bookmarks as mb
  on mb.message_id = m.id
 and mb.user_id = (select auth.uid())
left join public.message_agent_provenance as mp
  on mp.message_id = m.id;

comment on view internal.hydrated_messages is
'Message rows hydrated with public user_details, caller bookmark state, and zero-oracle app_brand (security_invoker). Used by all 5 SECURITY INVOKER chat read RPCs so hydration joins live in one inlined SQL seam.';

revoke all on internal.hydrated_messages from public;
grant select on internal.hydrated_messages to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Single source of truth for direct-vs-passive unread notification salience
-- ---------------------------------------------------------------------------
create or replace function internal.notification_salience(
  p_type public.notification_category
)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case p_type
    when 'mention'::public.notification_category then 'direct'
    when 'reply'::public.notification_category then 'direct'
    when 'channel_event'::public.notification_category then 'direct'
    when 'system_alert'::public.notification_category then 'direct'
    when 'direct_message'::public.notification_category then 'direct'
    when 'invitation'::public.notification_category then 'direct'
    when 'access_request'::public.notification_category then 'direct'
    when 'content_change'::public.notification_category then 'passive'
    when 'reaction'::public.notification_category then 'passive'
    when 'message'::public.notification_category then 'passive'
    else null
  end;
$$;

comment on function internal.notification_salience(public.notification_category) is
'Maps each public.notification_category value to ''direct'' or ''passive'' unread salience (NULL if unclassified so pgTAP catches enum drift).';

revoke all on function internal.notification_salience(public.notification_category) from public, anon, authenticated;
grant execute on function internal.notification_salience(public.notification_category) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Inline user_details in get_user_bookmarks and drop public.user_details_json
-- ---------------------------------------------------------------------------
create or replace function public.get_user_bookmarks(
    p_workspace_id varchar(36) default null,
    p_archived boolean default false,
    p_limit int default 50,
    p_offset int default 0,
    p_marked_as_read boolean default null
)
returns table (
    bookmark_id bigint,
    bookmark_created_at timestamptz,
    bookmark_updated_at timestamptz,
    bookmark_archived_at timestamptz,
    bookmark_marked_at timestamptz,
    bookmark_metadata jsonb,
    message_id uuid,
    message_content text,
    message_html text,
    message_created_at timestamptz,
    message_user_id uuid,
    message_channel_id varchar,
    message_type message_type,
    user_details jsonb,
    channel_name text,
    channel_slug text,
    workspace_id varchar,
    workspace_name text,
    workspace_slug text
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    return query
    select
        mb.id as bookmark_id,
        mb.created_at as bookmark_created_at,
        mb.updated_at as bookmark_updated_at,
        mb.archived_at as bookmark_archived_at,
        mb.marked_at as bookmark_marked_at,
        mb.metadata as bookmark_metadata,
        m.id as message_id,
        message_content_preview(m.content, m.medias, m.type) as message_content,
        m.html as message_html,
        m.created_at as message_created_at,
        m.user_id as message_user_id,
        m.channel_id as message_channel_id,
        m.type as message_type,
        jsonb_build_object(
            'id', u.id,
            'username', u.username,
            'fullname', u.full_name,
            'avatar_url', u.avatar_url,
            'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        c.name as channel_name,
        c.slug as channel_slug,
        w.id as workspace_id,
        w.name as workspace_name,
        w.slug as workspace_slug
    from message_bookmarks mb
    join messages m on mb.message_id = m.id
    join users u on m.user_id = u.id
    join channels c on m.channel_id = c.id
    join workspaces w on c.workspace_id = w.id
    where mb.user_id = v_user_id
        and m.deleted_at is null
        and c.deleted_at is null
        and w.deleted_at is null
        and internal.can_read_channel(m.channel_id)
        and (p_workspace_id is null or w.id = p_workspace_id)
        and (
            (p_archived = true and mb.archived_at is not null)
            or (p_archived = false and mb.archived_at is null)
        )
        and (
            p_marked_as_read is null
            or (p_marked_as_read = true and mb.marked_at is not null)
            or (p_marked_as_read = false and mb.marked_at is null)
        )
    order by mb.created_at desc
    limit p_limit
    offset p_offset;
end;
$$;

comment on function public.get_user_bookmarks is 'Bookmark panel lists: archive tab (p_archived true), in progress (false + marked false), read (false + marked true).';

revoke all on function public.get_user_bookmarks(character varying, boolean, integer, integer, boolean) from public, anon;
grant execute on function public.get_user_bookmarks(character varying, boolean, integer, integer, boolean) to authenticated, service_role;

drop function if exists public.user_details_json(public.users);

-- ---------------------------------------------------------------------------
-- 4. Route all 5 SECURITY INVOKER chat read RPCs through internal.hydrated_messages
-- ---------------------------------------------------------------------------
create or replace function get_channel_aggregate_data(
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
    -- Check if the channel exists and is not deleted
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
            select hm.*,
                case
                    when hm.reply_to_message_id is not null then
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
                         where rm.id = hm.reply_to_message_id and rm.deleted_at is null)
                    else null
                end as replied_message_details
            from internal.hydrated_messages hm
            where hm.channel_id = input_channel_id
                and hm.deleted_at is null
                and not (hm.type = 'notification' and hm.metadata->>'type' in ('user_join_channel', 'channel_created'))
            order by hm.created_at desc, hm.id desc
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
            select hm.*,
                case
                    when hm.reply_to_message_id is not null then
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
                         where rm.id = hm.reply_to_message_id and rm.deleted_at is null)
                    else null
                end as replied_message_details
            from internal.hydrated_messages hm
            where hm.channel_id = input_channel_id
                and hm.deleted_at is null
                and not (hm.type = 'notification' and hm.metadata->>'type' in ('user_join_channel', 'channel_created'))
                and hm.created_at <= anchor_message_timestamp
            order by hm.created_at desc, hm.id desc
            limit before_n
        ),
        messages_after as (
            select hm.*,
                case
                    when hm.reply_to_message_id is not null then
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
                         where rm.id = hm.reply_to_message_id and rm.deleted_at is null)
                    else null
                end as replied_message_details
            from internal.hydrated_messages hm
            where hm.channel_id = input_channel_id
                and hm.deleted_at is null
                and not (hm.type = 'notification' and hm.metadata->>'type' in ('user_join_channel', 'channel_created'))
                and hm.created_at > anchor_message_timestamp
            order by hm.created_at asc, hm.id asc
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

grant execute on function public.get_channel_aggregate_data(character varying, integer, uuid) to anon, authenticated, service_role;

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
        select hm.*
        from internal.hydrated_messages hm
        where hm.channel_id = p_channel_id
          and hm.deleted_at is null
          and hm.seq < (p_anchor_value::bigint)
        order by hm.seq desc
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
      select hm.*
      from internal.hydrated_messages hm
      where hm.channel_id = p_channel_id and hm.deleted_at is null and hm.seq <= v_anchor_seq
      order by hm.seq desc limit p_before_limit + 1
    )
    union all
    (
      select hm.*
      from internal.hydrated_messages hm
      where hm.channel_id = p_channel_id and hm.deleted_at is null and hm.seq > v_anchor_seq
      order by hm.seq asc limit p_after_limit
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

grant execute on function public.fetch_message_window(varchar, text, text, int, int) to authenticated, anon;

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
    select hm.*
    from internal.hydrated_messages hm
    where hm.channel_id = p_channel_id
      and hm.seq > p_since_seq
      and hm.deleted_at is null
    order by hm.seq asc
    limit p_limit
  ) t;
$$;

grant execute on function public.fetch_messages_since(varchar, bigint, int) to authenticated, anon;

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
      select hm.*
      from internal.hydrated_messages hm
      where hm.channel_id = p_channel_id
        and hm.deleted_at is null
        and hm.medias is not null
        and jsonb_typeof(hm.medias) = 'array'
        and jsonb_array_length(hm.medias) > 0
        and (p_before_seq is null or hm.seq < p_before_seq)
      order by hm.seq desc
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

comment on function public.fetch_media_message_window(varchar, bigint, int) is
  'Returns a descending-fetched, ascending-ordered page of messages that have attachments.';

grant execute on function public.fetch_media_message_window(varchar, bigint, int) to authenticated, anon;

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
    select hm.*
    from internal.hydrated_messages hm
    where hm.channel_id = p_channel_id
      and hm.seq > p_since_seq
      and hm.deleted_at is null
      and hm.medias is not null
      and jsonb_typeof(hm.medias) = 'array'
      and jsonb_array_length(hm.medias) > 0
    order by hm.seq asc
    limit p_limit
  ) t;
$$;

comment on function public.fetch_media_messages_since(varchar, bigint, int) is
  'Catchup refetch for media-only feed: messages with attachments and seq > p_since_seq.';

grant execute on function public.fetch_media_messages_since(varchar, bigint, int) to authenticated, anon;

-- ---------------------------------------------------------------------------
-- 5. Route unread-count RPCs through internal.notification_salience
-- ---------------------------------------------------------------------------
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
                where internal.notification_salience(n.type) = 'direct'
            ) as direct_count,
            count(*) filter (
                where internal.notification_salience(n.type) = 'passive'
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
'Returns direct and passive unread notification counts (classified by internal.notification_salience) for auth.uid(), grouped by channel_id before filtering via internal.accessible_channels. Includes channel_id IS NULL account-wide rows in every workspace.';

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
                where internal.notification_salience(n.type) = 'direct'
            ) as direct_count,
            count(*) filter (
                where internal.notification_salience(n.type) = 'passive'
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
'Returns per-workspace direct and passive unread notification counts (classified by internal.notification_salience) for auth.uid() across the requested workspace IDs, grouped by channel_id before filtering via internal.accessible_channels.';

revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Post-apply verification assertions
-- ---------------------------------------------------------------------------
do $$
declare
    v_unclassified int;
    v_view_opts text[];
begin
    if to_regprocedure('public.user_details_json(public.users)') is not null then
        raise exception 'public.user_details_json(public.users) should have been dropped';
    end if;

    select c.reloptions into v_view_opts
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'internal'
       and c.relname = 'hydrated_messages'
       and c.relkind = 'v';

    if v_view_opts is null or not ('security_invoker=true' = any(v_view_opts)) then
        raise exception 'internal.hydrated_messages must exist with security_invoker=true';
    end if;

    if not (
        has_table_privilege('anon', 'internal.hydrated_messages', 'SELECT')
        and has_table_privilege('authenticated', 'internal.hydrated_messages', 'SELECT')
        and has_table_privilege('service_role', 'internal.hydrated_messages', 'SELECT')
    ) then
        raise exception 'internal.hydrated_messages SELECT grants missing for anon/authenticated/service_role';
    end if;

    if has_function_privilege('anon', 'internal.notification_salience(public.notification_category)', 'EXECUTE')
       or has_function_privilege('authenticated', 'internal.notification_salience(public.notification_category)', 'EXECUTE')
       or not has_function_privilege('service_role', 'internal.notification_salience(public.notification_category)', 'EXECUTE') then
        raise exception 'internal.notification_salience EXECUTE privileges must be service_role-only';
    end if;

    select count(*)::int into v_unclassified
      from pg_enum e
      join pg_type t on t.oid = e.enumtypid
      join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = 'public'
       and t.typname = 'notification_category'
       and coalesce(internal.notification_salience(e.enumlabel::public.notification_category), '') not in ('direct', 'passive');

    if v_unclassified <> 0 then
        raise exception 'internal.notification_salience left % notification_category value(s) unclassified', v_unclassified;
    end if;
end
$$;

commit;
