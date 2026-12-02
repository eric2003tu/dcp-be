import { z } from 'zod';
import { fileRefSchema, isoDay, positiveMoney, recordMetaSchema } from '../../common/schemas.js';

export const ASSET_CATEGORIES = ['Buildings', 'Equipment', 'Vehicles', 'Land', 'Furniture', 'Livestock', 'Other'] as const;
export const DEPRECIATION_METHODS = ['Straight line', 'Reducing balance'] as const;
export const DIRECTIONS = ['Owed by the cooperative', 'Owed to the cooperative'] as const;
export const LIABILITY_KINDS = ['Loan', 'Supplier', 'Member', 'Other'] as const;

// ── Assets ─────────────────────────────────────────────────────────────

export const SaveAssetDto = z
  .object({
    name: z.string().trim().min(2, 'Name the asset.').max(160),
    category: z.enum(ASSET_CATEGORIES),
    acquired: isoDay,
    /** Where it is and who looks after it. */
    custodian: z.string().trim().min(2).max(160),
    cost: positiveMoney,
    method: z.enum(DEPRECIATION_METHODS).default('Straight line'),
    /** Yearly depreciation rate in percent (0 for land). */
    rate: z.number().min(0).max(100),
    status: z.enum(['Active', 'Inactive', 'Disposed']).default('Active'),
    statusReason: z.string().trim().max(500).default(''),
  })
  .meta({ id: 'SaveAsset' });
export type SaveAssetDto = z.infer<typeof SaveAssetDto>;

export const DepreciateDto = z
  .object({ year: z.number().int().min(1990).max(2100) })
  .meta({ id: 'Depreciate' });
export type DepreciateDto = z.infer<typeof DepreciateDto>;

export const AssetDto = recordMetaSchema
  .extend({
    /** Asset tag, e.g. AS-014. */
    tag: z.string(),
    asset: z.string(),
    category: z.string(),
    acquired: z.string(),
    custodian: z.string(),
    cost: z.number(),
    method: z.string(),
    rate: z.number(),
    /** Cost minus the depreciation recorded. */
    bookValue: z.number(),
    status: z.enum(['Active', 'Inactive', 'Disposed']),
    statusReason: z.string(),
  })
  .meta({ id: 'Asset' });

export const DepreciationDto = z
  .object({
    id: z.string(),
    assetId: z.string(),
    asset: z.string(),
    year: z.number(),
    method: z.string(),
    rate: z.number(),
    charge: z.number(),
    bookValue: z.number(),
    recordedBy: z.string(),
    recordedAt: z.string(),
  })
  .meta({ id: 'Depreciation' });

// ── Liabilities and loans ──────────────────────────────────────────────

export const SaveLiabilityDto = z
  .object({
    party: z.string().trim().min(2, 'Name the lender, supplier or member.').max(200),
    direction: z.enum(DIRECTIONS),
    kind: z.enum(LIABILITY_KINDS).default('Loan'),
    description: z.string().trim().max(1000).default(''),
    principal: positiveMoney,
    /** Yearly interest rate in percent. */
    rate: z.number().min(0).max(100).default(0),
    startDate: isoDay,
    maturity: isoDay,
  })
  .refine((body) => body.maturity >= body.startDate, { path: ['maturity'], message: 'Matures on or after the start.' })
  .meta({ id: 'SaveLiability' });
export type SaveLiabilityDto = z.infer<typeof SaveLiabilityDto>;

export const GeneratePlanDto = z
  .object({
    /** Number of monthly installments. */
    installments: z.number().int().min(1).max(360),
    firstDue: isoDay,
  })
  .meta({ id: 'GenerateLoanPlan' });
export type GeneratePlanDto = z.infer<typeof GeneratePlanDto>;

export const PayInstallmentDto = z
  .object({
    paidOn: isoDay,
    /** An uploaded proof of payment (id from POST /files)… */
    fileId: z.uuid().optional(),
    /** …or the reference of the bank transfer or receipt. */
    reference: z.string().trim().max(120).default(''),
  })
  .refine((body) => Boolean(body.fileId) || body.reference.length >= 3, {
    path: ['reference'],
    message: 'Attach the proof of payment or enter its reference.',
  })
  .meta({ id: 'PayLoanInstallment' });
export type PayInstallmentDto = z.infer<typeof PayInstallmentDto>;

export const InstallmentDto = z.object({
  number: z.number(),
  of: z.number(),
  /** "9 of 24". */
  installment: z.string(),
  due: z.string(),
  amount: z.number(),
  principal: z.number(),
  interest: z.number(),
  status: z.enum(['Due', 'Paid']),
  paidOn: z.string(),
  /** A file reference or a typed reference. */
  proof: z.union([fileRefSchema, z.string()]).nullable(),
  markedBy: z.string(),
  overdue: z.boolean(),
});

export const LiabilityDto = recordMetaSchema
  .extend({
    reference: z.string(),
    party: z.string(),
    direction: z.enum(DIRECTIONS),
    kind: z.string(),
    description: z.string(),
    principal: z.number(),
    rate: z.number(),
    startDate: z.string(),
    maturity: z.string(),
    /** Principal minus the principal of paid installments. */
    outstanding: z.number(),
    status: z.enum(['Active', 'Settled']),
    installments: z.array(InstallmentDto),
  })
  .meta({ id: 'Liability' });
