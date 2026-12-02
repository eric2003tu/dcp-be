import { z } from 'zod';
import { isoDay, money, recordMetaSchema } from '../../common/schemas.js';

export const GRADES = ['Grade A', 'Grade B', 'Grade C'] as const;
export const SALE_PAYMENTS = ['Unpaid', 'Mobile money', 'Bank transfer', 'Cash'] as const;
export const RECORD_KINDS = ['plan', 'harvest', 'sale'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

const positive = (label: string) => z.number().positive(`Enter the ${label}.`).max(1e12);

export const SavePlanDto = z
  .object({
    /** The producer; roles that act only on their own records always plan for themselves. */
    member: z.string().trim().max(120).default(''),
    season: z.string().trim().min(1, 'Choose an open season.'),
    productId: z.string().trim().min(1, 'Choose an active product.'),
    /** Hectares. */
    area: positive('area in hectares'),
    /** Target in kg. */
    planned: positive('target in kg'),
  })
  .meta({ id: 'SavePlan' });
export type SavePlanDto = z.infer<typeof SavePlanDto>;

export const SaveHarvestDto = z
  .object({
    member: z.string().trim().max(120).default(''),
    /** A validated production plan of the producer. */
    planId: z.string().trim().min(1, 'Choose a validated production plan.'),
    date: isoDay,
    batch: z.string().trim().min(1, 'Enter the batch number.').max(60),
    grade: z.string().trim().max(40).default(''),
    /** Weighed, in kg. */
    quantity: positive('weighed quantity'),
    /** Rejected, in kg. */
    loss: z.number().min(0).default(0),
    /** Mark the harvest complete: it goes for validation and can no longer be changed. */
    complete: z.boolean().default(false),
  })
  .refine((body) => body.loss <= body.quantity, { path: ['loss'], message: 'Rejected kilograms cannot exceed the quantity.' })
  .meta({ id: 'SaveHarvest' });
export type SaveHarvestDto = z.infer<typeof SaveHarvestDto>;

export const SaveSaleDto = z
  .object({
    member: z.string().trim().max(120).default(''),
    productId: z.string().trim().min(1, 'Choose the product.'),
    date: isoDay,
    buyer: z.string().trim().min(2, 'Enter the buyer.').max(160),
    /** kg; at most the producer's validated stock. */
    quantity: positive('quantity in kg'),
    /** Unit price in RWF. */
    price: money.refine((value) => value > 0, 'Enter the unit price.'),
    payment: z.enum(SALE_PAYMENTS).default('Unpaid'),
  })
  .meta({ id: 'SaveSale' });
export type SaveSaleDto = z.infer<typeof SaveSaleDto>;

export const CancelRecordDto = z
  .object({ reason: z.string().trim().min(5, 'Give the reason for cancelling.').max(1000) })
  .meta({ id: 'CancelRecord' });
export type CancelRecordDto = z.infer<typeof CancelRecordDto>;

export const ReviewRecordDto = z
  .object({
    decision: z.enum(['validate', 'return']),
    /** Required to return: what must be corrected. */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'ReviewRecord' });
export type ReviewRecordDto = z.infer<typeof ReviewRecordDto>;

export const StockQueryDto = z.object({ member: z.string().trim().min(1), productId: z.string().trim().min(1) });
export type StockQueryDto = z.infer<typeof StockQueryDto>;

const review = { status: z.string(), reviewedBy: z.string(), reason: z.string() };

export const PlanDto = recordMetaSchema
  .extend({
    member: z.string(),
    season: z.string(),
    productId: z.string(),
    product: z.string(),
    valueChain: z.string(),
    area: z.number(),
    planned: z.number(),
    /** Validated net harvest recorded against the plan, kg. */
    harvested: z.number(),
    ...review,
    status: z.enum(['Pending validation', 'Validated', 'Returned', 'Cancelled']),
  })
  .meta({ id: 'ProductionPlan' });

export const HarvestDto = recordMetaSchema
  .extend({
    member: z.string(),
    planId: z.string(),
    productId: z.string(),
    product: z.string(),
    date: z.string(),
    batch: z.string(),
    grade: z.string(),
    quantity: z.number(),
    loss: z.number(),
    net: z.number(),
    ...review,
    status: z.enum(['In progress', 'Pending validation', 'Validated', 'Returned', 'Cancelled']),
  })
  .meta({ id: 'Harvest' });

export const SaleDto = recordMetaSchema
  .extend({
    member: z.string(),
    productId: z.string(),
    product: z.string(),
    date: z.string(),
    buyer: z.string(),
    quantity: z.number(),
    price: z.number(),
    amount: z.number(),
    payment: z.string(),
    ...review,
    status: z.enum(['Pending validation', 'Validated', 'Returned', 'Cancelled']),
  })
  .meta({ id: 'Sale' });

export const ProductionDashboardDto = z
  .object({
    planned: z.number(),
    harvested: z.number(),
    loss: z.number(),
    sold: z.number(),
    salesValue: z.number(),
    pendingValidation: z.object({ plans: z.number(), harvests: z.number(), sales: z.number() }),
    byValueChain: z.array(z.object({ name: z.string(), planned: z.number(), harvested: z.number() })),
    bySeason: z.array(z.object({ season: z.string(), planned: z.number(), harvested: z.number() })),
    /** Individual production: plan against harvest per producer. */
    byMember: z.array(z.object({ member: z.string(), planned: z.number(), harvested: z.number(), sold: z.number() })),
  })
  .meta({ id: 'ProductionDashboard' });
