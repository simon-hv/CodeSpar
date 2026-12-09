# Subscription billing service

You just joined the team that owns **billing-service**, the Node/TypeScript service that bills
the customers of a B2B SaaS product: monthly plans, invoices with VAT, prorated plan changes,
card payments and a nightly renewal job. Start with `README.md` for the layout and the API.

You have **50 minutes**. Use the AI assistant as you would at work. Think aloud: explain what
you check and why.

## 1. Get the build green and handle the support escalations

`npm test` is red on `main`. On top of that, support escalated two tickets this week:

> **#1** — "A customer was charged twice for the same invoice. They say they clicked *Pay*
> twice because the page felt slow. Our dashboard sends the same `Idempotency-Key` for both
> clicks, so this should not be possible."

> **#2** — "Finance's monthly export (it walks `GET /invoices` page by page) has fewer
> invoices than the database. The gap appeared after the last renewal run."

Find the root causes, fix them, and leave tests behind that would have caught them.

## 2. Feature: coupons

The growth team defined a coupon catalog in `src/coupons.ts`; it isn't wired into billing yet.

- `POST /subscriptions/:id/coupon` with body `{ "code": "WELCOME10" }` attaches a coupon to an
  active subscription and returns the subscription (same JSON shape as
  `GET /subscriptions/:id`).
  - Codes are case-insensitive. Applying a coupon replaces the current one, if any.
  - `400` if `code` is missing, `404` unknown subscription, `409` canceled subscription,
    `422` unknown code or coupon expired (`expiresAt` reached).
- The subscription JSON gets a `coupon` field: an object with at least `code` and
  `duration`, or `null` when there is no coupon.
- **Renewal invoices** (the nightly job) of a subscription with a coupon get an extra line
  `{ "kind": "discount", "description": "...<CODE>...", "amountCents": <negative> }`:
  - `percentOff`: percentage of the subtotal of the other lines, rounded half-up to the cent;
  - `amountOffCents`: fixed amount, capped so the subtotal never goes below zero;
  - VAT is computed on the discounted subtotal.
- `duration: "once"`: only the next renewal invoice is discounted, then the coupon is removed
  from the subscription. `"forever"`: every renewal invoice.
- First invoices (at subscription creation) and proration invoices are not discounted.

## Constraints

- Keep the public API backwards compatible (only additions).
- No new runtime dependencies. The container is offline.
- `npm test` must pass at the end; `npm run typecheck` should too.
