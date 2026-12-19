import { z } from 'zod';

import { isoDay } from '../../common/schemas.js';

export const DashboardQueryDto = z
  .object({
    /** One cooperative of your area; your own for people of a cooperative. */
    cooperativeId: z.string().trim().max(120).optional(),
    /** The election of the election figures; the latest one held when left out. */
    electionId: z.string().trim().max(120).optional(),
    /** Period of the meeting figures, by meeting date; the last 12 months when left out. */
    from: isoDay.optional(),
    to: isoDay.optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, { path: ['to'], message: 'The end of the period is before its start.' });
export type DashboardQueryDto = z.infer<typeof DashboardQueryDto>;

const percent = z.number().nullable();

export const GovernanceDashboardDto = z
  .object({
    /** The cooperative the figures are about; '' when they cover several. */
    cooperativeId: z.string(),
    /** Active members. */
    members: z.number(),
    /** Turnout of one election; null when none was held, or the figures cover several cooperatives. */
    election: z
      .object({
        electionId: z.string(),
        title: z.string(),
        votingDay: z.string(),
        status: z.string(),
        eligible: z.number(),
        voted: z.number(),
        turnoutPercent: percent,
        /** female + male + notRecorded = voted. */
        byGender: z.object({ female: z.number(), male: z.number(), notRecorded: z.number() }),
      })
      .nullable(),
    elections: z.object({
      count: z.number(),
      held: z.number(),
      upcoming: z.number(),
      /** Members eligible to vote in the elections held. */
      eligible: z.number(),
      voted: z.object({ total: z.number(), male: z.number(), female: z.number(), unknown: z.number() }),
      /** Results per candidate of closed elections. */
      results: z.array(
        z.object({
          election: z.string(),
          electionId: z.string(),
          cooperative: z.string(),
          votingDay: z.string(),
          position: z.string(),
          total: z.number(),
          winner: z.string(),
          candidates: z.array(z.object({ id: z.string(), name: z.string(), votes: z.number() })),
        }),
      ),
    }),
    meetings: z.object({
      /** In the period: held + upcoming + pendingInvitations + postponed + cancelled (drafts left out). */
      total: z.number(),
      held: z.number(),
      upcoming: z.number(),
      /** With the Chairperson, invitations not sent yet. */
      pendingInvitations: z.number(),
      postponed: z.number(),
      cancelled: z.number(),
      averageAttendancePercent: percent,
      quorumMet: z.number(),
      byStatus: z.object({ total: z.number(), completed: z.number(), pending: z.number(), postponed: z.number(), cancelled: z.number() }),
      byType: z.array(z.object({ type: z.string(), count: z.number() })),
      invitations: z.object({ meetings: z.number(), sent: z.number(), confirmed: z.number(), declined: z.number(), pending: z.number() }),
      attendance: z.object({ invited: z.number(), attended: z.number() }),
      quorum: z.object({ held: z.number(), met: z.number(), notMet: z.number() }),
      postponedList: z.array(z.object({ id: z.string(), title: z.string(), cooperative: z.string(), date: z.string(), reason: z.string() })),
      nextMeetings: z.array(
        z.object({ id: z.string(), title: z.string(), type: z.string(), cooperative: z.string(), date: z.string(), confirmed: z.number(), invited: z.number() }),
      ),
    }),
    /** Days left for the leaders on their term limit, per cooperative. */
    terms: z.array(z.object({ id: z.string(), cooperative: z.string(), district: z.string(), ends: z.string(), daysLeft: z.number().nullable() })),
    minutesPending: z.number(),
    announcementsLive: z.number(),
    /** Suggested KPI: share of action items from minutes that are done. */
    actionItems: z.object({ total: z.number(), done: z.number(), overdue: z.number() }),
  })
  .meta({ id: 'GovernanceDashboard' });
export type GovernanceDashboardDto = z.infer<typeof GovernanceDashboardDto>;
