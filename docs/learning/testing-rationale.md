# Testing Rationale

Five test files exist: four Vitest files and one Node built-in test runner file in `tests/`, plus the shared loader `tests/helpers/load-typescript.mjs`. None touches a database. Outcomes described here are what the assertions expect; the suite was not re-run for this document.

## How the runners are wired

- `npm test` runs `vitest run` (`package.json:10`). `vitest.config.ts:4-14` sets `environment: "node"`, `globals: true`, and the `@` alias; there is no `include` override.
- Vitest's default test glob also matches `.mjs` files, so `tests/onboarding-task-ownership.test.mjs` is in scope for `npm test` even though it is written with `node:test`. How your Vitest version reports a file that registers no Vitest suites is not something this document verified; run it directly with `node --test tests/onboarding-task-ownership.test.mjs` to be sure.
- The loader (`tests/helpers/load-typescript.mjs:6-42`) strips TypeScript with `stripTypeScriptTypes` from `node:module` (needs a recent Node), links `@/` imports to real source files, replaces modules named in `stubs`, and stubs `bcryptjs` by default (`:33`).

## `tests/auth-permission.test.ts` — employee cannot read billing

- What it does: calls `billingService.listAccounts()` directly with an `EMPLOYEE` actor and expects a throw matching `/cannot perform billingRead/i` (`:17-19`).
- Why it works without a database: `assertPermission` is the first line of `listAccounts` (`src/services/billingService.ts:25`), so the repository is never reached.
- Blind spots: only one capability and one role; the route-level `withPermission` check is not exercised; nothing tests that *allowed* roles get through.

## `tests/validation-boundary.test.ts` — start date in the past

- What it does: `createEmployeeProfileSchema.parse` with `startDate` = yesterday must throw the custom message (`:10-20`).
- Blind spots: the rule is "at least one day in the future" measured with `startOfDay(addDays(now, 1))` in server-local time (`src/lib/validation/onboardingSchemas.ts:20-25`); a start date of *today* is also rejected, and no test pins that boundary.

## `tests/subscription-transition.test.ts` — canceled cannot reactivate

- What it does: `assertSubscriptionTransition("CANCELED", "ACTIVE")` throws (`:8-10`).
- Blind spots: one of 25 pairs; no allowed edge is asserted; nothing checks that the route turns the `ConflictError` into 409.

## `tests/data-isolation.test.ts` — employee read scope

- What it does: `buildEmployeeProfileAccessWhere(EMPLOYEE)` equals `{ userId }` (`:17-19`).
- Blind spots: it does not assert what the query *returns*. The real exposure in this read path is not scope but shape: `include: { user: true }` (`src/repositories/onboardingRepository.ts:29`) serializes `passwordHash`. A test asserting the response contains no `passwordHash` key would catch it.

## `tests/onboarding-task-ownership.test.mjs` — `completeTask` with real policy

Five `node:test` cases over the real `onboardingService.ts`, `policy.ts` and `onboardingTransitions.ts`, with repositories stubbed and every call recorded (`:7-16`):

1. An employee completing their own employee-owned task advances the profile to `ORIENTATION` and produces exactly find → write → stage → audit (`:17-20`).
2. A foreign profile, an `HR_MANAGER` task and an `IT_SUPPORT` task are each refused with 403 `FORBIDDEN` after only the lookup (`:21-24`).
3. A `BILLING_ANALYST` is refused before any lookup (`:25-27`).
4. A missing task gives 404 and re-completing a completed task gives 409, both after only the lookup (`:28-30`).
5. With work remaining, the stage is not written, and an audit failure propagates **after** the task write (`:31-33`), documenting the lack of a transaction.

Each case builds a fresh harness, so there is no order dependence.
Blind spots: no non-employee role completing another role's task (which is allowed today); no test of the laptop-first stage gap.

## What a production suite would add

- Route tests with a real session cookie against Postgres, including logout followed by reuse of the old cookie.
- Response-shape tests that no endpoint returns `passwordHash` or `sessionToken`.
- A table-driven test over both transition tables.
- A concurrency test running two job-runner calls against the same pending job.

## Exercises

1. **Goal:** catch the hash leak with a test. **Check:** add a case to `onboarding-task-ownership.test.mjs` whose stubbed `updateTaskStatus` returns a profile with `user: { passwordHash: "x" }`, and assert the service result contains no `passwordHash`. It fails today; it passes once the service (or repository) strips or never selects the field.
2. **Goal:** pin the stage gap. **Check:** add a case where the profile is in `PREBOARDING`, its only `ORIENTATION` task is already `COMPLETED`, and the last `PREBOARDING` task is completed. Assert `nextStage === "ENABLED"`; it fails today (`ORIENTATION`).
3. **Goal:** cover allowed edges. **Check:** loop over all 25 subscription pairs and expect success exactly for the 9 edges in `src/lib/state/subscriptionTransitions.ts:14-17`.
</content>
