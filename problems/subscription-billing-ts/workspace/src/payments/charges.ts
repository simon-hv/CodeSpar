import type { Clock } from '../clock.ts';
import type { Charge } from '../domain.ts';
import { ConflictError, NotFoundError } from '../errors.ts';
import type { IdGenerator } from '../ids.ts';
import { formatCents } from '../money.ts';
import type { Store } from '../store.ts';
import type { PaymentGateway } from './gateway.ts';

export interface PaymentDeps {
  store: Store;
  gateway: PaymentGateway;
  clock: Clock;
  ids: IdGenerator;
}

/**
 * Charges an open invoice. Idempotent: replaying a request with the same idempotency key
 * returns the original charge and never charges the card again (clients retry on timeouts,
 * and the dashboard "Pay" button can be clicked twice).
 */
export async function payInvoice(
  deps: PaymentDeps,
  invoiceId: string,
  idempotencyKey: string,
): Promise<Charge> {
  const { store, gateway, clock, ids } = deps;

  const previous = await store.findChargeByIdempotencyKey(idempotencyKey);
  if (previous) {
    if (previous.invoiceId !== invoiceId) {
      throw new ConflictError('idempotency key already used for another invoice');
    }
    return previous;
  }

  const invoice = await store.getInvoice(invoiceId);
  if (!invoice) throw new NotFoundError(`invoice ${invoiceId} not found`);
  if (invoice.status !== 'open') {
    throw new ConflictError(`invoice ${invoiceId} is already ${invoice.status}`);
  }

  const result = await gateway.charge({
    customerId: invoice.customerId,
    amountCents: invoice.totalCents,
    description: `Invoice ${invoice.id} (${formatCents(invoice.totalCents)})`,
  });

  const charge: Charge = {
    id: ids.next('ch'),
    invoiceId: invoice.id,
    amountCents: invoice.totalCents,
    idempotencyKey,
    gatewayReference: result.reference,
    status: result.status,
    createdAt: clock.now(),
  };
  await store.saveCharge(charge);

  if (charge.status === 'succeeded') {
    await store.saveInvoice({ ...invoice, status: 'paid' });
  }
  return charge;
}
