import { z } from 'zod';
import { recordMetaSchema } from '../../common/schemas.js';

const RWANDA_MOBILE = /^(\+?250)?0?7\d{8}$/;
const phone = z
  .string()
  .trim()
  .refine((value) => !value || RWANDA_MOBILE.test(value.replace(/\s+/g, '')), 'Enter a Rwandan mobile number, e.g. 078 123 4567.')
  .default('');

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
  })
  .meta({ id: 'RegisterMember' });
export type RegisterMemberDto = z.infer<typeof RegisterMemberDto>;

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
  })
  .meta({ id: 'Member' });
export type MemberDto = z.infer<typeof MemberDto>;
