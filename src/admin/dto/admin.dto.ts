import { z } from 'zod';
import { ACCESS_LEVELS, MODULE_IDS } from '../../access/permissions.js';
import { ROLE_GROUPS, ROLE_SCOPES } from '../../access/roles.js';
import { RoleDto } from '../../auth/dto/auth.dto.js';
import { roleIdSchema } from '../../common/schemas.js';

const level = z.enum(ACCESS_LEVELS);
/** A level, or '' to take the privilege away. */
const levelOrNone = z.union([level, z.literal('')]);
const accessMap = z.record(roleIdSchema, level);

// ── Roles ──────────────────────────────────────────────────────────────

/** How a role is named and described: the same rules when it is created and when it is updated. */
const roleNames = {
  name: z.string().trim().min(4, 'Enter the full name of the role.').max(120),
  shortName: z.string().trim().min(2, 'Between 2 and 24 characters.').max(24, 'Between 2 and 24 characters.'),
  description: z.string().trim().max(1000).default(''),
};

export const UpdateRoleDto = z.object(roleNames).meta({ id: 'UpdateRole' });
export type UpdateRoleDto = z.infer<typeof UpdateRoleDto>;

export const CreateRoleDto = z
  .object({
    ...roleNames,
    group: z.enum(ROLE_GROUPS, 'Choose the group the role belongs to.'),
    scope: z.enum(ROLE_SCOPES, 'Choose where its data comes from.'),
    /** Its privileges: privilege key → access level. Privileges left out are not held. */
    privileges: z.record(z.string(), level).default({}),
  })
  .meta({ id: 'CreateRole' });
export type CreateRoleDto = z.infer<typeof CreateRoleDto>;

export const CreatedRoleDto = z
  .object({ id: roleIdSchema.describe('Id of the new role (custom-…)'), message: z.string() })
  .meta({ id: 'CreatedRole' });

export const RoleStatusDto = z
  .object({ active: z.boolean(), reason: z.string().trim().max(500).default('') })
  .meta({ id: 'RoleStatus' });
export type RoleStatusDto = z.infer<typeof RoleStatusDto>;

export const AssignRoleDto = z
  .object({ accountId: z.string().min(1), role: roleIdSchema })
  .meta({ id: 'AssignRole' });
export type AssignRoleDto = z.infer<typeof AssignRoleDto>;

export const RoleViewDto = RoleDto.extend({
  publishedName: z.string(),
  publishedShortName: z.string(),
  changed: z.boolean(),
  locked: z.boolean(),
  custom: z.boolean().describe('Created in DCS, not part of the published matrix'),
  accounts: z.number().describe('Accounts that hold the role'),
  privileges: z.number().describe('Privileges the role holds now'),
}).meta({ id: 'RoleView' });

// ── Privileges ─────────────────────────────────────────────────────────

export const CreatePrivilegeDto = z
  .object({
    module: z.enum(MODULE_IDS, 'Choose the module.'),
    label: z.string().trim().min(4, 'Give the privilege a clear name (what it allows).').max(160),
    note: z.string().trim().max(1000).default(''),
    /** "development": being built, not usable yet. */
    availability: z.enum(['live', 'development']).default('live'),
    /** Expected ready date while under development. */
    until: z.union([z.iso.date(), z.literal('')]).default(''),
  })
  .meta({ id: 'CreatePrivilege' });
export type CreatePrivilegeDto = z.infer<typeof CreatePrivilegeDto>;

export const UpdatePrivilegeDto = z
  .object({
    label: z.string().trim().min(4, 'Give the privilege a clear name.').max(160),
    note: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'UpdatePrivilege' });
export type UpdatePrivilegeDto = z.infer<typeof UpdatePrivilegeDto>;

export const PrivilegeStatusDto = z.object({ active: z.boolean() }).meta({ id: 'PrivilegeStatus' });
export type PrivilegeStatusDto = z.infer<typeof PrivilegeStatusDto>;

export const PrivilegesStatusDto = z
  .object({ keys: z.array(z.string()).min(1).max(500), active: z.boolean() })
  .meta({ id: 'PrivilegesStatus' });
export type PrivilegesStatusDto = z.infer<typeof PrivilegesStatusDto>;

export const AssignPrivilegeDto = z
  .object({ access: z.record(roleIdSchema, levelOrNone) })
  .meta({ id: 'AssignPrivilege' });
export type AssignPrivilegeDto = z.infer<typeof AssignPrivilegeDto>;

export const AssignRolePrivilegesDto = z
  .object({ changes: z.record(z.string(), levelOrNone) })
  .meta({ id: 'AssignRolePrivileges' });
export type AssignRolePrivilegesDto = z.infer<typeof AssignRolePrivilegesDto>;

export const AssignCellsDto = z
  .object({
    cells: z
      .array(z.object({ key: z.string(), role: roleIdSchema, level: levelOrNone }))
      .max(5000),
  })
  .meta({ id: 'AssignCells' });
export type AssignCellsDto = z.infer<typeof AssignCellsDto>;

export const AvailabilityDto = z
  .object({
    availability: z.enum(['live', 'development', 'offline']),
    /** Shown to the roles that hold it; required when offline. */
    note: z.string().trim().max(1000).default(''),
    until: z.union([z.iso.date(), z.literal('')]).default(''),
    notify: z.boolean().default(true),
  })
  .meta({ id: 'Availability' });
export type AvailabilityDto = z.infer<typeof AvailabilityDto>;

export const PrivilegeRowDto = z
  .object({
    key: z.string(),
    module: z.enum(MODULE_IDS),
    label: z.string(),
    note: z.string(),
    active: z.boolean(),
    custom: z.boolean(),
    locked: z.boolean(),
    changed: z.boolean(),
    assigned: accessMap,
    published: accessMap,
    availability: z.enum(['live', 'development', 'offline']),
    availabilityNote: z.string(),
    availabilityUntil: z.string(),
    notify: z.boolean(),
    availabilityBy: z.string(),
    availabilityAt: z.string(),
  })
  .meta({ id: 'PrivilegeRow' });
