# Interviewer notes — subscription-billing-ts

## Intent

A realistic, mid-sized Node service (≈ 1000 LOC incl. tests) where the candidate must
triage: two red tests, two support tickets (one of which overlaps a red test), and a
well-specified feature. 50 minutes is tight for a solo dev; with an agent it is very doable
**if** the candidate reproduces before fixing and reviews the agent's diffs.

## The three bugs

1. **`addMonths` overflow** (`src/dates.ts`, wrong assumption about the Date API) —
   `setUTCMonth` keeps the day of month and overflows (Jan 31 → Mar 2). The doc comment says
   it clamps; `daysInMonthUTC` is right there. Red visible test.
   Good: reads the doc comment, fixes the helper, adds boundary tests (Feb in leap/non-leap
   years, multi-month jumps, Dec → Feb). Trap: patching the test or special-casing Jan 31.
2. **Cursor ties** (`src/http/pagination.ts`, data/edge case) — the cursor only encodes
   `createdAt` and filters with `>`, so items sharing the last timestamp of a page are
   skipped. Every invoice of a renewal run shares `now`. Red visible test + ticket #2.
   Good: explains *why* (keyset must be unique), uses `(createdAt, id)` with consistent sort
   and tuple comparison. Trap: offset pagination (works but unstable under inserts — ok if
   the trade-off is stated), or `>=` (duplicates / infinite loop).
3. **Idempotency race** (`src/payments/charges.ts`, async race) — check-then-act across
   several awaits; two concurrent requests with the same key both charge. Sequential retry
   test passes, so only ticket #1 points here.
   Good: reproduces with `Promise.all` *first* (red test), then fixes with an in-flight map
   or an atomic key reservation; mentions that with several instances this needs a DB
   unique constraint / lock. Trap: a `setTimeout`/sleep, or a lock that is never released on
   error (gateway throwing), or a global lock serializing all payments.

## Feature: coupons

Spec is in the brief. Hidden tests check: endpoint status codes, case-insensitivity,
replacement, `coupon: null`, discount line on renewals, VAT after discount (LOYAL15 on
Starter/DE: 2900 − 435 = 2465, VAT 468, total 2933), cap on fixed amounts (FLAT50 on Starter
→ 0), `once` removed after one renewal, `forever` kept, expiry (SUMMER25).
Good: puts the discount logic in a small pure function with unit tests, wires it in
`runRenewals`, keeps the API additive. Trap: discounting after VAT, applying `once` coupons
forever, forgetting to persist the coupon removal, discount on the first invoice.

## What good looks like (process)

- Runs the tests first, reads the README, skims the code map before editing.
- Asks the agent targeted questions ("where is the cursor built?") rather than "fix all".
- Writes a failing test for ticket #1 before changing `payInvoice`.
- Reviews every agent diff; rejects unrelated rewrites.
- Ends with `npm test` and `npm run typecheck` green; leaves time to explain trade-offs.
