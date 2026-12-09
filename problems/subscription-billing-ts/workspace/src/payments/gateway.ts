export interface GatewayChargeRequest {
  customerId: string;
  amountCents: number;
  description: string;
}

export interface GatewayChargeResult {
  reference: string;
  status: 'succeeded' | 'failed';
}

/** Card processor (the production adapter wraps the PSP SDK). */
export interface PaymentGateway {
  charge(request: GatewayChargeRequest): Promise<GatewayChargeResult>;
}

/** Fake processor: records every call, answers after a small network-like delay. */
export class FakeGateway implements PaymentGateway {
  readonly calls: GatewayChargeRequest[] = [];
  readonly #latencyMs: number;
  readonly #declined = new Set<string>();
  #seq = 0;

  constructor(latencyMs = 5) {
    this.#latencyMs = latencyMs;
  }

  declineCardsOf(customerId: string): void {
    this.#declined.add(customerId);
  }

  async charge(request: GatewayChargeRequest): Promise<GatewayChargeResult> {
    this.calls.push({ ...request });
    await new Promise((resolve) => setTimeout(resolve, this.#latencyMs));
    this.#seq += 1;
    return {
      reference: `psp_${this.#seq}`,
      status: this.#declined.has(request.customerId) ? 'failed' : 'succeeded',
    };
  }
}
