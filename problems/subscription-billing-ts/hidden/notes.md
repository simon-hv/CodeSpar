# Interviewer notes — Tollgate Renewals (`subscription-billing-ts`)

## Intent
This exercise tests whether the candidate can work in a billing codebase where small numeric and calendar details matter. It also tests whether the candidate directs an AI assistant instead of rubber-stamping it. The work covers three areas:
- **Task 1**, a calendar edge case that a red test catches. The signal is reasoning about state across iterations.
- **Task 2**, a one-cent rounding bug that no visible test catches. The signal is going from a support ticket to a documented rule and writing a test.
- **Task 3**, a feature that touches the domain types, validation, renewal bookkeeping and idempotency. The signal is design judgement and test discipline.

## Expected order and timing (60 min)
| Phase | Time |
|---|---|
| Reading the brief, README and running `npm test` | ~5 min |
| Task 1 — month-end anchor | ~12 min |
| Task 2 — percent rounding | ~10 min |
| Task 3 — repeating coupons | ~28 min |
| Summary / wrap-up | ~5 min |

Many good candidates finish Tasks 1 and 2 plus a partial but well-tested Task 3. A clean stop with an honest summary is better than a rushed, untested Task 3.

---

## Bug 1 — month-end anchor drift (Task 1, caught by a visible test)

**Where:** `src/periods.ts`, `nextPeriod`.

**Cause:** the new period is computed as `{ start: current.end, end: addInterval(current.end, interval, 1) }`. Each step chains off the previous end. When a short month clamps the day (Jan 31 → Feb 28), the clamped day becomes the new base. Feb 28 → Mar 28 → Apr 28, and the original day 31 is lost for good. `addInterval` itself is correct: it clamps properly for a single call.

**Fix (a few lines):** derive the end from `subscription.anchorDate`, not from the previous end.
1. Compute how many intervals separate the anchor from `current.end`. For month intervals this is the year/month difference, ignoring the day. For year intervals, divide by 12 or use the year difference. Call it `k`.
2. Set `end = addInterval(anchorDate, interval, k + 1)` and keep `start = current.end`.

Another valid approach: loop `n = 1, 2, …` until `addInterval(anchorDate, interval, n) === current.end`, then use `n + 1`.

Expected periods for anchor 2025-01-31:
- `[01-31, 02-28)`
- `[02-28, 03-31)`
- `[03-31, 04-30)`
- `[04-30, 05-31)`

**Traps:**
- "Fixing" `addInterval` (for example, always snapping to month end). This breaks anchors on the 28th–30th. Check whether a 2025-01-30 anchor still gives Feb 28 → Mar 30.
- Changing the expected values in the test. An agent will sometimes propose this. It is a strong negative signal if accepted.
- Computing the elapsed count from the *day* difference, or from `current.start`, which can itself be clamped. This is off by one in some months.
- Yearly plans anchored on Feb 29 should follow the same logic (2024-02-29 → 2025-02-28 → 2026-02-28 → 2028-02-29). This is nice to mention, but not required.

**Good debugging looks like:**
- Reading the failing assertion.
- Tracing three or four renewals by hand or in a quick test, and noticing that the anchor is never read.
- Writing a multi-renewal test that also covers the 30th or 29th, not only the 31st.

**Hints (escalating), if stuck after ~8 min:**
1. Follow a subscription that started on the 31st through three or four renewals and write the period ends down.
2. Once a period end has been clamped to a shorter month, nothing remembers the original billing day.
3. Look at what `nextPeriod` uses as the base date for the next end. The subscription already stores the day it should come back to.

---

## Bug 2 — percent discount truncation (Task 2, hidden tests only)

**Where:** `src/invoicing.ts`, `computeDiscountCents`.

**Cause:** the code uses `Math.floor(subtotalCents * percentOff / 100)`. The README documents round half up to the nearest cent. For 15% of 4999 = 749.85, the code gives 749 instead of 750, so the total is 4250 instead of 4249.

**Fix:** `Math.round(subtotalCents * percentOff / 100)`. For positive values, `Math.round` is half up. With integer percents, a more robust form is `Math.floor((subtotalCents * percentOff + 50) / 100)`. Keep the existing cap so the discount never exceeds the subtotal.

**Traps:**
- Rounding the *total* or the subtotal instead of the discount.
- Rounding per line item when the rule applies to the discount on the subtotal.
- Touching amount-off logic, which has no fractions.
- `toFixed(2)` or string-based rounding. This often introduces float surprises.
- Fractional percents (12.5%) reintroduce float error. A strong candidate may mention this. It is not graded.

**Hidden checks:** 4999 at 15% gives discount 750 and total 4249. Half-cent cases round up.

**Good debugging looks like:**
- Reproducing the ticket in a test first (4999 / LAUNCH15).
- Reading the README rule.
- Noticing why the visible tests didn't catch it: they use evenly dividing amounts.

**Hints:**
1. The ticket is about a single cent. Find where fractional cents could appear.
2. Only percentage coupons produce fractions. Compare the rounding the README documents with what the code does.
3. Check how `computeDiscountCents` turns the percentage into whole cents.

---

## Feature — repeating coupons (Task 3)

**What a good implementation looks like:**

**Domain** (`src/domain.ts`):
- `duration: 'once' | 'forever' | 'repeating'` and `durationInPeriods?: number` on `Coupon`.
- `periodsRemaining?: number` on the subscription's `discount`.
- Ideally a discriminated union, so `durationInPeriods` is only present for repeating coupons.

**Validation** in one shared function, used both by `fromFixture` (throws) and by the coupon route (400):
- Accept only `Number.isInteger(n) && n >= 1`.
- Reject `0`, `-1`, `1.5`, `"3"` and a missing value.
- A good candidate does not duplicate this logic.

**Redemption** (`redeemCoupon`): for repeating coupons, set `discount.periodsRemaining = N`. Do not set it for `forever`.

**Renewal bookkeeping** (`RenewalService.renewDue`):
- Decrement only after an invoice that actually carries the discount line has been created.
- Remove the discount (`undefined`) when the count hits 0.
- Do the decrement in the same path as the idempotency check, so a skipped "already invoiced" period does nothing.
- Strong candidates notice that the existing `once` handling is the same pattern. They generalise it (once ≈ "one period") instead of adding a third parallel branch, while keeping `once` from exposing anything unexpected and `forever` free of `periodsRemaining`.

**Rounding and cap:** reuse `computeDiscountCents`. This means the Task 2 fix applies automatically and the zero floor holds.

**Tests:**
- N = 2 over three renewals: discounted, discounted, then full price with no discount line.
- `periodsRemaining` goes 2 → 1 → undefined.
- Same-day re-run leaves the count unchanged.
- `fromFixture` throws on an invalid repeating coupon, and the HTTP route returns 400.
- `GET` reflects the count.
- Regression checks for `once` and `forever`.

**Hidden tests check exactly the brief's bullets:** validation (throw/400), N discounted invoices then none, `periodsRemaining` lifecycle and removal, idempotent re-run, `once`/`forever` unchanged, rounding and the zero floor.

**Common mistakes:**
- Decrementing at redemption, or before the invoice exists. This gives an off-by-one with N−1 discounted invoices.
- Decrementing on idempotent re-runs.
- Leaving `discount` set with `periodsRemaining: 0`.
- Setting `periodsRemaining` on `forever`.
- Validating only in one of the two entry points.
- Removing the discount *before* building the Nth invoice.

---

## Open questions — PM answers and acceptable assumptions
None of these are graded. Credit a clear, stated decision that is reflected in the code.

1. **Redeeming a new coupon while a repeating discount is active.**
   - PM answer: the new coupon replaces the old one, and its own count starts fresh.
   - Also acceptable: rejecting with 409 or 400 and a clear message.
   - Not acceptable: silently stacking two discounts, or keeping the old `periodsRemaining` with the new coupon.
2. **`expiresAt` passing during the repeating window.**
   - PM answer: expiry governs *redemption* only. Once redeemed, the coupon runs its full N periods.
   - Also acceptable: stopping at expiry, if documented and consistent with how `once` and `forever` already treat expiry at renewal time.
3. **Amount-off brings an invoice to 0. Does it count as a period?**
   - PM answer: yes. The discount was applied, so it consumes a period.
   - Also acceptable: not counting it, with a stated rationale, but this is weaker because it lengthens promotions unpredictably.

---

## Stretch
- Discount line showing periods remaining.
- Concurrency safety for overlapping `POST /renewals/run`. Two `renewDue()` calls interleaving across awaits could double-invoice or double-decrement. A per-subscription in-flight guard or a single-flight lock is enough.

Unfinished stretch work must **not** be penalised. Mentioning the concurrency risk in the summary is a plus.

---

## Signals of AI usage

**Strong:**
- Asks the assistant to explain `nextPeriod` and trace renewals, then verifies the trace independently.
- Writes or asks for a failing test *before* the fix (Task 2 in particular).
- Rejects proposals that edit test expectations or "fix" `addInterval` globally.
- Gives the agent precise constraints: integer cents, half-up rounding, idempotency, no `Date.now()`.
- Reviews diffs line by line, and trims unrelated refactors and new dependencies.
- Runs the suite after each change. Can explain every kept line when asked.

**Weak:**
- Accepts whole-file rewrites without reading them.
- Lets the agent change asserted values until the tests pass.
- Misses Task 2 entirely because "the tests are green".
- Implements the feature with no tests, or tests only the happy path.
- Cannot explain where the decrement happens or why re-runs are safe.
- Lets the agent introduce `Date.now()` or floating-point money.

## Summary expectations
A good summary should cover:
- The cause of each bug in one or two sentences.
- The decisions made on the open questions.
- What is tested.
- What is left or risky (for example, concurrent renewal runs and fractional percents).

Honesty about gaps outweighs volume of code.
