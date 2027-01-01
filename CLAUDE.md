# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**This is `petrovsco/tekio.api`, Tekiō's backend**: the API, the reads and the
rules behind them, the database loaders, the schema and the scheduled syncs.
Until 2026-12-21 it was `petrovsco/tekio` and also held the web app, which moved
with its history to **`petrovsco/tekio.web`**
(`tekio.rfcs/rfcs/done/0116-web-and-api-repositories.md`). Every client, the web and
the phone apps, reaches the product only through this API.

## Product doctrine

**Tekiō tells me what's missing.** Before proposing, designing, or building
any feature, apply `tekio.rfcs/doctrine.md` — it carries
the purpose statement, the principles, the hard caps (max 4 menu sections; the
6-week shelf expiry), the five-question brief checklist, and the Core/Fold/Shelf
ledger for every surface. It is imported below so it is always in context.

@../tekio.rfcs/doctrine.md

## Where the specifications live

**`petrovsco/tekio.rfcs`**, cloned as a sibling at `Projects/tekio.rfcs`. This
repo holds code. The plan — one numbered RFC per unit of work — and the standing
reference that says what the product already claims both live there:
`doctrine.md`, `design-system.md`, `code-review.md`, `grounding-inventory.md`
and `grounding/`.

They were `docs/` here until 2026-09-10 and moved with their history. Numbers
did not change, only their padding: brief 71 is RFC 0071. Source comments that
cite a brief now name the path in the specs repo, so a citation stays greppable
across both checkouts.

**Two repositories, two commits.** Work that changes both the plan and the code
is committed in both, in the same session, neither one left dirty. Never copy an
RFC back into this repo for convenience — a copied spec disagrees with itself
within a week.

## Reviewing code

**Before `/code-review` or `/simplify` on this repo, read
`tekio.rfcs/code-review.md`.** It is the list of things a good
generic reviewer gets wrong here — the deliberate decisions that look like
defects (open RLS policies left beside the owner ones until the lock, `any` at the database
edge), where the real risk is (any number claiming physiological meaning is
grounded and needs `/ground`, not an opinion), and what `npm run lint` and
`npm run knip` already cover so a review need not. It is a link rather than an
import on purpose: a reviewer opens it, every other session does not pay for it.

## Branching and versioning

**Push to `develop`.** `master` holds the last released state and is not pushed
to directly any more. Everything — code, docs, roadmap briefs — lands on
`develop`, which is where the next release is assembled. `master` moves again
only when a version is released onto it (2.0.0 went out on 2026-09-05).

**Every push bumps `version` in `package.json`**, in the same commit as the
change it ships. If it is worth pushing, it is worth a version.

| Bump | For |
|---|---|
| **patch** (2.0.0 → 2.0.1) | the automatic bump — every push, whatever it carries: fixes, features, redesigns, roadmap and other documentation edits |
| **minor** (2.0.1 → 2.1.0) | only when Peter names the release in a message; until then its features ride in as patches |
| **major** (2.x.y → 3.0.0) | only when Peter says in a message that a whole concept is validated |

The minor and major digits are his call, never a judgement call made here — a
big-feeling change is still a patch bump until he names the release. (Until
2.0.0 shipped, features bumped the minor digit automatically; since 2026-09-05
only the patch digit moves on its own.)

**Tags:** minor and major bumps get an annotated tag (`v2.1.0`, `v2.0.0`) pushed
with the commit. Patch bumps are not tagged.

**Where each branch deploys** (Cloudflare Workers, account "Petrovs Co.", since 2026-12-30):

| Branch | URL | Worker | Uploaded by |
|---|---|---|---|
| `master` | https://api.tekio.fyi, from the next release on | `tekio-api` | hand, at a release |
| `develop` | https://stg-api.tekio.fyi | `tekio-api-staging` | every push, by Cloudflare |

[wrangler.jsonc](wrangler.jsonc) describes both. Their addresses are set by hand
and never stand in that file. Cloudflare builds `develop` itself: the branch and
the commands are at the Worker, under Settings > Builds, not in this repository.
Other branches get no preview, because the repository is public. Each Worker has two secrets, `SUPABASE_URL` and
`SUPABASE_ANON_KEY`, which an upload keeps. The way back from a bad upload is
`npx wrangler rollback --env staging` (or `production`).

The web app is the Workers `tekio-web` (`app.tekio.fyi`) and `tekio-web-staging`
(`stg-app.tekio.fyi`), built from `petrovsco/tekio.web`; it hands `/api/*` to
this repository's Worker of the same environment, so the browser sees one origin
and needs no CORS. `tekio.fyi` is the public landing site, from
`petrovsco/tekio.site` (Worker `tekio-site`). DNS is the `tekio.fyi` zone in the
same account.

The API has no cookie gate: every route but `POST /api/error-reports` wants a
Supabase access token. Staging talks to the **same Supabase project as
production**, on purpose: the staging build is somebody's daily app, so a row
tagged `origin = 'staging'` is real training data, not a test row, and is never
deleted by its tag.

**Two builds, one schema.** Because both builds share the tables, a migration is
a production change whichever branch asked for it. Expand now (new tables,
nullable or defaulted columns, wider constraints); contract after the release
(drops, renames, narrowing — anything the build on `master` still reads). What
exists only so the two builds can run side by side is queued in the release's
schema-drops brief, and removing it at step 6 below *is* the release sweep: it
removes schema, never rows. The full policy is
[supabase/README.md](supabase/README.md#two-builds-one-schema--the-migration-policy);
the reasoning is `tekio.rfcs/rfcs/done/0024-staging-shared-database-safety.md`,
and marking which build wrote a row is
`tekio.rfcs/rfcs/done/0037-row-origin-tagging.md`.

**Releasing a version.** Seven steps, in this order — 2.0.0 went out this way on
2026-09-05 and 2.1.0 on 2026-09-30, and the reasoning behind each one is
roadmap/050-release-procedure.md (`tekio.rfcs/rfcs/done/0050-release-procedure.md`).
The landing site added two actions on 2026-10-02, the plan's tag in step 2 and
the site's redeploy in step 4; their reasoning is
`tekio.rfcs/rfcs/done/0084-public-landing-site.md` §3:

1. **Pre-flight on `develop`** — `npm run build`, `npm run test`, `npm run check:docs`, and `node scripts/check-links.mjs` in `tekio.rfcs`, all green.
2. **Registry** — in `tekio.rfcs/rfcs/releases.md` set the release to `released <date>`, and retag or untag every brief still marked `**Release:**` for it that is not in `done/`, saying so in its status line. Then tag that commit in `tekio.rfcs` with the annotated tag `vX.Y.Z` and push the tag: the landing site reads this repo and that one at the newest release tag.
3. **Version** — bump `package.json` to the release version; commit as `release: X.Y.Z — <theme> (vX.Y.Z)`.
4. **Ship** — here and in `tekio.web`: push `develop`, then `git push origin develop:master` (fast-forward; `master` has never carried a merge commit), then the annotated tag `vX.Y.Z`. Nothing reaches production by a push: on a clean `master`, after `npm ci --ignore-scripts`, upload the API first with `npx wrangler deploy --env production`, so the web never calls a route production does not have; the first time add `--domains api.tekio.fyi`. Then the web, by the commands in its CLAUDE.md. Then rebuild and upload the landing site, so it reads the two new tags: `npm run build && npx wrangler deploy --env production` in `tekio.site`.
5. **Verify production** — `https://api.tekio.fyi/api/openapi.json` answers 200 with this version's routes, `npx wrangler deployments list --env production` in each repository names the commit in its message (upload with `--message "$(git rev-parse HEAD)"`), and `https://app.tekio.fyi` answers 401 from the gate; the gate credentials are the Worker's secrets, so opening the app to read the version at the foot of Settings needs whoever holds them.
6. **Post-release** — take the briefs that waited on the release off `blocked`; run the release sweep — the release's schema-drops queue (2.1.0's was `tekio.rfcs/rfcs/done/0080-release-2-1-0-schema-drops.md`) as one tracked migration — applied with `apply_migration`, the file is named after the version Supabase stamps on it (`list_migrations`), not one chosen beforehand — under the policy in [supabase/README.md](supabase/README.md#two-builds-one-schema--the-migration-policy) — and never delete rows by their `origin` tag, they are real data; move finished briefs to `done/` and repoint their links.
7. **Open the next release** section in `releases.md`.

## Commands

```bash
npm run build        # TypeScript check; wrangler bundles the API when it uploads
npm run typecheck    # Type-check only — `tsc -b`
npm run lint         # ESLint (flat config in eslint.config.js)
npm run knip         # Dead files, exports and dependencies (knip.jsonc)
npm run api:client   # Regenerate the API's OpenAPI description and the typed client
npm run test         # Run all tests once (Vitest)
npm run test:watch   # Vitest in watch mode
```

To run a single test file: `npx vitest run test/reads.test.ts`

`lint` is **deliberately not part of `build`**, because staging builds on
every push. Run it before a commit that changes code. It is mechanical checks
only (roadmap 023 item 1); judgement about whether code is *good* stays with
`/simplify` and `/code-review`.

`knip` reports dead files, exports and dependencies; it never deletes. Its
findings are triaged by hand into candidate A1 of
roadmap/048 (`tekio.rfcs/rfcs/done/0048-simplification-candidates.md`), which is the brief
that does the deleting.

The first-paint budget and the start-up timing moved with the web app to
`tekio.web`.

## Environment Setup

Copy `.env.example` to `.env` and fill in:
```
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
```
The Worker has them as `SUPABASE_URL` and `SUPABASE_ANON_KEY`. To run it locally
(`npx wrangler dev --env staging`), put those two into `.dev.vars`.

## Architecture

**Stack**: TypeScript 5.8 in npm workspaces under `packages/`, Hono with
`@hono/zod-openapi` on a Cloudflare Worker, Supabase (Postgres and Auth),
Vitest. The Garmin syncs and the error-report workflow are Python and Node
scripts run by GitHub Actions (`.github/workflows/`).

### Accounts

Sign-in is an email link through Supabase Auth (`tekio.rfcs/rfcs/0003-lock-the-database.md`);
the client holds the token. The API files every query under the id read from the same
token claims as the database's `app.current_user_id()`: `app_metadata.user_id` when the
login adopted rows written before accounts, else the login's own id. Until the lock runs
at a release sweep, the old open policies still stand beside the owner policies, because
the build on `master` signs nobody in.

### Health data waits for a yes

Heart rate, HRV, sleep, body weight, sauna, cold, blood donations and the morning
check-in are health data (`tekio.rfcs/rfcs/0120-privacy-policy.md`). A route that writes any
answers 403 `CONSENT_NEEDED` until the person has agreed to the words in
[healthConsent.ts](packages/core/src/healthConsent.ts); the client shows them, sends the yes to
`PUT /api/consent/health` and repeats its call ([packages/api/src/consent.ts](packages/api/src/consent.ts)).
Cardio and sport ask only when a heart rate is sent. **A new health table, column or route joins
three places**: the check in `consent.ts`, the erasing in the database function
`withdraw_health_consent`, and the words. A new `version` of the words asks everyone again.

### The reads (`packages/core/`)

The product's reads live in an npm workspace package, `@tekio/core`
([packages/core/src/index.ts](packages/core/src/index.ts)): the coverage read
(`adaptations.ts`), the fused Home and readiness read (`fusedRead.ts`), set
validation (`sets.ts`), observed HRmax (`hrMax.ts`), the grounded constants they
stand on (`constants/`), and the domain types they take (`types.ts`). Nothing in it
imports React, the database or a browser global; its own `tsconfig.json` has no DOM,
so the build fails if one creeps in. The API serves its reads to every client. The
package is TypeScript source with no build step: Vitest and `tsc -b` read it as
source. The tests of every package live in [test/](test/), in the one `npm run test`.

**Nothing here is published.** A client takes the API's description,
[packages/client/openapi.json](packages/client/openapi.json), at a commit of this
repository and generates its own types from it, and the body map's figure from
[packages/core/src/bodyMap.json](packages/core/src/bodyMap.json) the same way (the web's
`npm run api:types`), so neither file moves without its clients. The npm packages
`@petrovsco/tekio-core` and `@petrovsco/tekio-client` were a bridge until the web drew what
the API computes; 2.2.106 is their last version
(`tekio.rfcs/rfcs/done/0118-views-from-the-api.md`). The shapes the API answers beside the reads
(the opening load, the settings, the plans' patches) live in `@tekio/core`'s `shapes.ts`.

### The API (`packages/api/`)

`@tekio/api` ([packages/api/src/app.ts](packages/api/src/app.ts)) is the HTTP API of
`tekio.rfcs/rfcs/done/0094-one-api-shared-core.md`: Hono with `@hono/zod-openapi`, so
`/api/openapi.json` is generated from the route definitions. It serves the three reads,
`GET /api/read/home`, `/api/read/adaptations` and `/api/read/readiness`, each taking
`date`, the person's own day (a server cannot know it); the views, which say what a client
prints of a read so no client computes one (`tekio.rfcs/rfcs/done/0118-views-from-the-api.md`), so far
`GET /api/view/home?date&lastNight` (`homeView` in `@tekio/core`, the body map's zones in
`bodyMap.json`, the day's plan as a layer from `planPreview` in `@tekio/core/catalogue`), `GET /api/view/adaptations?date` (`adaptationsView`, all four
muscle-linked maps in one answer, with how to train each quality), `GET /api/view/readiness?date` (`readinessView`, the
readiness sheet, loading only the rows it reads), and Home's two drill-in sheets,
`GET /api/view/muscle?date&muscle` (`muscleView`) and `GET /api/view/quality?date&quality`
(`qualityView`), and Cardio's history,
`GET /api/view/cardio?date` (`cardioView`), and chart, `GET /api/view/cardio/progress?date&lens&filter`
(`cardioProgressView`, every time frame in one answer), `GET /api/view/mobility?date`
(`mobilityView`), `GET /api/view/profile?date` (`profileView`, the max heart rate and the
readiness methods), the week sheet's outlook, `GET /api/view/week?date&start` (`weekView`
in `@tekio/core/catalogue`), and Weights: `GET /api/view/weights?date` (`weightsView`, the log),
`GET /api/view/lifts?date` (`liftsView`, every lift a picker offers with its spellings, and the
movement question), `GET /api/view/lift?date&exercise&entry` (`liftView`, what one lift's sets can be
filled from, the sets to beat and its progress), `GET /api/view/muscle/lifts?date&muscle`
(`muscleLiftsView`), and two that carry a form's sets in a body and write nothing,
`POST /api/view/one-rep-max` (`oneRepMaxView`) and `POST /api/view/finish` (`finishView`, the body
map before and after); `GET /api/start`, every row the
web app opens with in one answer; and the capture routes:
`POST /api/weights` and `PATCH`/`DELETE /api/weights/{id}`, for each other log
(`cardio`, `sport`, `sleep`, `sauna`, `cold`, `bodyweight`, `donations`, `mobility`)
`POST /api/<log>` and `PUT`/`DELETE /api/<log>/{id}`, and the morning's
`PUT /api/readiness/{date}/morning-hrv` and `/check-in`, all built in
[packages/api/src/capture.ts](packages/api/src/capture.ts); and the plans,
`/api/plans/lifts` and `/api/plans/sessions` in the same three shapes, with
`PATCH /api/plans/lifts` to group or move lifts and `PUT .../{id}/logged` to point a
plan at the entry it became, and `DELETE /api/plans/missed?before=` to clear plans left unlogged ([packages/api/src/plans.ts](packages/api/src/plans.ts)); and the settings and the calls beside the logs, `PATCH /api/profile`, `PUT /api/sections`, `PATCH /api/sections/{key}`, `GET`/`POST /api/sync/garmin`, `GET /api/sync/runs/{id}` and `POST /api/error-reports`, which alone needs no token ([packages/api/src/settings.ts](packages/api/src/settings.ts)). A write waits for Auth to
accept the token, an edit or delete first checks the entry is the caller's own, and an
entry refused for what it holds (`KnownError` from `@tekio/core`) comes back as a 400
with its reason. A call carries the Supabase
access token as a bearer token; the rows load through `loadReadRows` from `@tekio/db`
with a client sending that token, so the database policies decide, while Supabase Auth
checks the token. It runs as a Cloudflare Worker, [worker.ts](worker.ts), which passes every
request to Hono. The Worker is placed by Dublin (`placement` in
[wrangler.jsonc](wrangler.jsonc)), beside the Supabase project in eu-west-1: every
read is several round trips to the database, so it runs next to it rather than next
to the caller. The API is built while the Worker starts, because the routes and
their schemas are the slow part and a request may compute for only 10 ms on
Cloudflare's free plan.

The reads' answers are described field by field in
[packages/api/src/readShapes.ts](packages/api/src/readShapes.ts), each schema typed as the
core type it describes, so the build fails when the two disagree. `@tekio/client`
([packages/client/src/index.ts](packages/client/src/index.ts)) is the typed client:
`openapi-fetch` over types generated from the description. `npm run api:client` writes
`packages/client/openapi.json` and `src/schema.ts`, both committed; a test fails when they
no longer match the routes, so a route change is committed with the regenerated pair.

### Our own sign-in (`packages/signin/`)

`@tekio/signin` ([packages/signin/src/index.ts](packages/signin/src/index.ts)) is
the sign-in that replaces Supabase Auth (`tekio.rfcs/rfcs/0119-own-sign-in.md`):
an emailed code, passkeys, and sessions looked up on every request so they end at once.
Its routes are `/api/auth/v1/*`
([packages/api/src/signIn.ts](packages/api/src/signIn.ts)). For every other route
the same file turns a session into a token signed for that one request, valid for
a minute, so the loaders and the database policies read the person as before.

- **It is off unless `SIGN_IN` is `on`** for the Worker, as it is for staging's in
  `wrangler.jsonc`; off, its routes answer
  503 and only Supabase tokens are taken. On, a missing or weak setting stops the
  Worker from starting. It needs the secrets `SIGNIN_HMAC_KEYS`,
  `SIGNIN_DATABASE_KEY` and `BREVO_API_KEY`, the settings `SIGNIN_ORIGINS`,
  `SIGNIN_PASSKEY_DOMAIN` and `SIGNIN_MAIL_FROM`, and a Hyperdrive binding `SIGNIN_DB` with **caching
  disabled**: a cached lookup would keep an ended session alive.
- **`SIGNIN_DATABASE_KEY` can sign a token for any user.** It is a Worker secret
  and stands nowhere else.
- **Before it is switched on, the accounts that exist already get their rows** in
  `signin.account` and `signin.account_email`, by hand, under the user id their
  rows are filed under. Without one, the first code to that address opens a new,
  empty account.
- **Changing the account needs more than a session**: a sign-in, an emailed code or
  a passkey from the last 10 minutes on that device. The app does not count the minutes. It
  asks for the change, and on `FRESH_SIGN_IN_NEEDED` asks "Is it you?"
  (`/account/confirm`) and then for the same change again.
- **Every passkey belongs to `SIGNIN_PASSKEY_DOMAIN`**, one domain for staging and
  production because they share the accounts. Changing it loses every passkey. An
  Android app may use them once the SHA-256 of its signing key, in base64url, is in
  `SIGNIN_ANDROID_KEYS`; a store that signs the app itself adds a second one.
- **The passkey library is loaded only when a passkey is used**
  ([packages/signin/src/passkeys.ts](packages/signin/src/passkeys.ts)): it is a third
  of the Worker, and every start would wait for it. Keep it behind that `import()`.
- **A new device, a changed email and a passkey added or removed are told by email**,
  with a link that takes them back for 7 days ("It was not me"). It takes back every
  later change too, removes the passkeys added in the week before it, and signs every
  device out. A removed passkey stays removed. The link leads to `/undo` on the first of
  `SIGNIN_ORIGINS`, with its key after the `#`. For those days nobody else can have
  the address an account was moved away from.
- **Every email is one `Letter`** ([packages/signin/src/layout.ts](packages/signin/src/layout.ts)),
  from which its plain text and its HTML are both made. An email with a code holds no
  link. The mark is loaded from `tekio.fyi`, so that file has to stay there.
- **Brevo adds an "Unsubscribe" to every email**, and an address that used it gets no
  code any more, without an error. So a request for a code first lifts that block.
  Brevo also follows the links and the opening of an HTML email; its account setting
  that makes this anonymous is not in this repository.
- **Deleting an account is one database function**, `signin.delete_account`, the only
  thing the sign-in's role can do outside its own schema. It deletes from every table
  in `public` that has a `user_id`, so a new table with a person's rows needs that
  column, or a foreign key with `on delete cascade` to one that has it.
- **Only `SIGNED_OUT` signs an app out.** Any other failure is a 503, with its
  reason in the Worker's log (`npx wrangler tail`).
- **Its tests attack it** ([test/signin/attacks.test.ts](test/signin/attacks.test.ts))
  on a real PostgreSQL: Docker is needed, or `SIGNIN_TEST_DATABASE_URL`. Without
  either they are skipped with a warning, so never push a change to the sign-in
  from a machine that skipped them.

### Data layer (`packages/db/`)

The loaders, the row ↔ entry mappers and every write live in `@tekio/db`
([packages/db/src/index.ts](packages/db/src/index.ts)), taking the client and the user id
as a `Db` argument, which the API calls with the caller's token. The opening load is one
`GET /api/start`, which reads every row in one database call, the function `start_rows`
([supabase/migrations](supabase/migrations/)), because after a few idle minutes each
separate request paid the database's cold cost on its own; it writes the profile row and
the default sections only on a first sign-in. From a phone each table's query waited on
the round trip to the database, a median about 650 ms in all on 2026-10-23, while from
Dublin the same queries answer in tens of milliseconds. Key points:

- **Weights** ([packages/db/src/weights.ts](packages/db/src/weights.ts)): The DB is normalized: `training_sessions` → `session_exercises` → `session_sets`. A `WeightEntry.id` maps to `session_exercise.id`. Exercises are auto-created via `getOrCreateExerciseRow` ([packages/db/src/exercises.ts](packages/db/src/exercises.ts)), the one place a typed name becomes a row. Sessions are auto-created/cleaned up by `getOrCreateSession` / `deleteWeightEntry`. Writes take a `WriteDb`, which adds the row origin and a lazy loader for the lift catalogue (`@tekio/core/catalogue`).
- **Section config** ([packages/db/src/sections.ts](packages/db/src/sections.ts)): `user_section_config` table. On first load, `GET /api/start` seeds the defaults via upsert with `ignoreDuplicates: true`.

### No programs, no cycle

The Program feature — training plans, the 6-week cycle, the week-6 deload,
Today's Plan on Weights — was removed in 2.1.17 to be rebuilt later
(`tekio.rfcs/rfcs/done/0087-remove-program.md`). Home and Adaptations never read
it: their windows are their own (`MUSCLE_WINDOW_DAYS`). Its tables stay in the
database until the 2.2.0 release sweep, because the build on `master` still
reads them.

## House rules (from modus)

The house rules are committed copies in [.claude/rules/modus/](.claude/rules/modus/),
which Claude Code loads from the checkout, so they reach cloud sessions too. The
modus plugin refreshes them at session start; edit a rule in modus, never here.

### No personal context in this repo

Stated in full as well, because this repo is **public** and a reader may never
open `.claude/rules/`. It is the one rule here that cannot afford to be
invisible.

**Tekiō is a product, not somebody's personal app.** It has exactly one user
today because it is still an experiment, and that is a temporary state, not the
design. So this repo holds product information and product code — never
information about the person currently using it:

- **No people.** No names, ages, birth years or relationships as *context*.
  Naming an author, a co-author or who decided something is fine — that is task
  management. Naming whose body, whose data or whose habits a feature is shaped
  around is not.
- **No real body, health or employment data.** Bodyweights, HRmax readings,
  sleep scores, calorie or protein targets, employers, career plans. Where a
  realistic figure is needed for a fixture, a design mock or a test, **invent one
  and mark it invented**.
- **State the shape, not the instance.** The test: would the sentence still be
  true for a different user? "A wrist-optical spike can sit 20 bpm above a real
  peak" is product knowledge. The same sentence with a person's 214 in it is not.
- **Never name a private knowledge base.** No repo name, org, URL or path.
  Tooling that must reach one (`/ground` step 4) reads
  `~/.claude/modus/personal-os` and is **silently inert** when that file is
  absent, which on most machines it is.

Repo specifics for those rules: this repo is the working directory, so all paths
are repo-relative — run `npm run build` here; "main branch" means `develop`
(see Branching and versioning above — every push bumps the version too);
roadmap briefs go to `tekio.rfcs/rfcs/` (the context guard is pointed there via
`CTX_GUARD_ROADMAP_DIR` in `.claude/settings.local.json`). Every brief
carries a `**Label:**` line — bug / infra / feature / backlog — defined in
`tekio.rfcs/rfcs/README.md`.

**Reference-only docs** — these state what *is* and must never grow a follow-up,
a "proposed edit" or a next step; those go to `tekio.rfcs/rfcs/` instead:
`tekio.rfcs/doctrine.md` (decisions),
`tekio.rfcs/code-review.md` (what a reviewer needs),
`tekio.rfcs/grounding-inventory.md` (an index of the 75
numbers), `tekio.rfcs/grounding/` (the verbatim scout blocks a brief
outgrew), `tekio.rfcs/design-system.md` (the visual
language), [supabase/README.md](supabase/README.md) and
[scripts/garmin-sync/README.md](scripts/garmin-sync/README.md) (how things work).
