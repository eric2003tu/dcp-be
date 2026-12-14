import { z } from 'zod';

// ── Requests ───────────────────────────────────────────────────────────

export const CmisLookupQueryDto = z.object({
  /** Application Ref. No. (e.g. RCA/0000/2018) or TIN. */
  query: z.string().trim().min(4, 'Enter the Application Ref. No. (e.g. RCA/0000/2018) or TIN.').max(60),
});
export type CmisLookupQueryDto = z.infer<typeof CmisLookupQueryDto>;

export const RegisterFromCmisDto = z
  .object({
    query: z.string().trim().min(4).max(60),
    /** The reviewer confirms they have reviewed the warnings. */
    confirmedWarnings: z.boolean().default(false),
  })
  .meta({ id: 'RegisterFromCmis' });
export type RegisterFromCmisDto = z.infer<typeof RegisterFromCmisDto>;

/** Deleting a cooperative archives it; the reason goes to the audit log and to its closed accounts. */
export const ArchiveCooperativeDto = z
  .object({ reason: z.string().trim().min(5, 'Say why the cooperative is deleted (5 characters or more).').max(1000) })
  .meta({ id: 'ArchiveCooperative' });
export type ArchiveCooperativeDto = z.infer<typeof ArchiveCooperativeDto>;

// ── Responses ──────────────────────────────────────────────────────────

export const CooperativeDto = z
  .object({
    id: z.string(),
    name: z.string(),
    sector: z.string(),
    district: z.string(),
    province: z.string(),
    ref: z.string().describe('RCA Application Ref. No.'),
    tinNo: z.string(),
    shareValue: z.number().describe('Value of one share in RWF'),
    registeredAt: z.string(),
    source: z.string(),
  })
  .meta({ id: 'Cooperative' });
export type CooperativeDto = z.infer<typeof CooperativeDto>;

export const CmisRecordDto = z
  .record(z.string(), z.unknown())
  .describe('The CMIS record: text fields, ISO dates and numbers (null when CMIS has no value), plus `unreadable`.')
  .meta({ id: 'CmisRecord' });

export const RegisteredCooperativeDto = CooperativeDto.extend({
  cmis: CmisRecordDto.nullable(),
  registeredBy: z.string(),
  acceptedWarnings: z.array(z.string()),
}).meta({ id: 'RegisteredCooperative' });

export const CheckDto = z
  .object({
    id: z.string(),
    group: z.string(),
    label: z.string(),
    status: z.enum(['pass', 'warning', 'fail']),
    detail: z.string(),
  })
  .meta({ id: 'CmisCheck' });

export const CmisLookupResultDto = z
  .object({
    query: z.string(),
    cooperative: CmisRecordDto,
    checks: z.array(CheckDto),
    failures: z.number(),
    warnings: z.number(),
    /** True when CMIS is not connected and the answer comes from sample records. */
    demo: z.boolean(),
  })
  .meta({ id: 'CmisLookupResult' });

export const CmisInfoDto = z.object({
  demo: z.boolean(),
  /** Sample references to try while CMIS is not connected. */
  references: z.array(z.string()),
});

export const IssueDto = z.object({ text: z.string(), level: z.enum(['risk', 'watch']) });

export const PortfolioItemDto = z
  .object({
    id: z.string(),
    name: z.string(),
    sector: z.string(),
    district: z.string(),
    province: z.string(),
    cluster: z.string(),
    valueChain: z.string(),
    members: z.number(),
    female: z.number(),
    youth: z.number(),
    shareCapital: z.number(),
    /** Harvested as a percentage of plan, or null without plans. */
    production: z.number().nullable(),
    lastAssembly: z.string(),
    boardTermEnds: z.string(),
    reportsMissing: z.number(),
    openCases: z.number(),
    overdueActions: z.number(),
    pendingValidations: z.number(),
    lastActivity: z.string(),
    users: z.number(),
    issues: z.array(IssueDto),
    health: z.enum(['Good', 'Follow up', 'At risk']),
  })
  .meta({ id: 'PortfolioItem' });
export type PortfolioItemDto = z.infer<typeof PortfolioItemDto>;

export const PortfolioDto = z
  .object({
    items: z.array(PortfolioItemDto),
    totals: z.object({
      cooperatives: z.number(),
      members: z.number(),
      female: z.number(),
      youth: z.number(),
      shareCapital: z.number(),
      health: z.record(z.string(), z.number()),
      openCases: z.number(),
      overdueActions: z.number(),
      reportsMissing: z.number(),
    }),
  })
  .meta({ id: 'Portfolio' });
