import { z } from 'zod';
import { isoDay } from '../../common/schemas.js';

export const LOG_KINDS = ['Sign-in', 'Created', 'Changed', 'Deleted', 'Viewed', 'Other'] as const;
export type LogKind = (typeof LOG_KINDS)[number];

// ── Requests ───────────────────────────────────────────────────────────

export const LogQueryDto = z.object({
  from: isoDay.optional(),
  to: isoDay.optional(),
  module: z.string().optional(),
  result: z.enum(['Completed', 'Failed']).optional(),
  /** Searches the user, the action, the detail and the record. */
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
export type LogQueryDto = z.infer<typeof LogQueryDto>;

export const LogExportQueryDto = LogQueryDto.omit({ page: true, pageSize: true }).extend({
  kind: z.enum(LOG_KINDS).optional(),
});
export type LogExportQueryDto = z.infer<typeof LogExportQueryDto>;

export const HistoryQueryDto = z.object({
  /** Comma-separated record ids. */
  ids: z.string().trim().min(1).max(4000),
});
export type HistoryQueryDto = z.infer<typeof HistoryQueryDto>;

// ── Responses ──────────────────────────────────────────────────────────

export const LogEntryDto = z
  .object({
    id: z.string(),
    at: z.string(),
    user: z.string(),
    role: z.string(),
    action: z.string(),
    detail: z.string(),
    module: z.string(),
    result: z.enum(['Completed', 'Failed']),
    kind: z.enum(LOG_KINDS),
    recordId: z.string(),
    cooperative: z.string(),
  })
  .meta({ id: 'LogEntry' });
export type LogEntryDto = z.infer<typeof LogEntryDto>;

export const LogPageDto = z
  .object({
    items: z.array(LogEntryDto),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    modules: z.array(z.string()).describe('Modules that appear in the log, for the filter'),
  })
  .meta({ id: 'LogPage' });
