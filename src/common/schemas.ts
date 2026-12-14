import { z } from 'zod';
import { ROLE_ID_PATTERN } from '../access/roles.js';

/**
 * A role id: one of the 18 of the published matrix or one created in DCS
 * (`custom-…`). Roles can be created at any time, so the services check that
 * it exists (`AccessService.hasRole`).
 */
export const roleIdSchema = z.string().trim().max(64).regex(ROLE_ID_PATTERN, 'Choose a role.');

/** YYYY-MM-DD. */
export const isoDay = z.iso.date();
/** A day or '' (an optional date the frontend sends as an empty string). */
export const optionalDay = z.union([z.iso.date(), z.literal('')]);

export const text = (max = 2000) => z.string().trim().max(max);
export const requiredText = (min: number, message: string, max = 2000) =>
  z.string().trim().min(min, message).max(max);

/** An amount of RWF: zero or more, at most two decimals. */
export const money = z
  .number()
  .nonnegative()
  .refine((value) => Number.isInteger(Math.round(value * 100)), 'At most two decimals.');
export const positiveMoney = money.refine((value) => value > 0, 'Enter an amount above zero.');

/** Uploaded documents to keep (ids already on the record) and the ones just uploaded (ids from POST /files). */
export const filesInput = z
  .object({
    keep: z.array(z.string()).default([]),
    added: z.array(z.uuid()).max(10).default([]),
  })
  .default({ keep: [], added: [] });
export type FilesInput = z.infer<typeof filesInput>;

/** A route id: a reference such as GA-2026-004, a uuid or a slug. */
export const idParam = z.string().trim().min(1).max(120);

export const reasonSchema = z.object({ reason: text(2000).default('') });
export type ReasonBody = z.infer<typeof reasonSchema>;

// ── Response pieces ────────────────────────────────────────────────────

/** Traceability carried by every cooperative record. */
export const recordMetaSchema = z.object({
  id: z.string(),
  cooperativeId: z.string(),
  createdBy: z.string(),
  createdAt: z.string().describe('ISO timestamp'),
  updatedBy: z.string(),
  updatedAt: z.string().describe('ISO timestamp'),
  source: z.string().describe('Entered in DCS, Sample data, Imported from CMIS, NIDA or System'),
});

export const fileRefSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    docType: z.string(),
    size: z.number(),
    mime: z.string(),
    uploadedBy: z.string(),
    uploadedAt: z.string(),
  })
  .meta({ id: 'FileRef' });
export type FileRef = z.infer<typeof fileRefSchema>;

export const messageSchema = z.object({ message: z.string() }).meta({ id: 'Message' });

export const errorSchema = z
  .object({
    statusCode: z.number(),
    error: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.string()).optional().describe('One message per invalid field'),
  })
  .meta({ id: 'Error' });

export const auditEventSchema = z
  .object({
    at: z.string(),
    actor: z.string(),
    role: z.string().optional(),
    action: z.string(),
    module: z.string(),
    result: z.enum(['Completed', 'Failed']),
    recordId: z.string().optional(),
    cooperativeId: z.string().optional(),
    detail: z.string().optional(),
  })
  .meta({ id: 'AuditEvent' });
export type AuditEventView = z.infer<typeof auditEventSchema>;
