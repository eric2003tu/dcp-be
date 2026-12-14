import { z } from 'zod';
import { roleIdSchema } from '../../common/schemas.js';

const code = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.');

const challenge = z.string().trim().min(16, 'Ask for a new code.').max(120);

// ── Sign-in code ───────────────────────────────────────────────────────

export const SignInCodeDto = z
  .object({
    /** The challenge `POST /auth/sign-in` returned. */
    challenge,
    code,
  })
  .meta({ id: 'SignInCode' });
export type SignInCodeDto = z.infer<typeof SignInCodeDto>;

/** What `POST /auth/sign-in` answers instead of tokens when the role signs in with a code. */
export const CodeSentDto = z
  .object({
    mfaRequired: z.literal(true),
    challenge: z.string(),
    channel: z.literal('email'),
    sentTo: z.string().describe('The masked address the code went to'),
    expiresAt: z.string(),
  })
  .meta({ id: 'SignInCodeSent' });

// ── Approval codes (step-up) ───────────────────────────────────────────

export const StepUpDto = z
  .object({
    channel: z.enum(['email', 'sms']).default('email'),
    /** The decision the code confirms, as the person sees it (e.g. "Approve"). */
    action: z.string().trim().min(1, 'Say what the code confirms.').max(120),
  })
  .meta({ id: 'StepUp' });
export type StepUpDto = z.infer<typeof StepUpDto>;

export const StepUpSentDto = z
  .object({ challengeId: z.string(), sentTo: z.string(), expiresAt: z.string() })
  .meta({ id: 'StepUpSent' });

export const StepUpVerifyDto = z
  .object({ challengeId: challenge, code })
  .meta({ id: 'StepUpVerify' });
export type StepUpVerifyDto = z.infer<typeof StepUpVerifyDto>;

export const StepUpTokenDto = z
  .object({
    token: z.string().describe('Send it as the `X-Step-Up` header with the decision; it works once'),
    expiresAt: z.string(),
  })
  .meta({ id: 'StepUpToken' });

// ── Security settings ──────────────────────────────────────────────────

export const UpdateSecurityDto = z
  .object({
    /** Roles that sign in with an emailed code after the password. */
    signInCodeRoles: z.array(roleIdSchema).max(100).default([]),
    /** Decisions need an approval code. */
    approvalCodes: z.boolean(),
  })
  .meta({ id: 'UpdateSecurity' });
export type UpdateSecurityDto = z.infer<typeof UpdateSecurityDto>;

const unreachable = z.object({
  accountId: z.string(),
  name: z.string(),
  username: z.string(),
  role: z.string(),
  reason: z.string(),
});

export const SecurityDto = z
  .object({
    signInCodeRoles: z.array(z.string()),
    approvalCodes: z.boolean(),
    updatedBy: z.string(),
    updatedAt: z.string(),
    /** Whether DCS can email codes at all (a mail server is set up). */
    mail: z.object({ ready: z.boolean(), problem: z.string() }),
    /** Active accounts the settings apply to that cannot receive codes (first 50). */
    unreachable: z.object({ total: z.number(), accounts: z.array(unreachable) }),
    /** How a decision is recognised (the last word of its matrix activity). */
    decisionVerbs: z.array(z.string()),
  })
  .meta({ id: 'Security' });
export type SecurityDto = z.infer<typeof SecurityDto>;

export const SecurityUpdatedDto = z
  .object({ message: z.string(), security: SecurityDto })
  .meta({ id: 'SecurityUpdated' });
