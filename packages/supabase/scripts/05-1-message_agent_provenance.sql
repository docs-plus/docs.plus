-- Table: public.message_agent_provenance
-- Non-Realtime server-only brand provenance for MCP-posted chat messages (#899).
-- Intentionally excluded from the supabase_realtime publication so Realtime
-- postgres_changes never broadcasts raw brand names past sender masking.
-- Writes go through service_role (MCP server); browser reads are RLS-gated
-- via internal.can_read_message_agent_provenance(message_id).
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

-- RLS with explicit revokes. Browser SELECT grants and policies live in 13-RLS.sql
-- and 29-lint-hardening.sql §3; clients never write directly to this table.
alter table public.message_agent_provenance enable row level security;
revoke all on table public.message_agent_provenance from public, anon, authenticated;
grant all on table public.message_agent_provenance to service_role;
