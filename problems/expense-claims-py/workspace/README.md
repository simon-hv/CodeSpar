# expense-claims

Month-end processing of employee expense claims: rows exported by the expense app are parsed,
converted to EUR with the FX rate of the expense date, checked against the travel policy, and
turned into one reimbursement report per employee (sent to payroll).

```
pytest                 # tests
python -m expenses     # process data/claims.json with data/fx_rates.json
```

Python 3.12+, standard library only (pytest for tests). The container is offline.

## Layout

| Path | What |
| --- | --- |
| `expenses/models.py` | Employee, Expense, ReportLine, Report |
| `expenses/parsing.py` | Raw row (dict) -> `Expense`, with readable errors |
| `expenses/money.py` | Decimal helpers: parsing, rounding, conversion |
| `expenses/rates.py` | FX provider interface, static provider, per-batch rate cache |
| `expenses/policy.py` | Travel policy rules |
| `expenses/report.py` | `process_claim` (one employee) and `process_batch` (month-end close) |
| `expenses/__main__.py` | CLI |
| `tests/` | pytest suite |

## Conventions

- Money is `Decimal`. Amounts in EUR are rounded to the cent **half-up** (0.125 -> 0.13), to
  match the accounting system.
- FX: `rate` = EUR value of one unit of the currency on the expense date. The FX API is
  billed per request: a batch must request each `(currency, day)` at most once.
- A claim never raises on bad data: unreadable rows become `rejected` lines with a reason.

## Policy

Lines are evaluated in `(date, id)` order.

1. `alcohol` is never reimbursed (`rejected`).
2. Any expense above 25.00 EUR needs a receipt (`rejected` otherwise).
3. Meals: at most **60.00 EUR per employee per day, all meals of that day combined**. Each meal
   gets what is left of that day's allowance (`capped` when it gets less than claimed, possibly
   0). Rejected meals don't use the allowance.
4. Everything else is `approved` as claimed.
