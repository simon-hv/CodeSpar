# Interviewer notes — expense-claims-py

## Intent

A small but real data-processing job (≈ 750 LOC incl. tests): Decimal money, async I/O with
a cache, a policy engine and a CLI. Two red tests point at two bugs; the third bug only shows
up through the vendor ticket (or by running the CLI, which prints the FX call count). The
feature is precisely specified and has an interesting edge (threshold split + ordering).

## The three bugs

1. **`round()` on Decimal is half-even** (`expenses/money.py`, wrong assumption about an
   API) — the README and docstring say half-up; `round(Decimal("9.225"), 2)` gives `9.22`.
   Red tests: `test_convert`, `test_converts_with_the_rate_of_the_expense_day`.
   Good: notices `test_round_money_rounds_to_the_cent` passes (no tie case), computes the
   exact product, uses `quantize(CENT, ROUND_HALF_UP)`, adds tie cases. Trap: switching to
   float, or adding a tiny epsilon.
2. **Meal cap per expense** (`expenses/policy.py`, logic) — `min(amount, 60)` per meal
   instead of a per-(employee, day) running allowance. Red test with two meals.
   Good: a dict keyed by (employee_id, date), rejected meals don't consume, keeps (date, id)
   ordering. Trap: summing all meals of the day and capping only the last one regardless of
   order; forgetting the employee in the key (fine inside `process_claim`, wrong if the
   policy is ever run on a batch).
3. **FX cache stampede** (`expenses/rates.py`, async race) — check, await, then set: every
   concurrent request for the same key misses. `process_batch` gathers all claims, so the
   sample batch makes 8 calls for 5 distinct pairs. Visible tests are sequential and pass.
   Good: reproduces with `asyncio.gather` first; caches the in-flight future/task (or a
   per-key `asyncio.Lock`); does not cache failures; mentions cancellation (`shield`).
   Trap: a single global lock (serializes all lookups — works but kills concurrency; ok if
   the candidate says so), or caching exceptions forever.

## Feature: mileage

Spec in the brief. Hidden tests: rates per vehicle, rounding (12.5 km bicycle = 1.875 →
1.88), threshold split (ytd 4,900 + 250 km car = 45 + 45 = 90.00), ytd beyond threshold,
ordering by (date, id) across trips, bicycles don't count toward the car threshold, invalid
rows rejected, no FX calls, mixing with normal expenses, case-insensitive vehicle.
Good: parsing branch for mileage + pure pricing function with its own tests, the receipt
rule bypassed for mileage explicitly. Trap: sending mileage through FX with currency EUR
(works, but then the receipt rule rejects trips above 25 EUR), float maths, ytd not
accumulated within the claim.

## What good looks like (process)

- Runs `pytest` and `python -m expenses` before touching code; reads README policy.
- Uses the agent to explain unfamiliar bits (Decimal contexts, asyncio futures), then checks.
- Writes the failing concurrency test before fixing the cache.
- Reviews diffs: rejects agent changes to unrelated modules or to test expectations.
