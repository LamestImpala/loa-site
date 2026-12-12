---
paths:
  - "app/api/**"
  - "vercel.json"
  - "proxy.ts"
  - "next.config.ts"
  - "lib/security-headers.ts"
  - "lib/job-auth.ts"
---

- Every route decides its caller first. Admin routes call `requireAdmin()`, job routes call `authorizeJob()` (both in `lib/job-auth.ts`), webhooks verify the provider's signature before reading the body as truth. Do not loosen `lib/job-auth.ts`: an admin token must be `aal2` and confirmed by the auth server.
- Admin routes write with the client `requireAdmin()` returns, so row level security still applies. Use `serviceSupabase()` only after the caller is authenticated (cron secret, webhook signature) or, in a public route, after the shape check and per-visitor limits (`lib/rate-limit.ts`).
- A new public write route needs a shape check, a per-visitor limit and a database backstop. Store a keyed hash of the address, never the address.
- Job routes export both `GET` and `POST` (Vercel cron calls `GET`), must be safe to repeat, and should support `?dry=1` when they write or send.
- `vercel.json` holds cron schedules only, in UTC. Change the schedule tables in `docs/architecture.md` (and `docs/pickem.md` for pick'em) in the same pull request.
- Do not call job routes or webhooks from a local machine to see if they work. Local development uses the production database, and jobs spend money on outside services. Use unit tests.
- `proxy.ts` does not run for `/api`, `/_next`, `/_vercel`, `/images` or paths with a dot. On the shop host `/x` is rewritten to `/records/x`; the admin exists only on the LOA host. Take host names from `lib/hosts.ts`.
- `/admin` and `/pickem` get a per-request nonce policy from `proxy.ts` and must get no other `Content-Security-Policy` header. Every other path gets the static policy from `next.config.ts`. Keep `needsNonce()` and `STATIC_CSP_SOURCE` in step.
- `CSP_ENFORCED` in `lib/security-headers.ts` is `false` (report-only). Changing it is the owner's decision.
- A new outside host must be added to the policy in `lib/security-headers.ts`; a new image host also to `remotePatterns` in `next.config.ts`.
- `lib/security-headers.ts` and `lib/hosts.ts` must stay free of imports.
- Changes to headers, `proxy.ts`, routing or caching must be checked on the Vercel preview deployment before merge.
- Never write a secret value in code or docs. When a route reads a new environment variable, add its name to the table in `docs/architecture.md`.

Read `docs/architecture.md` before changing these files; preview and deploy steps are in `docs/testing-and-deploy.md`.
