import { z } from 'zod';

export const ActivityRateDto = z.object({
  key: z.string(),
  label: z.string(),
  planned: z.number(),
  completed: z.number(),
  /** completed / planned × 100, or null when nothing is planned or due. */
  rate: z.number().nullable(),
  /** What "planned" and "completed" mean for this activity. */
  rule: z.string(),
});

export const ActivitySummaryDto = z
  .object({
    period: z.object({ from: z.string(), to: z.string(), label: z.string() }),
    activities: z.array(ActivityRateDto),
    planned: z.number(),
    completed: z.number(),
    rate: z.number().nullable(),
  })
  .meta({ id: 'ActivitySummary' });

export const FiguresDto = z
  .object({
    cooperatives: z.number(),
    members: z.number(),
    activeMembers: z.number(),
    male: z.number(),
    female: z.number(),
    youth: z.number(),
    shareCapital: z.number(),
    contributedThisYear: z.number(),
    production: z.object({ planned: z.number(), harvested: z.number(), sold: z.number(), salesValue: z.number() }),
    finance: z.object({ balances: z.number(), income: z.number(), expenses: z.number(), pendingValidation: z.number() }),
    valueChains: z.array(z.object({ name: z.string(), isic: z.string(), planned: z.number(), harvested: z.number() })),
    /** What waits for the signed-in person's action. */
    attention: z.array(z.object({ key: z.string(), label: z.string(), detail: z.string(), href: z.string(), count: z.number() })),
  })
  .meta({ id: 'DashboardFigures' });
