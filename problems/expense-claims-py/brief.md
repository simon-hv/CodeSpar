# Expense claims processing

You just joined the finance-tools team. **expense-claims** is the Python job that runs at
month-end close: it takes the expense rows exported by the expense app, converts them to EUR
with the rate of the expense day, applies the travel policy and produces one reimbursement
report per employee for payroll. Start with `README.md` (layout, conventions, policy).

You have **50 minutes**. Use the AI assistant as you would at work. Think aloud: explain what
you check and why.

## 1. Fix what's broken

`pytest` is red on `main`. Payroll and the finance team also raised this:

> **#1** — "Our FX data vendor's invoice for March is way above what we expected. We are
> billed per API call, and the close only needs one rate per currency per day. Can you check
> how many calls the job actually makes?"

Find the root causes, fix them, and leave tests behind that would have caught them.

## 2. Feature: mileage allowance

The expense app now lets employees declare trips made with their own vehicle. Those rows
are currently rejected (`unknown category: mileage`; see `data/claims.json`). Support them:

```json
{ "id": "X106", "employee_id": "E001", "date": "2024-03-06",
  "category": "mileage", "distance_km": 260, "vehicle": "car" }
```

- A mileage row has `distance_km` (number > 0, decimals allowed) and `vehicle`: `car`,
  `motorbike` or `bicycle` (case-insensitive). No `amount`, `currency` or receipt.
- It is reimbursed in EUR at a per-km rate; no FX lookup; no receipt needed; the line is
  `approved` with `claimed_eur == approved_eur` and `category == "mileage"`.
- Rates (EUR/km): bicycle **0.15**, motorbike **0.25**, car **0.45 for the first 5,000 car km
  of the calendar year, 0.30 beyond**. A car trip that crosses 5,000 km is split between the
  two rates.
- Car km already reimbursed this year are in `Employee.mileage_ytd_km`. Within a claim, car
  trips accumulate in `(date, id)` order. Only car km count toward the threshold. (A claim
  never spans two calendar years.)
- Amounts are rounded to the cent like every other amount.
- Invalid mileage rows (missing or non-positive `distance_km`, unknown vehicle) become
  `rejected` lines with a reason, like other unreadable rows.

## Constraints

- Keep `process_claim(employee, rows, provider, *, cache=None)` and
  `process_batch(claims, provider)` signatures, and the `Report` / `ReportLine` fields.
- Standard library only; the container is offline.
- `pytest` must pass at the end.
