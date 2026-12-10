export type PlanId = 'starter' | 'team' | 'business';

export interface Plan {
  id: PlanId;
  name: string;
  monthlyPriceCents: number;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
  /** ISO 3166-1 alpha-2, drives the VAT rate. */
  country: string;
}

export type SubscriptionStatus = 'active' | 'canceled';

export interface Subscription {
  id: string;
  customerId: string;
  planId: PlanId;
  status: SubscriptionStatus;
  currentPeriodStart: Date;
  /** Exclusive: the period covers [start, end). */
  currentPeriodEnd: Date;
  createdAt: Date;
  canceledAt?: Date;
}

export type LineItemKind = 'subscription' | 'proration';

export interface LineItem {
  kind: LineItemKind;
  description: string;
  /** Negative for credits. */
  amountCents: number;
}

export type InvoiceStatus = 'open' | 'paid' | 'void';

export interface Invoice {
  id: string;
  customerId: string;
  subscriptionId: string;
  lines: LineItem[];
  subtotalCents: number;
  taxRatePercent: number;
  taxCents: number;
  totalCents: number;
  status: InvoiceStatus;
  periodStart: Date;
  periodEnd: Date;
  createdAt: Date;
}

export type ChargeStatus = 'succeeded' | 'failed';

export interface Charge {
  id: string;
  invoiceId: string;
  amountCents: number;
  idempotencyKey: string;
  gatewayReference: string;
  status: ChargeStatus;
  createdAt: Date;
}
