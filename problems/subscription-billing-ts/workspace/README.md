# billing-service

Subscription billing for our B2B SaaS: monthly plans, invoices with VAT, mid-period plan
changes (prorated), card payments through the PSP, and the nightly renewal job.

```
npm test           # vitest
npm run typecheck  # tsc
npm start          # HTTP API on :3000 with a few demo customers
```

## Layout

| Path | What |
| --- | --- |
| `src/domain.ts` | Domain types |
| `src/billing/` | Subscriptions, invoices, proration, renewals |
| `src/payments/` | Charging invoices through the payment gateway |
| `src/http/` | Router, routes, pagination, JSON views |
| `src/store.ts` | Persistence interface + in-memory implementation |
| `src/coupons.ts` | Coupon catalog (growth team) |
| `src/dates.ts`, `src/money.ts`, `src/tax.ts` | Helpers: UTC dates, integer cents, VAT |
| `tests/` | Unit + HTTP tests (`tests/helpers.ts` boots the app on a random port) |

## Conventions

- Money is integer cents; rounding is half away from zero (`roundHalfUp`).
- Dates are UTC; a billing period is `[start, end)`.
- Endpoints that move money require an `Idempotency-Key` header.

## API

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/subscriptions` | `{ customerId, planId }` → `{ subscription, invoice }` |
| GET | `/subscriptions/:id` | |
| POST | `/subscriptions/:id/change-plan` | `{ planId }` → prorated invoice |
| POST | `/subscriptions/:id/cancel` | |
| GET | `/invoices` | `?limit=&cursor=&subscriptionId=` → `{ data, nextCursor }` |
| GET | `/invoices/:id` | |
| POST | `/invoices/:id/pay` | header `Idempotency-Key` → charge |
| POST | `/admin/run-renewals` | nightly job trigger |

Errors are `{ "error": "message" }` with 400 / 404 / 409 / 422.
