# Request Lifecycle

Five requests traced to the line. "Returns" describes what the code would send; these were read from source, not captured from a running server.

## Shared error path

Every route body is `try { ... } catch (error) { return fail(error); }`. `fail()` (`src/lib/http/route-helpers.ts:26-64`) maps:

- `ZodError` → 400 `{ error: { code: "INVALID_INPUT", message: "Validation failed.", issues } }` (`:27-38`).
- Any `AppError` subclass (`src/lib/errors.ts:10-48`) → its `statusCode` with `{ error: { code, message } }` (`:40-53`): 401 `AUTHENTICATION_REQUIRED`, 403 `FORBIDDEN`, 400 `INVALID_INPUT`, 404 `NOT_FOUND`, 409 `CONFLICT`.
- Anything else → 500 `INTERNAL_SERVER_ERROR` (`:55-63`). The original error is **not logged**, so Prisma failures (unique violations, foreign-key errors) disappear silently.

## Request 1: Login with email and password

1. `src/app/api/auth/session/route.ts:19-23`: picks JSON or form parsing from the `content-type` header. Malformed JSON → `ValidationBoundaryError` 400 via `parseJson` (`route-helpers.ts:14-20`).
2. `src/lib/validation/authSchemas.ts:12-17`: `loginSchema.parse()`.
3. `src/services/authService.ts:16-43`: `login()` looks up the user, compares bcrypt, creates the session.
4. `src/repositories/authRepository.ts:15-26` and `:28-43`: `findUserForLogin()`, then `createSession()` (48-hex-character token, 14-day expiry).
5. `route.ts:28-33`: builds a 201 response and sets the cookie using `SESSION_COOKIE_NAME` and `sessionCookieOptions` from `src/lib/auth/cookies.ts:9-17`.
6. Returns **201** `{ data: { userId, email, fullName, role, sessionId } }` (`authService.ts:34-40`).

## Request 2: Load billing accounts for the admin workspace

1. `src/components/billing/BillingWorkspace.tsx:24`: render calls `useBillingAccounts()`.
2. `src/hooks/useBillingAccounts.ts:14-22`: `fetch("/api/billing/accounts", { cache: "no-store" })`; a non-2xx throws a generic "Failed to load accounts." and the component falls back to `mockAccounts` (`BillingWorkspace.tsx:27`).
3. `src/app/api/billing/accounts/route.ts:17-30`: `GET`.
4. `src/lib/middleware/withPermission.ts:14-20` → `withAuth.ts:13-17` → `src/lib/auth/session.ts:15-32` → `authRepository.findActorBySessionToken()` (`:45-79`), then `assertPermission(actor, "billingRead")` (`src/lib/permissions/policy.ts:37-46`).
5. `route.ts:20-23`: builds `{ state, search }` from the query string and parses with `listAccountsQuerySchema` (`src/lib/validation/billingSchemas.ts:13-16`; `state` must be an `AccountState`, `search` is trimmed and non-empty).
6. `src/services/billingService.ts:24-27`: `listAccounts()` re-checks `billingRead`.
7. `src/repositories/billingRepository.ts:15-39`: `findMany` with an optional state filter (cast `as never`, `:18`), case-insensitive name search, and includes for the plan, newest subscription and newest invoice (`take: 1` each), ordered by name.
8. Returns **200** `{ data: Account[] }`.

## Request 3: Complete an onboarding task and maybe advance the stage

1. `src/app/api/onboarding/tasks/[taskId]/complete/route.ts:22-32`: `PATCH`.
2. `withPermission(request, "onboardingTaskComplete")` (`:24`).
3. `src/lib/validation/onboardingSchemas.ts:31-33`: `nextStatus` must be a `TaskStatus` (the route name says "complete", but any status is accepted).
4. `src/services/onboardingService.ts:64-132`, `completeTask()`:
   - Re-checks the capability (`:69`).
   - `findTaskById` (`src/repositories/onboardingRepository.ts:39-51`) → 404 if missing (`:73-75`).
   - `EMPLOYEE` must own the profile (`:77-79`) and the task must be `ownerRole: EMPLOYEE` (`:84-86`), else 403.
   - `assertTaskTransition` (`src/lib/state/onboardingTransitions.ts:19-23`) → 409 on an illegal edge (`COMPLETED` is terminal, `BLOCKED` can only go back to `IN_PROGRESS`).
   - `updateTaskStatus` (`onboardingRepository.ts:110-126`) writes status and `completedAt`, returning the profile with **all** its tasks.
   - Counts tasks required for the current stage that are not `COMPLETED` (`:95-99`), derives the next stage (`:101-104`), and writes it if it changed (`:106-108`).
   - Audit row `onboardingTask.status_changed` (`:110-116`).
   - If the task title is exactly "Prepare laptop" and the new status is `COMPLETED`, enqueues `PROVISION_EQUIPMENT` (`:118-123`).
5. Returns **200** `{ data: { task, nextStage } }`, where `task.employeeProfile.user` includes `passwordHash` (`onboardingRepository.ts:118-123`).

Each write in step 4 is a separate statement. `tests/onboarding-task-ownership.test.mjs:31-33` demonstrates the consequence: when the audit write fails, the task update has already happened and the request still fails.

## Request 4: Run pending background jobs

1. `src/components/jobs/JobsPanel.tsx:31-37`: the button calls `runJobs.mutate(10)`.
2. `src/hooks/useJobs.ts:23-37`: `POST /api/internal/jobs/run-pending` with `{ limit: 10 }`.
3. `src/app/api/internal/jobs/run-pending/route.ts:16-27`: resolves an actor only if any cookie is present, swallowing auth errors (`:18-19`); parses `{ limit }` (`src/lib/validation/jobSchemas.ts:12-16`, 1-50, default 10); reads `x-internal-job-secret` (`:21`).
4. `src/services/jobService.ts:22-57`, `runPending()`:
   - Actor present → requires `jobsRun` (`:23-24`). Otherwise requires the secret to equal `JOB_RUN_SECRET` (`:25-27`).
   - `listPending(limit)` (`src/repositories/jobRepository.ts:25-36`): `PENDING`, `availableAt <= now`, oldest first.
   - For each job: `markRunning` (`:38-48`, increments `attempts`), parse `payloadJson`, write an audit row, `markSucceeded` (`:50-58`); on any error `markFailed` with the message (`:60-68`).
5. Returns **200** `{ data: { processed } }`, where `processed` is the number of jobs *fetched*, including ones that failed.

What the runner does not do: it performs no real side effect (no email, no provisioning, no report); "processing" is the audit row. There is no claim step, so two runners can both execute the same job; and `FAILED` jobs are never picked up again because `listPending` only selects `PENDING`.

## Request 5: Employee tries to read billing accounts

1. `src/hooks/useBillingAccounts.ts:14-22`: `GET /api/billing/accounts`.
2. `src/app/api/billing/accounts/route.ts:19`: `withPermission(request, "billingRead")`.
3. `src/lib/permissions/policy.ts:37-46`: `EMPLOYEE` is not in `billingRead` (`:22`) → `AuthorizationError`.
4. `src/lib/http/route-helpers.ts:40-53`: `fail()` builds the JSON.
5. Returns **403** `{ error: { code: "FORBIDDEN", message: "EMPLOYEE cannot perform billingRead. Check src/lib/permissions/policy.ts." } }`.
6. In the browser, `useBillingAccounts` throws and `BillingWorkspace` shows `mockAccounts`. The employee sees two demo accounts and no error.

## Exercises

1. **Goal:** see a swallowed 500. **Check:** `POST /api/onboarding/employees` twice with the same email as admin. The second call returns 500 `INTERNAL_SERVER_ERROR` and nothing appears in the server console. Add `console.error(error)` before the 500 branch in `fail()` and repeat; now the Prisma `P2002` unique-constraint error on `User.email` is visible.
2. **Goal:** confirm "processed" counts failures. **Check:** insert a `BackgroundJob` with `payloadJson: "not json"`, run the job runner as admin, and compare `processed` with the job's final status (`FAILED`, `lastError` containing the JSON parse error).
3. **Goal:** make the employee's 403 visible. **Check:** in `BillingWorkspace`, render an error banner when `accountsQuery.isError` instead of falling back to mock data; signing in as `newhire@opspilot.dev` and opening `/billing` should now show the banner.
</content>
