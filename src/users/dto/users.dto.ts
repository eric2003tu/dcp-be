import { z } from 'zod';
import { ROLE_IDS } from '../../access/roles.js';
import { AccountDto } from '../../auth/dto/auth.dto.js';

const PHONE = /^\+?[0-9 ]{9,15}$/;

/** The person's details and where the account belongs. */
export const GrantAccessDto = z
  .object({
    name: z.string().trim().min(3, "Enter the person's full name.").max(120),
    email: z.email('Enter a valid email address.').trim().toLowerCase(),
    phone: z
      .string()
      .trim()
      .refine((value) => !value || PHONE.test(value), 'Enter a valid phone number, e.g. +250 788 123 456.')
      .default(''),
    role: z.enum(ROLE_IDS, 'Choose a role.'),
    /** For cooperative roles opened by RCA or the System Administrator. The Board always uses its own cooperative. */
    cooperativeId: z.string().trim().max(120).default(''),
    /** For DCO and BDE: the district or sector they cover. */
    area: z.string().trim().max(120).default(''),
  })
  .meta({ id: 'GrantAccess' });
export type GrantAccessDto = z.infer<typeof GrantAccessDto>;

export const UpdateAccountDto = GrantAccessDto.meta({ id: 'UpdateAccount' });
export type UpdateAccountDto = z.infer<typeof UpdateAccountDto>;

export const AccountStatusDto = z
  .object({
    active: z.boolean(),
    /** Required to deactivate: the person sees it when they try to sign in. */
    reason: z.string().trim().max(500).default(''),
  })
  .meta({ id: 'AccountStatus' });
export type AccountStatusDto = z.infer<typeof AccountStatusDto>;

export const RecentLoginsQueryDto = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type RecentLoginsQueryDto = z.infer<typeof RecentLoginsQueryDto>;

// ── Responses ──────────────────────────────────────────────────────────

export const UserAccountDto = AccountDto.extend({
  roleName: z.string(),
  roleShortName: z.string(),
  createdByName: z.string(),
  canManage: z.boolean().describe('Edit, reset, activate or deactivate'),
  canDelete: z.boolean(),
}).meta({ id: 'UserAccount' });
export type UserAccountDto = z.infer<typeof UserAccountDto>;

export const GrantResultDto = z
  .object({
    account: UserAccountDto,
    /** Shown once: hand it to the person, who chooses their own password at first sign-in. */
    temporaryPassword: z.string(),
    message: z.string(),
  })
  .meta({ id: 'GrantResult' });

export const ResetResultDto = z
  .object({ username: z.string(), temporaryPassword: z.string(), message: z.string() })
  .meta({ id: 'ResetResult' });

export const GrantableRolesDto = z
  .object({
    groups: z.array(
      z.object({
        title: z.string(),
        roles: z.array(z.object({ id: z.enum(ROLE_IDS), name: z.string(), shortName: z.string(), scope: z.string() })),
      }),
    ),
    /** Whether the actor chooses the cooperative of new cooperative accounts. */
    acrossCooperatives: z.boolean(),
  })
  .meta({ id: 'GrantableRoles' });

export const RecentLoginDto = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string(),
  role: z.string(),
  unit: z.string(),
  lastLoginAt: z.string(),
});

export const UsersSummaryDto = z
  .object({
    total: z.number(),
    active: z.number(),
    inactive: z.number(),
    byRole: z.array(z.object({ role: z.string(), shortName: z.string(), count: z.number() })),
    recentLogins: z.array(RecentLoginDto),
  })
  .meta({ id: 'UsersSummary' });
