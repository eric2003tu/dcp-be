/**
 * The chain of a share payment (owner's shares workflow, 2026-12-13): the
 * Supervisory Committee verifies it, the Board Chair approves it (Paid),
 * returns it to the Committee, or rejects it.
 */
export const PAYMENT_STATUSES = ['Awaiting verification', 'With the Chair', 'Returned', 'Paid', 'Rejected'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Recorded but not decided yet: it counts as waiting, not as paid. */
export const OPEN_PAYMENT: PaymentStatus[] = ['Awaiting verification', 'With the Chair', 'Returned'];
export const isOpenPayment = (status: string) => (OPEN_PAYMENT as string[]).includes(status);

/** What the Supervisory Committee still has to verify. */
export const WITH_COMMITTEE: PaymentStatus[] = ['Awaiting verification', 'Returned'];
