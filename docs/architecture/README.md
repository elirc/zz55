# Architecture Overview

OpsPilot combines two bounded contexts in one Next.js application:

- **Billing administration**: plans, subscriptions, invoices, discounts, account lifecycle.
- **Employee onboarding**: new-hire profiles, role-owned tasks, equipment requests, stage progression.

A third, shared concern is **operations**: sessions, audit logs, and persisted background jobs.

Line numbers refer to this clone.

## Folder map

| Folder | Role | Example |
|---|---|---|
| `src/app/*` | pages (`/`, `/login`, `/billing`, `/onboarding`, `/jobs`) | `src/app/billing/page.tsx` renders `BillingWorkspace` |
| `src/app/api/**/route.ts` | 8 REST route files | `src/app/api/billing/accounts/route.ts:17-30` |
| `src/lib/auth/*` | cookie config and session resolution | `session.ts:15-32` (`resolveActorFromRequest`) |
| `src/lib/middleware/*` | `withAuth` and `withPermission` helpers | `withPermission.ts:14-20` |
| `src/lib/permissions/policy.ts` | capability → roles map | `:13-29` |
| `src/lib/validation/*` | Zod boundaries | `billingSchemas.ts:18-34` (cancel requires a reason) |
| `src/lib/state/*` | lifecycle tables | `subscriptionTransitions.ts:13-19`, `onboardingTransitions.ts:12-44` |
| `src/lib/http/route-helpers.ts` | `parseJson`, `ok`, `fail` | `:14-64` |
| `src/services/*` | business rules | `onboardingService.ts:64-132` (`completeTask`) |
| `src/repositories/*` | Prisma queries | `billingRepository.ts:51-70` |
| `src/hooks/*`, `src/components/*` | React Query hooks and screens | `useJobs.ts:46-55` |
| `src/lib/demo/mockData.ts` | fallback data for screens | used when any query fails |
| `prisma/` | schema (13 models, 9 enums) and seed | `schema.prisma:83-246` |

## How a request moves

1. A route handler in `src/app/api/**/route.ts` receives the request inside its own `try { ... } catch (error) { return fail(error) }`.
2. It calls `withPermission(request, "<capability>")` (`src/lib/middleware/withPermission.ts:14-20`), which calls `withAuth` → `resolveActorFromRequest` (`src/lib/auth/session.ts:15-32`) and then `assertPermission` (`src/lib/permissions/policy.ts:37-46`). Both throw typed errors from `src/lib/errors.ts`.
3. It validates input with a Zod schema's `.parse()` (query strings are assembled by hand, for example `src/app/api/billing/accounts/route.ts:20-23`). JSON bodies go through `parseJson()` first, which turns malformed JSON into a 400 (`route-helpers.ts:14-20`).
4. It calls a service. Every service method calls `assertPermission` again as its first line (for example `src/services/billingService.ts:25`, `:39`), so the service is safe even if a future route forgets the guard.
5. The service applies lifecycle rules from `src/lib/state/*`, calls repositories, writes an audit row, and sometimes enqueues a job.
6. The route returns `ok(data)` → `{ data }` (`route-helpers.ts:22-24`). Errors become `{ error: { code, message } }` with the error's status, `{ error: { code: "INVALID_INPUT", issues } }` with 400 for Zod, or a generic 500 (`:26-64`).

There are **no database transactions** anywhere in `src/`. Each repository call is its own statement; the audit row and job enqueue are written after the main write, separately.

## Route inventory

| Route | Method | Guard at route | Capability (service re-check) |
|---|---|---|---|
| `/api/auth/session` | POST | none | credential check |
| `/api/auth/session` | DELETE | none | none |
| `/api/billing/accounts` | GET | `withPermission` | `billingRead` |
| `/api/billing/invoices` | GET / POST | `withPermission` | `billingRead` / `billingWrite` |
| `/api/billing/subscriptions/[subscriptionId]/status` | PATCH | `withPermission` | `billingWrite` |
| `/api/onboarding/employees` | GET / POST | `withPermission` | `onboardingRead` / `onboardingWrite` |
| `/api/onboarding/tasks/[taskId]/complete` | PATCH | `withPermission` | `onboardingTaskComplete` + ownership |
| `/api/internal/jobs` | GET | `withPermission` | `jobsRead` |
| `/api/internal/jobs/run-pending` | POST | optional `withAuth` | `jobsRun`, or `x-internal-job-secret` |

The `authLogin` capability (`policy.ts:14-21`) lists every role and is never checked anywhere. `reportingService.getOverview()` (`src/services/reportingService.ts:12-28`) has no caller; the home page uses demo numbers instead.

## Senior-review findings (architecture level)

Confirmed by reading this clone; not reproduced against a running server.

- **A1. Password hashes leave the server.** `listEmployeeProfilesForActor` includes `user: true` (`src/repositories/onboardingRepository.ts:29`), which returns every scalar column of `User`, including `passwordHash` (`prisma/schema.prisma:87`). The same `include` appears in `findTaskById` (`:45`), `createEmployeeProfile` (`:103`) and `updateTaskStatus` (`:120`), so the employees list, profile creation and task completion responses all carry hashes. `IT_SUPPORT` and `HR_MANAGER` see every employee's hash; an `EMPLOYEE` sees their own.
- **A2. Logout does not revoke.** `DELETE /api/auth/session` only overwrites the cookie (`src/app/api/auth/session/route.ts:41-48`). The `Session` row stays valid until `expiresAt` (14 days, `src/repositories/authRepository.ts:33`). Session tokens are also stored in plaintext (`:32`, `schema.prisma:98`), so a read-only database leak yields live sessions.
- **A3. No transactions.** `createEmployeeProfile` creates a `User`, then a profile, then a job, then an audit row as four independent writes (`src/services/onboardingService.ts:33-59`). A failure after the first leaves a user with no profile, and retrying with the same email hits `User.email @unique` → 500.
- **A4. Check-then-act on lifecycle state.** `changeSubscriptionStatus` reads the status (`billingService.ts:41`), validates the edge (`:47`), then updates by id (`billingRepository.ts:56-57`). The job runner lists pending jobs (`jobRepository.ts:25-36`) and marks each running by id (`:38-48`) without a `status: PENDING` predicate. Concurrent callers can both pass.
- **A5. The UI hides authorization failures.** Every workspace replaces a failed query with mock data (`BillingWorkspace.tsx:27-28`, `OnboardingWorkspace.tsx:17`, `JobsPanel.tsx:17`), so a 403 looks like a populated screen.

## Exercises

1. **Goal:** confirm the double permission check. **Check:** for each route that calls `withPermission`, write down the capability it passes and the capability passed to `assertPermission` in the service it calls. They should match everywhere; `run-pending` and the two auth handlers are the only routes without a route-level check.
2. **Goal:** see finding A1 in the JSON. **Check:** sign in as `admin@opspilot.dev`, `GET /api/onboarding/employees`, and look for `data[0].user.passwordHash`. It should be a bcrypt string starting with `$2`. Then change the include to `user: { select: { id: true, email: true, fullName: true, role: true } }` and confirm it disappears.
3. **Goal:** inventory the transaction gaps. **Check:** list every service method that performs two or more writes. You should find `changeSubscriptionStatus`, `createInvoice`, `createEmployeeProfile`, `completeTask`, and `runPending`. Mark which pairs of writes must succeed or fail together.
</content>
