import { z } from 'zod';
import { ACCESS_LEVELS, MODULE_IDS } from '../../access/permissions.js';
import { ROLE_IDS } from '../../access/roles.js';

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
    kind: z.enum(['credentials', 'password', 'status', 'reset-request']),
    title: z.string(),
    detail: z.string(),
    about: z.string().optional().describe('Account a reset request is about'),
  })
  .meta({ id: 'AccountNotice' });
export type AccountNoticeDto = z.infer<typeof AccountNoticeDto>;

export const RoleDto = z
  .object({
    id: z.enum(ROLE_IDS),
    name: z.string(),
    shortName: z.string(),
    group: z.string(),
    scope: z.enum(['cooperative', 'sector', 'district', 'national']),
    description: z.string().optional(),
    active: z.boolean().optional(),
    inactiveReason: z.string().optional(),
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
    role: z.enum(ROLE_IDS),
    cooperativeId: z.string(),
    unit: z.string(),
    status: z.enum(['Active', 'Inactive']),
    statusReason: z.string(),
    createdBy: z.string().describe('Account id of whoever opened it'),
    createdAt: z.string(),
    lastLoginAt: z.string(),
    mustChangePassword: z.boolean(),
  })
  .meta({ id: 'Account' });
export type AccountDto = z.infer<typeof AccountDto>;

export const SessionDto = z
  .object({
    account: AccountDto,
    role: RoleDto,
    cooperative: z.object({ id: z.string(), name: z.string() }).nullable(),
    /** What the role may do, with the matrix level and condition of each activity. */
    permissions: z.array(GrantedActivityDto),
    /** Cooperatives the role's data covers ("all" nationwide). */
    scope: z.union([z.literal('all'), z.array(z.string())]),
    notices: z.array(AccountNoticeDto),
    privilegeNotices: z.array(PrivilegeNoticeDto),
    /** The matrix: sign out after this long without activity. */
    idleTimeoutMs: z.number(),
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
