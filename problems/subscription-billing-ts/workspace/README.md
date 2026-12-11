# Tollgate Renewals

A slice of Tollgate's **Billing Platform** service. It moves customer subscriptions
through their billing periods and issues a renewal invoice each time a period rolls over.

The service is self-contained. Data lives in an in-memory store that is seeded from
`data/fixtures.json`, and "today" comes from an injectable clock, so everything is
deterministic and works offline.

## Running

```bash
npm install
npm test          # vitest run
npm start         # node src/main.ts, listens on PORT (default 3000)
```

Node 24 runs the TypeScript sources directly. There is no build step.

## Module map

| Path | What it does |
| --- | --- |
| `src/domain.ts` | Types (Plan, Subscription, Period, Coupon, Invoice, LineItem), `Clock`, `FixedClock` and `BillingError` |
| `src/periods.ts` | UTC calendar-date maths: `addInterval`, `nextPeriod` and `isPeriodDue` |
| `src/invoicing.ts` | Coupon validation and eligibility, discount bookkeeping, discount computation, invoice building and numbering |
| `src/store.ts` | `InMemoryStore`: plans, coupons, subscriptions and invoices; fixture loading; `redeemCoupon` |
| `src/renewals.ts` | `RenewalService.renewDue()`: renews every active subscription whose period has ended |
| `src/http.ts` | `node:http` adapter |
| `src/main.ts` | Entry point |
| `data/fixtures.json` | Sample plans, coupons and subscriptions |

## Billing rules

- **Money** is always handled as integer cents.
- **Periods** are UTC calendar dates (`YYYY-MM-DD`). `start` is inclusive and `end` is exclusive.
  A period is due for renewal from its `end` date onwards.
- **Anchoring.** Every period boundary comes from the subscription's `anchorDate`. When the
  anchor day does not exist in a given month, that boundary falls on the month's last day.
  The next boundary goes back to the anchor day. For example, an anchor of Jan 31 gives
  Feb 28, then Mar 31, then Apr 30.
- **Renewal invoices** bill the *new* period in advance. They contain a plan line, one line per
  add-on (unit price × quantity) and, when a discount applies, a negative discount line.
- **Coupons**
  - `percentOff` is a whole percent of the subtotal. The result is rounded **half up to the
    nearest cent**.
  - `amountOffCents` is a fixed amount. A discount never takes an invoice total below 0.
  - `duration: "once"` discounts the next renewal invoice and is then removed.
    `duration: "forever"` discounts every renewal invoice.
  - A coupon can no longer be redeemed on or after its `expiresAt` date, or once
    `timesRedeemed` has reached `maxRedemptions`. A discount that is already attached keeps
    applying after the coupon expires.
- **Idempotency.** A subscription is invoiced at most once per period. Running renewals again
  on the same day does nothing.

## HTTP API

| Method & path | Description |
| --- | --- |
| `GET /subscriptions/:id` | The subscription, including its current period and discount |
| `GET /subscriptions/:id/invoices` | `{ subscriptionId, invoices }`, ordered by period |
| `POST /subscriptions/:id/coupon` | Body `{ "couponId": "PARTNER20" }`. Redeems the coupon and returns the subscription |
| `POST /renewals/run` | Runs renewals for "today" and returns `{ runOn, renewed, invoices }` |

Errors use the shape `{ error, message }`. The status codes are 404 (unknown subscription
or coupon), 400 (invalid input) and 422 (coupon not redeemable).

```bash
curl -s localhost:3000/subscriptions/sub_acme_starter
curl -s -X POST localhost:3000/subscriptions/sub_acme_starter/coupon -d '{"couponId":"WELCOME50"}'
curl -s -X POST localhost:3000/renewals/run
```

## Tests

`tests/*.test.ts` covers period maths, invoice building, the renewal run and the HTTP
adapter. HTTP tests start a server on `127.0.0.1` with port 0.
