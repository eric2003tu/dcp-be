import { z } from 'zod';

export const VerifyMemberIdDto = z
  .object({
    /** The member number on the membership card, e.g. ABK-0204. */
    memberId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]{2,30}$/, 'Type your member ID as it is on your card, e.g. ABK-0204.'),
  })
  .meta({ id: 'VerifyMemberId' });
export type VerifyMemberIdDto = z.infer<typeof VerifyMemberIdDto>;

export const MemberIdCheckDto = z
  .object({
    verified: z.boolean(),
    /** The name of the member the number belongs to, partly hidden; '' when not verified. */
    maskedName: z.string(),
    /** Proof for the next steps (respond, check in): send it as `verificationToken`. Valid 15 minutes; '' when not verified. */
    token: z.string(),
    /** Wrong numbers allowed before the check locks for 15 minutes. */
    attemptsLeft: z.number().int(),
  })
  .meta({ id: 'MemberIdCheck' });
export type MemberIdCheckDto = z.infer<typeof MemberIdCheckDto>;
