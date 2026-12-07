-- Table: public.document_access
-- Four-tier access mirror copied from Prisma by Hocuspocus with the service role (#396, #826).
-- internal.can_open_document and internal.can_post_in_document read it.
create table if not exists public.document_access (
    document_id    varchar(36) primary key, -- The documentId verbatim, the same value as channels.workspace_id.
    is_private     boolean not null,
    general_access text not null default 'edit',
    owner_id       uuid, -- No foreign key: Prisma owns the owner fact.
    is_deleted     boolean not null default false, -- True while the document is soft-deleted in Trash (#856).
    updated_at     timestamp with time zone not null default now(),
    constraint document_access_general_access_check check (general_access in ('edit', 'comment', 'view', 'invite')),
    constraint document_access_private_lockstep_check check ((general_access = 'invite') = is_private)
);

comment on table public.document_access is
'Four-tier access and soft-delete mirror copied from Prisma by Hocuspocus with the service role. A missing row means open (edit) and live. Clients have no access.';

-- RLS with no policy, and no client grant. Hosted Supabase grants a new public
-- table to anon and authenticated, so the revoke is load-bearing.
alter table public.document_access enable row level security;
revoke all on public.document_access from anon, authenticated;
grant all on public.document_access to service_role;
