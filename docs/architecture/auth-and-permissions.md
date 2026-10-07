# Auth And Permissions

## 1. Login

1. `src/app/login/page.tsx:14`: a plain HTML form posts `email` and `password` as form fields to `/api/auth/session`, pre-filled with the admin credentials (`:21`, `:30`).
2. `src/app/api/auth/session/route.ts:17-39`, `POST`:
   - Reads JSON when `content-type` contains `application/json`, otherwise reads `formData()` (`:19-23`).
   - `loginSchema.parse(body)` (`:25`; `src/lib/validation/authSchemas.ts:12-17`: email format, password at least 8 characters).
   - `authService.login(input)` (`:26`).
   - Responds 201 with `{ data: actor }` and sets the cookie to the raw session token with `expires` = session expiry (`:28-33`).
3. `src/services/authService.ts:16-43`, `login()`:
   - `findUserForLogin(email)` selects `id, email, fullName, passwordHash, role` (`src/repositories/authRepository.ts:15-26`). The match is exact and case-sensitive.
   - Unknown email → `AuthenticationError("Email or password is incorrect.")` (`:19-21`); bcrypt mismatch → the same message (`:23-27`).
   - Creates a session only after the password check (`:31`).
4. `authRepository.createSession(userId)` (`src/repositories/authRepository.ts:28-43`): token = 24 random bytes as hex (48 characters), expiry 14 days, stored **as-is** in `Session.sessionToken` (`prisma/schema.prisma:98`).
5. Cookie settings (`src/lib/auth/cookies.ts:9-17`): name `opspilot_session` unless `SESSION_COOKIE_NAME` is set; `httpOnly`, `sameSite: "lax"`, `secure` in production, `path: "/"`.

Observations:

- Equal messages hide which check failed, but an unknown email returns before bcrypt runs, so it is measurably faster than a wrong password.
- Accepting form-encoded bodies is what lets the no-JavaScript login page work; it also means any other site can submit a login form to this endpoint (login CSRF: the victim's browser ends up signed in as the attacker's account). `sameSite: "lax"` protects *existing* sessions from cross-site POSTs, not this.

## 2. Resolving the actor on each request

- `withAuth(request)` (`src/lib/middleware/withAuth.ts:13-17`) is a thin wrapper around `resolveActorFromRequest`.
- `resolveActorFromRequest(request)` (`src/lib/auth/session.ts:15-32`): no cookie → `AuthenticationError("Missing session cookie.")` (`:18-20`); lookup returns null → `AuthenticationError("Session is missing or expired.")` (`:24-26`).
- `findActorBySessionToken(token)` (`src/repositories/authRepository.ts:45-79`) uses `findFirst` with `sessionToken` **and** `expiresAt > now` (`:46-52`), selecting only the user's `id, email, fullName, role` (`:55-62`). It returns `{ userId, email, fullName, role, sessionId }` (`:72-78`).

Because the role is read from the database on every request, a role change applies immediately. There is no "disabled user" flag in `User` (`prisma/schema.prisma:83-94`), so the only ways to cut someone off are deleting their sessions or the user.

## 3. Logout

`DELETE /api/auth/session` (`src/app/api/auth/session/route.ts:41-48`) sets the cookie to `""` with `expires: new Date(0)`. It does not read the incoming cookie and does not touch the `Session` table. Anyone who copied the token before logout can keep using it until `expiresAt`. Nothing in the UI calls this route; there is no sign-out button.

## 4. Capability map

`permissions` (`src/lib/permissions/policy.ts:13-29`), with roles per capability:

| Capability | Roles |
|---|---|
| `authLogin` (`:14-21`) | all six (never checked) |
| `billingRead` (`:22`) | `PLATFORM_ADMIN`, `BILLING_MANAGER`, `BILLING_ANALYST` |
| `billingWrite` (`:23`) | `PLATFORM_ADMIN`, `BILLING_MANAGER` |
| `onboardingRead` (`:24`) | `PLATFORM_ADMIN`, `HR_MANAGER`, `IT_SUPPORT`, `EMPLOYEE` |
| `onboardingWrite` (`:25`) | `PLATFORM_ADMIN`, `HR_MANAGER` |
| `onboardingTaskComplete` (`:26`) | `PLATFORM_ADMIN`, `HR_MANAGER`, `EMPLOYEE`, `IT_SUPPORT` |
| `jobsRun` (`:27`) | `PLATFORM_ADMIN` |
| `jobsRead` (`:28`) | `PLATFORM_ADMIN`, `HR_MANAGER`, `BILLING_MANAGER` |

`assertPermission(actor, capability)` (`:37-46`) throws `AuthorizationError` (403, code `FORBIDDEN`) with a message naming the role, the capability and the policy file path. That message is returned to the client verbatim by `fail()` (`src/lib/http/route-helpers.ts:40-53`).

## 5. Where checks happen

- Route level: every route except the two auth routes and `run-pending` calls `withPermission(request, capability)` as its first statement (`src/lib/middleware/withPermission.ts:14-20`).
- Service level: each service method repeats `assertPermission` (`billingService.ts:25`, `:30`, `:39`, `:77`; `onboardingService.ts:25`, `:30`, `:69`; `jobService.ts:18`, `:24`).
- Job runner: `POST /api/internal/jobs/run-pending` (`src/app/api/internal/jobs/run-pending/route.ts:16-27`) tries `withAuth` only when the request carries *any* cookie and swallows its failure (`:18-19`). `jobService.runPending` then requires `jobsRun` for a resolved actor (`src/services/jobService.ts:23-24`), or otherwise requires the `x-internal-job-secret` header to equal `JOB_RUN_SECRET` (`:25-27`). If `JOB_RUN_SECRET` is unset, every secret check fails, which is the safe default. The comparison uses `!==`, not a constant-time compare.

## 6. Ownership and data isolation

- Employee reads: `buildEmployeeProfileAccessWhere(actor)` (`src/repositories/onboardingRepository.ts:14-22`) returns `{ userId: actor.userId }` for `EMPLOYEE` and `undefined` (no filter) for every other role. `IT_SUPPORT` therefore sees all profiles.
- Employee task writes: `completeTask` refuses an `EMPLOYEE` acting on someone else's profile (`src/services/onboardingService.ts:77-79`) or on a task whose `ownerRole` is not `EMPLOYEE` (`:84-86`).
- Non-employee task writes: there is **no** `ownerRole` check for `HR_MANAGER` or `IT_SUPPORT`. IT support can complete the HR task "Approve access package" (`onboardingRepository.ts:78-84`), and HR can complete the employee's "Sign offer packet".
- Billing data has no ownership dimension; every billing role sees every account (`billingRepository.ts:15-39`).

## Senior-review findings

1. **Password hash exposure** through `include: { user: true }` (`onboardingRepository.ts:29`, `:45`, `:103`, `:120`). Fix with an explicit `select`.
2. **Logout without revocation** and **plaintext session tokens** (sections 1 and 3). Fix: delete the row by token on logout; store `sha256(token)` and compare hashes.
3. **Shared initial password**: every created employee user gets `TempWelcome123!` (`onboardingService.ts:32`) with no forced reset, so anyone who knows the convention can sign in as any new hire whose email they can guess.
4. **Role-blind task completion** for non-employees (section 6).
5. **Error messages leak policy internals**: the 403 message includes the source path `src/lib/permissions/policy.ts` (`policy.ts:43`).

## What would change to add multi-tenancy later

1. Add `tenantId` to tenant-owned models in `prisma/schema.prisma` (`Account`, `Subscription`, `Invoice`, `UsageRecord`, `Discount`, `EmployeeProfile`, `OnboardingTask`, `EquipmentRequest`, `BackgroundJob`, `AuditLog`).
2. Resolve `tenantId` in `findActorBySessionToken` and add it to `AuthenticatedActor` (`src/types/auth.ts:22-28`).
3. Make every repository function take the actor (today only `listEmployeeProfilesForActor` does) and add `tenantId` to its `where`.
4. Split platform roles from tenant roles in `policy.ts`; today `PLATFORM_ADMIN` appears in every capability.

## Exercises

1. **Goal:** prove logout does not revoke. **Check:** sign in, copy the cookie value, call `DELETE /api/auth/session`, then call `GET /api/billing/accounts` with `Cookie: opspilot_session=<copied value>`. Expect 200. After fixing logout to delete the row, expect 401 `AUTHENTICATION_REQUIRED`.
2. **Goal:** exercise role-blind completion. **Check:** insert an `IT_SUPPORT` user, sign in, and `PATCH /api/onboarding/tasks/<"Approve access package" id>/complete` with `{"nextStatus":"COMPLETED"}` on a profile created via `POST /api/onboarding/employees`. Expect 200 today; add an `ownerRole === actor.role || PLATFORM_ADMIN` rule and expect 403.
3. **Goal:** harden the job secret. **Check:** replace `secret !== process.env.JOB_RUN_SECRET` with `crypto.timingSafeEqual` over equal-length buffers (return false on length mismatch); a correct secret still returns 200 and a wrong one 403.
</content>
