import { z } from 'zod';
import { ACCESS_LEVELS, MODULE_IDS } from '../../access/permissions.js';
import { ROLE_SCOPES } from '../../access/roles.js';
import { roleIdSchema } from '../../common/schemas.js';

// ── Requests ───────────────────────────────────────────────────────────

export const SignInDto = z
  .object({
    /** Username or email; case does not matter. */
    login: z.string().trim().min(1, 'Enter your username or email.').max(200),
    password: z.string().min(1, 'Enter your password.').max(1024),
  })
  .meta({ id: 'SignIn' });
export type SignInDto = z.infer<typeof SignInDto>;

export const RefreshTokenDto = z
  .object({ refreshToken: z.string().min(10).max(500) })
  .meta({ id: 'RefreshToken' });
export type RefreshTokenDto = z.infer<typeof RefreshTokenDto>;

export const ForgotPasswordDto = z
  .object({ login: z.string().trim().min(3, 'Enter your username or email.').max(200) })
  .meta({ id: 'ForgotPassword' });
export type ForgotPasswordDto = z.infer<typeof ForgotPasswordDto>;

// ── Responses ──────────────────────────────────────────────────────────

export const AccountNoticeDto = z
  .object({
    id: z.string(),
    at: z.string(),
    /** membership: shares, arrears and returns of shares; compliance: the person's audit, inspection or dispute requests; update: a step of any other record (see `href`). */
    kind: z.enum(['credentials', 'password', 'status', 'reset-request', 'membership', 'compliance', 'update']),
    title: z.string(),
    detail: z.string(),
    about: z.string().optional().describe('Account a reset request is about'),
    href: z.string().optional().describe('Page of DCS the notice is about'),
  })
  .meta({ id: 'AccountNotice' });
export type AccountNoticeDto = z.infer<typeof AccountNoticeDto>;

export const RoleDto = z
  .object({
    id: roleIdSchema,
    name: z.string(),
    shortName: z.string(),
    group: z.string(),
    scope: z.enum(ROLE_SCOPES),
    description: z.string().optional(),
    active: z.boolean().optional(),
    inactiveReason: z.string().optional(),
    custom: z.boolean().optional().describe('Created in DCS, not part of the published matrix'),
  })
  .meta({ id: 'Role' });

export const GrantedActivityDto = z.object({
  key: z.string(),
  module: z.enum(MODULE_IDS),
  label: z.string(),
  level: z.enum(ACCESS_LEVELS),
  condition: z.string().optional(),
});

export const PrivilegeNoticeDto = z.object({
  key: z.string(),
  label: z.string(),
  availability: z.enum(['development', 'offline']),
  note: z.string(),
  until: z.string(),
  since: z.string(),
});

export const AccountDto = z
  .object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    email: z.string(),
    phone: z.string(),
    role: roleIdSchema,
    cooperativeId: z.string(),
    unit: z.string(),
    status: z.enum(['Active', 'Inactive']),
    statusReason: z.string(),
    createdBy: z.string().describe('Account id of whoever opened it'),
    createdAt: z.string(),
    lastLoginAt: z.string(),
    mustChangePassword: z.boolean(),
    /** The profile photo (open it with `GET /files/{id}`); '' when none. */
    photoFileId: z.string(),
  })
  .meta({ id: 'Account' });
export type AccountDto = z.infer<typeof AccountDto>;

export const SessionDto = z
  .object({
    account: AccountDto,
    role: RoleDto,
    /** Every role as it applies now, so the interface names and places roles created in DCS too. */
    roles: z.array(RoleDto),
    cooperative: z.object({ id: z.string(), name: z.string() }).nullable(),
    /** What the role may do, with the matrix level and condition of each activity. */
    permissions: z.array(GrantedActivityDto),
    /** Cooperatives the role's data covers ("all" nationwide). */
    scope: z.union([z.literal('all'), z.array(z.string())]),
    notices: z.array(AccountNoticeDto),
    privilegeNotices: z.array(PrivilegeNoticeDto),
    /** The matrix: sign out after this long without activity. */
    idleTimeoutMs: z.number(),
    /** Whether decisions need an approval code, and whether this role signs in with a code. */
    security: z.object({ approvalCodes: z.boolean(), signInCode: z.boolean() }),
  })
  .meta({ id: 'Session' });
export type SessionDto = z.infer<typeof SessionDto>;

export const TokensDto = z
  .object({
    accessToken: z.string(),
    expiresIn: z.number().describe('Seconds until the access token expires'),
    refreshToken: z.string(),
  })
  .meta({ id: 'Tokens' });

export const SignInResultDto = TokensDto.extend({ session: SessionDto }).meta({ id: 'SignInResult' });

// ── The person's own sign-ins and devices ──────────────────────────────

export const OwnSignInsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
export type OwnSignInsQuery = z.infer<typeof OwnSignInsQuery>;

export const OwnSignInDto = z
  .object({
    at: z.string(),
    result: z.enum(['Success', 'Failed']),
    device: z.string(),
    ip: z.string().describe('Masked, e.g. 41.186.x.x'),
    place: z.string().describe("'' when not known"),
  })
  .meta({ id: 'OwnSignIn' });

export const DeviceSessionDto = z
  .object({
    id: z.string(),
    device: z.string(),
    place: z.string(),
    signedInAt: z.string(),
    lastActiveAt: z.string(),
    current: z.boolean().describe('The device this request comes from'),
  })
  .meta({ id: 'DeviceSession' });
