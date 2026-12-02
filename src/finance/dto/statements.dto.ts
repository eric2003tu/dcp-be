import { z } from 'zod';
import { isoDay, money, recordMetaSchema } from '../../common/schemas.js';

export const STATEMENT_STATUSES = ['Pending validation', 'Validated', 'Returned'] as const;

export const ReviewStatementDto = z
  .object({
    decision: z.enum(['validate', 'return']),
    /** Required to return. */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'ReviewStatement' });
export type ReviewStatementDto = z.infer<typeof ReviewStatementDto>;

// ── Profit ─────────────────────────────────────────────────────────────

export const CalculateProfitDto = z
  .object({
    /** e.g. "2026 Q4". */
    period: z.string().trim().min(2).max(60),
    from: isoDay,
    to: isoDay,
    /** One account, or empty for the whole cooperative. */
    accountId: z.string().trim().default(''),
  })
  .refine((body) => body.to >= body.from, { path: ['to'], message: 'Ends on or after the start.' })
  .meta({ id: 'CalculateProfit' });
export type CalculateProfitDto = z.infer<typeof CalculateProfitDto>;

export const ProfitDto = recordMetaSchema
  .extend({
    period: z.string(),
    from: z.string(),
    to: z.string(),
    accountId: z.string(),
    income: z.number(),
    expenses: z.number(),
    profit: z.number(),
    status: z.enum(STATEMENT_STATUSES),
    calculatedBy: z.string(),
    validatedBy: z.string(),
    reason: z.string(),
  })
  .meta({ id: 'ProfitStatement' });

// ── Balance sheet ──────────────────────────────────────────────────────

export const SECTIONS = ['Assets', 'Liabilities', 'Equity'] as const;
export const BalanceLineDto = z.object({
  section: z.enum(SECTIONS),
  item: z.string().trim().min(2).max(160),
  amount: money,
});

export const SaveBalanceSheetDto = z
  .object({
    asOf: isoDay,
    lines: z.array(BalanceLineDto).min(1, 'Add the lines of the balance sheet.').max(200),
  })
  .meta({ id: 'SaveBalanceSheet' });
export type SaveBalanceSheetDto = z.infer<typeof SaveBalanceSheetDto>;

export const BalanceSheetDto = recordMetaSchema
  .extend({
    asOf: z.string(),
    lines: z.array(BalanceLineDto),
    totals: z.object({ assets: z.number(), liabilities: z.number(), equity: z.number(), balanced: z.boolean() }),
    status: z.enum(STATEMENT_STATUSES),
    recordedBy: z.string(),
    validatedBy: z.string(),
    reason: z.string(),
  })
  .meta({ id: 'BalanceSheet' });

export const SuggestionQueryDto = z.object({ asOf: isoDay });

// ── Ledger ─────────────────────────────────────────────────────────────

export const SaveLedgerEntryDto = z
  .object({
    date: isoDay,
    entry: z.string().trim().min(3, 'Describe the entry.').max(300),
    debit: money.default(0),
    credit: money.default(0),
  })
  .refine((body) => body.debit > 0 !== body.credit > 0, { path: ['debit'], message: 'Enter a debit or a credit (one of them).' })
  .meta({ id: 'SaveLedgerEntry' });
export type SaveLedgerEntryDto = z.infer<typeof SaveLedgerEntryDto>;

export const LedgerEntryDto = recordMetaSchema
  .extend({
    date: z.string(),
    entry: z.string(),
    debit: z.number(),
    credit: z.number(),
    /** Running balance of validated entries (cash book: a debit adds, a credit subtracts). */
    balance: z.number(),
    status: z.enum(STATEMENT_STATUSES),
    recordedBy: z.string(),
    validatedBy: z.string(),
    reason: z.string(),
  })
  .meta({ id: 'LedgerEntry' });
