import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, money, positiveMoney, recordMetaSchema } from '../../common/schemas.js';

export const INCOME_CATEGORIES = [
  'Product sales',
  'Share capital',
  'Membership fees',
  'Grants',
  'Loans received',
  'Other income',
] as const;
export const EXPENSE_CATEGORIES = [
  'Purchases from members',
  'Salaries',
  'Utilities',
  'Transport',
  'Maintenance',
  'Loan repayment',
  'Capital returned',
  'Other expenses',
] as const;
export const PAY_METHODS = ['Bank transfer', 'Mobile money', 'Cheque', 'Cash'] as const;

// ── Bank accounts ──────────────────────────────────────────────────────

export const SaveBankAccountDto = z
  .object({
    bank: z.string().trim().min(2, 'Enter the bank.').max(120),
    accountName: z.string().trim().min(3, "Enter the account name as on the bank's records.").max(200),
    number: z
      .string()
      .transform((value) => value.replace(/\s+/g, ''))
      .refine((value) => /^[0-9-]{6,24}$/.test(value), 'Enter the account number (digits).'),
    purpose: z.string().trim().min(3, 'Say what the account is for.').max(120),
    openingBalance: money,
    openingDate: isoDay,
    /** At least two Board members who sign for the account. */
    signatories: z.array(z.string().trim().min(1)).min(2, 'Choose at least two Board signatories.').max(10),
    /** For a new account added by the System Administrator: the cooperative it belongs to. */
    cooperativeId: z.string().trim().max(120).default(''),
  })
  .meta({ id: 'SaveBankAccount' });
export type SaveBankAccountDto = z.infer<typeof SaveBankAccountDto>;

export const BankAccountStatusDto = z
  .object({
    next: z.enum(['Active', 'Frozen', 'Closed']),
    reason: z.string().trim().min(5, 'Give the reason.').max(1000),
  })
  .meta({ id: 'BankAccountStatus' });
export type BankAccountStatusDto = z.infer<typeof BankAccountStatusDto>;

/** Every state of a bank account: money moves only on an active one. */
export const ACCOUNT_STATUSES = ['Pending approval', 'Active', 'Frozen', 'Closed', 'Rejected'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** The Chairperson approves the account with its signatories, or rejects it with a reason. */
export const DecideAccountDto = z
  .object({
    decision: z.enum(['approve', 'reject'], 'Choose approve or reject.'),
    /** Required to reject (5 characters or more). */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'DecideBankAccount' });
export type DecideAccountDto = z.infer<typeof DecideAccountDto>;

export const BankAccountDto = recordMetaSchema
  .extend({
    bank: z.string(),
    accountName: z.string(),
    /** Masked (last 4 digits) for roles that do not set bank accounts. */
    number: z.string(),
    purpose: z.string(),
    currency: z.literal('RWF'),
    openingBalance: z.number(),
    openingDate: z.string(),
    signatories: z.array(z.string()),
    status: z.enum(ACCOUNT_STATUSES),
    statusReason: z.string(),
    approvedBy: z.string(),
    approvedAt: z.string(),
    /** Opening balance plus validated movements. */
    balance: z.number(),
  })
  .meta({ id: 'BankAccount' });

// ── Transactions and transfers ─────────────────────────────────────────

export const SaveTransactionDto = z
  .object({
    type: z.enum(['Income', 'Expense']),
    accountId: z.string().trim().min(1, 'Choose the account.'),
    category: z.string().trim().min(1, 'Choose the category.'),
    description: z.string().trim().min(3, 'Describe the transaction.').max(500),
    /** Who paid the cooperative, or who was paid. */
    party: z.string().trim().min(2, 'Who paid, or who was paid?').max(200),
    amount: positiveMoney,
    date: isoDay,
    method: z.enum(PAY_METHODS, 'Choose how it was paid.'),
    /** Receipt, invoice or bank slip (ids from POST /files). */
    files: filesInput,
  })
  .refine(
    (body) => ((body.type === 'Income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES) as readonly string[]).includes(body.category),
    { path: ['category'], message: 'Choose the category.' },
  )
  .meta({ id: 'SaveTransaction' });
export type SaveTransactionDto = z.infer<typeof SaveTransactionDto>;

export const ReviewTransactionDto = z
  .object({
    decision: z.enum(['validate', 'return', 'reject']),
    /** Required to return or reject. */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'ReviewTransaction' });
export type ReviewTransactionDto = z.infer<typeof ReviewTransactionDto>;

/** Authorise an expense before it is paid, or reject it with a reason. */
export const AuthoriseExpenseDto = z
  .object({
    decision: z.enum(['authorise', 'reject'], 'Choose authorise or reject.'),
    /** Required to reject (5 characters or more); a note otherwise. */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'AuthoriseExpense' });
export type AuthoriseExpenseDto = z.infer<typeof AuthoriseExpenseDto>;

export const FinanceSettingsDto = z
  .object({
    /** Expenses above this amount are authorised by the Board Chairperson. */
    expenseApprovalLimitRwf: z.number(),
    /** The Board resolution that set it; '' for the starting limit. */
    resolution: z.string(),
    setBy: z.string(),
    setAt: z.string(),
  })
  .meta({ id: 'FinanceSettings' });

export const SaveFinanceSettingsDto = z
  .object({
    expenseApprovalLimitRwf: money,
    resolution: z.string().trim().min(3, 'Enter the Board resolution.').max(120),
  })
  .meta({ id: 'SaveFinanceSettings' });
export type SaveFinanceSettingsDto = z.infer<typeof SaveFinanceSettingsDto>;

export const ReverseTransactionDto = z
  .object({ reason: z.string().trim().min(5, 'Give the reason for the reversal.').max(1000) })
  .meta({ id: 'ReverseTransaction' });
export type ReverseTransactionDto = z.infer<typeof ReverseTransactionDto>;

export const RequestTransferDto = z
  .object({
    fromAccountId: z.string().min(1),
    toAccountId: z.string().min(1),
    amount: positiveMoney,
    reason: z.string().trim().min(5, 'Give the reason for the transfer.').max(1000),
  })
  .refine((body) => body.fromAccountId !== body.toAccountId, { path: ['toAccountId'], message: 'Choose two different accounts.' })
  .meta({ id: 'RequestTransfer' });
export type RequestTransferDto = z.infer<typeof RequestTransferDto>;

export const DecideTransferDto = z
  .object({
    decision: z.enum(['approve', 'reject']),
    /** Required to reject. */
    note: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'DecideTransfer' });
export type DecideTransferDto = z.infer<typeof DecideTransferDto>;

export const TransactionDto = recordMetaSchema
  .extend({
    reference: z.string(),
    accountId: z.string(),
    type: z.enum(['Income', 'Expense', 'Transfer in', 'Transfer out', 'Reversal']),
    /** +1 money in, −1 money out. */
    direction: z.union([z.literal(1), z.literal(-1)]),
    category: z.string(),
    description: z.string(),
    party: z.string(),
    amount: z.number(),
    date: z.string(),
    method: z.string(),
    files: z.array(fileRefSchema),
    status: z.enum(['Pending validation', 'Validated', 'Returned', 'Rejected', 'Reversed']),
    recordedBy: z.string(),
    /** Expenses: who authorised the payment; '' until then. */
    authorisedBy: z.string(),
    authorisedAt: z.string(),
    authorisationNote: z.string(),
    /** Who authorises it, while it waits for that: the Manager up to the limit, the Chairperson above it. */
    authoriser: z.enum(['', 'Manager', 'Chairperson']),
    validatedBy: z.string(),
    reason: z.string(),
    reversalOf: z.string(),
    transferId: z.string(),
  })
  .meta({ id: 'Transaction' });

export const TransferDto = recordMetaSchema
  .extend({
    reference: z.string(),
    fromAccountId: z.string(),
    toAccountId: z.string(),
    amount: z.number(),
    reason: z.string(),
    status: z.enum(['Pending approval', 'Approved', 'Rejected']),
    requestedBy: z.string(),
    decidedBy: z.string(),
    decisionNote: z.string(),
  })
  .meta({ id: 'Transfer' });

export const FinanceDto = z
  .object({
    accounts: z.array(BankAccountDto),
    transactions: z.array(TransactionDto),
    transfers: z.array(TransferDto),
  })
  .meta({ id: 'Finance' });

export const TransactionQueryDto = z.object({
  accountId: z.string().optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
  status: z.string().optional(),
});
export type TransactionQueryDto = z.infer<typeof TransactionQueryDto>;
