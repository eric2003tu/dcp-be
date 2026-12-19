import { z } from 'zod';
import { isoDay } from '../../common/schemas.js';

/** The least part of the profit a cooperative shares out (percent). */
export const MIN_DIVIDEND_RATE = 30;
export const DIVIDEND_STATUSES = ['Calculated', 'Approved', 'Rejected', 'Paid'] as const;

const year = z.coerce.number().int().min(2000, 'Enter the year.').max(2100, 'Enter the year.');
/** The year in the path. */
export const yearParam = year;

export const CalculateDividendsDto = z
  .object({
    year: z.number().int().min(2000, 'Enter the year.').max(2100, 'Enter the year.'),
    /** Percent of the year's validated profit. */
    rate: z
      .number()
      .min(MIN_DIVIDEND_RATE, `At least ${MIN_DIVIDEND_RATE}% of the profit is shared.`)
      .max(100, 'At most 100% of the profit.')
      .default(MIN_DIVIDEND_RATE),
  })
  .meta({ id: 'CalculateDividends' });
export type CalculateDividendsDto = z.infer<typeof CalculateDividendsDto>;

export const DecideDividendsDto = z
  .object({
    decision: z.enum(['approve', 'reject'], 'Choose approve or reject.'),
    /** Required to approve: the General Assembly's resolution, e.g. GA-2027-03. */
    gaResolution: z.string().trim().max(120).default(''),
    /** Required to reject (5 characters or more). */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'DecideDividends' });
export type DecideDividendsDto = z.infer<typeof DecideDividendsDto>;

export const PayDividendsDto = z
  .object({
    paidOn: isoDay,
    method: z.enum(['Bank transfer', 'Mobile money', 'Cheque', 'Cash'], 'Choose how it was paid.'),
    /** Bank slip, batch or cash book reference. */
    reference: z.string().trim().min(3, 'Enter the payment reference.').max(120),
  })
  .meta({ id: 'PayDividends' });
export type PayDividendsDto = z.infer<typeof PayDividendsDto>;

export const DividendQueryDto = z.object({ year: year.optional() });
export type DividendQueryDto = z.infer<typeof DividendQueryDto>;

export const DividendYearDto = z
  .object({
    cooperativeId: z.string(),
    cooperative: z.string(),
    year: z.number(),
    profitRwf: z.number(),
    ratePercent: z.number(),
    distributedRwf: z.number(),
    rule: z.string(),
    /** Validated profit statements the year's profit comes from. */
    periods: z.array(z.string()),
    status: z.enum(DIVIDEND_STATUSES),
    calculatedBy: z.string(),
    calculatedAt: z.string(),
    decidedBy: z.string(),
    decidedAt: z.string(),
    gaResolution: z.string(),
    reason: z.string(),
    paidBy: z.string(),
    paidOn: z.string(),
    payMethod: z.string(),
    payReference: z.string(),
    /** Your own row for members; every member for leaders, the Accountant and RCA. */
    members: z.array(
      z.object({
        member: z.string(),
        paidShares: z.number(),
        amountRwf: z.number(),
        /** The return of shares that already paid it, if the member left first. */
        settledWith: z.string(),
      }),
    ),
  })
  .meta({ id: 'DividendYear' });
export type DividendYearDto = z.infer<typeof DividendYearDto>;
