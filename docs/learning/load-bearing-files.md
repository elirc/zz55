# Load-Bearing Files

The files where a small mistake has the largest blast radius, each with one weakness already present in this clone.

## src/lib/permissions/policy.ts
- What it does: the capability → roles map and `assertPermission()` (`:13-46`).
- What calls it: `src/lib/middleware/withPermission.ts:18`, `billingService.ts`, `onboardingService.ts`, `jobService.ts`.
- What it calls: `src/lib/errors.ts`.
- What breaks if it is wrong: unauthorized roles read finance or HR data or run admin-only jobs.
- What a junior would likely miswrite: one-off role checks instead of named capabilities.
- Weakness present today: the 403 message names the source file (`:43`), and `authLogin` (`:14-21`) is declared but never enforced.

## src/lib/auth/session.ts and src/repositories/authRepository.ts
- What they do: resolve the cookie to an actor (`session.ts:15-32`); create and look up sessions (`authRepository.ts:28-79`).
- What calls them: `withAuth.ts:16`; `authService.ts:17`, `:31`.
- What they call: `cookies.ts`, Prisma.
- What breaks if wrong: impersonation, immortal sessions, stale roles.
- What a junior would likely miswrite: trusting raw cookie content as a user id.
- Weakness present today: tokens are stored in plaintext (`authRepository.ts:32`) and nothing deletes a session on logout.

## src/app/api/auth/session/route.ts
- What it does: login (`:17-39`) and logout (`:41-48`).
- What calls it: `src/app/login/page.tsx:14` (form post); API clients.
- What it calls: `authSchemas.ts`, `authService.ts`, `cookies.ts`, `route-helpers.ts`.
- What breaks if wrong: the whole auth boundary.
- What a junior would likely miswrite: setting the cookie before verification (this file correctly sets it after `login()` returns).
- Weakness present today: logout is cookie-only; form-encoded login enables login CSRF.

## src/services/billingService.ts
- What it does: billing reads, invoice creation, subscription transitions (`:23-91`).
- What calls it: the three billing route files.
- What it calls: `policy.ts`, `subscriptionTransitions.ts`, `billingRepository.ts`, `auditLogRepository.ts`, `jobRepository.ts`.
- What breaks if wrong: financial state skips audit, accepts invalid transitions, or leaks.
- What a junior would likely miswrite: status change as a bare repository update.
- Weakness present today: the cancellation reason is discarded (`:60`); read-check-update with no transaction or predicate (`:41-53`).

## src/services/onboardingService.ts
- What it does: profile creation, task transitions, stage advancement, employee ownership checks (`:23-133`).
- What calls it: the two onboarding route files.
- What it calls: `policy.ts`, `onboardingTransitions.ts`, `onboardingRepository.ts`, `jobRepository.ts`, `auditLogRepository.ts`.
- What breaks if wrong: employees edit others' tasks; workflow reaches impossible stages.
- What a junior would likely miswrite: checking role but not record ownership (this file does check, for employees).
- Weakness present today: fixed temporary password (`:32`); non-employee roles ignore `ownerRole`; one-step stage derivation can strand a profile in `ORIENTATION`.

## src/repositories/onboardingRepository.ts
- What it does: employee profile, task and equipment queries plus the employee scope helper (`:14-150`).
- What calls it: `onboardingService.ts`.
- What it calls: `src/lib/db.ts`.
- What breaks if wrong: self-service reads leak another employee's record.
- What a junior would likely miswrite: omitting the `userId` filter.
- Weakness present today: `include: { user: true }` in four places sends password hashes to clients (`:29`, `:45`, `:103`, `:120`).

## src/lib/state/subscriptionTransitions.ts
- What it does: the subscription edge table (`:13-32`).
- What calls it: `billingService.ts:47`, `tests/subscription-transition.test.ts`.
- What it calls: `src/lib/errors.ts`.
- What breaks if wrong: canceled subscriptions get reactivated.
- What a junior would likely miswrite: free-form string states.
- Weakness present today: only one edge is tested.

## src/repositories/jobRepository.ts and src/services/jobService.ts
- What they do: persist job state (`jobRepository.ts:13-76`) and run pending jobs (`jobService.ts:22-57`).
- What calls them: `billingService.ts:64`, `onboardingService.ts:48`, `:119`; the two job routes.
- What they call: Prisma; `auditLogRepository.ts`.
- What breaks if wrong: invisible or duplicated async work.
- What a junior would likely miswrite: fire-and-forget calls with no persisted state.
- Weakness present today: no claim predicate in `markRunning` (`jobRepository.ts:38-48`); no retry of `FAILED` jobs; `processed` counts fetched, not succeeded, jobs.

## prisma/schema.prisma
- What it does: the relational model and lifecycle enums (`:1-246`).
- What calls it: `src/lib/db.ts`, repositories, `prisma/seed.ts`.
- What it calls: nothing (Prisma generation input).
- What breaks if wrong: application rules drift from data constraints.
- What a junior would likely miswrite: unmodeled lifecycle states as free text.
- Weakness present today: `Invoice.subscriptionId` has no relation (`:163`), so referential integrity is not enforced; the hand-maintained literal arrays in `src/types/domain.ts` can drift from these enums.

## Exercises

1. **Goal:** rank by blast radius. **Check:** order the entries by how many routes break if the file has a bug; `session.ts`/`authRepository.ts` (every guarded route) and `policy.ts` should lead.
2. **Goal:** fix the two auth weaknesses together. **Check:** hash tokens with SHA-256 before storing and looking up, and delete the row on logout. After the change, a copied cookie stops working immediately after `DELETE /api/auth/session`, and the `Session.sessionToken` column no longer equals any cookie value.
3. **Goal:** enforce task ownership for every role. **Check:** require `task.ownerRole === actor.role` unless the actor is `PLATFORM_ADMIN`; the IT-completes-HR-task request from `docs/architecture/auth-and-permissions.md` must return 403.
</content>
