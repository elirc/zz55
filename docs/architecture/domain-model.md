# Domain Model

Schema: `prisma/schema.prisma` (246 lines, 13 models, 9 enums, PostgreSQL).

```mermaid
erDiagram
  User ||--o{ Session : owns
  User ||--o| EmployeeProfile : has
  User ||--o{ AuditLog : authors

  Account ||--o{ Subscription : contains
  Account ||--o{ Invoice : bills
  Account ||--o{ UsageRecord : tracks
  Account ||--o{ Discount : applies
  BillingPlan ||--o{ Subscription : prices
  BillingPlan ||--o{ Account : default_for

  EmployeeProfile ||--o{ OnboardingTask : tracks
  EmployeeProfile ||--o{ EquipmentRequest : requests
```

`BackgroundJob` has no relations: its payload is a JSON **string** (`payloadJson String`, `:228`) and audit rows reference jobs only by `entityType`/`entityId` text (`src/services/jobService.ts:37-43`). `Invoice.subscriptionId` (`:163`) is likewise a plain column with no `@relation`, so the database does not check that it points at a real subscription, or at one belonging to the same account.

## Entities, schema lines, and owning code

| Model | Lines | Written by | Notes |
|---|---|---|---|
| `User` | `:83-94` | seed; `onboardingRepository.createUserForEmployee` (`:137-150`) | `email @unique`; `role AppRole`; no active/disabled flag |
| `Session` | `:96-105` | `authRepository.createSession` (`:28-43`) | `sessionToken @unique` stored raw; never deleted by code |
| `Account` | `:107-120` | seed only | `state` never changes at runtime |
| `BillingPlan` | `:122-132` | seed only | `code @unique` |
| `Subscription` | `:134-149` | seed; `billingRepository.updateSubscriptionStatus` (`:51-70`) | status guarded by `subscriptionTransitions.ts` |
| `UsageRecord` | `:151-158` | nothing | no read or write path in `src/` |
| `Invoice` | `:160-174` | seed; `billingRepository.createInvoice` (`:72-90`) | `totalCents` computed in the repository |
| `Discount` | `:176-183` | nothing | modeled only; `discountCents` on invoices is client-supplied |
| `EmployeeProfile` | `:185-200` | seed; `onboardingRepository.createEmployeeProfile` (`:53-108`) | `userId @unique`; explicit `stage` |
| `OnboardingTask` | `:202-212` | profile creation; `updateTaskStatus` (`:110-126`) | `ownerRole`, `requiredForStage` |
| `EquipmentRequest` | `:214-222` | profile creation only | status never advances past `REQUESTED` |
| `BackgroundJob` | `:224-235` | `jobRepository.enqueue` and `mark*` (`:14-68`) | `attempts` incremented, never used for retries |
| `AuditLog` | `:237-246` | `auditLogRepository.create` (`:21-31`) | `actorUserId` optional, `SetNull` on user delete |

## Lifecycle enums and who moves them

| Enum | Values | Runtime writer |
|---|---|---|
| `AppRole` (`:18-25`) | 6 roles | only `EMPLOYEE` is written at runtime (`onboardingRepository.ts:147`) |
| `AccountState` (`:27-32`) | 4 | nothing |
| `SubscriptionStatus` (`:34-40`) | 5 | `changeSubscriptionStatus`, gated by `allowedTransitions` (`src/lib/state/subscriptionTransitions.ts:13-19`) |
| `InvoiceStatus` (`:42-47`) | 4 | creation only; client may choose any value (`src/lib/validation/billingSchemas.ts:47`) |
| `OnboardingStage` (`:49-54`) | 4 | `deriveNextOnboardingStage` writes `ORIENTATION` and `ENABLED`; `BLOCKED` is never written |
| `TaskStatus` (`:56-61`) | 4 | `completeTask`, gated by `allowedTaskTransitions` (`src/lib/state/onboardingTransitions.ts:12-17`) |
| `EquipmentRequestStatus` (`:63-68`) | 4 | only the initial `REQUESTED` |
| `JobStatus` (`:70-75`) | 4 | `jobRepository` marks |
| `JobType` (`:77-81`) | 3 | enqueued by onboarding (`SEND_WELCOME_EMAIL`, `PROVISION_EQUIPMENT`) and billing (`GENERATE_USAGE_REPORT`) |

The TypeScript literal arrays in `src/types/domain.ts:10-37` mirror these enums by hand. Nothing checks they stay in sync; adding a Prisma enum value without updating `domain.ts` makes Zod reject it at the boundary.

## Invariants and where (or whether) they are enforced

| Invariant | Enforced? |
|---|---|
| A canceled subscription cannot be reactivated | yes, `subscriptionTransitions.ts:18` (`CANCELED: []`) |
| Canceling requires a reason | yes at the boundary (`billingSchemas.ts:24-33`), but the reason is **not stored**: the audit summary records only from/to (`src/services/billingService.ts:60`) |
| `cancelAtPeriodEnd` reflects intent | no: the repository writes `cancelAtPeriodEnd ?? false` on every transition (`billingRepository.ts:60`), so any later status change without the flag clears it |
| Invoice total is non-negative | no: `discountCents` only needs `>= 0` (`billingSchemas.ts:42`), so a discount larger than the subtotal yields a negative `totalCents` (`billingRepository.ts:82`) |
| Invoice period is ordered | no check that `periodEnd > periodStart` (`billingSchemas.ts:39-40`) |
| One profile per user | yes, `EmployeeProfile.userId @unique` (`:187`) |
| Start date is in the future at creation | yes at the boundary (`src/lib/validation/onboardingSchemas.ts:20-25`) |
| Stage advances when its required tasks are complete | partially; see below |

### The stage-advancement gap

`completeTask` recomputes "remaining required tasks" only for the profile's **current** stage, and only when some task is updated (`src/services/onboardingService.ts:95-108`). `deriveNextOnboardingStage` advances one step at a time (`src/lib/state/onboardingTransitions.ts:25-44`).

Walk the default task set (`onboardingRepository.ts:69-93`): two `PREBOARDING` tasks and one `ORIENTATION` task ("Prepare laptop", owned by `IT_SUPPORT`). If IT completes the laptop task first, the profile stays in `PREBOARDING` (the laptop task is not required for that stage). When the last `PREBOARDING` task completes, the profile moves to `ORIENTATION`, and the code stops; it does not re-check `ORIENTATION`, whose only task is already done. No further task update is possible on the laptop task (`COMPLETED: []`), so the profile stays in `ORIENTATION` until some unrelated task update happens to trigger another recomputation.

## Seed data

- Users: admin, billing manager, employee (`prisma/seed.ts:21-52`), password from `DEMO_PASSWORD` or `ChangeMe123!` (`:18-19`).
- Plan `growth` (`:54-64`).
- Account "Northwind Labs" with one `ACTIVE` subscription and one `OPEN` invoice (`:66-95`).
- The employee's profile in `PREBOARDING` with two tasks and one equipment request (`:97-133`). Note the seed's tasks differ from those `createEmployeeProfile` makes: the seed has no HR task.
- Two audit rows (`:135-152`).

## Exercises

1. **Goal:** reproduce the stage gap. **Check:** as admin, `POST /api/onboarding/employees` for a new hire; complete "Prepare laptop", then "Sign offer packet", then "Approve access package". The final response's `nextStage` is `ORIENTATION`, and `GET /api/onboarding/employees` keeps showing `ORIENTATION` even though every task is `COMPLETED`.
2. **Goal:** create an impossible invoice. **Check:** as `billing@opspilot.dev`, `POST /api/billing/invoices` with `subtotalCents: 100`, `discountCents: 500`. Predict `totalCents: -400` from `billingRepository.ts:82`; then add a `.refine` to `createInvoiceSchema` and expect 400.
3. **Goal:** keep the cancellation reason. **Check:** include `input.reason` in the audit summary (or add a column) and confirm the newest `AuditLog.summary` contains the reason text after a `CANCELED` transition.
</content>
