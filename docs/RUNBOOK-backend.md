# Backend runbook

What to do when a backend alert fires. It covers document persistence, Redis, the dead-letter queue, the collaboration container's memory, and email delivery. It does not cover the edge, Supabase, the webapp, or any other alert.

Each section below matches one Grafana alert, except [Email](#email), which covers five. Each alert links here through its `runbook_url` annotation.

## Before you start

Every command runs on the server, in the directory that holds `docker-compose.prod.yml`. Set this shorthand first. The rest of this page uses `dc`.

```bash
alias dc='docker compose -p docsplus -f docker-compose.prod.yml --env-file .env.production'
```

`hocuspocus-server` and `hocuspocus-worker` each run two replicas. `exec` needs `--index`, and the numbers are not always 1 and 2. List them before you exec into one.

```bash
dc ps --format "{{.Service}} {{.Name}}"
```

`logs` and `restart` need no index. They cover both replicas.

## Document saves rejected

Grafana alert: `Document saves rejected (writes dropped)`. Severity critical. It fires on the first rejection, with no tolerance band.

**The loss already happened.** One room lost every edit since its last successful save. Nothing recovers those edits. Every other room kept its own.

The alert carries `reason`, not the document name. The logs name the document. Commands below use the `dc` alias from [Before you start](#before-you-start).

1. Read `reason` on the alert. `version-collision` means two writers raced for the same version number twice and the flush was dropped. `fallback-save-failed` means the direct database write failed too.
2. Name the affected documents.

   ```bash
   dc logs --since 30m hocuspocus-server | grep -E 'Fallback save (failed|lost)'
   ```

   `Fallback save failed - document may be lost` is `fallback-save-failed`. `Fallback save lost the version race twice - flush dropped` is `version-collision`.

3. Check what else fired in the same 10-minute window. `Postgres down`, `Postgres connection saturation`, `Redis near maxmemory` and `store-documents queue backlog` are the usual causes. Fix the cause; the rejection is a symptom.
4. Tell the owner of each named document. The version history holds their last successful save, so they can see how far back the loss goes.

**Mechanism.** The store hook never throws. A throw would leave Hocuspocus's debouncer holding a rejected promise for the process lifetime, which stops saves for every room and blocks shutdown. The hook therefore counts `document_store_rejections_total`, logs, reports to Sentry, and returns. That counter is the only remaining trace of the dropped write, which is why this alert exists.

## Edits arriving but no document saved

Grafana alert: `Edits arriving but no document saved`. Severity critical. It uses a 10-minute window plus `for: 10m`, so it fires after 20 minutes in which edits reached `hocuspocus-server` and no save finished.

The rule counts edits, not open sockets, so readers who never type cannot fire it. It is fleet-wide on purpose. Both replicas count an edit relayed through Redis, but only the replica that received it saves it.

Commands below use the `dc` alias from [Before you start](#before-you-start).

1. Check Redis first. A Redis outage pauses every save, and no save counter moves. `Redis down` fires in the same window when this is the cause. Go to [Redis down](#redis-down).
2. Confirm edits are still arriving. `sum(rate(ydoc_update_bytes_count{job="hocuspocus-server"}[10m]))` must be above zero. If it is zero, the stall is over and the alert clears on its own.
3. Capture the logs of both replicas, and look for `Caught error during storeDocumentHooks`.

   ```bash
   dc logs --since 1h hocuspocus-server > /tmp/hocuspocus-persist-stall.log
   ```

4. Restart only as a last resort, and only when Redis is healthy and saves stay at zero for another 10 minutes. A restart drops every live connection on that replica. `dc restart hocuspocus-server` restarts both replicas at once, so restart one container at a time instead. Names come from `dc ps`.

   ```bash
   docker restart docsplus-hocuspocus-server-<n>
   ```

5. Confirm saves resumed. `sum(rate(document_persist_duration_seconds_count{job="hocuspocus-server"}[10m]))` must go above zero.

## Redis down

Grafana alert: `Redis down (redis_up==0)`. Severity critical, after 1 minute.

**Saves pause silently while Redis is down.** The store lock fails after about 43 seconds with an empty error, so no save counter and no rejection counter moves. This alert is the only signal. Edits stay in the loaded rooms. They save on the next edit or when the room closes, once Redis is back. A room that closes during the outage loses the edits it had not saved yet.

1. Check the container.

   ```bash
   dc ps -a redis
   dc logs --since 30m redis
   ```

2. Start it if it stopped. Redis keeps its data in an append-only file, so the queues survive a restart.

   ```bash
   dc up -d redis
   ```

3. Confirm saves resumed, as in step 5 of [Edits arriving but no document saved](#edits-arriving-but-no-document-saved).

**If the container is `healthy`, check the password first.** Redis runs with `--requirepass` (#438). An exporter that logs `Couldn't connect to redis instance` reads a different `REDIS_PASSWORD` from `.env.observability` than Redis has from `.env.production`. Make the two equal, then recreate `redis-exporter`. While the observability deploy runs before a Redis restart, this alert fires for a few minutes and then clears.

If the apps log `NOAUTH` after a deploy, this turns the password off at once, until the next Redis recreate:

```bash
dc exec redis redis-cli CONFIG SET requirepass ""
```

Then fix the env files, and recreate Redis. A revert commit is the lasting fix.

## Postgres down

Grafana alert: `Postgres down (pg_up==0)`. It comes from `postgres-exporter`, so first check whether the database or only the exporter is down.

1. If the apps are `healthy` and documents save, the database is up. Read the exporter log:

   ```bash
   docker logs --since 10m docsplus-postgres-exporter
   ```

2. `open /path/to/ca-certificate.crt: no such file or directory` means `POSTGRES_EXPORTER_DSN` holds DigitalOcean's sample TLS options. Change `sslmode=verify-full&sslrootcert=/path/to/ca-certificate.crt` to `sslmode=require` in `.env.observability`, then recreate `postgres-exporter`.
3. `permission denied for function pg_ls_waldir` is the `wal` collector, which needs `pg_monitor`. The exporter turns it off with `--no-collector.wal`. This line does not set `pg_up` to 0.

## Dead-letter queue not empty

Grafana alert: `Dead-letter queue not empty`. Severity warning, after 5 minutes. The alert names the queue.

For `push-notifications-dlq`, inspect `GET /api/admin/audit/notifications/dlq` and stop here. For `email-notifications-dlq`, go to [Email dead-letter drain](#email-dead-letter-drain). The numbered steps below are for `store-documents-dlq` only, which holds document saves that exhausted their retries. Commands below use the `dc` alias and the replica index `<n>` from [Before you start](#before-you-start).

**Check the worker before you drain.** `--apply` puts the payload back behind a Redis claim-check key with a one-hour TTL. If the store worker is not consuming, that hour expires and the bytes are gone. The dead-letter entry was holding those same bytes with no TTL, so draining into a stalled worker destroys them.

1. Confirm the worker is consuming.

   ```bash
   dc exec redis redis-cli CLIENT LIST | grep -c bzpopmin
   ```

   Expect four blocking clients per worker replica: document, `version-change-summary`, `trash-purge` and email. Expect one fewer when `SOCIAL_CARD_KINDS` does not hold `version`, and one fewer with an `invalid` email config. A lower count means a parked fetch loop. Restart `hocuspocus-worker` and re-check before you go on.

2. Run the drain as a dry run. It is dry by default.

   ```bash
   dc exec -w /app/apps/hocuspocus.server --index <n> hocuspocus-worker \
     bun scripts/drain-store-dlq.ts
   ```

3. Read the table. Each entry gets one disposition. `replay` re-enqueues it through the normal save path. `discard` drops it, because the payload is gone or the entry is older than the delete-retention window. `skip-trashed` drops it, because the document is in the trash.

   A `head` marked `*` means a newer version landed after the entry failed. The replay then likely mints a duplicate version, and a duplicate carrying a commit message is exempt from the autosave sweep forever. A `head` of `none` means the replay recreates the document and re-sends its "document created" email.

4. Apply, once the worker check passed and you have read the dispositions.

   ```bash
   dc exec -w /app/apps/hocuspocus.server --index <n> hocuspocus-worker \
     bun scripts/drain-store-dlq.ts --apply
   ```

   Every disposition ends in a removal, so `--apply` empties the queue, including the entries it discards. This is the destructive step.

5. Confirm the depth returns to zero and the alert clears.

**Mechanism.** The drain re-enqueues, it never inserts. The worker's locked merge stays the only code that writes a version row. A direct insert would replace a newer head with an older snapshot and re-store the deleted text the merge path exists to drop.

### Email dead-letter drain

The email queue retries only a `transient` failure. It makes up to 6 attempts over about 15 minutes. A `permanent` or `operator` failure goes to `email-notifications-dlq` at once. Each entry carries `failureKind` and `failureCode`.

1. Fix the cause first. [Email](#email) lists each case.

2. Run the drain as a dry run. It is dry by default.

   ```bash
   dc exec -w /app/apps/hocuspocus.server --index <n> hocuspocus-worker \
     bun scripts/drain-email-dlq.ts
   ```

3. Read the list. Each line shows the entry id, `failureKind` and the disposition.
   - `replay`: an `operator` entry, or a `transient` entry whose last failure is less than 23.5 hours old. The drain queues it again with its original job id, so it gets the full retry ladder. The sent log still blocks a mail that already went out.
   - `discard`: a `permanent` entry. The address cannot take this mail.
   - `unresolved`: an older `transient` entry, or an entry written before failures had a kind. Resend may have accepted it before a timeout, and its idempotency key has expired. The drain leaves it in the queue.

4. Apply.

   ```bash
   dc exec -w /app/apps/hocuspocus.server --index <n> hocuspocus-worker \
     bun scripts/drain-email-dlq.ts --apply
   ```

   A replay that fails again returns to the queue with a new `failureKind`.

5. Check each `unresolved` entry by hand, then remove it. Search the Resend log for the mail. An entry written since #421 carries the `job_id` tag. An older entry has no tags, so search by the masked recipient and the failure time. A mail this old is stale either way, so the drain never sends it. Remove the entry by the id that the drain printed:

   ```bash
   dc exec -w /app/apps/hocuspocus.server --index <n> hocuspocus-worker \
     bun -e "const { EmailDeadLetterQueue: q } = await import('./src/lib/email/queue'); const job = await q?.getJob('<id>'); await job?.remove(); console.log(job ? 'removed' : 'no such entry'); process.exit(0)"
   ```

   Each pass reads only the first 50 entries, and an unresolved entry stays in that window. Remove the unresolved entries, or the rest of the queue never drains.

6. Confirm that the depth falls to zero and the alert clears.

## Email

Grafana alerts: `Email send needs operator action` (critical), `Email transient failures` (warning), `Email config invalid (mail waiting)` (critical) and `Email webhook signature failures` (warning). `Email broken (SMTP 535/EAUTH)` (critical) stays for now. It reads SMTP errors only, so it fires only after a rollback to SMTP. Then one bad SMTP login fires it together with the operator alert.

Each failed send writes one `Email send failed` line. It carries `err_kind`, `err_code` and `err_responseCode`, and the masked address in `to`.

To apply an env change, recreate the containers, as [Configuration](self-hosting/configuration.md#recreate-or-the-change-does-not-land) says. docs.plus's own deploy runs the production workflow instead. That workflow copies the docs.plus host env file over `.env.production`, so docs.plus operators edit the host file and run the workflow.

- **Key revoked.** Sends fail as `operator`. Edit `.env.production`, recreate the containers, then run the [drain](#email-dead-letter-drain).
- **Quota reached.** Sends fail as `operator`, or Resend accepts them and fails them later with `email.failed`. Raise the plan or wait for the reset, then run the drain.
- **Config `invalid`.** The worker logs `email config invalid` every 5 minutes, and the line lists each problem variable. The admin Email setup page names it too, and shows the `.env` lines to add. Fix `.env.production` and recreate the containers. Messages older than 24 hours then settle `skipped` with `stale`.
- **Check the setup.** Open Email setup in the admin dashboard. It shows `set` or `missing` for each secret, runs a live connection check, and shows the newest bounce and the email DLQ depth. **Send test email** sends one mail to your own address, at most once a minute.
- **"I get no mail".** Check `users.notification_preferences` first, then `email_bounces`, then the Resend log, filtered by the `job_id` tag.
- **"Email sign-in does nothing".** Supabase Auth sends sign-in mail with its own SMTP settings, not this server. Check the suppression list of the provider that those settings name.
- **Webhook signature failures.** Read the `reason` field on the `email webhook signature rejected` lines. `mismatch` after a secret rotation means `.env.production` still holds the old `RESEND_WEBHOOK_SECRET`; copy the new one and recreate the containers. `expired` means the server clock is off, or someone replayed a captured request. With no rotation, the requests are likely forged. They write nothing, and Svix retries real events, so no event is lost.
- **`email.failed` from the webhook.** Resend accepted a send and failed it later. The `Email failed after send` line carries `err_kind` `operator` and the Resend reason in `err_code`, so the operator alert fires. Fix the cause as for **Quota reached**, but do not run the drain. The send succeeded, so no dead-letter entry exists, and nothing replays the mail. For queued notification mail, the `email_queue` row reads `sent`.
- **Remove a suppression.** First remove it in Resend (Dashboard > Suppressions). Then reset the `email_bounces` row and `notification_preferences.email_enabled`. In the other order, the next send triggers `email.suppressed` and turns email off again.

## WS container out of memory

Grafana alert: `Container memory near limit (OOM risk)`. Severity critical, above 90% of the cgroup limit for 5 minutes. The alert names the container. This section covers the `hocuspocus-server` and `hocuspocus-worker` containers; the same alert fires for any other container, and those are not this page.

`Container crash loop (restarts increasing)` is the same failure one step later. An OOM kill shows as exit code 137.

**The lever is room count, not a setting.** A loaded room costs 16.5–17x its stored snapshot in heap, and about 23x in RSS. The cgroup kills on RSS, so use that slope. The limit is 1024M per replica, and the process itself floors at roughly 130–154 MB. The ceiling is therefore document size times the number of rooms loaded at once.

**Adding replicas does not lower this.** Every replica serving one connection to a document holds its own complete copy of it. A hot room is therefore loaded on each of them. Measured 2026-09-05. Replicas raise connection capacity, never room capacity.

**A `hocuspocus-worker` peak comes from one store job on a large pad, not from rooms.** `Process memory peak near its container limit` or `Kernel OOM kill on the production host` may fire first. Before a restart, find the largest pad in the worker's "Document head size warning" lines (LogQL `level="40"`). Each worker runs one store job at a time (`WORKER_STORE_CONCURRENCY`).

Commands below use the `dc` alias from [Before you start](#before-you-start).

1. Check whether it already died.

   ```bash
   dc ps -a --format "{{.Name}} {{.Status}}"
   ```

   Exit code 137 is an OOM kill.

2. Restart only the container the alert names, to shed its loaded rooms. `dc restart hocuspocus-server` restarts both replicas at once.

   ```bash
   docker restart docsplus-hocuspocus-server-<n>
   ```

   Rooms reload from Postgres as clients reconnect, so this is a reset, not a fix.

3. Watch whether memory climbs back within the hour. If it does, the load is real. Raise the `memory` limit in `docker-compose.prod.yml`, which needs a deploy.

   **Do not add replicas to fix this.** Room memory multiplies across replicas rather than dividing, so a new replica loads the same hot room again. Add replicas only when `ws_active_connections` is the number that is high.

   One large document can fill a replica on its own. At the measured RSS slope, a 5 MB stored snapshot costs about 118 MB loaded.

4. If memory stays high while `ws_active_connections` falls, a room is wedged rather than busy. Hocuspocus unloads a room as soon as its last connection closes, so memory should follow connections down. Go to [Edits arriving but no document saved](#edits-arriving-but-no-document-saved).
5. Check `stateless_relay_dropped_total`. A burst means a client is pushing oversized frames at the relay. The 64 KiB budget already drops them, so this is a probe and not the cause, but it is worth reporting.

## Loki near its memory limit

Grafana alert: `Loki memory above 80% of its limit`. Run forensic LogQL as one-hour windows, one at a time, each with a timeout, and watch this alert clear before the next one.

If no query runs, compare `container_memory_rss{name="docsplus-loki"}` with the working set. If RSS is well below 80 %, the cause is page cache, which the kernel reclaims before a kill.
