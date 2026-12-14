# Tollgate Renewals: billing periods & renewal invoices

## Context
You just joined the Billing Platform team at Tollgate, a B2B SaaS company that runs subscription billing for other software businesses. This service moves customer subscriptions from one billing period to the next and issues a renewal invoice each time a period rolls over. Finance teams and their customers read these invoices, so dates and cents have to be exactly right.

**Time: 60 minutes.** You are not expected to finish everything: work through the tasks in order and stop cleanly.

## What you're working on
A small TypeScript service on Node.js. It uses `node:http`, an in-memory store seeded from `data/fixtures.json`, and vitest for tests.
- `src/main.ts` is the entry point. It loads the fixture, creates the clock and starts the HTTP server.
- `src/domain.ts` holds the shared types (Plan, Subscription, Period, Coupon, Invoice) and the `Clock` / `FixedClock` helpers.
- `src/renewals.ts` holds `RenewalService.renewDue()`, which turns due subscriptions into renewal invoices.
- `tests/` holds one test file per module.

For everything else, start with `README.md`. It has the module map and the billing rules.

## Your tasks

### Task 1 — Month-end customers drift to the 28th (~12 min)
> **QA ticket:** `npm test` is red on a fresh checkout. A customer subscribed on **2025-01-31** (monthly plan).
> Observed periods: `[2025-01-31, 2025-02-28)` → `[2025-02-28, 2025-03-28)` → `[2025-03-28, 2025-04-28)`.
> Expected: `[2025-01-31, 2025-02-28)` → `[2025-02-28, 2025-03-31)` → `[2025-03-31, 2025-04-30)`.
> The customer is now billed on the 28th forever, even though they signed up at month end.

**Done when:** a subscription anchored on the 31st renews on the last day of each shorter month and returns to the 31st whenever the month has one, across several consecutive renewals. A test that would have caught it is in the repo, and the existing suite is green.

### Task 2 — Invoice is one cent higher than checkout (~10 min)
> **Support ticket:** "We're on Starter ($49.99/month) with the LAUNCH15 coupon. 15% off $49.99 is $7.50, so we expect to pay $42.49. Your renewal invoice says **$42.50**. Your invoice is a cent higher than the price on your checkout page."

**Done when:** a 4999-cent subtotal with a 15% coupon produces a discount of **750** cents and a total of **4249** cents, and percent-off discounts follow the rounding rule documented in `README.md`. A test that would have caught it is in the repo.

### Task 3 — Repeating coupons (~28 min)
Sales wants promotions like "20% off your first 3 months". Today a coupon can only apply `once` or `forever`.
- `Coupon` gains `duration: 'repeating'` with `durationInPeriods: number`, which must be an **integer ≥ 1**.
- `InMemoryStore.fromFixture` accepts repeating coupons. A repeating coupon without a positive integer `durationInPeriods` makes it **throw**.
- `POST /subscriptions/:id/coupon {couponId}` accepts repeating coupons. If the coupon is an invalid repeating coupon, the route answers **400**.
- After redeeming a repeating coupon with `durationInPeriods = N`, the **next N** renewal invoices from `RenewalService.renewDue()` include the discount line. The (N+1)th and later renewal invoices have **no discount line**, and their total equals the undiscounted subtotal.
- The subscription exposes `discount.periodsRemaining`:
  - It equals N right after redemption.
  - It goes down by 1 on each renewal invoice that applied the discount.
  - When it reaches 0, `subscription.discount` becomes `undefined`.
  - `GET /subscriptions/:id` returns the current value.
- **Running `renewDue()` twice for the same due date must not decrement `periodsRemaining` twice.** Idempotent re-runs do not consume coupon periods.
- **`once` still applies to exactly one renewal invoice. `forever` applies to every renewal invoice and never sets `periodsRemaining`.**
- **Repeating percent-off discounts round like other percent-off coupons. Amount-off discounts never take an invoice total below 0.**

**Done when:** each bullet above can be observed in a test through the store, `RenewalService` or the HTTP routes, and those tests are in the repo and pass.

## Open questions
These points are left open on purpose and are not graded by tests. Decide, write your assumption in a code comment and in your final summary. You may also ask the Coach.
- Can a customer redeem a new coupon while a repeating discount is still active? Should the new one replace the old one, or should the request be rejected?
- A repeating coupon's `expiresAt` may pass while it still has periods left. Does the discount stop at that point, or does it run its full N periods?
- Suppose an amount-off repeating coupon brings an invoice down to 0. Does that invoice count as one of the N periods?

## Stretch (optional, not graded)
- Expose `periodsRemaining` (or "forever") on each invoice's discount line, so customers can see how many discounted months they have left.
- Make two overlapping `POST /renewals/run` calls safe. They must not produce duplicate invoices or double bookkeeping.

## Constraints and AI usage
- Keep the existing public signatures and HTTP routes working. Do not add dependencies; the container is offline.
- Money is always integer cents. Dates are `YYYY-MM-DD` UTC strings, and period ends are exclusive. Logic must read time from the injected `Clock`, never from `Date.now()`.
- You are expected to use the AI assistant, as you would at work. It can read and search the code, propose edits you accept or reject, and run commands you approve. You own every line you keep: review what it proposes and be ready to explain it.

## How to run and test
- `npm test` runs the visible tests. It is red at the start. Use `npx vitest run tests/<file>.test.ts` to run a single file.
- More checks run when you end the session.

## What "done" looks like
- Each finished task meets its "Done when", `npm test` passes for the finished work, and new behaviour has tests.
- Before you end, write a short summary covering what you changed, what you assumed (including your answers to the open questions) and what is unfinished or risky.
