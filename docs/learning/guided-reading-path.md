# Guided Reading Path

Twelve stops in order, each with a Goal/**Check** to do before moving on. Line numbers refer to this clone.

## Step 1 - src/app/api/billing/accounts/route.ts
**Why read this:** A clean protected REST endpoint.
**What to look for:** `withPermission(request, "billingRead")` (`:19`), the hand-built query object parsed by `listAccountsQuerySchema` (`:20-23`), the service call (`:25`), and the `try/catch` → `fail()` shape (`:18`, `:27-29`).
**What to trace:** Called by `src/hooks/useBillingAccounts.ts:14-22`; calls `withPermission.ts`, `billingSchemas.ts`, `billingService.ts`.
**What a junior would likely miss:** Query strings need validation too; `searchParams.get()` returns `null` for missing keys, which the route converts to `undefined` so `.optional()` works.
**Goal/Check:** Goal: compare route shapes. **Check:** open `src/app/api/internal/jobs/run-pending/route.ts` and list the two ways it differs (no `withPermission`; auth is optional and its errors are swallowed at `:18-19`).

## Step 2 - src/lib/middleware/withPermission.ts
**Why read this:** Authorization is centralized here.
**What to look for:** `withAuth` then `assertPermission` (`:14-20`); it returns the actor for the route to pass on.
**What to trace:** Called by 6 of the 8 route files; calls `withAuth.ts:13-17` and `policy.ts:37-46`.
**What a junior would likely miss:** These are plain async functions that *throw*, not wrapper middlewares; a route that forgets the `try/catch` would surface a framework 500 instead of a 401/403.
**Goal/Check:** Goal: count guarded handlers. **Check:** grep `withPermission(` under `src/app/api`; expect 8 call sites across 6 files (invoices and employees each have two handlers).

## Step 3 - src/lib/auth/session.ts
**Why read this:** How a request becomes an `AuthenticatedActor`.
**What to look for:** Cookie read (`:16`), two different 401 messages (`:18-20`, `:24-26`), the repository lookup (`:22`).
**What to trace:** Calls `authRepository.findActorBySessionToken` (`src/repositories/authRepository.ts:45-79`), which filters on `expiresAt > now`.
**What a junior would likely miss:** Re-reading the role every request is what makes role changes immediate; the cost is one query per request.
**Goal/Check:** Goal: compare with storage. **Check:** after signing in, compare the cookie value with `Session.sessionToken` in the database. They are identical (raw token at rest); write down what you would change.

## Step 4 - src/lib/permissions/policy.ts
**Why read this:** The RBAC source of truth.
**What to look for:** The capability map (`:13-29`), `hasPermission` (`:33-35`), the error message in `assertPermission` (`:42-44`).
**What to trace:** Called by `withPermission.ts` and all three services.
**What a junior would likely miss:** `as const satisfies Record<string, readonly AppRole[]>` (`:29`) makes a typo in a role name a compile error.
**Goal/Check:** Goal: role matrix. **Check:** build a 6 role × 8 capability grid. `EMPLOYEE` should have exactly 3 (`authLogin`, `onboardingRead`, `onboardingTaskComplete`).

## Step 5 - src/services/billingService.ts
**Why read this:** Billing rules outside the route.
**What to look for:** `changeSubscriptionStatus` (`:34-74`): permission, load, transition guard, update, audit, conditional job.
**What to trace:** Calls `subscriptionTransitions.ts`, `billingRepository.ts`, `auditLogRepository.ts`, `jobRepository.ts`.
**What a junior would likely miss:** The comment at `:70-72` admits the job enqueue is not atomic with the write. Also, the cancellation reason never reaches the audit row (`:60`).
**Goal/Check:** Goal: list side effects. **Check:** for each of the five target statuses, list which rows are written. Only `ACTIVE` enqueues a job.

## Step 6 - src/lib/state/subscriptionTransitions.ts
**Why read this:** The billing lifecycle table.
**What to look for:** `allowedTransitions` (`:13-19`), `assertSubscriptionTransition` (`:21-32`).
**What to trace:** Called by `billingService.ts:47`; tested by `tests/subscription-transition.test.ts`.
**What a junior would likely miss:** `DRAFT → ACTIVE` skips trial; `PAST_DUE → ACTIVE` is the recovery path; nothing returns to `DRAFT`.
**Goal/Check:** Goal: draw it. **Check:** 5 nodes and 9 edges.

## Step 7 - src/repositories/billingRepository.ts
**Why read this:** Billing queries and derived fields.
**What to look for:** `listAccounts` includes (`:26-36`), `updateSubscriptionStatus` (`:51-70`), `createInvoice` deriving `totalCents` and `issuedAt` (`:72-90`).
**What to trace:** Called only by `billingService.ts`.
**What a junior would likely miss:** `cancelAtPeriodEnd: params.cancelAtPeriodEnd ?? false` (`:60`) overwrites the flag on every transition.
**Goal/Check:** Goal: predict a write. **Check:** for `createInvoice` with `status: "DRAFT"`, `subtotalCents: 1000`, `discountCents: 200`, predict `totalCents` (800) and `issuedAt` (`null`).

## Step 8 - src/services/onboardingService.ts
**Why read this:** The most workflow-heavy file.
**What to look for:** `createEmployeeProfile` (`:29-62`) with its fixed temporary password (`:32`); `completeTask` (`:64-132`) with its two employee-only ownership checks (`:77-86`) and stage recomputation (`:95-108`).
**What to trace:** Calls `onboardingTransitions.ts`, `onboardingRepository.ts`, `jobRepository.ts`, `auditLogRepository.ts`.
**What a junior would likely miss:** The ownership checks apply only to `EMPLOYEE`; IT and HR may complete any task. The laptop job is keyed on the task *title* string (`:118`).
**Goal/Check:** Goal: find the string coupling. **Check:** rename the default task in `onboardingRepository.ts:86` and confirm no `PROVISION_EQUIPMENT` job would be enqueued any more.

## Step 9 - src/repositories/onboardingRepository.ts
**Why read this:** Data isolation and workflow persistence.
**What to look for:** `buildEmployeeProfileAccessWhere` (`:14-22`), the four `user: true` includes (`:29`, `:45`, `:103`, `:120`), the default tasks (`:69-93`).
**What to trace:** Called only by `onboardingService.ts`.
**What a junior would likely miss:** Read scoping is a security feature, and so is the *shape* of what is read.
**Goal/Check:** Goal: fix the shape. **Check:** replace each `user: true` with a `select` of `id, email, fullName, role`; `GET /api/onboarding/employees` must no longer contain `passwordHash`.

## Step 10 - src/lib/state/onboardingTransitions.ts
**Why read this:** Workflow progression separate from CRUD.
**What to look for:** `allowedTaskTransitions` (`:12-17`), `deriveNextOnboardingStage` (`:25-44`).
**What to trace:** Called by `onboardingService.ts:88` and `:101`.
**What a junior would likely miss:** `NOT_STARTED → COMPLETED` is allowed directly; `BLOCKED` can only return to `IN_PROGRESS`.
**Goal/Check:** Goal: fix the stage gap. **Check:** change the service to loop `deriveNextOnboardingStage` while the stage keeps changing (recounting remaining tasks for each new stage); the laptop-first scenario must end in `ENABLED`.

## Step 11 - src/services/jobService.ts
**Why read this:** A small async boundary.
**What to look for:** Dual authorization (`:23-27`), the loop (`:31-52`), `processed` = jobs fetched (`:54-56`).
**What to trace:** Called by `run-pending/route.ts:22` and the jobs list route.
**What a junior would likely miss:** "Retriable" requires something to pick up `FAILED` jobs; nothing does.
**Goal/Check:** Goal: add retries. **Check:** on failure, set `status: "PENDING"` and `availableAt = now + 2^attempts minutes` while `attempts < 5`; a job with a bad payload should be retried four times and then stay `FAILED`.

## Step 12 - prisma/schema.prisma
**Why read this:** Ground truth for data.
**What to look for:** Enums (`:18-81`), `Session.sessionToken` (`:98`), `Invoice.subscriptionId` without a relation (`:163`), `EmployeeProfile.userId @unique` (`:187`), `BackgroundJob.payloadJson String` (`:228`).
**What to trace:** Used by `src/lib/db.ts:18` and every repository.
**What a junior would likely miss:** Models with no code path (`UsageRecord`, `Discount`) are design intent, not features.
**Goal/Check:** Goal: list unreachable data. **Check:** grep `src/` for `usageRecord` and `discount.` Prisma calls; both should return nothing.
</content>
