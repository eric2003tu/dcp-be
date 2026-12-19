import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, positiveMoney, recordMetaSchema } from '../../common/schemas.js';
import { PAYMENT_STATUSES } from '../payment-status.js';

export const PAYMENT_METHODS = ['MTN Mobile Money', 'Airtel Money', 'Bank deposit', 'Cash at the office'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const ShareValueDto = z
  .object({
    shareValue: positiveMoney.refine((value) => value <= 100_000_000, 'Too high.'),
    /** Number of the General Assembly resolution that set the value. */
    gaResolution: z.string().trim().max(80).default(''),
  })
  .meta({ id: 'ShareValue' });
export type ShareValueDto = z.infer<typeof ShareValueDto>;

export const ShareValueDecisionDto = z
  .object({
    decision: z.enum(['approve', 'reject'], 'Choose approve or reject.'),
    /** Required to reject (5 characters or more). */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'ShareValueDecision' });
export type ShareValueDecisionDto = z.infer<typeof ShareValueDecisionDto>;

export const ShareValueChangeDto = recordMetaSchema
  .extend({
    previous: z.number(),
    shareValue: z.number(),
    gaResolution: z.string(),
    status: z.enum(['Waiting', 'Approved', 'Rejected']),
    decidedBy: z.string(),
    decidedAt: z.string(),
    reason: z.string(),
  })
  .meta({ id: 'ShareValueChange' });
export type ShareValueChangeDto = z.infer<typeof ShareValueChangeDto>;

export const PublishOfferDto = z
  .object({
    title: z.string().trim().min(5, 'Give the offer a title.').max(200),
    minShares: z.number().int().min(1, 'At least 1.'),
    maxShares: z.number().int().min(1),
    /** Up to how many installments members may pay in (1 = full payment only; at most 5). */
    installments: z.number().int().min(1, 'Between 1 and 5.').max(5, 'Between 1 and 5.'),
    closesOn: isoDay,
    note: z.string().trim().max(2000).default(''),
  })
  .refine((body) => body.maxShares >= body.minShares, { path: ['maxShares'], message: 'At least the minimum.' })
  .meta({ id: 'PublishOffer' });
export type PublishOfferDto = z.infer<typeof PublishOfferDto>;

const method = z.enum(PAYMENT_METHODS, 'Choose how you paid.');
/** Transaction ID from the Mobile Money message or the bank slip (not needed for cash). */
const transactionId = z.string().trim().max(80).default('');
/** Proof of payment: ids of documents uploaded first with POST /files (a photo, PDF or Word file). */
const proof = filesInput;

export const BuySharesDto = z
  .object({
    shares: z.number().int(),
    /** 1 = pay in full; more = number of installments. */
    plan: z.number().int().min(1).default(1),
    method,
    transactionId,
    proof,
  })
  .meta({ id: 'BuyShares' });
export type BuySharesDto = z.infer<typeof BuySharesDto>;

export const PayInstallmentDto = z
  .object({
    amount: positiveMoney,
    method,
    transactionId,
    proof,
    /** The member the Manager, Accountant or Cashier records the payment for; '' = yourself. */
    memberNumber: z.string().trim().max(40).default(''),
  })
  .meta({ id: 'PayInstallment' });
export type PayInstallmentDto = z.infer<typeof PayInstallmentDto>;

/** More proof for a payment that waits for verification: the documents are added to those it has. */
export const AddPaymentProofDto = z.object({ proof }).meta({ id: 'AddPaymentProof' });
export type AddPaymentProofDto = z.infer<typeof AddPaymentProofDto>;

export const PaymentStepDto = z
  .object({
    /** Required to return or reject (5 characters or more). */
    reason: z.string().trim().max(1000).default(''),
    /** Older clients sent the decision in the body of `/verify`; "reject" is refused there. */
    decision: z.string().optional(),
  })
  .meta({ id: 'PaymentStep' });
export type PaymentStepDto = z.infer<typeof PaymentStepDto>;

/** A member's agreement to buy shares and pay them by a plan, with the first payment. */
export const CreateCommitmentDto = z
  .object({
    memberNumber: z.string().trim().min(1, 'Choose the member.').max(40),
    shares: z.number().int('Enter the number of shares (1 or more).').min(1, 'Enter the number of shares (1 or more).'),
    /** 1 = paid at once. */
    installments: z.number().int('Between 1 and 5 installments.').min(1, 'Between 1 and 5 installments.').max(5, 'Between 1 and 5 installments.'),
    frequency: z.enum(['Week', 'Month'], 'Choose weekly or monthly.'),
    consent: z.literal(true, 'The member must agree to the commitment.'),
    firstPayment: z.object({ method, transactionId, amount: positiveMoney, proof }),
  })
  .meta({ id: 'CreateCommitment' });
export type CreateCommitmentDto = z.infer<typeof CreateCommitmentDto>;

export const ShareCommitmentDto = recordMetaSchema
  .extend({
    memberNumber: z.string(),
    member: z.string(),
    shares: z.number(),
    shareValue: z.number(),
    installments: z.number(),
    frequency: z.enum(['Week', 'Month']),
    /** Day of the commitment and of the first installment. */
    start: z.string(),
    recordedBy: z.string(),
    status: z.enum(['Active', 'Completed', 'Lapsed']),
  })
  .meta({ id: 'ShareCommitment' });
export type ShareCommitmentDto = z.infer<typeof ShareCommitmentDto>;

export const RequestPayoutDto = z
  .object({
    reason: z.string().trim().min(5, 'Say why the shares are returned.').max(500),
    /** Supporting documents, uploaded first with POST /files. */
    documents: filesInput,
  })
  .meta({ id: 'RequestPayout' });
export type RequestPayoutDto = z.infer<typeof RequestPayoutDto>;

export const PAY_METHODS = ['cash', 'bank', 'mobile-money'] as const;
/** How an approved return of shares was paid. */
export const PayRefundDto = z
  .object({
    paidOn: z.union([isoDay, z.literal('')]).default(''),
    method: z.enum(PAY_METHODS, 'Choose how it was paid.').optional(),
    reference: z.string().trim().max(80).default(''),
  })
  .meta({ id: 'PayRefund' });
export type PayRefundDto = z.infer<typeof PayRefundDto>;

export const RefundDecisionDto = z
  .object({
    decision: z.enum(['approve', 'reject'], 'Choose approve or reject.'),
    reason: z.string().trim().max(1000).default(''),
    /** Required to approve: the day the member collects the refund. */
    refundOn: z.union([isoDay, z.literal('')]).default(''),
  })
  .meta({ id: 'RefundDecision' });
export type RefundDecisionDto = z.infer<typeof RefundDecisionDto>;

/** A return of shares, seen as a refund: every amount in RWF. */
export const RefundDto = z
  .object({
    id: z.string(),
    member: z.string(),
    status: z.enum(['Requested', 'Approved', 'Rejected', 'Paid']),
    reason: z.string(),
    /** Share capital returned. */
    shares: z.number(),
    profitShare: z.number(),
    losses: z.number(),
    otherDividends: z.number(),
    total: z.number(),
    refundOn: z.string(),
    decidedBy: z.string(),
    paidBy: z.string(),
    documents: z.array(fileRefSchema),
  })
  .meta({ id: 'Refund' });
export type RefundDto = z.infer<typeof RefundDto>;

export const PAYOUT_STATUSES = ['Requested', 'Approved', 'Rejected', 'Paid'] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/** The Board approves a return of shares with the date and time of the refund, or rejects it with a reason. */
export const PayoutDecisionDto = z
  .object({
    decision: z.enum(['approve', 'reject'], 'Choose approve or reject.'),
    /** Required to reject (5 characters or more); a note on approval. */
    reason: z.string().trim().max(1000).default(''),
    /** Required to approve: when the member collects the refund (ISO date and time, e.g. 2026-12-20T10:00:00+02:00). */
    refundAt: z.iso.datetime({ offset: true, local: true, error: 'Enter the date and time of the refund.' }).optional(),
  })
  .meta({ id: 'PayoutDecision' });
export type PayoutDecisionDto = z.infer<typeof PayoutDecisionDto>;

export const ShareOfferDto = recordMetaSchema
  .extend({
    title: z.string(),
    shareValue: z.number(),
    minShares: z.number(),
    maxShares: z.number(),
    installments: z.number(),
    closesOn: z.string(),
    note: z.string(),
    status: z.enum(['Open', 'Closed']),
    publishedBy: z.string(),
    publishedOn: z.string(),
  })
  .meta({ id: 'ShareOffer' });

export const SharePaymentDto = recordMetaSchema
  .extend({
    /** Payment reference, e.g. SC-2402. */
    reference: z.string(),
    member: z.string(),
    offerId: z.string(),
    /** Shares bought with this payment (0 for a later installment). */
    shares: z.number(),
    amount: z.number(),
    type: z.string(),
    method: z.string(),
    transactionId: z.string(),
    date: z.string(),
    status: z.enum(PAYMENT_STATUSES),
    /** The Supervisory Committee member who verified it. */
    committeeBy: z.string(),
    committeeOn: z.string(),
    /** The Board Chair (or deputy) who approved or rejected it. */
    verifiedBy: z.string(),
    verifiedOn: z.string(),
    /** The share commitment it is the first payment of ('' = none). */
    commitmentId: z.string(),
    rejectReason: z.string(),
    /** Proof of payment the member attached. */
    proof: z.array(fileRefSchema),
  })
  .meta({ id: 'SharePayment' });
export type SharePaymentDto = z.infer<typeof SharePaymentDto>;

export const BalanceDto = z
  .object({
    shareValue: z.number(),
    shares: z.number(),
    /** shares × share value. */
    due: z.number(),
    /** Verified payments only. */
    paid: z.number(),
    awaitingAmount: z.number(),
    awaitingShares: z.number(),
    outstanding: z.number(),
    openOffer: ShareOfferDto.nullable(),
    /** Installments of the shares bought, in date order (null before any purchase). */
    plan: z
      .object({
        installments: z.number(),
        firstDue: z.string(),
        due: z.array(
          z.object({
            /** The purchase (its first payment's reference). */
            reference: z.string(),
            number: z.number(),
            of: z.number(),
            date: z.string(),
            amount: z.number(),
            status: z.enum(['Paid', 'Awaiting verification', 'Due', 'Overdue']),
          }),
        ),
      })
      .nullable(),
    /** Due date of the earliest installment not paid in time ('' when none is late). */
    overdueSince: z.string(),
    /** When the member is deactivated if the arrears are not paid ('' when not overdue). */
    deactivationOn: z.string(),
    /** When the member was first warned about these arrears ('' before any warning). */
    warnedAt: z.string(),
  })
  .meta({ id: 'ShareBalance' });

export const PayoutDto = recordMetaSchema
  .extend({
    member: z.string(),
    reason: z.string(),
    shares: z.number(),
    capital: z.number(),
    profit: z.number(),
    total: z.number(),
    date: z.string(),
    status: z.enum(PAYOUT_STATUSES),
    decidedBy: z.string(),
    decidedAt: z.string(),
    /** Why it was rejected, or the Board's note on approval. */
    decisionReason: z.string(),
    /** When the member collects the refund (ISO), set on approval. */
    refundAt: z.string(),
    paidBy: z.string(),
    paidAt: z.string(),
    losses: z.number(),
    otherDividends: z.number(),
    documents: z.array(fileRefSchema),
    payMethod: z.string(),
    payReference: z.string(),
    paidOn: z.string(),
  })
  .meta({ id: 'SharePayout' });

export const PayoutEstimateDto = z
  .object({
    member: z.string(),
    shares: z.number(),
    /** Share capital paid (verified). */
    capital: z.number(),
    /** Share of the last validated profit, by shares held. */
    profit: z.number(),
    /** Share of the last validated loss. */
    losses: z.number(),
    /** Approved dividends not paid yet. */
    otherDividends: z.number(),
    total: z.number(),
    basis: z.string().describe('How the profit share was calculated'),
  })
  .meta({ id: 'PayoutEstimate' });

export const DividendDto = z
  .object({
    year: z.number(),
    /** Validated net profit of the year (whole cooperative). */
    profit: z.number(),
    /** Part of the profit shared out, e.g. 0.3. */
    poolRate: z.number(),
    pool: z.number(),
    /** Shares the member held at the end of the year. */
    myShares: z.number(),
    totalShares: z.number(),
    myDividend: z.number(),
    /**
     * Declared: the year is over and its profit validated; Provisional: the year is running or not fully
     * covered; Approved and Paid: the Board approved the year's dividends (they replace the estimate).
     */
    status: z.enum(['Declared', 'Provisional', 'No profit', 'Approved', 'Paid']),
    /** Profit statements the year's profit comes from. */
    periods: z.array(z.string()),
    /** The day it was paid; '' until then. */
    paidOn: z.string(),
  })
  .meta({ id: 'Dividend' });
