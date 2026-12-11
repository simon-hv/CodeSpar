# Fernline — Claim Policy Engine

A slice of Fernline's claims pipeline. Given a batch of employee expense claim
lines and a company's expense policy, it decides how much of each line is
reimbursed through payroll and why.

## What it does

1. **Conversion.** Each line is converted to the company currency with daily
   ECB-style reference rates (`fx.py`). A rate is *units of foreign currency per
   1 EUR*. Other pairs are cross-converted through EUR. If no rate was published
   on the expense date (weekend or holiday), the latest earlier rate is used,
   going back at most 5 days. Beyond that, `FxRateMissing` is raised.
2. **Coverage.** Lines whose category is not covered by the policy are rejected
   in full with `category_not_covered`.
3. **Daily caps.** Caps apply per employee, per category, per local calendar
   day of the receipt. Lines are allocated in chronological order (`spent_at`,
   then `line_id`). A line that crosses the cap is partially reimbursed and
   gets `daily_cap_exceeded`.
4. **Results.** Each line gets a `LineResult` with `claimed`, `reimbursable` and
   `rejected` amounts in company currency, rounded half-up to cents. Results
   are returned in input order.

## Layout

```
expense_policy/
  models.py     ClaimLine, Policy, LineResult, money helpers, reason codes
  fx.py         FxRateTable, FxRateMissing
  engine.py     evaluate_claims()
  store.py      JSON fixture loaders (load_policy, load_rates, load_claims)
  __main__.py   CLI
  data/         bundled policies, two weeks of FX rates, a sample claim batch
tests/          pytest suite (fixtures in conftest.py)
```

## Running

```bash
python -m expense_policy evaluate expense_policy/data/sample_claims.json --company acme-eu
python -m expense_policy evaluate expense_policy/data/sample_claims.json --company brightwell-uk --json
pytest
```

The code uses only the Python 3.13 standard library. Tests need `pytest`.

## Data formats

Amounts are always JSON **strings** (`"42.50"`). Floats are refused.

- Claim line: `line_id`, `employee_id`, `category`, `amount`, `currency`,
  `spent_at`. `spent_at` is an ISO-8601 timestamp with the employee's local
  offset, e.g. `2025-03-03T08:15:00+02:00`.
- Policy: `company_id`, `currency`, `covered_categories` (list) and
  `daily_caps` (category → amount in company currency).
- Rates: `{"base": "EUR", "rates": {"YYYY-MM-DD": {"USD": "1.0479", ...}}}`.
