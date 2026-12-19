import { z } from 'zod';
import { fileRefSchema, filesInput, optionalDay, recordMetaSchema } from '../../common/schemas.js';

const RWANDA_MOBILE = /^(\+?250)?0?7\d{8}$/;
const phone = z
  .string()
  .trim()
  .refine((value) => !value || RWANDA_MOBILE.test(value.replace(/\s+/g, '')), 'Enter a Rwandan mobile number, e.g. 078 123 4567.')
  .default('');

export const MEMBER_CATEGORIES = ['Youth', 'Adult', 'PWD', 'Diaspora'] as const;
export type MemberCategory = (typeof MEMBER_CATEGORIES)[number];

export const MEMBER_STAGES = ['Registered', 'With the Committee', 'With the Chair', 'Returned', 'Approved', 'Rejected'] as const;
export type MemberStage = (typeof MEMBER_STAGES)[number];

const place = z.string().trim().max(80).default('');
/** Where the member lives: province, district and sector are required. */
export const MemberLocationDto = z
  .object({
    province: place.refine(Boolean, 'Choose the province.'),
    district: place.refine(Boolean, 'Choose the district.'),
    sector: place.refine(Boolean, 'Choose the sector.'),
    cell: place,
    village: place,
  })
  .meta({ id: 'MemberLocation' });
export type MemberLocationDto = z.infer<typeof MemberLocationDto>;

/** A location as saved: members registered before it was asked have none. */
const savedLocation = z.object({ province: z.string(), district: z.string(), sector: z.string(), cell: z.string(), village: z.string() });

export const RegisterMemberDto = z
  .object({
    nationalId: z
      .string()
      .transform((value) => value.replace(/\s+/g, ''))
      .refine((value) => /^\d{16}$/.test(value), 'A National ID has 16 digits.'),
    /** Used only when NIDA cannot be reached: the names as on the ID. */
    name: z.string().trim().max(120).default(''),
    gender: z.enum(['Female', 'Male']).default('Female'),
    birthYear: z.number().int().optional(),
    phone,
    /** Shares subscribed. */
    shares: z.number().int('Subscribe at least one share.').min(1, 'Subscribe at least one share.').max(100_000),
    /** Members are 16 or older; Youth (16-35) or Adult follows from it. */
    dateOfBirth: optionalDay.default(''),
    email: z.union([z.literal(''), z.email('Check the email address.').max(160)]).default(''),
    /** Youth or Adult is worked out from the date of birth; PWD and Diaspora are ticked. */
    category: z.array(z.enum(MEMBER_CATEGORIES)).max(4).default([]),
    location: MemberLocationDto.optional(),
  })
  .meta({ id: 'RegisterMember' });
export type RegisterMemberDto = z.infer<typeof RegisterMemberDto>;

export const MAX_IMPORT_ROWS = 500;
/** Members read from a file: all of them are registered, or none. */
export const ImportMembersDto = z
  .object({
    rows: z
      .array(RegisterMemberDto)
      .min(1, 'The file has no members.')
      .max(MAX_IMPORT_ROWS, `At most ${MAX_IMPORT_ROWS} members at a time.`),
  })
  .meta({ id: 'ImportMembers' });
export type ImportMembersDto = z.infer<typeof ImportMembersDto>;

export const MEMBER_STEPS = ['submit', 'verify', 'approve', 'return', 'reject'] as const;
export type MemberStep = (typeof MEMBER_STEPS)[number];

const numbers = z.array(z.string().trim().min(1).max(40)).min(1, 'Choose at least one member.').max(500, 'At most 500 members at a time.');

/** Moves one member or a whole list along the registration chain. */
export const MemberStepsDto = z
  .object({
    step: z.enum(MEMBER_STEPS, 'Unknown step.'),
    numbers,
    /** Required to return or reject (5 characters or more). */
    reason: z.string().trim().max(1000).default(''),
    /** The General Assembly resolution: required to verify. */
    resolution: filesInput,
  })
  .meta({ id: 'MemberSteps' });
export type MemberStepsDto = z.infer<typeof MemberStepsDto>;

export const CmisSyncDto = z.object({ numbers }).meta({ id: 'CmisMemberSync' });
export type CmisSyncDto = z.infer<typeof CmisSyncDto>;

export const DeactivationRequestDto = z
  .object({ reason: z.string().trim().min(5, 'Say why the member should be deactivated (5 characters or more).').max(1000) })
  .meta({ id: 'DeactivationRequest' });
export type DeactivationRequestDto = z.infer<typeof DeactivationRequestDto>;

/** The Chair confirms that a member with overdue shares is disabled, or undoes it. */
export const DisableOverdueDto = z
  .object({
    decision: z.enum(['confirm', 'undo'], 'Choose confirm or undo.'),
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'DisableOverdue' });
export type DisableOverdueDto = z.infer<typeof DisableOverdueDto>;

export const MemberStatusDto = z
  .object({
    next: z.enum(['Active', 'Inactive']),
    /** Required to deactivate. */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'MemberStatus' });
export type MemberStatusDto = z.infer<typeof MemberStatusDto>;

export const DeleteMemberDto = z
  .object({ reason: z.string().trim().min(5, 'Say why the member is deleted.').max(1000) })
  .meta({ id: 'DeleteMember' });
export type DeleteMemberDto = z.infer<typeof DeleteMemberDto>;

/** Matrix: "Edit/update member, but not ID or names". */
export const UpdateMemberDto = z.object({ phone }).meta({ id: 'UpdateMember' });
export type UpdateMemberDto = z.infer<typeof UpdateMemberDto>;

export const NidaResultDto = z
  .discriminatedUnion('status', [
    z.object({ status: z.literal('verified'), name: z.string(), gender: z.enum(['Male', 'Female']), birthYear: z.number() }),
    z.object({ status: z.literal('not-found') }),
    z.object({ status: z.literal('unavailable'), reason: z.string() }),
  ])
  .meta({ id: 'NidaResult' });

export const MemberDto = recordMetaSchema
  .extend({
    /** Membership number, e.g. ABK-0204. */
    number: z.string(),
    name: z.string(),
    /** Masked (last digits only) for roles that do not register or verify members. */
    nationalId: z.string(),
    gender: z.enum(['Female', 'Male']),
    /** Youth: 16 to 35. */
    age: z.enum(['Youth', 'Adult']),
    birthYear: z.number(),
    phone: z.string(),
    joined: z.string(),
    shares: z.number(),
    nida: z.enum(['Verified', 'Pending NIDA']),
    status: z.enum(['Pending', 'Active', 'Inactive']),
    statusReason: z.string(),
    /** '' on members registered before it was asked. */
    dateOfBirth: z.string(),
    email: z.string(),
    category: z.array(z.enum(MEMBER_CATEGORIES)),
    location: savedLocation.optional(),
    /** Where a new member is in the approval chain. */
    stage: z.enum(MEMBER_STAGES),
    /** Why the Chair returned or rejected the registration. */
    stageReason: z.string(),
    /** The General Assembly resolution the Committee attached. */
    resolution: z.array(fileRefSchema),
    /** Deactivation asked for by the Secretary, waiting for the Chair. */
    deactivationRequest: z.object({ reason: z.string(), by: z.string(), at: z.string() }).optional(),
    /** Changes of status, oldest first. */
    history: z.array(z.object({ at: z.string(), by: z.string(), status: z.string(), reason: z.string() })),
    /** First installment past its due date and unpaid ('' = none). */
    overdueSince: z.string(),
    cmisSentAt: z.string(),
  })
  .meta({ id: 'Member' });
export type MemberDto = z.infer<typeof MemberDto>;
