# Techinika Workers

Shared Cloudflare Workers powering all three Techinika apps. Each worker lives in its own
directory with its own `package.json`, `tsconfig.json`, and `wrangler.jsonc` so they deploy
independently.

```
workers/
├── api-worker/       main.api.techinika.com     Org-cms CRUD (companies, events, opportunities, applications)
├── ai-worker/        ai.api.techinika.com       Gemini: content generation, article summaries, editorial feedback, applicant comparison, article↔company matching (single & batch)
├── comms-worker/     comms.api.techinika.com    Resend email (from no-reply@techinika.com): single sends, campaigns (Cloudflare Queues), subscription reminders
├── comms-consumer/   (no route)                 Queue consumer: sends queued emails via the Resend API
├── cron-worker/      (scheduled)                Event jobs every 15 minutes
└── uploads-worker/   uploads.api.techinika.com  Uploads to R2 (assets.techinika.com), lossless PNG optimization on ingest
```

## Scheduled articles

Supabase Cron runs `publish-scheduled-articles` every five minutes directly in
PostgreSQL as `service_role`. Failed snapshots leave the draft due for retry.

1. Verify `public.article_revisions` accepts `article_id`, `revision_number`,
   `snapshot` (JSONB of the published article), and `change_note`, with defaults
   or nullable values for other fields.
2. In the Supabase SQL Editor as `postgres`, run
   `cron-worker/migrations/publish_scheduled_articles.sql` and then
   `cron-worker/migrations/schedule_article_publisher.sql`. The latter enables
   `pg_cron` and creates or updates the named job.
3. Check **Integrations → Cron** for a successful run and search Postgres logs
   for `Scheduled articles:`. Check `failed=0` because individual article failures
   are retried even when the job succeeds.
4. Run `npm --prefix cron-worker run deploy` to retire the Cloudflare article
   trigger. Overlapping runs during cutover are safe because the publisher locks
   due drafts and skips locked rows.

To stop the Supabase job, run `SELECT cron.unschedule('publish-scheduled-articles');`
as the job owner.

## Architecture

All Supabase access from the apps is either (a) direct server-component queries on the public
blog (fastest, no extra hop), or (b) routed through the workers above, which hold the service-role
key so it never ships to a browser bundle.

| Capability                                                         | Worker                                | Consumers          |
| ------------------------------------------------------------------ | ------------------------------------- | ------------------ |
| Org CRUD (companies/events/opportunities/applications)             | `api-worker`                        | org-cms            |
| AI generation / summaries / editorial feedback / applicant compare / article↔company matching (single & batch) | `ai-worker`                         | blog, cms, org-cms |
| Transactional email + campaigns (Resend, Cloudflare Queues) | `comms-worker` + `comms-consumer` | blog, cms, org-cms |
| Image/asset upload (R2, served from`assets.techinika.com`)       | `uploads-worker`                    | blog, cms, org-cms |

## Cloudflare Queues

Campaign email is enqueued by `comms-worker` and drained by `comms-consumer`. The consumer sends
each recipient through Resend's `POST /emails` API with text/html bodies, base64 attachments, and
CID inline images. Per-recipient status is recorded in Supabase. A chunk is only re-queued when
every recipient in it fails (systemic Resend problem).

1. Create the queue (once):
   ```
   wrangler queues create techinika-emails
   ```
2. Deploy the consumer first, then the producer:
   ```
   npm run deploy:consumer
   npm run deploy:comms
   ```

## Env vars

Workers use `wrangler secret put` for secrets. Do not commit secret values to `wrangler.jsonc`.

### Every worker

- `WORKER_API_KEY` — shared secret. Apps send it as `X-API-Key` from server-side routes.

### ai-worker

- `GEMINI_API_KEY`

#### `/api/ai/generate` request options

`POST /api/ai/generate` accepts:

| Field | Type | Default | Description |
| ----- | ---- | ------- | ----------- |
| `prompt` | string | — | The user prompt / source material (required) |
| `type` | string | `"article"` | Response persona/topic selector when `system` is not supplied |
| `model` | string | `"gemini-2.5-flash"` | Gemini model id |
| `system` | string | built-in | Optional custom system instruction (overrides the default "Techinika Assistant" prompt) |
| `temperature` | number | `0.7` | Generation temperature |
| `json` | boolean | `false` | Request a raw JSON response (`responseMimeType: application/json`). When `true`, the endpoint returns the parsed JSON directly instead of `{ html }` |

Default response: `{ html: string }`. With `json: true`, the parsed JSON object is returned as-is
(e.g. the CMS article generator sends its journalist system prompt + source material and gets back
`{ title, body }`). Code fences (```` ```html ```` / ```` ```json ````) are stripped automatically.

### comms-worker / comms-consumer

Resend requires a verified sending domain. Verify `techinika.com` (or the configured sender domain)
in Resend before deploying:

- `RESEND_API_KEY` — used by both `comms-worker` and `comms-consumer`
- `EMAIL_FROM` — default sender for all transactional email: `"Techinika" <no-reply@techinika.com>`.
  The consumer falls back to this when a message carries no `from`. Do not set it to a
  user-facing address (`support@techinika.com`, `editorial@techinika.com`) — those are contact
  addresses only.
- `SUPABASE_URL` (https://api.techinika.com)

`POST /api/send-email` requires `X-API-Key` and accepts `toEmail`, `subject`, plus `message` or
`html`, with optional `text`, `from`, `replyTo`, and `attachments`. Each attachment is
`{ filename, contentType?, content }` where `content` is base64; Resend receives it as a base64
attachment with `content_type`. A custom `from` must use a verified sender/domain. Request bodies
up to 30MB are accepted; each attachment must stay within 20MB. Non-2xx responses are JSON
`{ "error": "<provider message>" }` with the upstream failure reason.
- `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`

### uploads-worker

- `UPLOADS` — R2 bucket binding (`techinika-uploads`)
- `ASSETS_URL` — `https://assets.techinika.com` (public base URL for uploaded objects)
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`
- The worker losslessly recompresses PNGs on ingest (native `zlib` deflate level 9 + strips
  metadata chunks). WebP/JPEG/other types are stored as-is. Set `optimize=false` on a request
  to skip optimization.

### api-worker

- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`
- `AUTH_URL` — org-cms origin used for session auth fallback
- `API_CACHE_TTL` — cache duration (seconds) for shared GET responses (default `60`).
  Caching applies only to unauthenticated GET requests with no `Origin`, `Cookie`, or
  `Authorization` headers — credentialed responses are never cached publicly.

#### Authentication on read routes

Reads that expose private data require a valid session before responding:

- `api-worker` — `verifyAuth` on opportunity applications, with-stats, tiers, event
  registrations/invoices/financials, and company membership/user lookups. `page`/`limit`
  query params are clamped (`limit` capped at 100).

### App-side env (each Next.js app)

| App            | Env                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| techinika-blog | `NEXT_PUBLIC_AI_WORKER_URL`, `NEXT_PUBLIC_COMMS_WORKER_URL`, `NEXT_PUBLIC_UPLOADS_WORKER_URL`, `WORKER_API_KEY`                                 |
| cms            | `NEXT_PUBLIC_AI_WORKER_URL`, `NEXT_PUBLIC_COMMS_WORKER_URL`, `NEXT_PUBLIC_UPLOADS_WORKER_URL`, `WORKER_API_KEY`                                 |
| org-cms        | `NEXT_PUBLIC_WORKER_API_URL`, `NEXT_PUBLIC_AI_WORKER_URL`, `NEXT_PUBLIC_COMMS_WORKER_URL`, `NEXT_PUBLIC_UPLOADS_WORKER_URL`, `WORKER_API_KEY` |

## Local development

Install deps per worker (`npm install` inside each directory), then:

```
npm run dev:api        # http://localhost:8787
npm run dev:ai         # http://localhost:8788
npm run dev:comms      # http://localhost:8789
npm run dev:consumer   # (queue consumer — no HTTP route)
npm run dev:uploads    # http://localhost:8790
```

## Deployment

```
npm run deploy:all
```

Or deploy individually. Deploy the `comms-consumer` before the `comms-worker` so the queue has a
consumer ready.
