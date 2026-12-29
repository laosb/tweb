// The support conversation has no paid sends. Callers still compare this exact symbol.
export const PAYMENT_REJECTED = Symbol('Payment rejected');

export default class WidgetPaidMessagesInterceptor {
  constructor(..._args: unknown[]) {}
  static PaymentRejectedSymbol = PAYMENT_REJECTED;
  static prepareStarsForPayment(..._args: unknown[]) { return Promise.resolve(undefined); }
  prepareStarsForPayment(..._args: unknown[]) { return Promise.resolve(undefined); }
  takeBackPayment(..._args: unknown[]) {}
  dispose() {}
}

/** Never filled: there is no paid batch to send before the account or page goes. */
export const PENDING_PAID_MESSAGES = new Set<{sendNow: () => void}>();
