import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, optionalDay } from '../../common/schemas.js';

export const RULE_SCOPES = ['national', 'cooperative'] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

/** The kinds of text each scope holds. */
export const RULE_CATEGORIES = {
  national: ['Law', 'RCA regulation or directive', 'Model bylaws', 'Guideline'],
  cooperative: [
    'Bylaws (statutes)',
    'Internal rules and regulations',
    'Board of Directors charter',
    'Supervisory Committee charter',
    'Policy',
    'General Assembly resolution',
    'Other',
  ],
} as const satisfies Record<RuleScope, readonly string[]>;
const category = z.enum([...RULE_CATEGORIES.national, ...RULE_CATEGORIES.cooperative], 'Choose the kind of document.');

export const RULE_STATUSES = ['Draft', 'In force', 'Archived'] as const;

export const RuleDocumentsQueryDto = z.object({
  scope: z.enum(RULE_SCOPES).optional(),
  cooperativeId: z.string().trim().max(120).default(''),
  status: z.enum(RULE_STATUSES).optional(),
});
export type RuleDocumentsQueryDto = z.infer<typeof RuleDocumentsQueryDto>;

export const SaveRuleDocumentDto = z
  .object({
    scope: z.enum(RULE_SCOPES, 'Say whether it is a national or a cooperative text.'),
    /** Ignored for people of a cooperative (always their own); empty for a national text. */
    cooperativeId: z.string().trim().max(120).default(''),
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(200, 'Keep the title under 200 characters.'),
    category,
    version: z.string().trim().min(1, 'Give the version, e.g. 2026.').max(20, 'Keep the version under 20 characters.'),
    effectiveFrom: isoDay,
    /** Cooperative texts: the day the General Assembly adopted it. */
    adoptedOn: optionalDay.default(''),
    summary: z.string().trim().max(2000).default(''),
    status: z.enum(['Draft', 'In force']).default('Draft'),
    /** The document this version replaces. */
    replaces: z.string().trim().max(120).default(''),
    files: filesInput,
  })
  .meta({ id: 'SaveRuleDocument' });
export type SaveRuleDocumentDto = z.infer<typeof SaveRuleDocumentDto>;

export const RuleDocumentStatusDto = z
  .object({
    status: z.enum(['In force', 'Archived']),
    /** Required when archiving (5 characters or more). */
    reason: z.string().trim().max(1000).default(''),
  })
  .refine((value) => value.status !== 'Archived' || value.reason.length >= 5, {
    path: ['reason'],
    message: 'Give the reason for archiving (5 characters or more).',
  })
  .meta({ id: 'RuleDocumentStatus' });
export type RuleDocumentStatusDto = z.infer<typeof RuleDocumentStatusDto>;

export const RuleDocumentDto = z
  .object({
    id: z.string(),
    scope: z.enum(RULE_SCOPES),
    /** '' for national texts. */
    cooperativeId: z.string(),
    cooperativeName: z.string(),
    title: z.string(),
    category,
    version: z.string(),
    effectiveFrom: z.string(),
    adoptedOn: z.string(),
    summary: z.string(),
    status: z.enum(RULE_STATUSES),
    /** Why it was archived. */
    statusReason: z.string(),
    files: z.array(fileRefSchema),
    replaces: z.string(),
    uploadedBy: z.string(),
    uploadedAt: z.string(),
    updatedBy: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'RuleDocument' });
export type RuleDocumentDto = z.infer<typeof RuleDocumentDto>;
