# Flow Traces

Each flow lists files in execution order with the lines that run, then "what to notice" and "what could go wrong" notes grounded in the code.

## Flow: Billing accounts list

1. `src/components/billing/BillingWorkspace.tsx:24`: render calls `useBillingAccounts()`.
2. `src/hooks/useBillingAccounts.ts:14-22`: `fetchAccounts()` fires `GET /api/billing/accounts` and returns `payload.data`.
3. `src/app/api/billing/accounts/route.ts:17-30`: `GET()`.
4. `src/lib/middleware/withPermission.ts:14-20`: authenticates, then checks `billingRead`.
5. `src/lib/middleware/withAuth.ts:13-17`: delegates to session resolution.
6. `src/lib/auth/session.ts:15-32`: reads the cookie, throws 401 on missing/expired.
7. `src/repositories/authRepository.ts:45-79`: `findActorBySessionToken()` with the expiry filter.
8. `src/lib/validation/billingSchemas.ts:13-16`: `listAccountsQuerySchema.parse()`.
9. `src/services/billingService.ts:24-27`: re-checks `billingRead`, delegates.
10. `src/repositories/billingRepository.ts:15-39`: Prisma query with plan, newest subscription and newest invoice.
11. Returns `{ data: Account[] }`.

What to notice: the hook never sends `state` or `search`, so the filter path in step 8 is only reachable from a REST client.
What could go wrong: `?search=` (empty) fails `.min(1)` after trimming and returns 400; the UI would silently show mock data.

## Flow: Subscription cancellation (accepted and rejected)

1. `src/app/api/billing/subscriptions/[subscriptionId]/status/route.ts:22-32`: `PATCH()`.
2. `src/lib/middleware/withPermission.ts:14-20`: `billingWrite`.
3. `src/lib/validation/billingSchemas.ts:18-34`: `nextStatus` must be a known status; `CANCELED` additionally needs a 10-240 character `reason` (`:24-33`), else 400.
4. `src/services/billingService.ts:34-74`: `changeSubscriptionStatus()`.
5. `src/repositories/billingRepository.ts:41-50`: `findSubscriptionById()`; missing → 404 (`billingService.ts:43-45`).
6. `src/lib/state/subscriptionTransitions.ts:21-32`: from `CANCELED` nothing is allowed (`:18`) → `ConflictError` 409.
7. On success: `billingRepository.ts:51-70` writes the status, `cancelAtPeriodEnd ?? false`, and `canceledAt` (now for `CANCELED`, otherwise `null`).
8. `src/repositories/auditLogRepository.ts:21-31`: `subscription.status_changed` with "Moved subscription from X to Y." (`billingService.ts:55-61`).
9. If the new status is `ACTIVE`, enqueue `GENERATE_USAGE_REPORT` (`:63-68`).
10. Returns `{ data: subscription }` or `{ error: { code: "CONFLICT", message } }`.

What could go wrong: the required `reason` is validated in step 3 and then dropped; nothing in steps 7-9 stores it. A `PAST_DUE → ACTIVE` move clears a previously set `cancelAtPeriodEnd` because the flag defaults to `false` on every write.

## Flow: Create onboarding profile

1. `src/app/api/onboarding/employees/route.ts:26-35`: `POST()`.
2. `src/lib/middleware/withPermission.ts:14-20`: `onboardingWrite` (admin and HR only).
3. `src/lib/validation/onboardingSchemas.ts:14-29`: email, names, title, a start date at least tomorrow (`:20-25`), 1-5 equipment items (`:28`).
4. `src/services/onboardingService.ts:29-62`: `createEmployeeProfile()`.
5. `onboardingService.ts:32`: hashes the fixed password `TempWelcome123!`.
6. `src/repositories/onboardingRepository.ts:137-150`: `createUserForEmployee()` with role `EMPLOYEE`.
7. `src/repositories/onboardingRepository.ts:53-108`: profile in `PREBOARDING`, three default tasks all due on the start date (`:69-93`), one equipment request per item (`:94-100`).
8. `src/repositories/jobRepository.ts:14-23`: `SEND_WELCOME_EMAIL`.
9. `src/repositories/auditLogRepository.ts:21-31`: `employeeProfile.created`.
10. Returns **201** `{ data: EmployeeProfile }` including `user` (with `passwordHash`), tasks and equipment.

What could go wrong: steps 6-9 are four independent writes. If step 7 fails, step 6's user exists without a profile; retrying with the same email then fails on `User.email @unique` with an unlogged 500.

## Flow: Employee self-service task completion

1. `src/app/api/onboarding/tasks/[taskId]/complete/route.ts:22-32`: `PATCH()`.
2. `src/lib/middleware/withPermission.ts:14-20`: `onboardingTaskComplete`.
3. `src/lib/validation/onboardingSchemas.ts:31-33`: `nextStatus`.
4. `src/services/onboardingService.ts:69-86`: capability, task lookup, profile ownership, `ownerRole` check (employees only).
5. `src/repositories/onboardingRepository.ts:39-51`: `findTaskById()` with profile, user and sibling tasks.
6. `src/lib/state/onboardingTransitions.ts:19-23`: `assertTaskTransition()`.
7. `src/repositories/onboardingRepository.ts:110-126`: `updateTaskStatus()`.
8. `src/lib/state/onboardingTransitions.ts:25-44`: `deriveNextOnboardingStage()`.
9. `src/repositories/onboardingRepository.ts:128-135`: `updateEmployeeStage()` when it changed.
10. `src/repositories/auditLogRepository.ts:21-31`: `onboardingTask.status_changed`.
11. Returns `{ data: { task, nextStage } }`.

What to notice: the ownership checks happen after the lookup, so an employee probing random task ids learns which ids exist (404 vs 403). That is a small information leak, accepted here because task ids are cuids.
What could go wrong: see the stage-advancement gap in `docs/architecture/domain-model.md`.

## Flow: Job runner execution

1. `src/components/jobs/JobsPanel.tsx:31-37`: button calls `runJobs.mutate(10)`.
2. `src/hooks/useJobs.ts:23-37`: `POST /api/internal/jobs/run-pending`.
3. `src/app/api/internal/jobs/run-pending/route.ts:16-27`: optional actor, body parse, secret header.
4. `src/lib/validation/jobSchemas.ts:12-16`: `limit` 1-50.
5. `src/services/jobService.ts:22-27`: actor needs `jobsRun`; otherwise the secret must match `JOB_RUN_SECRET`.
6. `src/repositories/jobRepository.ts:25-36`: `listPending()`.
7. `src/repositories/jobRepository.ts:38-48`: `markRunning()` per job (no `PENDING` predicate).
8. `src/repositories/auditLogRepository.ts:21-31`: `job.<type>.executed`.
9. `src/repositories/jobRepository.ts:50-68`: `markSucceeded()` or `markFailed()`.
10. Returns `{ data: { processed } }`; `useJobs.ts:51-53` invalidates `["background-jobs"]`.

What could go wrong: a non-admin with a session gets 403 even if they also send a valid secret header, because an actor takes precedence (`jobService.ts:23-27`). Because the audit row *is* the job's only effect today, an audit failure marks the job `FAILED`, and `FAILED` jobs are never retried.

## Flow: Sign out

1. Nothing in the UI calls it; use `curl -X DELETE /api/auth/session`.
2. `src/app/api/auth/session/route.ts:41-48`: overwrites the cookie with an expired empty value.
3. Returns `{ data: { cleared: true } }`.

What could go wrong: the `Session` row is untouched, so the old token keeps working for the rest of its 14 days.

## Exercises

1. **Goal:** see the reason being dropped. **Check:** cancel the seeded subscription with a reason, then read the newest `AuditLog` row; its `summary` is "Moved subscription from ACTIVE to CANCELED." with no reason.
2. **Goal:** probe task ids. **Check:** as `newhire@opspilot.dev`, `PATCH` a random cuid (expect 404) and the id of an IT-owned task on your own profile (expect 403). Decide whether to return 404 for both.
3. **Goal:** add a claim step to the runner. **Check:** replace `markRunning` with `updateMany({ where: { id, status: "PENDING" }, data: {...} })` and skip the job when `count === 0`. Two simultaneous runner calls must then never both write an audit row for the same job id.
</content>
