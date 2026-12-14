# Fernline Claim Policy Engine: Daily Caps & FX

## Context
You just joined the Reimbursements team at Fernline, a spend-management SaaS used by European companies to collect employee expense claims and pay them back through payroll. The claim policy engine takes a batch of claim lines (meals, lodging, per diem and so on), converts each line into the company's currency, applies the company's expense policy, and decides how much of each line is reimbursed. Finance reviewers use its CLI output before approving payroll runs.

**Time: 60 minutes.** You are not expected to finish everything. Work through the tasks in order and stop cleanly.

## What you're working on
A small Python 3 package (`expense_policy`) that uses `Decimal` for money, JSON fixtures for data, and pytest for tests. The files that help you find your way:
- `expense_policy/engine.py`: `evaluate_claims()`, the core logic that turns claim lines into per-line results.
- `expense_policy/fx.py`: the daily reference exchange-rate table and currency conversion.
- `expense_policy/models.py`: `ClaimLine`, `Policy`, `LineResult`, money rounding and reason codes.
- `tests/`: the visible test suite (`conftest.py` holds the shared fixtures).

For everything else, start with `README.md`.

## Your tasks

### Task 1 — Foreign-currency claims show the wrong amounts (~12 min)
> QA: the test suite is red. A 110.00 USD dinner on a day when the published reference rate for USD is 1.1000 is shown as **121.00 EUR claimed** for a EUR company. Finance expects **100.00 EUR**. Customers with mostly SEK or PLN receipts see claimed amounts many times higher than the receipts are worth. Because of this, daily caps trigger on the wrong lines.

**Done when:** every line in a foreign currency is converted to the correct company-currency amount, including conversions between two non-EUR currencies (for example, USD into a GBP company), `pytest` is green for these cases, and a test that would have caught this is in the repo.

### Task 2 — Early-morning receipt counted against the previous day (~13 min)
> Support ticket from a Helsinki customer (employees on UTC+02:00): "Our consultant's breakfast on **3 March at 01:30** at the airport was rejected with `daily_cap_exceeded`, but she hadn't claimed any other meal on 3 March. It looks like it was counted against her 2 March dinner."
> Expected: the breakfast counts toward the 3 March meals cap and is fully reimbursed (it is under the cap).

**Done when:** each line is capped on the employee's local calendar date, meaning the date printed on the receipt timestamp (with its own UTC offset). The exchange rate for that line is also taken for that same local date. A test that would have caught this is in the repo.

### Task 3 — Weekly category caps (~25 min)
Several customers cap meal spend per week as well as per day, so a week of business dinners can't add up to more than their travel policy allows. We want this in the policy itself rather than handled by reviewers.
- `Policy` gains a field `weekly_caps: dict[str, Decimal]` that **defaults to empty**. Existing `Policy(...)` calls must keep working. `Policy.from_dict` / `load_policy` read an optional `"weekly_caps"` object from JSON with string amounts, e.g. `{"meals": "150.00"}`. If the key is missing, there are no weekly caps.
- A week is the **ISO week** (Monday 00:00 to Sunday 23:59) of the line's local expense date, the same local day used for daily caps. Weekly caps are tracked separately per **(employee_id, category, ISO year-week)**. Different employees never share a bucket.
- Weekly caps apply **after** daily caps, in the existing chronological order (`spent_at`, then `line_id`). A line's remaining weekly allowance is `weekly_cap` minus the sum of **reimbursable** amounts already granted to earlier lines in the same bucket. The line's reimbursable amount becomes `min(amount after daily cap, remaining weekly allowance)`, never below `0.00`.
- When the weekly cap reduces a line, append `"weekly_cap_exceeded"` to its reasons, **after** `"daily_cap_exceeded"` if both apply. A line that the weekly cap does not reduce must not get this reason.
- **For every line: `claimed == reimbursable + rejected`, all in company currency at 2 decimal places (half-up).**
- **Categories without a weekly cap, and policies without `weekly_caps`, produce exactly the same results as before.**
- Example: meals daily cap 60.00, weekly cap 150.00. One employee claims 55.00 EUR of meals on Mon, Tue and Wed of the same ISO week, then 40.00 on Thu. The reimbursable amounts are 55.00, 55.00, 40.00 and 0.00. Wed has reasons `("weekly_cap_exceeded",)` with 15.00 rejected, and Thu is fully rejected. A 30.00 meal on the following Monday is fully reimbursed.
- The CLI (table and `--json`) shows the new reason code with no other format changes. The bundled policy `acme-eu` in `expense_policy/data/policies.json` gets a weekly meals cap of `"150.00"`.

**Done when:** the example above gives exactly those results, `weekly_caps` loads from JSON, policies without weekly caps behave as before, and the new behaviour is covered by tests.

## Open questions
These are left open on purpose and are not graded by tests. Decide for yourself, state your assumption in the code and in your final summary, or ask the Coach.
- Should a policy be rejected at load time if it defines a weekly cap for a category that isn't covered, or a weekly cap lower than the daily cap?
- Should the CLI table give reviewers any extra hint about weekly usage, beyond the reason code? If you think so, propose it in your summary rather than changing the output format.

## Stretch (optional, not graded)
- Validate policies on load (negative caps, unknown currency codes, malformed amounts) and fail with a clear error message.
- Add a test showing which rate is used when the expense date falls on a weekend or holiday with no published rate.

## Constraints and AI usage
- Keep the public API compatible (`evaluate_claims`, `ClaimLine`, `Policy`, `LineResult`, `FxRateTable`, the loaders, the CLI). Add no new dependencies, because the container is offline.
- Money is `Decimal`, rounded half-up to cents in company currency. FX rates follow the ECB reference feed format in `fx_rates.json` (`"base": "EUR"`). Timestamps are timezone-aware.
- AI: using the assistant is expected, as at work. It can read and search the code, propose edits you accept or reject, and run commands you approve. You own every line you keep, so review what it proposes and be ready to explain it.

## How to run and test
- `pytest` runs the visible tests. It is red at the start.
- `python -m expense_policy evaluate expense_policy/data/sample_claims.json --company acme-eu` prints the evaluation table. Add `--json` for machine-readable output.
- More checks run when you end the session.

## What "done" looks like
- Each finished task meets its "Done when", `pytest` passes for the finished work, and new behaviour has tests.
- Before you end, write a short summary of what you changed, what you assumed, and what is unfinished or risky.
