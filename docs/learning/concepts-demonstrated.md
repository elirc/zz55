# Concepts Demonstrated

Each concept: where to look (with lines), what the code does, the risk if it were wrong, and a gap the current code shows.

## Service layer
Where to look: `src/services/billingService.ts:34-74` (`changeSubscriptionStatus`), `src/services/onboardingService.ts:64-132` (`completeTask`).
What the code does: permission check, load, lifecycle guard, write, audit, optional job enqueue, all in the service.
Risk if wrong: routes become fat and rules spread across the stack.
Gap: none of the multi-write service methods uses `prisma.$transaction`; the onboarding test at `tests/onboarding-task-ownership.test.mjs:31-33` documents a task write that survives a failed audit write.

## Repository pattern
Where to look: `src/repositories/billingRepository.ts:15-99`, `src/repositories/onboardingRepository.ts:14-150`.
What the code does: Prisma query shapes, derived fields (`totalCents`, `canceledAt`, `completedAt`) and the employee scope helper live here.
Risk if wrong: database access leaks into routes.
Gap: repositories use `include: { user: true }` where a narrow `select` was needed, so the repository decides (wrongly) what the API exposes (`onboardingRepository.ts:29`).

## Zod validation boundary
Where to look: `src/lib/validation/billingSchemas.ts:18-48`, `src/lib/validation/onboardingSchemas.ts:14-33`, `src/lib/http/route-helpers.ts:14-20` (malformed JSON → 400).
What the code does: enums for every status, a conditional `superRefine` for cancellation, a future-date refine for start dates.
Risk if wrong: invalid data reaches services.
Gap: cross-field invariants are missing for invoices (`discountCents` can exceed `subtotalCents`; period order unchecked), and the cancellation `reason` is validated then discarded.

## Auth/session flow
Where to look: `src/services/authService.ts:16-43`, `src/repositories/authRepository.ts:28-79`, `src/lib/auth/session.ts:15-32`.
What the code does: bcrypt verification, a random server-side session token with expiry, actor re-read on every request.
Risk if wrong: forged or immortal sessions; stale roles.
Gap: tokens are stored raw, logout does not delete the row (`src/app/api/auth/session/route.ts:41-48`), and unknown emails return faster than wrong passwords.

## Role-based access control
Where to look: `src/lib/permissions/policy.ts:13-46`, `src/lib/middleware/withPermission.ts:14-20`.
What the code does: named capabilities mapped to role lists, checked at the route and again in the service.
Risk if wrong: finance or HR data reaches the wrong role.
Gap: `authLogin` is never checked; task completion by non-employees ignores `ownerRole`.

## Status and state transitions
Where to look: `src/lib/state/subscriptionTransitions.ts:13-32`, `src/lib/state/onboardingTransitions.ts:12-44`.
What the code does: explicit edge tables (`CANCELED` and `COMPLETED` are terminal), and a deterministic one-step stage derivation.
Risk if wrong: final states become editable; milestones drift.
Gap: stage derivation runs only for the current stage and only on a task update, so completing an `ORIENTATION` task early leaves the profile stuck in `ORIENTATION`. `OnboardingStage.BLOCKED` is never written.

## Audit logging
Where to look: `src/repositories/auditLogRepository.ts:21-31`; call sites `billingService.ts:55`, `:81`, `onboardingService.ts:53`, `:110`, `jobService.ts:37`.
What the code does: append-only rows with actor, action, entity and a human summary.
Risk if wrong: no trace of who changed money or HR records.
Gap: audit rows are written after the main write without a shared transaction; summaries omit key facts (cancellation reason, previous task status).

## Background job design
Where to look: `src/services/jobService.ts:22-57`, `src/repositories/jobRepository.ts:14-76`.
What the code does: jobs are persisted rows with type, status, attempts and last error; a runner processes them FIFO.
Risk if wrong: invisible, non-retriable async work.
Gap: no claim step; `FAILED` jobs never retry despite the `attempts` counter; the runner's only effect is an audit row; enqueue happens outside the triggering write (the comment at `billingService.ts:70-72` acknowledges the missing outbox).

## Ownership-based data isolation
Where to look: `src/repositories/onboardingRepository.ts:14-22`; `src/services/onboardingService.ts:77-86`.
What the code does: employees read only their own profile and complete only their own employee-owned tasks.
Risk if wrong: one employee reads or edits another's onboarding data.
Gap: every non-employee role with `onboardingRead` sees every profile, including password hashes.

## Demo-first UI fallback
Where to look: `src/lib/demo/mockData.ts:10-74` and the `?? mock...` fallbacks in the three workspace components.
What the code does: renders believable data when the backend is not set up.
Risk if wrong: real failures are indistinguishable from demo data.
Gap: the fallback triggers on 401/403 too, so authorization failures are invisible in the UI.

## Multi-tenancy deferred by design
Where to look: `docs/architecture/auth-and-permissions.md`, "What would change to add multi-tenancy later"; `src/types/auth.ts:22-28`.
Risk if wrong: a future tenant rollout becomes a rewrite.
Gap: only one repository function takes the actor today, so most queries would need new signatures.

## Exercises

1. **Goal:** connect each gap to a request. **Check:** for every "Gap" line, write the HTTP request (method, path, body, role) that demonstrates it; at least eight should be distinct.
2. **Goal:** add one transaction. **Check:** wrap `completeTask`'s update, stage write and audit in `prisma.$transaction` (repositories must accept a client). Re-run `tests/onboarding-task-ownership.test.mjs`; case 5 must be updated because the task write would now roll back with the audit failure.
3. **Goal:** remove the UI masking. **Check:** keep the mock fallback only when `query.isError` and the status is 500 or a network error; a 403 must show "You do not have access".
</content>
