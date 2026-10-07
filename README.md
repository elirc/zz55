# OpsPilot

OpsPilot is a production-style learning project that combines subscription billing administration with employee onboarding operations in one Next.js 16 application (`package.json:23`), backed by PostgreSQL through Prisma 6 (`prisma/schema.prisma:13-16`).

The codebase is intentionally organized around explicit backend seams:

- Route handlers in `src/app/api/**/route.ts` (8 route files)
- Auth and permission guards in `src/lib/middleware/*` (`withAuth.ts`, `withPermission.ts`)
- Zod request schemas in `src/lib/validation/*`
- Lifecycle rules in `src/lib/state/*` (subscription and onboarding transitions)
- Business logic in `src/services/*`
- Database access in `src/repositories/*`
- Prisma schema in `prisma/schema.prisma` and demo data in `prisma/seed.ts`
- Architecture and guided reading docs in `docs/architecture/*` and `docs/learning/*`

This repo is optimized for code reading and system design practice. Dependencies are declared in `package.json` but are not committed (`node_modules` is ignored), and there is no `prisma/migrations` folder, so the first `migrate dev` creates the initial migration from the schema.

## Running it

```bash
npm install
# create .env with DATABASE_URL=postgresql://... (read at prisma/schema.prisma:15)
npx prisma generate
npx prisma migrate dev
npm run db:seed             # tsx prisma/seed.ts (package.json:14)
npm test                    # vitest run (package.json:10)
npm run dev
```

There is no `.env.example` in this clone. You need at least `DATABASE_URL`. Optional variables read by the code: `DEMO_PASSWORD` (seed password, default `ChangeMe123!`, `prisma/seed.ts:18`), `SESSION_COOKIE_NAME` (default `opspilot_session`, `src/lib/auth/cookies.ts:9-10`), and `JOB_RUN_SECRET` (enables the secret-header path of the job runner, `src/services/jobService.ts:25`).

**The seed is not re-runnable.** It creates the account and the employee profile with `create`, not `upsert` (`prisma/seed.ts:66`, `:97`). A second run inserts a duplicate "Northwind Labs" account and then fails on `EmployeeProfile.userId @unique` (`prisma/schema.prisma:187`). Reset the database (`npx prisma migrate reset`) before re-seeding.

## Seeded users

All three share the seed password:

| Email | Role (`prisma/seed.ts`) |
|---|---|
| `admin@opspilot.dev` | `PLATFORM_ADMIN` (`:21-30`) |
| `billing@opspilot.dev` | `BILLING_MANAGER` (`:32-41`) |
| `newhire@opspilot.dev` | `EMPLOYEE` (`:43-52`), with an onboarding profile (`:97-133`) |

No `BILLING_ANALYST`, `HR_MANAGER` or `IT_SUPPORT` user is seeded, so exercising those roles means inserting a user yourself.

## What you will see in the UI

The pages under `src/app` render real API data when the request succeeds and **fall back to hard-coded demo data on any failure**, including 401 and 403 (`src/components/billing/BillingWorkspace.tsx:27-28`, `src/components/onboarding/OnboardingWorkspace.tsx:17`, `src/components/jobs/JobsPanel.tsx:17`). The home page always shows demo numbers (`src/app/page.tsx:10-37`). If the screens look populated before you sign in, that is `src/lib/demo/mockData.ts`, not your database.

Sign in at `/login`. The form posts form-encoded fields to `POST /api/auth/session` (`src/app/login/page.tsx:14`), which sets the cookie and returns JSON (`src/app/api/auth/session/route.ts:28-35`); the browser shows that JSON rather than redirecting, so navigate back to `/billing` or `/onboarding` yourself.

## Where to start reading

1. `docs/architecture/README.md` for the layer map and route inventory.
2. `docs/architecture/request-lifecycle.md` for line-by-line request traces.
3. `docs/learning/guided-reading-path.md` for a 12-stop reading order with exercises.

## Known issues worth studying

These are confirmed by reading the code and are discussed in the docs:

- `GET /api/onboarding/employees` includes the full related `User` row, so password hashes are serialized to the client (`src/repositories/onboardingRepository.ts:29`).
- Logout (`DELETE /api/auth/session`) clears the cookie but leaves the `Session` row valid for up to 14 days (`src/app/api/auth/session/route.ts:41-48`).
- Every new hire gets the same initial password, `TempWelcome123!` (`src/services/onboardingService.ts:32`).
</content>
