-- Anti-spoof RLS and column-lock checks on public.messages.metadata (#831).
-- Runs in one transaction and rolls back so the shared local stack stays untouched.
begin;
create extension if not exists pgtap with schema extensions;

-- 29-lint-hardening.sql §9 takes PUBLIC EXECUTE from new functions that postgres owns.
-- Grant pgTAP helpers to the roles tested inside this rolled-back transaction.
do $$
declare
    fn oid;
begin
    for fn in
        select d.objid
          from pg_depend d
          join pg_extension e on e.oid = d.refobjid
         where e.extname = 'pgtap'
           and d.classid = 'pg_proc'::regclass
           and d.deptype = 'e'
           and not (has_function_privilege('authenticated', d.objid, 'execute')
                    and has_function_privilege('service_role', d.objid, 'execute'))
    loop
        execute format('grant execute on function %s to authenticated, service_role', fn::regprocedure);
    end loop;
end
$$;

select plan(14);

-- Seed author, workspace, PUBLIC channel, and one baseline message.
insert into auth.users (id, email) values
    ('83100000-0000-4000-8000-0000000000a1', 'antispoof-author-831@example.test');

insert into public.workspaces (id, name, slug) values
    ('83100000-0000-4000-8000-0000000000c1', 'Test 831 antispoof', 'test-831-antispoof');

insert into public.channels (id, workspace_id, heading_id, slug, name, created_by, type) values
    (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000c1',
        '83100000-0000-4000-8000-0000000000d1',
        'test-831-public',
        'Test 831 public',
        '83100000-0000-4000-8000-0000000000a1',
        'PUBLIC'
    );

insert into public.messages (id, channel_id, user_id, content, type, metadata) values
    (
        '83100000-0000-4000-8000-0000000000e1',
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'plain baseline',
        'text',
        null
    );

-- 1. Privilege check: authenticated has no UPDATE grant on messages.metadata.
select is(
    has_column_privilege('authenticated', 'public.messages', 'metadata', 'UPDATE'),
    false,
    'authenticated has no UPDATE privilege on public.messages.metadata'
);

-- 2-9. Authenticated client INSERT and UPDATE checks.
set local role authenticated;
set local request.jwt.claims to '{"sub":"83100000-0000-4000-8000-0000000000a1","role":"authenticated"}';

select lives_ok(
    $$insert into public.messages (channel_id, user_id, content, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'null metadata',
        null
      )$$,
    'authenticated insert with metadata NULL succeeds'
);

select lives_ok(
    $$insert into public.messages (channel_id, user_id, content, type, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'comment anchor',
        'comment',
        '{"comment": {"kind": "heading", "content": "hi"}}'::jsonb
      )$$,
    'authenticated insert with comment-only metadata succeeds'
);

select lives_ok(
    $$insert into public.messages (channel_id, user_id, content, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'empty metadata object',
        '{}'::jsonb
      )$$,
    'authenticated insert with empty metadata object succeeds'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'forged agent badge',
        '{"via_agent": true}'::jsonb
      )$$,
    '42501', 'new row violates row-level security policy for table "messages"',
    'authenticated insert with via_agent metadata is rejected by RLS'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'forged pinned flag',
        '{"pinned": true}'::jsonb
      )$$,
    '42501', 'new row violates row-level security policy for table "messages"',
    'authenticated insert with pinned metadata is rejected by RLS'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content, type, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'smuggled agent flag alongside comment',
        'comment',
        '{"comment": {}, "via_agent": true}'::jsonb
      )$$,
    '42501', 'new row violates row-level security policy for table "messages"',
    'authenticated insert combining comment and via_agent metadata is rejected by RLS'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'scalar metadata',
        'true'::jsonb
      )$$,
    '42501', 'new row violates row-level security policy for table "messages"',
    'authenticated insert with JSON scalar metadata is rejected by RLS'
);

select throws_ok(
    $$insert into public.messages (channel_id, user_id, content, metadata)
      values (
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'array metadata',
        '["comment"]'::jsonb
      )$$,
    '42501', 'new row violates row-level security policy for table "messages"',
    'authenticated insert with JSON array metadata is rejected by RLS'
);

select throws_ok(
    $$update public.messages
         set metadata = '{"via_agent": true}'::jsonb
       where id = '83100000-0000-4000-8000-0000000000e1'$$,
    '42501', null,
    'authenticated update trying to inject via_agent metadata is refused'
);

-- 11-12. MCP server path: service_role inserts via_agent metadata cleanly.
reset role;
set local role service_role;
set local request.jwt.claims to '{"role":"service_role"}';

select lives_ok(
    $$insert into public.messages (id, channel_id, user_id, content, type, metadata)
      values (
        '83100000-0000-4000-8000-0000000000e2',
        '83100000-0000-4000-8000-0000000000d1',
        '83100000-0000-4000-8000-0000000000a1',
        'posted via MCP',
        'text',
        '{"via_agent": true}'::jsonb
      )$$,
    'service_role insert with via_agent metadata succeeds'
);

reset role;
select is(
    (select metadata ->> 'via_agent' from public.messages where id = '83100000-0000-4000-8000-0000000000e2'),
    'true',
    'service_role persisted metadata.via_agent = true'
);

-- 13-14. Author can still edit and soft-delete own row carrying server-managed metadata.
set local role authenticated;
set local request.jwt.claims to '{"sub":"83100000-0000-4000-8000-0000000000a1","role":"authenticated"}';

update public.messages
   set content = 'edited after MCP post'
 where id = '83100000-0000-4000-8000-0000000000e2';

reset role;
select is(
    (select content from public.messages where id = '83100000-0000-4000-8000-0000000000e2'),
    'edited after MCP post',
    'author can edit own message that carries via_agent metadata'
);

set local role authenticated;
set local request.jwt.claims to '{"sub":"83100000-0000-4000-8000-0000000000a1","role":"authenticated"}';

update public.messages
   set deleted_at = now()
 where id = '83100000-0000-4000-8000-0000000000e2';

reset role;
select isnt(
    (select deleted_at from public.messages where id = '83100000-0000-4000-8000-0000000000e2'),
    null::timestamptz,
    'author can soft-delete own message that carries via_agent metadata'
);

select * from finish();
rollback;
