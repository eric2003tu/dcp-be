import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import {
  ACCESS_LEVELS,
  BASELINE,
  LOCKED_PRIVILEGES,
  type AccessLevel,
  type Activity,
  type ModuleId,
} from './permissions.js';
import {
  ACCESS_CHAIN,
  ROLE_IDS,
  isCustomRoleId,
  roles as baselineRoles,
  type Role,
  type RoleGroup,
  type RoleId,
  type RoleScope,
} from './roles.js';

export type Availability = 'live' | 'development' | 'offline';
export type AccessMap = Partial<Record<RoleId, AccessLevel>>;

/** A privilege as it applies now, with its assignment and status (admin page). */
export type PrivilegeRow = {
  key: string;
  module: ModuleId;
  label: string;
  note: string;
  active: boolean;
  custom: boolean;
  locked: boolean;
  /** Changed from the published matrix by the System Administrator. */
  changed: boolean;
  /** Who holds it (kept while it is deactivated or not live). */
  assigned: AccessMap;
  /** Who holds it in the published matrix (empty for privileges created in DCS). */
  published: AccessMap;
  availability: Availability;
  availabilityNote: string;
  availabilityUntil: string;
  notify: boolean;
  availabilityBy: string;
  availabilityAt: string;
};

export type GrantedActivity = {
  key: string;
  module: ModuleId;
  label: string;
  level: AccessLevel;
  condition?: string;
};

export type PrivilegeNotice = {
  key: string;
  label: string;
  availability: Exclude<Availability, 'live'>;
  note: string;
  until: string;
  since: string;
};

type ChangeRow = {
  key: string;
  label: string | null;
  note: string | null;
  active: boolean | null;
  access: unknown;
  availability: string;
  availabilityNote: string;
  availabilityUntil: string;
  notify: boolean;
  availabilityBy: string;
  availabilityAt: Date | null;
};

/** A role the System Administrator created (the `CustomRole` table). */
type CustomRoleRow = { id: string; name: string; shortName: string; group: string; scope: string };

type State = {
  /** Every role: the 18 of the published matrix in its order, then those created in DCS. */
  roleIds: RoleId[];
  roles: Record<RoleId, Role>;
  /** Each role as published, or as created: what a rename is compared with. */
  published: Record<RoleId, Role>;
  activities: Activity[];
  byKey: Map<string, Activity>;
  rows: PrivilegeRow[];
  roleChanged: Set<RoleId>;
};

/** Accounts as the delegation rules need them. */
export type AccountRef = {
  id: string;
  role: RoleId;
  cooperativeId: string;
  lastLoginAt: Date | null;
};

const REFRESH_MS = 5_000;
const baselineByKey = new Map(BASELINE.map((item) => [item.key, item]));

/** Keeps only pairs of a known role and a valid level from a stored assignment. */
function accessMap(value: unknown, known: Record<RoleId, Role>): AccessMap | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const map: AccessMap = {};
  for (const [role, level] of Object.entries(value as Record<string, unknown>)) {
    if (Object.hasOwn(known, role) && ACCESS_LEVELS.includes(level as AccessLevel)) {
      map[role as RoleId] = level as AccessLevel;
    }
  }
  return map;
}

/**
 * The user matrix as it applies now: the published matrix (`permissions.ts`,
 * `roles.ts`) with the System Administrator's changes from the database on
 * top. Every permission check reads from here.
 *
 * The state is reloaded after a change made through this instance, and at
 * most every few seconds otherwise, so every instance follows changes made
 * elsewhere.
 */
@Injectable()
export class AccessService {
  private readonly logger = new Logger(AccessService.name);
  private state: State = AccessService.compute([], [], [], []);
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(private readonly db: PrismaService) {}

  // ── Loading ──────────────────────────────────────────────────────────

  /** Reloads when the cached matrix is older than a few seconds. */
  async ensureFresh(): Promise<void> {
    if (Date.now() - this.loadedAt < REFRESH_MS) return;
    await this.reload();
  }

  /** Reloads now (after a role or privilege change). */
  async reload(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const [roleRows, changeRows, customRows, customRoleRows] = await Promise.all([
          this.db.roleSetting.findMany(),
          this.db.privilegeChange.findMany(),
          this.db.customPrivilege.findMany({ orderBy: { createdAt: 'asc' } }),
          this.db.customRole.findMany({ orderBy: { createdAt: 'asc' } }),
        ]);
        this.state = AccessService.compute(roleRows, changeRows, customRows, customRoleRows);
        this.loadedAt = Date.now();
      } catch (error) {
        // Keep serving the last known matrix; the next request retries.
        this.logger.error('Could not load the user matrix', error as Error);
        if (!this.loadedAt) throw error;
      } finally {
        this.loading = null;
      }
    })();
    await this.loading;
  }

  private static compute(
    roleRows: {
      roleId: string;
      name: string | null;
      shortName: string | null;
      description: string | null;
      active: boolean;
      inactiveReason: string | null;
    }[],
    changeRows: ChangeRow[],
    customRows: { key: string; module: string; label: string; note: string }[],
    customRoleRows: CustomRoleRow[],
  ): State {
    // The published roles, then the created ones (as created: renames are applied below, like any role's).
    const bases: Role[] = [
      ...ROLE_IDS.map((id) => baselineRoles[id]),
      ...customRoleRows
        .filter((row) => isCustomRoleId(row.id))
        .map((row) => ({
          id: row.id as RoleId,
          name: row.name,
          shortName: row.shortName,
          group: row.group as RoleGroup,
          scope: row.scope as RoleScope,
          custom: true,
        })),
    ];
    const roles = {} as Record<RoleId, Role>;
    const published = {} as Record<RoleId, Role>;
    const roleChanged = new Set<RoleId>();
    for (const base of bases) {
      const change = roleRows.find((row) => row.roleId === base.id);
      const role: Role = {
        ...base,
        name: change?.name ?? base.name,
        shortName: change?.shortName ?? base.shortName,
        active: change ? change.active : true,
      };
      if (change?.description) role.description = change.description;
      if (change && !change.active && change.inactiveReason) role.inactiveReason = change.inactiveReason;
      roles[base.id] = role;
      published[base.id] = base;
      // A created role is described when it is created: only a rename or deactivation changes it.
      if (change && (change.name || change.shortName || (change.description && !base.custom) || !change.active)) {
        roleChanged.add(base.id);
      }
    }

    const changes = new Map(changeRows.map((row) => [row.key, row]));
    const list: Activity[] = BASELINE.map((item) => structuredClone(item) as Activity);
    for (const custom of customRows) {
      if (baselineByKey.has(custom.key)) continue;
      list.push({
        key: custom.key,
        module: custom.module as ModuleId,
        label: custom.label,
        access: {},
        custom: true,
        ...(custom.note ? { note: custom.note } : {}),
      });
    }

    const rows: PrivilegeRow[] = [];
    for (const item of list) {
      const base = baselineByKey.get(item.key);
      const change = changes.get(item.key);
      const custom = customRows.find((entry) => entry.key === item.key);
      item.label = change?.label ?? base?.label ?? custom?.label ?? item.label;
      const note = change?.note ?? base?.note ?? custom?.note;
      if (note) item.note = note;
      else delete item.note;
      item.active = change?.active !== false;
      const availability = (change?.availability ?? 'live') as Availability;
      const assigned = accessMap(change?.access, roles) ?? { ...base?.access };
      item.access = item.active && availability === 'live' ? { ...assigned } : {};
      rows.push({
        key: item.key,
        module: item.module,
        label: item.label,
        note: item.note ?? '',
        active: item.active,
        custom: Boolean(item.custom),
        locked: LOCKED_PRIVILEGES.has(item.key),
        changed: Boolean(
          change &&
            !item.custom &&
            (change.label !== null ||
              change.note !== null ||
              change.access !== null ||
              change.active === false),
        ),
        assigned,
        published: { ...base?.access },
        availability,
        availabilityNote: change?.availabilityNote ?? '',
        availabilityUntil: change?.availabilityUntil ?? '',
        notify: change?.notify !== false,
        availabilityBy: change?.availabilityBy ?? '',
        availabilityAt: change?.availabilityAt?.toISOString() ?? '',
      });
    }
    return {
      roleIds: bases.map((role) => role.id),
      roles,
      published,
      activities: list,
      byKey: new Map(list.map((item) => [item.key, item])),
      rows,
      roleChanged,
    };
  }

  // ── Roles ────────────────────────────────────────────────────────────

  role(id: RoleId): Role {
    return this.state.roles[id];
  }

  /** Every role as it applies now: the published matrix's in its order, then those created in DCS. */
  roles(): Role[] {
    return this.state.roleIds.map((id) => this.state.roles[id]);
  }

  roleIds(): RoleId[] {
    return [...this.state.roleIds];
  }

  /** Whether the role exists now (published, or created in DCS). */
  hasRole(id: string): id is RoleId {
    return Object.hasOwn(this.state.roles, id);
  }

  /** The role as published, or as created in DCS: what its current name is compared with. */
  publishedRole(id: RoleId): Role {
    return this.state.published[id];
  }

  isCustomRole(id: RoleId): boolean {
    return this.state.published[id]?.custom === true;
  }

  roleChanged(id: RoleId): boolean {
    return this.state.roleChanged.has(id);
  }

  // ── Permissions ──────────────────────────────────────────────────────

  /** The access level a role has for an activity, or `null` when the matrix says N/A. */
  accessFor(role: RoleId, key: string): AccessLevel | null {
    // A deactivated role holds no privilege.
    if (this.state.roles[role]?.active === false) return null;
    return this.state.byKey.get(key)?.access[role] ?? null;
  }

  can(role: RoleId, key: string): boolean {
    return this.accessFor(role, key) !== null;
  }

  canAny(role: RoleId, keys: readonly string[]): boolean {
    return keys.some((key) => this.can(role, key));
  }

  activity(key: string): Activity | undefined {
    return this.state.byKey.get(key);
  }

  /** Activities a role can perform, with the condition that applies to it. */
  granted(role: RoleId): GrantedActivity[] {
    if (this.state.roles[role]?.active === false) return [];
    return this.state.activities.flatMap((item) => {
      const level = item.access[role];
      if (!level) return [];
      const condition = item.roleNotes?.[role] ?? item.note;
      return [{ key: item.key, module: item.module, label: item.label, level, ...(condition ? { condition } : {}) }];
    });
  }

  privilegeRows(): PrivilegeRow[] {
    return this.state.rows;
  }

  privilegeRow(key: string): PrivilegeRow | undefined {
    return this.state.rows.find((row) => row.key === key);
  }

  /** Privileges a role holds that are offline or being built, when the administrator chose to notify. */
  privilegeNoticesFor(role: RoleId): PrivilegeNotice[] {
    return this.state.rows
      .filter((row) => row.availability !== 'live' && row.notify && row.active && Boolean(row.assigned[role]))
      .map((row) => ({
        key: row.key,
        label: row.label,
        availability: row.availability as Exclude<Availability, 'live'>,
        note: row.availabilityNote,
        until: row.availabilityUntil,
        since: row.availabilityAt,
      }));
  }

  // ── The access chain ─────────────────────────────────────────────────

  /** Roles `role` may give access to. The System Administrator may give every role. */
  grantableRoles(role: RoleId): RoleId[] {
    if (this.can(role, 'users.account.create')) return this.roleIds();
    return ACCESS_CHAIN.filter((step) => this.can(role, step.permission)).flatMap((step) => step.roles);
  }

  /** Whether the role chooses which cooperative an account belongs to (else: its own). */
  grantsAcrossCooperatives(role: RoleId): boolean {
    return this.can(role, 'users.access.grant-board') || this.can(role, 'users.account.create');
  }

  canManageRole(actor: RoleId, target: RoleId): boolean {
    if (this.can(actor, 'users.account.deactivate')) return true;
    return this.grantableRoles(actor).includes(target);
  }

  /** Edit, reset, activate or deactivate: the administrator for every account but their own, others through the chain. */
  canManageAccount(actor: AccountRef, target: AccountRef): boolean {
    if (actor.id === target.id) return false;
    if (this.can(actor.role, 'users.account.deactivate')) return true;
    if (!this.canManageRole(actor.role, target.role)) return false;
    return this.grantsAcrossCooperatives(actor.role) || target.cooperativeId === actor.cooperativeId;
  }

  /** The administrator deletes any account but their own; others only accounts never used. */
  canDeleteAccount(actor: AccountRef, target: AccountRef): boolean {
    if (!this.can(actor.role, 'users.account.delete') || !this.canManageAccount(actor, target)) return false;
    return actor.role === 'system-admin' || !target.lastLoginAt;
  }

  /** Whether `actor` sees `target` on the Users & access page. */
  seesAccount(actor: AccountRef, target: AccountRef): boolean {
    if (this.can(actor.role, 'users.account.create')) return true;
    return (
      this.grantableRoles(actor.role).includes(target.role) &&
      (this.grantsAcrossCooperatives(actor.role) || target.cooperativeId === actor.cooperativeId)
    );
  }
}
