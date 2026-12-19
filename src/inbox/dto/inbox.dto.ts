import { z } from 'zod';
import { INBOX_MODULES } from '../waiting.js';

export const ApprovalsQueryDto = z.object({ module: z.enum(INBOX_MODULES, 'Unknown module.').optional() });
export type ApprovalsQueryDto = z.infer<typeof ApprovalsQueryDto>;

export const ApprovalItemDto = z
  .object({
    /** The kind of work and the record, e.g. "harvests:HB-2026-014". */
    id: z.string(),
    module: z.enum(INBOX_MODULES),
    /** What it is, e.g. "Harvest". */
    kind: z.string(),
    /** What must be done, e.g. "to validate". */
    todo: z.string(),
    title: z.string(),
    /** Who it comes from; '' when nobody in particular. */
    from: z.string(),
    /** RWF, when there is one. */
    amount: z.number().nullable(),
    /** Waits since. */
    submittedAt: z.string(),
    /** Set when the record has a deadline. */
    dueAt: z.string().nullable(),
    /** The matrix activity the person decides with. */
    privilege: z.string(),
    /** The person decides only because the responsible leader is absent. */
    asDeputy: z.boolean(),
    decision: z.object({
      method: z.enum(['POST', 'PATCH']),
      /** `{decision}` stands for the chosen decision. */
      path: z.string(),
      /** The field of the body that holds the decision; null when it is in the path or not needed. */
      field: z.string().nullable(),
      decisions: z.array(z.string()),
    }),
    /** The page of DCS where the person reads the record and decides. */
    href: z.string(),
  })
  .meta({ id: 'ApprovalItem' });
export type ApprovalItemDto = z.infer<typeof ApprovalItemDto>;

export const NotificationDto = z
  .object({
    id: z.string(),
    /** action = it waits for the person; news = something to know. */
    kind: z.enum(['action', 'news']),
    title: z.string(),
    detail: z.string(),
    href: z.string(),
    at: z.string(),
    /** How many records the line stands for. */
    count: z.number(),
    read: z.boolean(),
  })
  .meta({ id: 'Notification' });
export type NotificationDto = z.infer<typeof NotificationDto>;

export const NotificationsQueryDto = z.object({
  /** true = only what is not read yet. */
  unread: z.enum(['true', 'false']).optional(),
});
export type NotificationsQueryDto = z.infer<typeof NotificationsQueryDto>;

export const UpdatesQueryDto = z.object({
  /** ISO date-time; without it, the last visit. */
  since: z.iso.datetime({ offset: true }).optional(),
});
export type UpdatesQueryDto = z.infer<typeof UpdatesQueryDto>;

export const UpdatesDto = z
  .object({
    items: z.array(NotificationDto),
    /** When the person last read their notifications; null the first time. */
    lastSeenAt: z.string().nullable(),
  })
  .meta({ id: 'Updates' });
export type UpdatesDto = z.infer<typeof UpdatesDto>;

/** Id of a notification, e.g. "minutes:MIN-2026-012". */
export const notificationId = z.string().trim().min(1).max(200);

export const SeenDto = z.object({ ids: z.array(notificationId).min(1, 'Say what was seen.').max(200) }).meta({ id: 'SeenUpdates' });
export type SeenDto = z.infer<typeof SeenDto>;
