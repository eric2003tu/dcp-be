import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, recordMetaSchema } from '../../common/schemas.js';

export const AUDIENCES = ['All', 'Members', 'Board of Directors', 'Supervisory Committee', 'Cooperative staff'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const ANNOUNCEMENT_STATUSES = ['Draft', 'Scheduled', 'Published', 'Archived'] as const;

export const SaveAnnouncementDto = z
  .object({
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(150, 'Keep the title under 150 characters.'),
    body: z.string().trim().min(10, 'Write the message (10 characters or more).').max(10_000),
    audience: z.enum(AUDIENCES, 'Choose who should see it.'),
    /** Day it becomes visible; today when left out. Later days schedule it. */
    publishOn: isoDay.optional(),
    /** Last day it is shown. */
    expiresOn: isoDay,
    files: filesInput,
    /** "draft" keeps it for editors; "publish" publishes or schedules it. */
    intent: z.enum(['draft', 'publish']).default('draft'),
  })
  .meta({ id: 'SaveAnnouncement' });
export type SaveAnnouncementDto = z.infer<typeof SaveAnnouncementDto>;

export const AnnouncementStatusDto = z
  .object({ next: z.enum(['Published', 'Archived']) })
  .meta({ id: 'AnnouncementStatus' });
export type AnnouncementStatusDto = z.infer<typeof AnnouncementStatusDto>;

export const AnnouncementDto = recordMetaSchema
  .extend({
    title: z.string(),
    body: z.string(),
    audience: z.enum(AUDIENCES),
    status: z.enum(ANNOUNCEMENT_STATUSES),
    /** What a reader sees today: scheduled items go live on their day, then expire. */
    state: z.enum(['Draft', 'Scheduled', 'Published', 'Archived', 'Expired']),
    publishOn: z.string(),
    expiresOn: z.string(),
    attachment: z.string(),
    files: z.array(fileRefSchema),
    publishedBy: z.string(),
  })
  .meta({ id: 'Announcement' });
export type AnnouncementDto = z.infer<typeof AnnouncementDto>;
