import { z } from 'zod';
import { optionalDay, requiredText, text } from '../../common/schemas.js';
import { ELECTION_PLAN_STATUSES } from '../plan-rules.js';

/** Dates are ISO instants; every date of a plan is shown in its `zone`. */
const instant = z.iso.datetime({ offset: true, message: 'Not a date and time.' });
/** Drafts may leave a date empty; sending the plan asks for all of them. */
const optionalInstant = z.union([instant, z.literal('')]).default('');

export const personRefSchema = z
  .object({
    id: z.string().describe('Membership number, or the account of a leader outside the register'),
    name: z.string(),
    number: z.string().optional(),
    role: z.string().optional(),
  })
  .meta({ id: 'PersonRef' });
export type PersonRef = z.infer<typeof personRefSchema>;

/** A document as the candidate screens show it. */
export const planFileSchema = z
  .object({ id: z.string(), name: z.string(), mime: z.string(), size: z.number(), docType: z.string() })
  .meta({ id: 'PlanFile' });
export type PlanFile = z.infer<typeof planFileSchema>;

const planPositionSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    title: text(120),
    seats: z.number().int().min(0).max(100),
    maxCandidates: z.number().int().min(1).max(1000).nullable().optional().describe('At most this many candidates accepted; null = no limit'),
    requirementIds: z.array(z.string().max(80)).max(50).default([]),
  })
  .meta({ id: 'PlanPosition' });

const planDatesSchema = z
  .object({
    invitation: optionalInstant,
    applicationDeadline: optionalInstant,
    verificationDeadline: optionalInstant,
    electionDate: z.union([optionalDay, instant]).default(''),
    votingStart: optionalInstant,
    votingEnd: optionalInstant,
  })
  .meta({ id: 'PlanDates' });

const zone = z
  .string()
  .trim()
  .max(60)
  .default('Africa/Kigali')
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Choose a time zone.');

const planInput = z.object({
  title: text(120),
  description: text(4000).default(''),
  cooperativeId: z.string().trim().max(120).default('').describe('Always your own cooperative'),
  venue: text(200).default(''),
  zone,
  positions: z
    .array(planPositionSchema)
    .max(30)
    .default([])
    .refine((list) => new Set(list.map((position) => position.id)).size === list.length, 'Each position needs its own id.'),
  dates: planDatesSchema,
  boardMemberIds: z.array(z.string().max(120)).max(50).default([]),
  quorumRule: text(300).default('').describe("As the bylaws say it, e.g. '2/3 of the members'; '' = not set"),
  snapshotDate: optionalDay.default('').describe("Voters are the members on the register on this day; '' = the day voting opens"),
  instructions: text(4000).default(''),
  allowAbstain: z.boolean().default(false),
  nominationsEnabled: z.boolean().default(false),
  requirementsVersion: z.number().int().min(1).default(1),
});
export const ElectionPlanInputDto = planInput.meta({ id: 'ElectionPlanInput' });
export type ElectionPlanInputDto = z.infer<typeof ElectionPlanInputDto>;

const planAuditSchema = z
  .object({
    at: z.string(),
    actor: z.string(),
    role: z.string().describe('Role or capacity at the time'),
    action: z.string(),
    reason: z.string().optional(),
  })
  .meta({ id: 'PlanAuditEntry' });

export const ElectionPlanDto = planInput
  .extend({
    id: z.string(),
    cooperativeName: z.string(),
    status: z.enum(ELECTION_PLAN_STATUSES),
    version: z.number().int().describe('Goes up each time a reverted plan is forwarded again'),
    revertReason: z.string().optional().describe('Why the Chair sent the plan back'),
    createdBy: z.string(),
    updatedAt: z.string(),
    statusDates: z.record(z.string(), z.string()).describe('When each status was reached'),
    audit: z.array(planAuditSchema).describe('Every step with its reason; empty for plain members'),
    previous: planInput.nullable().optional().describe('The version the Chair saw before this one'),
    invitationMessage: z.string().optional(),
  })
  .meta({ id: 'ElectionPlan' });
export type ElectionPlanDto = z.infer<typeof ElectionPlanDto>;

export const ElectionPlanSavedDto = z.object({ message: z.string(), plan: ElectionPlanDto }).meta({ id: 'ElectionPlanSaved' });

const REASON = 'Give the reason (5 characters or more).';
export const PlanReasonDto = z.object({ reason: text(1000).default('') }).meta({ id: 'PlanReason' });
export type PlanReasonDto = z.infer<typeof PlanReasonDto>;
export const PLAN_REASON_MESSAGE = REASON;

export const PublishPlanDto = z
  .object({ message: requiredText(10, 'Write the invitation message (10 characters or more).', 1000) })
  .meta({ id: 'PublishElectionPlan' });
export type PublishPlanDto = z.infer<typeof PublishPlanDto>;

export const PeopleQueryDto = z.object({ planId: z.string().trim().max(120).default('') });
export type PeopleQueryDto = z.infer<typeof PeopleQueryDto>;

// ── Invitations ────────────────────────────────────────────────────────

export const INVITATION_ANSWERS = ['Accepted', 'Declined'] as const;

export const AnswerInvitationDto = z
  .object({ answer: z.enum(INVITATION_ANSWERS, 'Accept or decline.'), reason: text(500).default('').describe('Required to decline') })
  .meta({ id: 'AnswerPlanInvitation' });
export type AnswerInvitationDto = z.infer<typeof AnswerInvitationDto>;

export const MyInvitationDto = z
  .object({
    planId: z.string(),
    answer: z.enum(INVITATION_ANSWERS).nullable(),
    reason: z.string().optional(),
    reference: z.string().optional(),
    answeredAt: z.string().optional(),
  })
  .meta({ id: 'MyPlanInvitation' });
export type MyInvitationDto = z.infer<typeof MyInvitationDto>;

export const InvitationSummaryDto = z
  .object({
    planId: z.string(),
    invited: z.number().int(),
    accepted: z.number().int(),
    declined: z.number().int(),
    noAction: z.number().int(),
    reasons: z.array(z.object({ reason: z.string(), count: z.number().int() })).describe('Reasons to decline, never who gave them'),
    quorum: z.object({
      rule: z.string(),
      required: z.number().int().nullable().describe('null when the rule cannot be turned into a number'),
      confirmed: z.number().int(),
    }),
  })
  .meta({ id: 'PlanInvitationSummary' });
export type InvitationSummaryDto = z.infer<typeof InvitationSummaryDto>;

// ── Requirements ───────────────────────────────────────────────────────

export const REQUIREMENT_KINDS = [
  'verified-id',
  'cv',
  'higher-education',
  'share-capital-paid',
  'no-other-coop-role',
  'discipline-record',
  'criminal-record',
  'passport-photo',
] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];
export const PLAN_DOCUMENTS = ['cv', 'certificate', 'discipline', 'criminal', 'photo'] as const;

export const requirementSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    kind: z.enum(REQUIREMENT_KINDS),
    name: requiredText(2, 'Name the requirement.', 120),
    enabled: z.boolean(),
    mandatory: z.boolean(),
    automatic: z.boolean().describe('Checked by DCS (ID, share capital, other role) instead of a document'),
    document: z.enum(PLAN_DOCUMENTS).optional().describe('The document the candidate uploads for it'),
    settings: z
      .object({ minimumLevel: z.string().trim().max(120).optional(), maxAgeMonths: z.number().int().min(1).max(240).optional() })
      .optional(),
  })
  .meta({ id: 'PlanRequirement' });
export type Requirement = z.infer<typeof requirementSchema>;

export const requirementSetSchema = z
  .object({
    positionTitle: requiredText(2, 'Every position needs a name.', 120),
    requirements: z
      .array(requirementSchema)
      .max(50)
      .refine((list) => new Set(list.map((item) => item.id)).size === list.length, 'A requirement is listed twice.'),
  })
  .meta({ id: 'PlanRequirementSet' });
export type RequirementSet = z.infer<typeof requirementSetSchema>;

export const SaveRequirementVersionDto = z
  .object({
    sets: z
      .array(requirementSetSchema)
      .min(1, 'Add at least one position.')
      .max(50)
      .refine(
        (list) => new Set(list.map((set) => set.positionTitle.toLowerCase())).size === list.length,
        'Each position can be listed once.',
      ),
  })
  .meta({ id: 'SavePlanRequirements' });
export type SaveRequirementVersionDto = z.infer<typeof SaveRequirementVersionDto>;

export const RequirementVersionDto = z
  .object({
    version: z.number().int(),
    savedAt: z.string(),
    savedBy: z.string(),
    sets: z.array(requirementSetSchema),
    usedBy: z.array(z.object({ planId: z.string(), title: z.string() })).describe('Plans in your scope that use it; empty for plain members'),
  })
  .meta({ id: 'PlanRequirementVersion' });
export type RequirementVersionDto = z.infer<typeof RequirementVersionDto>;
export const RequirementVersionSavedDto = z
  .object({ message: z.string(), version: RequirementVersionDto })
  .meta({ id: 'PlanRequirementVersionSaved' });
