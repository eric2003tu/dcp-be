import { z } from 'zod';
import { isoDay, recordMetaSchema } from '../../common/schemas.js';

// ── Seasons ────────────────────────────────────────────────────────────

export const SaveSeasonDto = z
  .object({
    name: z.string().trim().min(2, 'Name the season, e.g. 2027 A.').max(60),
    code: z.enum(['A', 'B', 'C']),
    /** Persistent: fixed dates. Continuous: runs all year (e.g. coffee). */
    type: z.enum(['Persistent', 'Continuous']),
    from: isoDay,
    to: isoDay,
  })
  .refine((body) => body.to >= body.from, { path: ['to'], message: 'Ends on or after the start.' })
  .meta({ id: 'SaveSeason' });
export type SaveSeasonDto = z.infer<typeof SaveSeasonDto>;

export const SeasonStatusDto = z.object({ status: z.enum(['Open', 'Closed']) }).meta({ id: 'SeasonStatus' });
export type SeasonStatusDto = z.infer<typeof SeasonStatusDto>;

export const SeasonDto = z
  .object({
    id: z.string(),
    name: z.string(),
    code: z.enum(['A', 'B', 'C']),
    type: z.enum(['Persistent', 'Continuous']),
    from: z.string(),
    to: z.string(),
    status: z.enum(['Open', 'Closed']),
    updatedBy: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'Season' });

// ── National catalogue ─────────────────────────────────────────────────

export const SaveClusterDto = z
  .object({
    name: z.string().trim().min(2).max(120),
    /** English name, for readers who do not read Kinyarwanda. */
    english: z.string().trim().max(120).default(''),
  })
  .meta({ id: 'SaveCluster' });
export type SaveClusterDto = z.infer<typeof SaveClusterDto>;

export const SaveValueChainDto = z
  .object({
    name: z.string().trim().min(2).max(160),
    clusterId: z.number().int().positive('Choose the cluster.'),
    /** ISIC Rev.4 code, e.g. A012701. */
    isic: z.string().trim().max(20).default(''),
  })
  .meta({ id: 'SaveValueChain' });
export type SaveValueChainDto = z.infer<typeof SaveValueChainDto>;

export const SaveCategoryDto = z
  .object({
    valueChainId: z.number().int().positive('Choose the value chain.'),
    name: z.string().trim().min(2).max(120),
  })
  .meta({ id: 'SaveCropCategory' });
export type SaveCategoryDto = z.infer<typeof SaveCategoryDto>;

export const SaveCropDto = z
  .object({
    categoryId: z.string().min(1, 'Choose the crop category.'),
    name: z.string().trim().min(2).max(120),
    variety: z.string().trim().max(120).default(''),
    unit: z.string().trim().min(1).max(20).default('kg'),
  })
  .meta({ id: 'SaveCrop' });
export type SaveCropDto = z.infer<typeof SaveCropDto>;

const stamp = { updatedBy: z.string(), updatedAt: z.string() };

export const CatalogueDto = z
  .object({
    clusters: z.array(z.object({ id: z.number(), name: z.string(), english: z.string(), ...stamp })),
    valueChains: z.array(z.object({ id: z.number(), name: z.string(), clusterId: z.number(), isic: z.string(), ...stamp })),
    categories: z.array(z.object({ id: z.string(), valueChainId: z.number(), name: z.string(), ...stamp })),
    crops: z.array(
      z.object({ id: z.string(), categoryId: z.string(), name: z.string(), variety: z.string(), unit: z.string(), ...stamp }),
    ),
  })
  .meta({ id: 'Catalogue' });

// ── A cooperative's value chains ───────────────────────────────────────

export const RequestValueChainDto = z
  .object({
    valueChainId: z.number().int().positive('Choose a value chain from the national list.'),
    reason: z.string().trim().min(10, 'Explain why the cooperative needs it (10 characters or more).').max(2000),
  })
  .meta({ id: 'RequestValueChain' });
export type RequestValueChainDto = z.infer<typeof RequestValueChainDto>;

export const ReviewValueChainDto = z
  .object({
    decision: z.enum(['approve', 'reject']),
    /** Required to reject. */
    note: z.string().trim().max(2000).default(''),
  })
  .meta({ id: 'ReviewValueChain' });
export type ReviewValueChainDto = z.infer<typeof ReviewValueChainDto>;

export const CoopChainDto = recordMetaSchema
  .extend({
    valueChainId: z.number(),
    valueChain: z.string(),
    clusterId: z.number(),
    cluster: z.string(),
    isic: z.string(),
    /** Registered: from the RCA (CMIS) registration. Approved: added at the Board's request. */
    status: z.enum(['Registered', 'Requested', 'Approved', 'Rejected']),
    reason: z.string(),
    requestedBy: z.string(),
    reviewedBy: z.string(),
    reviewNote: z.string(),
  })
  .meta({ id: 'CoopValueChain' });

// ── Products ───────────────────────────────────────────────────────────

export const SaveProductDto = z
  .object({
    /** One of the cooperative's own value chains (registered or approved by RCA). */
    valueChain: z.string().trim().min(1, 'Choose the value chain.'),
    category: z.string().trim().min(2, 'Enter the category.').max(120),
    name: z.string().trim().min(2, 'Enter the product name.').max(120),
    variety: z.string().trim().max(120).default(''),
    unit: z.string().trim().min(1).max(20).default('kg'),
  })
  .meta({ id: 'SaveProduct' });
export type SaveProductDto = z.infer<typeof SaveProductDto>;

export const ProductStatusDto = z.object({ status: z.enum(['Active', 'Inactive']) }).meta({ id: 'ProductStatus' });
export type ProductStatusDto = z.infer<typeof ProductStatusDto>;

export const ProductDto = recordMetaSchema
  .extend({
    valueChain: z.string(),
    category: z.string(),
    name: z.string(),
    variety: z.string(),
    unit: z.string(),
    status: z.enum(['Active', 'Inactive']),
  })
  .meta({ id: 'Product' });
