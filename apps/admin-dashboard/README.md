# @docs.plus/admin-dashboard

Admin dashboard for docs.plus. Manage users, documents, delivery health, and MCP usage across five operational domains.

## Tech Stack

- **Framework:** Next.js 16 (Pages Router + Turbopack, static prerendering)
- **UI:** React 19, Tailwind CSS 4, DaisyUI, Floating UI
- **Charts:** Recharts (lazy-loaded behind an error boundary)
- **Auth:** Supabase Auth (Google sign-in + `is_admin()` gate)
- **State:** React Query

## Development

```bash
# From monorepo root
bun run dev:admin       # Start on port 3100

# From this directory
bun run dev             # Uses ../../.env.local
```

## Scripts

| Script      | Description                                            |
| ----------- | ------------------------------------------------------ |
| `dev`       | Start dev server on port 3100 (local env)              |
| `dev:ci`    | Start dev server on port 3100 (no dotenv; CI sets env) |
| `build`     | Production build (`.env.production`)                   |
| `build:ci`  | Clean-room build (CI sets env vars)                    |
| `start`     | Start standalone server with local env                 |
| `typecheck` | Run `bun check --no-script`                            |

Run ESLint from the monorepo root with `bun run lint`.

## Domains

- **Overview (`/`)**: platform KPIs, active users (7d/30d), signup and view trends, lifecycle segments, and top viewed documents.
- **Users (`/users`)**: user directory, ghost accounts triage, anonymous sessions cleanup, and the user detail drawer.
- **Documents (`/documents`)**: document catalog, stale documents audit, chat media quota usage, and the document detail drawer.
- **Delivery (`/delivery`)**: push and email gateway status, read-only email setup, digest settings, failure breakdowns, bounces, and DLQ inspection.
- **MCP (`/mcp`)**: connected AI app call counts, distinct callers, tool outcomes, and registered OAuth clients.

## Project Structure

```
src/
├── pages/         # Five domain routes (/, /users, /documents, /delivery, /mcp) + login/unauthorized
├── components/    # Shared UI primitives (auth, charts, layout, tables, ui) + domain tabs (users, documents, delivery)
├── contexts/      # AdminAuthContext (shared session and admin identity)
├── hooks/         # React Query data hooks and table param state
├── services/      # adminSession.ts, adminCache.ts, and api.ts (service_role hocuspocus admin API)
├── constants/     # Config, navigation, and optional ops links
├── lib/           # Supabase browser client, adminTheme.ts, and adminDocumentAccess.ts
├── types/         # Shared TypeScript types
├── utils/         # Pure helpers (format, logger, twMerge)
└── styles/        # Global styles and docsplus light/dark theme tokens
```

## Environment Variables

Uses the same env files as the main webapp. Key variables:

- `NEXT_PUBLIC_SUPABASE_URL` — Supabase project URL.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase anonymous key (used only for Auth sign-in and `is_admin()`).
- `NEXT_PUBLIC_API_URL` — hocuspocus REST origin (`https://<API_HOST>` or the same-origin `https://<ADMIN_HOST>`, without `/api`).
- `NEXT_PUBLIC_APP_URL` — main webapp URL for "open in app" document links.
- `NEXT_PUBLIC_GRAFANA_URL`, `NEXT_PUBLIC_LOKI_URL`, `NEXT_PUBLIC_GLITCHTIP_URL` — optional telemetry links shown in the sidebar footer when set.

## Access

Admin dashboard runs on port **3100** by default:

- Local: http://localhost:3100
- Google sign-in only. Your user needs an `admin_users` row. See [Sign in to the admin dashboard locally](../../CONTRIBUTING.md#sign-in-to-the-admin-dashboard-locally).

---

See [root README](../../README.md) for full setup instructions.
