import { z } from 'zod';
import { isoDay, positiveMoney, recordMetaSchema } from '../../common/schemas.js';
import { CONSOLIDATION_KINDS, TAX_BASES } from '../consolidation.js';

// ── Consolidated plans, harvests and sales ─────────────────────────────

export const ConsolidationQueryDto = z.object({ kind: z.enum(CONSOLIDATION_KINDS) });
export type ConsolidationQueryDto = z.infer<typeof ConsolidationQueryDto>;

export const ConsolidateDto = z
  .object({
    kind: z.enum(CONSOLIDATION_KINDS),
    season: z.string().trim().min(1, 'Choose the season to consolidate.').max(120),
  })
  .meta({ id: 'Consolidate' });
export type ConsolidateDto = z.infer<typeof ConsolidateDto>;

export const CONSOLIDATION_STEPS = ['verify', 'approve', 'return'] as const;
export type ConsolidationStep = (typeof CONSOLIDATION_STEPS)[number];

/** The reason of a step; required to send a record back or to refuse it. */
export const StepReasonDto = z.object({ reason: z.string().trim().max(1000).default('') }).meta({ id: 'StepReason' });
export type StepReasonDto = z.infer<typeof StepReasonDto>;

const planFigures = { area: z.number(), target: z.number(), cost: z.number(), income: z.number() };
export const SeasonPlanDto = z
  .object({
    id: z.string(),
    season: z.string(),
    plans: z.number(),
    members: z.number(),
    ...planFigures,
    lines: z.array(z.object({ product: z.string(), valueChain: z.string(), plans: z.number(), members: z.number(), ...planFigures })),
    /** One per member; empty without `production.plan.details`. */
    entries: z.array(
      z.object({
        subId: z.string(),
        member: z.string(),
        records: z.array(z.object({ id: z.string(), product: z.string(), valueChain: z.string(), area: z.number(), target: z.number() })),
        ...planFigures,
      }),
    ),
  })
  .meta({ id: 'SeasonPlan' });

const harvestFigures = { quantity: z.number(), damaged: z.number(), food: z.number(), seeds: z.number(), sales: z.number() };
export const SeasonHarvestDto = z
  .object({
    id: z.string(),
    season: z.string(),
    plans: z.number(),
    members: z.number(),
    /** Batches left out because their plan's harvest is not complete. */
    inProgress: z.number(),
    ...harvestFigures,
    lines: z.array(z.object({ product: z.string(), valueChain: z.string(), ...harvestFigures })),
    grades: z.array(z.object({ grade: z.string(), quantity: z.number() })),
    entries: z.array(z.object({ subId: z.string(), member: z.string(), records: z.array(z.string()), ...harvestFigures })),
  })
  .meta({ id: 'SeasonHarvest' });

const saleFigures = { quantity: z.number(), amount: z.number(), paid: z.number(), unpaid: z.number(), tax: z.number() };
export const SeasonSalesDto = z
  .object({
    id: z.string(),
    season: z.string(),
    /** Approved sales added up, and the ones still waiting. */
    sales: z.number(),
    waiting: z.number(),
    ...saleFigures,
    lines: z.array(z.object({ product: z.string(), valueChain: z.string(), ...saleFigures })),
    entries: z.array(z.object({ subId: z.string(), member: z.string(), sales: z.number(), ...saleFigures })),
  })
  .meta({ id: 'SeasonSales' });

export const ConsolidationDto = z
  .object({
    /** The season's number in its cooperative, e.g. CP-SEASON-A-2027. */
    id: z.string(),
    cooperativeId: z.string(),
    cooperative: z.string(),
    kind: z.enum(CONSOLIDATION_KINDS),
    season: z.string(),
    status: z.enum(['Consolidated', 'Verified', 'Approved', 'Returned']),
    consolidatedBy: z.string(),
    verifiedBy: z.string(),
    approvedBy: z.string(),
    reason: z.string(),
    updatedAt: z.string(),
    /** The figures fixed when staff consolidated the season. */
    record: z.union([SeasonPlanDto, SeasonHarvestDto, SeasonSalesDto]),
  })
  .meta({ id: 'Consolidation' });

// ── Taxes on sales ─────────────────────────────────────────────────────

export const SaveSaleTaxTypeDto = z
  .object({
    name: z.string().trim().min(2, 'Enter the name of the tax.').max(80),
    /** RWF for each unit sold, or a percentage of the price of the quantity sold. */
    basis: z.enum(TAX_BASES),
    rate: z.number().positive('Enter a rate above 0.').max(1e9),
    status: z.enum(['Active', 'Inactive']).default('Active'),
  })
  .refine((body) => body.basis !== 'Percent of price' || body.rate <= 100, { path: ['rate'], message: 'At most 100%.' })
  .meta({ id: 'SaveSaleTaxType' });
export type SaveSaleTaxTypeDto = z.infer<typeof SaveSaleTaxTypeDto>;

export const SaleTaxTypeDto = z
  .object({ id: z.string(), name: z.string(), basis: z.enum(TAX_BASES), rate: z.number(), status: z.enum(['Active', 'Inactive']) })
  .meta({ id: 'SaleTaxType' });

// ── Production contributions ───────────────────────────────────────────

export const CONTRIBUTION_STATUSES = ['Recorded', 'Verified', 'Approved', 'Returned', 'Rejected'] as const;
export type ContributionStatus = (typeof CONTRIBUTION_STATUSES)[number];
export const CONTRIBUTION_STEPS = ['verify', 'approve', 'return', 'reject'] as const;
export type ContributionStep = (typeof CONTRIBUTION_STEPS)[number];

export const SaveContributionDto = z
  .object({
    /** Member ID of an active member of the cooperative. */
    memberNumber: z.string().trim().min(1, 'Enter the Member ID.').max(40),
    /** A season, or the period it covers. */
    season: z.string().trim().min(1, 'Choose the season.').max(120),
    productId: z.string().trim().min(1, 'Choose the product and its variety.'),
    date: isoDay,
    quantity: z.number().positive('Enter the quantity contributed.').max(1e12),
    /** RWF per unit. */
    price: positiveMoney,
    grade: z.string().trim().min(1, 'Choose the grade.').max(40),
  })
  .meta({ id: 'SaveContribution' });
export type SaveContributionDto = z.infer<typeof SaveContributionDto>;

export const ContributionDto = recordMetaSchema
  .extend({
    member: z.string(),
    memberNumber: z.string(),
    phone: z.string(),
    season: z.string(),
    cluster: z.string(),
    valueChain: z.string(),
    category: z.string(),
    productId: z.string(),
    product: z.string(),
    variety: z.string(),
    unit: z.string(),
    date: z.string(),
    quantity: z.number(),
    price: z.number(),
    /** quantity × price, RWF. */
    value: z.number(),
    grade: z.string(),
    status: z.enum(CONTRIBUTION_STATUSES),
    verifiedBy: z.string(),
    approvedBy: z.string(),
    reason: z.string(),
  })
  .meta({ id: 'ProductionContribution' });
