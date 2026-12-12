# Testing and deploy

How to run, check and ship a change: commands, local development facts, the pull request workflow, preview checks, migrations and the daily price run.

Last checked against the code: 2026-12-12 (main at PR #243)

## Commands

All from `package.json`.

| Command | Runs | What it covers |
|---|---|---|
| `npm ci` | Clean install from `package-lock.json` | Needed once per checkout or worktree |
| `npm run dev` | `next dev` | Local server with hot reload |
| `npm test` | `node --test "lib/**/*.test.ts" "scripts/*.test.mjs"` | Unit tests for `lib/`, `lib/admin/` and the price run |
| `npm run lint` | `eslint` | Next.js core-web-vitals and TypeScript rules (`eslint.config.mjs`). Two React hooks rules are set to warn, with the reason in that file |
| `npm run build` | `next build` | Production build. **This is the only type check**: there is no separate typecheck script |
| `npm start` | `next start` | Serves the production build locally |

Run test, lint and build before opening a pull request.

### Tests

- Tests sit next to the code: `lib/*.test.ts`, `lib/admin/*.test.ts` and `scripts/*.test.mjs` (about 80 files). **There are none under `app/`**: pages, components and route handlers are not unit tested.
- They use Node's built-in runner (`node:test`, `node:assert/strict`). Node runs the TypeScript files directly by stripping the types, so there is no compile step and no test framework dependency.
- Because of that, **imports carry the `.ts` extension** (`import { x } from "./job-auth.ts"`), in the test and in every module the test loads. Node does not resolve the `@/` alias, so a module that needs a test must use relative imports. `tsconfig.json` allows the extension (`allowImportingTsExtensions`).
- No Node version is pinned in the repo (no `engines` field, no `.nvmrc`). You need a Node that runs `.ts` files without a flag. The price run workflow uses Node 22.
- Logic is kept in pure modules so it can be tested without a network or a database (`lib/admin/orders.ts`, `lib/order-request.ts`, `planPrice()` in `scripts/price-run.mjs`). Database writers are in `*-db.ts` files and are tested against `lib/admin/fake-supabase.ts`, an in-memory stand-in for the Supabase query builder. `lib/admin/fixtures.ts` holds sample rows.

## Local development

- **Each git worktree needs its own `npm ci`.** Do not symlink `node_modules` from another checkout: the dev server fails when `node_modules` resolves outside the project folder (`next.config.ts` pins the Turbopack root to the project folder).
- The dev server serves the LOA site at `http://localhost:<port>/`, the admin at `/admin`, and the shop at `http://shop.localhost:<port>/` (real shop paths) or `http://localhost:<port>/records`. In a production build only `/records` works for the shop. See "Host routing" in `docs/architecture.md`.
- **Local development uses the same Supabase project as production.** The project URL and publishable key are constants in `lib/supabase.ts`; there is no development database and no switch. Treat any save, tick or upload in the local admin as a real change to the live shop.
- So prove write paths with unit tests, not by clicking. Reading pages locally is safe. Do not script clicks on save controls or tick boxes.
- The same applies to the public forms and job routes. With a service role key in `.env.local`, the shop's request form saves a real request and places a real hold, and a job route acts on live data and can spend money on outside services. Without the key, `/api/track` saves nothing and `/api/order-request` answers with an error.
- `PAYPAL_ENV` defaults to `sandbox` when unset (`lib/paypal.ts`), so local PayPal calls go to the sandbox. The database rows they lead to are still production rows.
- Environment variable names are listed in `docs/architecture.md`. None is needed to start the dev server. `.env*` files are git-ignored: never commit one.
- Several job routes accept `?dry=1` to report without writing (`/api/delivery-check`, `/api/discogs-import`, `/api/review-requests`, the pick'em house and research routes). A dry pick'em run still spends Claude calls. Ask the owner before calling any job route against production.

### Checking a storefront change

- Look at the page at two widths before opening the pull request: a 1440px desktop and a 390px phone. The stylesheet's own breaks are 640px, 760px and 900px (`docs/shop.md`, section 7), so those two widths sit clearly on either side of all three.
- Look at it once more with reduced motion on. The shop has `prefers-reduced-motion` blocks in `shop.css` and `celestial-motion.css`, the hero controller pauses, the disc turn is off and the 3D crate falls back to the flat one, so a change to any animation has a second state to check.
- Put before and after screenshots, and any numbers you measured, in the pull request description.
- **Measure speed and page weight on a production build, never on the dev server.** `next dev` compiles pages on demand and serves unoptimized bundles, so load times and sizes from it mean nothing. Run `npm run build`, then `npm start` (`next start`), and measure that. In a production build the shop is under `/records` only.
- Keep screenshots and measurement output out of git.

## Branches and pull requests

- `main` is protected: no direct pushes. Every change goes through a pull request.
- Branches are named `claude/<topic>`, cut from a fresh `origin/main`. A local `main` can be far behind.
- **Only merged `main` deploys to production.** A branch, an open pull request or a local edit is not live. If a fix "is not taking effect", check that it was merged.
- Merging is the owner's decision. Ask first.
- **Stacked pull requests:** before merging one with branch deletion, retarget the next pull request to `main` (`gh pr edit <next> --base main`, then `gh pr merge <current> --merge --delete-branch`). Otherwise deleting the base branch closes the next pull request instead of retargeting it.
  - Recovery when that has already happened: a closed pull request cannot be reopened or retargeted while its base branch is gone. Push the merged pull request's head commit back under the deleted branch name (`git push origin <sha>:refs/heads/<branch>`), reopen the closed one (`gh pr reopen <n>`), retarget it (`gh pr edit <n> --base main`), then delete the restored branch again.
  - After a retarget, the pull request's file list on GitHub can show stale entries for a while. Trust the real diff: `git diff origin/main...origin/<branch>`.
  - `gh pr merge --delete-branch` deletes the local branch as well as the remote one (its help text: "Delete the local and remote branch after merge"). In a shared checkout that changes what the folder has checked out.
- **Shared checkouts:** another session can switch branches in the same folder. Run `git branch --show-current` right before committing. Prefer your own worktree.
  - If a commit did land on the wrong local branch, it can be published to the right one without a force push: `git push origin <sha>:refs/heads/claude/<topic>` is a plain fast-forward when the commit sits directly on top of that branch's remote tip. Do not force push or move branch pointers by hand to repair it.
- **Conflicts:** when a pull request conflicts with `main`, bring the new `origin/main` into the branch and keep `main`'s side for any work that is not yours. Do not re-type another change by hand to make the conflict go away. (Rebase or merge: see Open questions.)
- Update the doc for the area you changed in the same pull request.

## What must be checked on a Vercel preview

A local production build is not enough for changes to:

- response headers (`lib/security-headers.ts`, `headers()` in `next.config.ts`),
- `proxy.ts`,
- routing, redirects and rewrites,
- caching (`revalidate`, `Cache-Control`, anything prerendered).

Reason, recorded in `proxy.ts` and `lib/security-headers.ts`: on Vercel the render sees response headers set so far as if they were request headers, which a local build does not reproduce. A policy header in the wrong place hides the nonce from `/admin` and `/pickem` there, even when every local check passes.

On the preview deployment of the pull request, check at least:

- the response headers of a prerendered page and of `/admin` and `/pickem`,
- that script tags on `/admin` and `/pickem` carry the nonce and the pages load,
- that shop pages load under `/records`.

A preview host is neither the shop host nor the LOA host, so the host branches in `proxy.ts` (the shop rewrite and the redirects) do not run there. Cover those with the dev server on `shop.localhost` and by reading the code, and check the live hosts after the merge.

**A preview deployment uses the production database too.** `SUPABASE_URL` and the publishable key in `lib/supabase.ts` are constants with no per-environment switch, and `lib/supabase-service.ts` builds the service client from the same URL. So on a pull request's preview a save in the signed-in admin writes real rows, exactly as it would locally. A submitted request form, or a button that calls a job route (for example a pick'em line refresh), does the same wherever the preview environment has the service role key. Read pages on a preview; do not click write controls there. If the pull request needs a migration that is not applied yet, the new code on the preview is also running against the old schema.

## Deploys

- Vercel builds and deploys the project. `vercel.json` holds only cron schedules and sets no build command, so the build is Vercel's Next.js default (`next build`). A type error fails the build.
- Cron schedules in `vercel.json` take effect with the production deployment. Keep them in step with the tables in `docs/architecture.md` and `docs/pickem.md`.
- After a merge, confirm the production deployment finished and look at the changed page on the live host.

## Migrations

Full conventions are in `docs/data-model.md`. The procedure:

1. Write `supabase/migrations/YYYYMMDD_short_name.sql`, safe to run twice, with a header comment saying what it does and whether it goes live before or after the code.
2. Put it in the same pull request as the code. Where the code can ship first, make the code tolerate the missing column.
3. **Never apply it yourself without a yes.** Migrations are applied by hand in the Supabase SQL editor, by the owner or with the owner's approval. Nothing applies them automatically.
4. Apply in the order the header states, relative to the deploy.
5. Confirm with a read-only check, then update the row types (`lib/supabase.ts` or `lib/pickem.ts`) and the docs.

There is no local database in the repo (no Supabase config, no seed file, no schema snapshot), so a migration cannot be tried with the repo's own tooling.

## The daily price run

`.github/workflows/price-run.yml` runs `node scripts/price-run.mjs` every day at 13:00 UTC, and on manual dispatch from the Actions tab. Facts from the workflow:

- Node 22, `npm ci`, then the script with its secrets from GitHub Actions secrets.
- Runs never overlap: a concurrency group queues a second run instead of cancelling.
- A failed run opens a GitHub issue.
- Manual dispatch takes no inputs, so it is always a real run.

Dry run (from the header of `scripts/price-run.mjs`):

```bash
DRY_RUN=1 node scripts/price-run.mjs                 # plan and print, write nothing
DRY_RUN=1 ONLY_IDS=12,34 node scripts/price-run.mjs  # the same, for these record ids only
```

- `DRY_RUN` must be exactly `1`. With it the script skips every write: price updates, the approval queue, market snapshots, the run log, backfills and the report email.
- `ONLY_IDS` limits the run to those record ids and includes hand-priced records. **Without `DRY_RUN=1` it still writes.**
- The script needs `DISCOGS_TOKEN` and `SUPABASE_SERVICE_ROLE_KEY` in the shell environment and exits without them. It does not read `.env.local` itself. A dry run therefore still reads the production database and calls Discogs: ask the owner first.
- The pricing rules are covered by `scripts/price-run.test.mjs`, which needs no keys.

## Continuous integration

There is none for code quality. The only workflow in `.github/workflows/` is the price run. **No workflow runs the tests or the linter**, on pull requests or on `main`. The build on Vercel is the only automatic check, and it covers types only.

## Open questions

- Branch protection on `main` and the Vercel production branch are settings outside the repo. They are stated here as the working rules, not read from code.
- The GitHub behaviours under "Branches and pull requests" (a pull request closing when its base branch is deleted, the file list lagging after a retarget) and the two check widths (1440px and 390px) are working notes from past pull requests in this repo, not values in the code. Only the `--delete-branch` help text was checked.
- Rebase or merge on a conflict: one planning rule says to rebase a conflicting pull request on the new `origin/main`. Rebasing a branch that is already pushed needs a force push, and a later working note records conflicts being settled by merging `main` into the branch instead. Which of the two is the standing rule is not settled. Both agree on the part stated above: take `main`'s version of other people's work and do not hand-merge it.
- Which environment variables a preview deployment has (the service role key in particular) cannot be read from the repo, so whether a public form or a job route can actually write from a preview is not confirmed. The database it would write to is the production one either way.
- The minimum Node version for `npm test` is not recorded anywhere in the repo.
