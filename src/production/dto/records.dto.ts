import { z } from 'zod';
import { fileRefSchema, isoDay, money, optionalDay, positiveMoney, recordMetaSchema, text } from '../../common/schemas.js';
import { PLAN_STATUSES } from '../plan-state.js';

export const GRADES = ['Grade A', 'Grade B', 'Grade C'] as const;
export const RECORD_KINDS = ['plan', 'harvest', 'sale'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

/** Whose land a plan is on. Yield on cooperative land belongs to the cooperative: members do not sell it. */
export const LAND_OWNERS = ['Member', 'Cooperative'] as const;
export type LandOwner = (typeof LAND_OWNERS)[number];

export const PAYMENT_STATUSES = ['Paid', 'Partially paid', 'Not paid', 'Pending'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_METHODS = ['Mobile money', 'Bank transfer', 'Cash'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** The single payment field of older clients: "Unpaid" or the method. */
export const SALE_PAYMENTS = ['Unpaid', ...PAYMENT_METHODS] as const;

/** A plan's land harvested in several batches, or all at once (which completes the harvest). */
export const HARVEST_MODES = ['Batches', 'Once'] as const;
export type HarvestMode = (typeof HARVEST_MODES)[number];

export const MARKET_STATUSES = ['Open', 'Sold', 'Withdrawn'] as const;

const positive = (label: string) => z.number().positive(`Enter the ${label}.`).max(1e12);
/** Kilograms kept back from a harvest. */
const kgKept = z.number().min(0, 'Zero or more.').max(1e12).default(0);

// ── Plans ──────────────────────────────────────────────────────────────

/** Uploaded proofs of payment for one line (ids from POST /files, or ids the line already has). */
const lineFiles = z.array(z.string().trim().min(1).max(64)).max(10, 'At most 10 proofs per line.').default([]);

export const PlanInputLineDto = z
  .object({
    /** Fertiliser, manure, seed, feed, fuel… */
    item: z.string().trim().min(1, 'Name the input.').max(120),
    unit: z.string().trim().min(1, 'Give the unit.').max(20).default('kg'),
    qty: positive('quantity'),
    /** RWF per unit. */
    unitPrice: money,
    fileIds: lineFiles,
  })
  .meta({ id: 'PlanInputLine' });
export type PlanInputLineDto = z.infer<typeof PlanInputLineDto>;

export const PlanLabourLineDto = z
  .object({
    /** Land preparation, planting, weeding, harvesting… */
    activity: z.string().trim().min(1, 'Name the activity.').max(120),
    people: z.number().int('Whole people.').positive('Enter the number of people.').max(100_000),
    days: positive('number of days').max(3660),
    /** RWF per person per day. */
    dailyRate: money,
    fileIds: lineFiles,
  })
  .meta({ id: 'PlanLabourLine' });
export type PlanLabourLineDto = z.infer<typeof PlanLabourLineDto>;

/** The fields of the plan's cluster (herd size, licence, vehicles…), by key: text or numbers. */
const planDetails = z
  .record(z.string().trim().min(1).max(60), z.union([z.string().trim().max(500), z.number().finite()]))
  .refine((value) => Object.keys(value).length <= 30, 'At most 30 details.')
  .default({});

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
    /** The plan's own dates, within the season; empty to follow the season. */
    start: optionalDay.default(''),
    end: optionalDay.default(''),
    landOwner: z.enum(LAND_OWNERS).default('Member'),
    inputs: z.array(PlanInputLineDto).max(50, 'At most 50 inputs.').default([]),
    labour: z.array(PlanLabourLineDto).max(50, 'At most 50 activities.').default([]),
    details: planDetails,
  })
  .refine((body) => !body.start || !body.end || body.start <= body.end, { path: ['end'], message: 'The plan ends after it starts.' })
  .meta({ id: 'SavePlan' });
export type SavePlanDto = z.infer<typeof SavePlanDto>;

// ── Harvests ───────────────────────────────────────────────────────────

export const SaveHarvestDto = z
  .object({
    member: z.string().trim().max(120).default(''),
    /** A closed production plan of the producer. */
    planId: z.string().trim().min(1, 'Choose a closed production plan.'),
    /** "Once": the whole plan in one record, which completes its harvest. */
    mode: z.enum(HARVEST_MODES).optional(),
    date: isoDay,
    batch: z.string().trim().min(1, 'Enter the batch number.').max(60),
    grade: z.string().trim().max(40).default(''),
    /** Land harvested in this batch, ha. All batches of a plan together cover at most its land. */
    area: positive('land harvested in hectares').max(1e6),
    /** Weighed, in kg. */
    quantity: positive('weighed quantity'),
    /** Rejected, in kg. */
    loss: z.number().min(0).default(0),
    /** Kept for food and for seeds, kg; left out to keep what the harvest has. */
    reservedFood: z.number().min(0, 'Zero or more.').max(1e12).optional(),
    reservedSeeds: z.number().min(0, 'Zero or more.').max(1e12).optional(),
    /**
     * Mark the plan's harvest complete: its batches go for validation, the
     * plan takes no more and none of them changes any more. Done by itself
     * when the batches cover the plan's land.
     */
    complete: z.boolean().default(false),
  })
  .refine((body) => body.loss <= body.quantity, { path: ['loss'], message: 'Rejected kilograms cannot exceed the quantity.' })
  .refine((body) => body.loss + (body.reservedFood ?? 0) + (body.reservedSeeds ?? 0) <= body.quantity, {
    path: ['reservedFood'],
    message: 'Damaged and kept together cannot be more than the harvest.',
  })
  .meta({ id: 'SaveHarvest' });
export type SaveHarvestDto = z.infer<typeof SaveHarvestDto>;

export const ReserveYieldDto = z
  .object({
    /** Kept for the household's food, kg. */
    food: kgKept,
    /** Kept as seed for the next season, kg. */
    seeds: kgKept,
    /** Given to the cooperative, as agreed with it, kg. */
    cooperative: kgKept,
  })
  .meta({ id: 'ReserveYield' });
export type ReserveYieldDto = z.infer<typeof ReserveYieldDto>;

// ── Sales ──────────────────────────────────────────────────────────────

const place = z.string().trim().min(1, 'Required.').max(80);
export const BuyerLocationDto = z
  .object({ province: place, district: place, sector: place, cell: place, village: place })
  .meta({ id: 'BuyerLocation' });
export type BuyerLocationDto = z.infer<typeof BuyerLocationDto>;

export const SaleTaxDto = z.object({ name: z.string(), amount: z.number() }).meta({ id: 'SaleTax' });

export const SaveSaleDto = z
  .object({
    member: z.string().trim().max(120).default(''),
    /** What is sold: a validated harvest, or an approved contribution. Exactly one of the two. */
    harvestId: z.string().trim().max(64).default(''),
    contributionId: z.string().trim().max(64).default(''),
    productId: z.string().trim().min(1, 'Choose the product.'),
    date: isoDay,
    buyer: z.string().trim().min(2, 'Enter the buyer.').max(160),
    buyerPhone: z
      .string()
      .trim()
      .regex(/^\+?[\d\s]{9,16}$/, 'Enter a telephone number, e.g. 0788 123 456.'),
    buyerLocation: BuyerLocationDto,
    /** kg; at most what is left of the harvest or contribution, and the producer's stock. */
    quantity: positive('quantity in kg'),
    /** Unit price in RWF. */
    price: money.refine((value) => value > 0, 'Enter the unit price.'),
    /** Paid | Partially paid | Not paid | Pending. Without it, derived from `payment`. */
    paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
    /** RWF received; the whole amount when paid, between zero and the amount when partially paid. */
    amountPaid: money.optional(),
    /** How it was paid; required when paid or partially paid. */
    paymentMethod: z.union([z.enum(PAYMENT_METHODS), z.literal('')]).optional(),
    /** Older clients: "Unpaid" or the method of a sale paid in full. */
    payment: z.enum(SALE_PAYMENTS).optional(),
  })
  .refine((body) => !body.harvestId || !body.contributionId, {
    path: ['contributionId'],
    message: 'Sell from a harvest or from a contribution, not both.',
  })
  .meta({ id: 'SaveSale' });
export type SaveSaleDto = z.infer<typeof SaveSaleDto>;

/** What the buyer paid: also on a validated sale (e.g. the balance of a partly paid one). */
export const SalePaymentDto = z
  .object({
    paymentStatus: z.enum(PAYMENT_STATUSES),
    amountPaid: money.optional(),
    paymentMethod: z.union([z.enum(PAYMENT_METHODS), z.literal('')]).optional(),
  })
  .meta({ id: 'SalePayment' });
export type SalePaymentDto = z.infer<typeof SalePaymentDto>;

/** The accountant or cashier confirms what the buyer paid, or sends the sale back. */
export const VerifySalePaymentDto = z
  .object({
    decision: z.enum(['confirmed', 'return']),
    /** RWF that really came in: must match the sale to confirm it. */
    amountReceived: money,
    /** Required to return. */
    comment: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'VerifySalePayment' });
export type VerifySalePaymentDto = z.infer<typeof VerifySalePaymentDto>;

// ── Shared steps ───────────────────────────────────────────────────────

export const ClosePlanDto = z
  .object({ reason: z.string().trim().min(5, 'Say why the plan closes before its last month.').max(1000) })
  .meta({ id: 'ClosePlan' });
export type ClosePlanDto = z.infer<typeof ClosePlanDto>;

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

// ── Market linkage ─────────────────────────────────────────────────────

export const SaveMarketOfferDto = z
  .object({
    /** The producer; roles that act only on their own records always offer their own yield. */
    member: z.string().trim().max(120).default(''),
    productId: z.string().trim().min(1, 'Choose the product.'),
    /** kg; at most the producer's stock not already offered. */
    quantity: positive('quantity in kg'),
    /** Asking price, RWF per kg. */
    price: positiveMoney,
    availableFrom: isoDay,
    location: text(160).default(''),
    /** How buyers reach the producer or the cooperative. */
    contact: text(160).default(''),
    note: text(1000).default(''),
  })
  .meta({ id: 'SaveMarketOffer' });
export type SaveMarketOfferDto = z.infer<typeof SaveMarketOfferDto>;

export const MarketOfferStatusDto = z
  .object({
    status: z.enum(['Sold', 'Withdrawn']),
    reason: text(1000).default(''),
  })
  .meta({ id: 'MarketOfferStatus' });
export type MarketOfferStatusDto = z.infer<typeof MarketOfferStatusDto>;

// ── Reports ────────────────────────────────────────────────────────────

const filter = z.string().trim().max(160).optional();
export const PlanReportQueryDto = z.object({ season: filter, cluster: filter, valueChain: filter, category: filter, crop: filter });
export type PlanReportQueryDto = z.infer<typeof PlanReportQueryDto>;

export const HarvestReportQueryDto = z.object({ season: filter, member: filter, productId: filter });
export type HarvestReportQueryDto = z.infer<typeof HarvestReportQueryDto>;

// ── Responses ──────────────────────────────────────────────────────────

const review = { status: z.string(), reviewedBy: z.string(), reason: z.string() };

const savedLine = { total: z.number(), fileIds: z.array(z.string()), files: z.array(fileRefSchema) };
export const PlanInputDto = z
  .object({ item: z.string(), unit: z.string(), qty: z.number(), unitPrice: z.number(), ...savedLine })
  .meta({ id: 'PlanInput' });
export const PlanLabourDto = z
  .object({ activity: z.string(), people: z.number(), days: z.number(), dailyRate: z.number(), ...savedLine })
  .meta({ id: 'PlanLabour' });

const totals = z.object({ inputs: z.number(), labour: z.number(), total: z.number() });

export const PlanDto = recordMetaSchema
  .extend({
    member: z.string(),
    season: z.string(),
    productId: z.string(),
    product: z.string(),
    cluster: z.string(),
    valueChain: z.string(),
    cropCategory: z.string(),
    area: z.number(),
    planned: z.number(),
    /** The plan's own dates ('' on older plans: the season's apply). */
    start: z.string(),
    end: z.string(),
    landOwner: z.enum(LAND_OWNERS),
    inputs: z.array(PlanInputDto),
    labour: z.array(PlanLabourDto),
    details: z.record(z.string(), z.union([z.string(), z.number()])),
    /** Computed by the server: inputs, labour and their sum, RWF. */
    totals,
    /** Validated net harvest recorded against the plan, kg. */
    harvested: z.number(),
    /** Land covered by the plan's batches (not cancelled), ha. */
    harvestedArea: z.number(),
    /** True once the plan's harvest was completed: it takes no more batches. */
    harvestComplete: z.boolean(),
    ...review,
    /** Open until the plan's last month is over (or someone closes it); harvests go on Closed plans. */
    status: z.enum(PLAN_STATUSES),
    /** When and by whom it closed ('DCS' when its months ended); '' while open. */
    closedAt: z.string(),
    closedBy: z.string(),
    closeReason: z.string(),
  })
  .meta({ id: 'ProductionPlan' });

const reserved = z.object({ food: z.number(), seeds: z.number(), cooperative: z.number(), total: z.number() });

export const HarvestDto = recordMetaSchema
  .extend({
    member: z.string(),
    planId: z.string(),
    productId: z.string(),
    product: z.string(),
    date: z.string(),
    batch: z.string(),
    mode: z.enum(HARVEST_MODES),
    grade: z.string(),
    /** Land harvested in this batch, ha (0 on batches recorded before it). */
    area: z.number(),
    quantity: z.number(),
    loss: z.number(),
    net: z.number(),
    /** Kept back for food, seeds and the cooperative, kg. */
    reserved,
    reservedBy: z.string(),
    reservedAt: z.string(),
    /** Net less what is kept back, kg. */
    availableForSale: z.number(),
    ...review,
    status: z.enum(['In progress', 'Pending validation', 'Validated', 'Returned', 'Cancelled']),
  })
  .meta({ id: 'Harvest' });

export const SaleDto = recordMetaSchema
  .extend({
    member: z.string(),
    productId: z.string(),
    product: z.string(),
    /** What was sold ('' on sales recorded before it was asked). */
    harvestId: z.string(),
    contributionId: z.string(),
    date: z.string(),
    buyer: z.string(),
    buyerPhone: z.string(),
    buyerLocation: BuyerLocationDto.nullable(),
    quantity: z.number(),
    price: z.number(),
    amount: z.number(),
    paymentStatus: z.enum(PAYMENT_STATUSES),
    amountPaid: z.number(),
    /** What the buyer still owes, RWF. */
    balance: z.number(),
    paymentMethod: z.union([z.enum(PAYMENT_METHODS), z.literal('')]),
    /** Older clients: "Unpaid" or the method. */
    payment: z.string(),
    /** The accountant or cashier who confirmed the payment, and when. */
    paymentVerifiedBy: z.string(),
    paymentVerifiedAt: z.string(),
    /** What they said about it, e.g. why the payment must be corrected. */
    paymentNote: z.string(),
    ...review,
    /** Supervisory Committee member who verified it; the Board approves only then. */
    verifiedBy: z.string(),
    /** Fixed when the sale is approved; absent before. */
    taxes: z.array(SaleTaxDto).optional(),
    status: z.enum(['Pending validation', 'Validated', 'Returned', 'Cancelled']),
  })
  .meta({ id: 'Sale' });

export const ReservedYieldDto = z
  .object({ message: z.string(), harvest: HarvestDto, availableForSale: z.number() })
  .meta({ id: 'ReservedYield' });

export const MarketOfferDto = recordMetaSchema
  .extend({
    member: z.string(),
    productId: z.string(),
    product: z.string(),
    quantity: z.number(),
    price: z.number(),
    /** quantity × price, RWF. */
    value: z.number(),
    availableFrom: z.string(),
    location: z.string(),
    contact: z.string(),
    note: z.string(),
    status: z.enum(MARKET_STATUSES),
    statusReason: z.string(),
  })
  .meta({ id: 'MarketOffer' });

export const UnsoldYieldDto = z
  .object({
    cooperativeId: z.string(),
    member: z.string(),
    productId: z.string(),
    product: z.string(),
    /** kg the producer can still sell (validated, own land, less kept back and sold). */
    stock: z.number(),
    /** kg in open offers. */
    offered: z.number(),
  })
  .meta({ id: 'UnsoldYield' });

/** A harvest with yield nobody bought yet, with the last price of the product. */
export const MarketLinkageDto = z
  .object({
    harvestId: z.string(),
    cooperativeId: z.string(),
    cooperative: z.string(),
    member: z.string(),
    crop: z.string(),
    /** For sale, sold and left, kg. */
    availableKg: z.number(),
    soldKg: z.number(),
    unsoldKg: z.number(),
    /** The last sale of the product in the cooperative, else the price its plan expected; 0 when unknown. */
    lastPriceRwf: z.number(),
    estimatedValueRwf: z.number(),
  })
  .meta({ id: 'MarketLinkage' });

export const MarketDto = z
  .object({ offers: z.array(MarketOfferDto), unsold: z.array(UnsoldYieldDto) })
  .meta({ id: 'Market' });

const reportLine = <T extends z.ZodRawShape>(shape: T) => z.object({ ...shape, total: z.number(), fileIds: z.array(z.string()) });

export const PlanReportDto = z
  .object({
    /** The cooperative's name, or how many cooperatives the report covers. */
    cooperative: z.string(),
    /** The season filtered on, with its dates. */
    season: z.object({ name: z.string(), start: z.string(), end: z.string() }).nullable(),
    rows: z.array(
      z.object({
        id: z.string(),
        cooperativeId: z.string(),
        cooperative: z.string(),
        member: z.string(),
        season: z.string(),
        /** The plan's dates, or its season's. */
        start: z.string(),
        end: z.string(),
        cluster: z.string(),
        valueChain: z.string(),
        category: z.string(),
        crop: z.string(),
        area: z.number(),
        planned: z.number(),
        landOwner: z.enum(LAND_OWNERS),
        status: z.string(),
        inputs: z.array(reportLine({ item: z.string(), unit: z.string(), qty: z.number(), unitPrice: z.number() })),
        labour: z.array(reportLine({ activity: z.string(), people: z.number(), days: z.number(), dailyRate: z.number() })),
        inputsTotal: z.number(),
        labourTotal: z.number(),
        grandTotal: z.number(),
        harvested: z.number(),
      }),
    ),
    totals: z.object({
      plans: z.number(),
      producers: z.number(),
      area: z.number(),
      planned: z.number(),
      inputs: z.number(),
      labour: z.number(),
      total: z.number(),
    }),
  })
  .meta({ id: 'PlanReport' });

const yieldFigures = {
  /** Validated net harvest, kg (own land and cooperative land). */
  harvested: z.number(),
  /** Of which on cooperative land: the cooperative's, not for the member to sell. */
  cooperativeLand: z.number(),
  food: z.number(),
  seeds: z.number(),
  /** Given to the cooperative from the member's own land. */
  cooperative: z.number(),
  /** Harvest on the member's land less what is kept back. */
  availableForSale: z.number(),
  /** Sales not cancelled, kg. */
  sold: z.number(),
  /** Available but not sold, kg. */
  unsold: z.number(),
  /** In open market offers, kg. */
  offered: z.number(),
};

export const HarvestReportDto = z
  .object({
    cooperative: z.string(),
    rows: z.array(
      z.object({
        cooperativeId: z.string(),
        cooperativeName: z.string(),
        member: z.string(),
        productId: z.string(),
        product: z.string(),
        ...yieldFigures,
      }),
    ),
    totals: z.object(yieldFigures),
  })
  .meta({ id: 'HarvestReport' });

export const ProductionDashboardDto = z
  .object({
    planned: z.number(),
    harvested: z.number(),
    loss: z.number(),
    sold: z.number(),
    salesValue: z.number(),
    /** `plans` counts open plans: plans are not validated any more. */
    pendingValidation: z.object({ plans: z.number(), harvests: z.number(), sales: z.number() }),
    byValueChain: z.array(z.object({ name: z.string(), planned: z.number(), harvested: z.number() })),
    bySeason: z.array(z.object({ season: z.string(), planned: z.number(), harvested: z.number() })),
    /** Plan against harvest per producer: everyone's for those who see members' details, else one's own. */
    byMember: z.array(z.object({ member: z.string(), planned: z.number(), harvested: z.number(), sold: z.number() })),
  })
  .meta({ id: 'ProductionDashboard' });
