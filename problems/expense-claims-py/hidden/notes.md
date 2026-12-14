# Interviewer notes: Fernline Claim Policy Engine (Daily Caps & FX)

## Intent
This exercise tests whether a candidate, working with an AI agent, can:
1. Debug from a red test by reasoning about **what the data means** (an FX rate convention) rather than patching numbers until the test passes.
2. Debug from a **ticket with no failing test**: reproduce a timezone edge case, write the test first, then fix it.
3. Extend a stateful allocation algorithm (weekly caps on top of daily caps) cleanly, with the invariants intact and correct ISO-week bucketing.

The repo is small (one engine, one FX module, one models module). Orientation should take about 5 minutes.

## Expected order and timing (60 min)
| Phase | Target |
|---|---|
| Read brief/README, run `pytest`, run the CLI | 0–5 min |
| Task 1: FX direction | 5–17 min |
| Task 2: local-day bucketing | 17–30 min |
| Task 3: weekly caps | 30–55 min |
| Summary / wrap-up | 55–60 min |

A strong candidate finishes Tasks 1–2 in about 25 minutes and has a working, tested Task 3. A solid candidate finishes 1–2 and has a partial Task 3 with an honest summary. Do not penalise unfinished stretch work.

---

## Task 1: FX rate direction inverted (`fx-rate-direction-inverted`)

**Where:** `expense_policy/fx.py`, `FxRateTable.convert`.

**Cause:** Rates follow the ECB convention: the value is the number of units of the foreign currency per 1 EUR. The module docstring and `"base": "EUR"` in `fx_rates.json` both say so. `convert()` uses each rate as if it were EUR per unit. It multiplies when converting into EUR and divides when converting out of EUR. Cross conversions (USD→GBP) are inverted on both legs.

**Fix (a few lines):**
```python
eur = amount / self.rate_for(from_ccy, on)
result = eur * self.rate_for(to_ccy, on)
return to_money(result)
```
(EUR has an identity rate of 1, so EUR legs keep working.) Rounding should happen **once at the end**, not after the intermediate EUR leg.

**Check by hand:** 110 USD at USD=1.1000 → 110 / 1.1 = 100.00 EUR. For a GBP company, convert from USD to EUR, then multiply by the GBP rate.

**Traps:**
- "Fixing" it by inverting the numbers in `fx_rates.json` or in the loader. This makes the data disagree with the documented ECB feed and with any real ingest. It is a weak answer even if tests pass.
- Editing the test expectation to 121.00.
- Fixing only the into-EUR path so that the visible test passes while cross conversions stay wrong. Hidden tests cover USD→GBP and SEK/PLN.
- Quantizing the intermediate EUR amount, which causes 1-cent drift on cross conversions.

**Good debugging:** opens `fx_rates.json` and the docstring to establish the convention, works through the 110 USD example by hand, then checks the cross-currency formula. Adds a cross-currency test (e.g. USD into a GBP company) and a SEK/PLN case.

---

## Task 2: Daily cap bucketed by UTC day (`daily-cap-bucketed-by-utc-day`)

**Where:** `expense_policy/engine.py`, `_expense_day` (used for **both** cap bucketing and the FX lookup date).

**Cause:** `spent_at.astimezone(timezone.utc).date()` turns a local timestamp into a UTC date. A receipt at 01:30 +02:00 on 3 March becomes 23:30 UTC on 2 March, so it lands in the 2 March cap bucket and uses the 2 March rate.

**Fix:** `return spent_at.date()`. The value is offset-aware, so `.date()` gives the local calendar date of the receipt.

**Traps:**
- `spent_at.astimezone().date()` with no argument converts to the **server's** local timezone. It is still wrong, and it is non-deterministic across machines.
- Fixing the cap bucket with a separate expression but leaving the FX lookup on the UTC date. Hidden tests check the rate used for a line just after local midnight.
- Using naive datetimes in the new test, or only testing at +00:00, where the bug is invisible.
- Hard-coding Europe/Helsinki or adding `zoneinfo`/pytz logic. The offset is already on the timestamp.

**Good debugging:** writes the failing test first: a dinner on 2 March at 20:00 +02:00 that fills the cap, then a breakfast on 3 March at 01:30 +02:00. Prints the day the engine computes, then makes the one-line fix and sees both cap and FX behaviour change. Bonus: notices that the same helper will feed the weekly bucketing in Task 3. Without this fix, a Monday 00:30 +02:00 line falls into the previous ISO week.

---

## Task 3: Weekly caps (feature)

**What a good implementation looks like:**
- **models.py**: `weekly_caps: dict[str, Decimal] = field(default_factory=dict)` placed **last**, so positional construction still works. Policy is a frozen dataclass, so a literal `= {}` default raises `ValueError` at import. This is a common AI-generated mistake and a good thing to watch for. `from_dict` reads `data.get("weekly_caps", {})` and converts each value with `Decimal(str)`.
- **engine.py**: in the existing chronological loop, after the daily-cap step:
  ```python
  week = day.isocalendar()[:2]          # (ISO year, ISO week)
  wkey = (line.employee_id, line.category, week)
  cap = policy.weekly_caps.get(line.category)
  if cap is not None:
      remaining = max(cap - weekly_granted[wkey], Decimal("0.00"))
      if after_daily > remaining:
          after_daily = remaining
          reasons.append(WEEKLY_CAP_EXCEEDED)
  weekly_granted[wkey] += after_daily
  ```
  The reason is appended after `daily_cap_exceeded`. `rejected = claimed - reimbursable`. Results are still returned in input order.
- **Data**: `acme-eu` gets `"weekly_caps": {"meals": "150.00"}`. The CLI needs no changes beyond passing the reason through.
- **Tests**: the Mon–Thu + next-Monday example; two employees in the same week; a category without a weekly cap is unchanged; a policy without the key is unchanged; JSON loading; a line reduced by both caps has both reasons in order.

**Traps:**
- Bucketing by `(date.year, week)` instead of the ISO year. 31 Dec 2026 and 1 Jan 2027 are both in ISO week 2026-W53. A tuple from `isocalendar()` handles this.
- Counting **claimed** instead of **reimbursable** amounts toward the weekly total.
- Applying the weekly cap before the daily cap, or adding `weekly_cap_exceeded` to lines that the weekly cap did not reduce. For example, a line that was already reduced to 0 by the daily cap, or that exactly uses up the remaining allowance, should not get it.
- Rejected lines in uncovered categories are fine to skip (they grant 0), but they must not crash on a missing bucket.
- A negative remaining allowance leaking into results.
- Changing the CLI output format, which the hidden tests compare.

**Hidden tests cover:** the brief's worked example, ISO year boundary, per-employee isolation, both-reason ordering, unchanged behaviour without weekly caps, `from_dict`/`load_policy` with and without the key, the bundled `acme-eu` value, the `claimed == reimbursable + rejected` invariant, and CLI reason output.

---

## Open questions: product manager answers
1. **Validate weekly caps (uncovered category / lower than daily)?**
   PM: "Don't reject the policy. A weekly cap below the daily cap is odd but legal, because the weekly cap simply wins. A cap on an uncovered category is harmless because those lines are rejected anyway. A warning would be nice later."
   Acceptable answers: no validation, or a logged warning. Raising an error is acceptable only if the candidate states it as an assumption and it doesn't break loading of the bundled policies.
2. **Extra weekly hint in the CLI?**
   PM: "Not now. The reason code is enough for reviewers. Remaining allowance per week is a separate ticket."
   Acceptable answer: no format change, with the idea proposed in the summary. Changing the format goes against an explicit acceptance criterion.

---

## Signals of AI usage

**Strong:**
- Asks the agent to explain the rate convention from the docstring and JSON before accepting a fix, then checks the result by hand (110 / 1.1).
- Writes or asks for the failing Task 2 test **before** the fix, and reviews the proposed date expression, catching the bare `astimezone()` variant.
- Catches the `= {}` frozen-dataclass default, or the calendar-year-vs-ISO-year bucketing, in proposed code.
- Rejects any proposal that edits fixtures or test expectations to make things green.
- Runs `pytest` and the CLI after each task. Keeps diffs small and in the existing style.
- The summary is accurate about assumptions (open questions) and remaining risks.

**Weak:**
- Accepts large multi-file rewrites without reading them, or lets the agent restructure the engine.
- Makes tests pass by inverting fixture rates or changing expected values.
- Fixes Task 2 by adding timezone libraries or hard-coded offsets.
- Has no new tests, or tests that only use midday +00:00 timestamps.
- Cannot explain why the fix is correct when asked ("the AI said so").
- Claims completion without running the suite.

## Suggested probing questions
- "What does 1.1000 in `fx_rates.json` mean, and how would a USD→GBP conversion work?"
- "Which date does a receipt at 23:30 −05:00 belong to? Does your code agree?"
- "Which ISO week contains 1 January 2027, and how does your weekly bucket key handle it?"
- "Why sum reimbursable amounts rather than claimed amounts for the weekly allowance?"
