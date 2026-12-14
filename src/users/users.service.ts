import { Injectable } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow } from '../database/tx.js';
import { AccessService, type AccountRef } from '../access/access.service.js';
import { ActorService } from '../access/actor.service.js';
import { ACCESS_CHAIN, roles as baselineRoles, type RoleId } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { iso } from '../common/dates.js';
import type { Actor } from '../common/actor.js';
import type { Account } from '../generated/prisma/client.js';
import type {
  AccountStatusDto,
  GrantAccessDto,
  UpdateAccountDto,
  UserAccountDto,
} from './dto/users.dto.js';

const MODULE = 'User management';

/** Who may open the Users & access page (any one is enough). */
export const USERS_PAGE_PERMISSIONS = [
  'users.account.create',
  'users.account.update',
  'users.account.deactivate',
  'users.access.grant-oversight',
  'users.access.grant-board',
  'users.access.grant-cooperative',
];

const ref = (account: Pick<Account, 'id' | 'role' | 'cooperativeId' | 'lastLoginAt'>): AccountRef => ({
  id: account.id,
  role: account.role as RoleId,
  cooperativeId: account.cooperativeId ?? '',
  lastLoginAt: account.lastLoginAt,
});

/**
 * Users & access: open, edit, reset, activate, deactivate and delete accounts
 * along the access chain (System Administrator → RCA, DCO, BDE → Board →
 * members, committee and staff). Each change is logged against the account.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly actors: ActorService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly accounts: AccountsService,
    private readonly notifier: Notifier,
  ) {}

  // ── Reading ──────────────────────────────────────────────────────────

  async list(): Promise<UserAccountDto[]> {
    const actor = await this.actors.authorize(...USERS_PAGE_PERMISSIONS);
    const me = await this.me(actor);
    const rows = await this.db.account.findMany({ orderBy: [{ role: 'asc' }, { name: 'asc' }] });
    const names = new Map(rows.map((row) => [row.id, row.name]));
    return rows
      .filter((row) => row.id !== me.id && this.access.seesAccount(ref(me), ref(row)))
      .map((row) => this.view(me, row, names));
  }

  async grantableRoles() {
    const actor = await this.actors.authorize(...USERS_PAGE_PERMISSIONS);
    const grantable = new Set(this.access.grantableRoles(actor.role));
    const groups = [
      { title: 'System administration', roles: ['system-admin'] as RoleId[] },
      ...ACCESS_CHAIN.map(({ title, roles }) => ({ title, roles })),
      { title: 'Created in DCS', roles: this.access.roleIds().filter((id) => this.access.isCustomRole(id)) },
    ]
      .map((group) => ({
        title: group.title,
        roles: group.roles
          .filter((id) => grantable.has(id))
          .map((id) => {
            const role = this.access.role(id);
            return { id, name: role.name, shortName: role.shortName, scope: role.scope };
          }),
      }))
      .filter((group) => group.roles.length);
    return { groups, acrossCooperatives: this.access.grantsAcrossCooperatives(actor.role) };
  }

  /** Users dashboard: totals, active, inactive and recent sign-ins in the actor's scope. */
  async summary() {
    const actor = await this.actors.authorize('users.dashboard.view', 'users.account.create');
    const rows = await this.db.account.findMany({ where: this.scopeWhere(actor) });
    const byRole = new Map<string, number>();
    for (const row of rows) byRole.set(row.role, (byRole.get(row.role) ?? 0) + 1);
    return {
      total: rows.length,
      active: rows.filter((row) => row.status === 'Active').length,
      inactive: rows.filter((row) => row.status !== 'Active').length,
      byRole: [...byRole.entries()].map(([role, count]) => ({
        role,
        shortName: this.access.role(role as RoleId)?.shortName ?? role,
        count,
      })),
      recentLogins: this.logins(rows, 10),
    };
  }

  async recentLogins(limit: number) {
    const actor = await this.actors.authorize('users.recent-logins.view');
    const rows = await this.db.account.findMany({
      where: { ...this.scopeWhere(actor), lastLoginAt: { not: null } },
      orderBy: { lastLoginAt: 'desc' },
      take: limit,
    });
    return this.logins(rows, limit);
  }

  // ── Create ───────────────────────────────────────────────────────────

  async grant(input: GrantAccessDto) {
    const actor = await this.actors.authorize(...USERS_PAGE_PERMISSIONS);
    const me = await this.me(actor);
    const roleId = this.roleOf(input.role);
    if (!this.access.grantableRoles(actor.role).includes(roleId)) {
      throw RuleException.forbidden('You cannot give access to this role.');
    }
    const place = await this.placement(actor, roleId, input);
    const username = AccountsService.usernameFor(input.email);
    await this.assertFree(input.email, username);
    const temporaryPassword = AccountsService.temporaryPassword();
    const passwordHash = await this.hasher.hash(temporaryPassword);
    const role = this.access.role(roleId);

    const account = await this.db.$transaction(async (tx) => {
      const created = await tx.account.create({
        data: {
          username,
          name: input.name,
          email: input.email,
          phone: input.phone,
          role: roleId,
          cooperativeId: place.cooperativeId || null,
          unit: place.unit,
          createdById: actor.id,
          passwordHash,
          mustChangePassword: true,
        },
      });
      await this.accounts.pushNotice(tx, created.id, {
        kind: 'credentials',
        title: 'Your DCS account was opened',
        detail: `${actor.name} opened it as ${role.name}. Sign in with your username (${username}) and the temporary password you were given, then choose your own password.`,
      });
      await this.audit.log(
        actor,
        {
          action: `Gave ${role.shortName} access to ${input.name} (${place.unit})`,
          module: MODULE,
          recordId: created.id,
          cooperativeId: place.cooperativeId || null,
        },
        tx,
      );
      return created;
    });
    this.notifier.accountOpened(
      { name: account.name, email: account.email },
      { username: account.username, role: role.name, openedBy: actor.name, temporaryPassword },
    );
    return {
      account: this.view(me, account, new Map([[me.id, me.name]])),
      temporaryPassword,
      message: `${account.name} can sign in as ${account.username} with the temporary password, also sent to ${account.email}.`,
    };
  }

  // ── Update ───────────────────────────────────────────────────────────

  async update(id: string, input: UpdateAccountDto) {
    const actor = await this.actors.authorize(...USERS_PAGE_PERMISSIONS);
    const me = await this.me(actor);
    const target = await this.manageable(me, id);
    const roleId = this.roleOf(input.role);
    if (roleId !== target.role && !this.access.grantableRoles(actor.role).includes(roleId)) {
      throw RuleException.forbidden('You cannot give this role.');
    }
    const place = await this.placement(actor, roleId, input);
    const taken = await this.db.account.findFirst({
      where: { id: { not: id }, email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) {
      throw RuleException.conflict('Another account already uses this email.', {
        email: 'Another account already uses this email.',
      });
    }
    const label = (role: string) => this.access.role(role as RoleId)?.shortName ?? role;
    return this.db.$transaction(async (tx) => {
      const after = await tx.account.update({
        where: { id },
        data: {
          name: input.name,
          email: input.email,
          phone: input.phone,
          role: roleId,
          cooperativeId: place.cooperativeId || null,
          unit: place.unit,
        },
      });
      const changes = (
        [
          ['name', target.name, after.name],
          ['email', target.email, after.email],
          ['phone', target.phone || '—', after.phone || '—'],
          ['role', label(target.role), label(after.role)],
          ['cooperative or area', target.unit, after.unit],
        ] as const
      )
        .filter(([, from, to]) => from !== to)
        .map(([name, from, to]) => `${name}: ${from} → ${to}`);
      if (changes.length) {
        await this.audit.log(
          actor,
          {
            action: `Edited the account of ${after.name}`,
            module: MODULE,
            recordId: after.id,
            cooperativeId: after.cooperativeId,
            detail: changes.join('; '),
          },
          tx,
        );
      }
      return {
        message: changes.length ? `Saved the changes to ${after.name}'s account.` : 'Nothing changed.',
        account: this.view(me, after, new Map([[me.id, me.name]])),
      };
    });
  }

  /** Assigns another role of the same kind of placement (matrix: "Assign role"). */
  async assignRole(accountId: string, role: string) {
    const actor = await this.actors.authorize('users.role.assign');
    const roleId = this.roleOf(role);
    const me = await this.me(actor);
    const target = await this.manageable(me, accountId);
    if (target.role === roleId) return { message: 'Nothing changed.' };
    const from = this.access.role(target.role as RoleId);
    const to = this.access.role(roleId);
    if (from.scope !== to.scope) {
      throw new RuleException(
        `${from.shortName} and ${to.shortName} work in different places (${from.scope} and ${to.scope}). Change the role in Users & access → Edit, where you also choose the ${to.scope === 'cooperative' ? 'cooperative' : to.scope}.`,
      );
    }
    await this.db.$transaction(async (tx) => {
      await tx.account.update({ where: { id: accountId }, data: { role: roleId } });
      await this.audit.log(
        actor,
        {
          action: `Assigned role "${to.name}" to ${target.name}`,
          module: MODULE,
          recordId: accountId,
          cooperativeId: target.cooperativeId,
          detail: `role: ${from.shortName} → ${to.shortName}`,
        },
        tx,
      );
      await this.audit.log(
        actor,
        {
          action: `Assigned role "${to.name}" to ${target.name}`,
          module: MODULE,
          recordId: `role:${roleId}`,
          detail: `was ${from.shortName}`,
        },
        tx,
      );
    });
    return { message: `${target.name} is now ${to.shortName}.` };
  }

  // ── Password and status ──────────────────────────────────────────────

  async resetPassword(id: string) {
    const actor = await this.actors.authorize(...USERS_PAGE_PERMISSIONS, 'users.account.reset-password');
    const me = await this.me(actor);
    const target = await this.manageable(me, id);
    const temporaryPassword = AccountsService.temporaryPassword();
    const passwordHash = await this.hasher.hash(temporaryPassword);
    await this.db.$transaction(async (tx) => {
      await tx.account.update({ where: { id }, data: { passwordHash, mustChangePassword: true } });
      await this.accounts.pushNotice(tx, id, {
        kind: 'password',
        title: 'Your password was reset',
        detail: `${actor.name} reset it and gave you a temporary password. Sign in with it, then choose your own password. If you did not ask for this, contact them.`,
      });
      // Requests to reset this account are answered.
      await tx.accountNotice.deleteMany({ where: { kind: 'reset-request', about: id } });
      await this.audit.log(
        actor,
        {
          action: `Reset the password of ${target.name}`,
          module: MODULE,
          recordId: id,
          cooperativeId: target.cooperativeId,
          detail: 'A temporary password was issued.',
        },
        tx,
      );
    });
    await this.tokens.revokeAll(id);
    this.notifier.passwordReset(
      { name: target.name, email: target.email },
      { username: target.username, by: actor.name, temporaryPassword },
    );
    return {
      username: target.username,
      temporaryPassword,
      message: `Give ${target.name} the temporary password (also sent to ${target.email}). It is shown only once.`,
    };
  }

  async setStatus(id: string, input: AccountStatusDto) {
    const actor = await this.actors.authorize(
      input.active ? 'users.account.activate' : 'users.account.deactivate',
      ...USERS_PAGE_PERMISSIONS,
    );
    const me = await this.me(actor);
    const target = await this.manageable(me, id);
    const reason = input.reason.trim();
    if (!input.active && reason.length < 5) {
      throw new RuleException('Give the reason. The person will see it when they try to sign in.', {
        reason: 'Required (5 characters or more).',
      });
    }
    const status = input.active ? 'Active' : 'Inactive';
    if (target.status === status) {
      throw new RuleException(`${target.name}'s account is already ${status.toLowerCase()}.`);
    }
    await this.db.$transaction(async (tx) => {
      await tx.account.update({
        where: { id },
        data: { status, statusReason: input.active ? '' : reason },
      });
      await this.accounts.pushNotice(tx, id, {
        kind: 'status',
        title: input.active ? 'Your account was activated' : 'Your account was deactivated',
        detail: input.active
          ? 'You can sign in to DCS again.'
          : `Reason: ${reason}. You cannot sign in until it is activated again.`,
      });
      await this.audit.log(
        actor,
        {
          action: `${input.active ? 'Activated' : 'Deactivated'} the account of ${target.name}`,
          module: MODULE,
          recordId: id,
          cooperativeId: target.cooperativeId,
          ...(input.active ? {} : { detail: `Reason: ${reason}` }),
        },
        tx,
      );
    });
    if (!input.active) await this.tokens.revokeAll(id);
    this.notifier.accountStatus({ name: target.name, email: target.email }, { active: input.active, reason, by: actor.name });
    return { message: input.active ? `${target.name} can sign in again.` : `${target.name} is signed out and cannot sign in.` };
  }

  /** Deletes an account. Past records keep the person's name; the deletion is logged. */
  async remove(id: string) {
    const actor = await this.actors.authorize('users.account.delete');
    const me = await this.me(actor);
    const target = await this.db.account.findUnique({ where: { id } });
    if (!target || !this.access.canDeleteAccount(ref(me), ref(target))) {
      throw RuleException.forbidden('You cannot delete this account.');
    }
    await this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Account', id);
      await tx.account.delete({ where: { id } });
      await tx.refreshToken.deleteMany({ where: { userId: id } });
      await this.audit.log(
        actor,
        {
          action: `Deleted the account of ${target.name} (${this.access.role(target.role as RoleId)?.shortName ?? target.role}, ${target.unit})`,
          module: MODULE,
          recordId: id,
          cooperativeId: target.cooperativeId,
          detail: target.lastLoginAt
            ? `Used account; last sign-in ${iso(target.lastLoginAt).slice(0, 10)}. Past records keep the name.`
            : 'Never signed in.',
        },
        tx,
      );
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async me(actor: Actor) {
    return this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
  }

  private async manageable(me: Account, id: string) {
    const target = await this.db.account.findUnique({ where: { id } });
    if (!target || !this.access.canManageAccount(ref(me), ref(target))) {
      throw RuleException.forbidden('You cannot change this account.');
    }
    return target;
  }

  private async assertFree(email: string, username: string) {
    const existing = await this.db.account.findFirst({
      where: { OR: [{ username }, { email: { equals: email, mode: 'insensitive' } }] },
      select: { id: true },
    });
    if (existing) {
      throw RuleException.conflict('An account with this email already exists.', {
        email: 'An account with this email already exists.',
      });
    }
  }

  /**
   * Where the account belongs: its cooperative, or the area an oversight role
   * covers. The Board can only place people in its own cooperative.
   */
  /** A role as it applies now (published or created in DCS), or a field error. */
  private roleOf(id: string): RoleId {
    if (!this.access.hasRole(id)) throw new RuleException('Choose a role.', { role: 'This role does not exist.' });
    return id;
  }

  /** Where the account belongs, from the role's data scope: the agency, a district or sector, or a cooperative. */
  private async placement(
    actor: Actor,
    roleId: RoleId,
    input: GrantAccessDto,
  ): Promise<{ cooperativeId: string; unit: string }> {
    const { scope } = this.access.role(roleId);
    if (scope === 'national') {
      return { cooperativeId: '', unit: 'Rwanda Cooperative Agency' };
    }
    if (scope === 'district' || scope === 'sector') {
      const area = input.area.replace(/\s+(District|Sector)$/i, '').trim();
      if (!area) {
        throw new RuleException(`Enter the ${scope} this person covers.`, { area: 'Required.' });
      }
      return { cooperativeId: '', unit: `${area} ${scope === 'district' ? 'District' : 'Sector'}` };
    }
    if (this.access.grantsAcrossCooperatives(actor.role)) {
      const cooperative = input.cooperativeId
        ? await this.db.cooperative.findUnique({ where: { id: input.cooperativeId } })
        : null;
      if (!cooperative) throw new RuleException('Choose the cooperative.', { cooperativeId: 'Required.' });
      return { cooperativeId: cooperative.id, unit: cooperative.name };
    }
    if (!actor.cooperativeId) throw RuleException.forbidden('You cannot place people in a cooperative.');
    return { cooperativeId: actor.cooperativeId, unit: actor.unit };
  }

  private scopeWhere(actor: Actor) {
    return actor.scope === 'all' ? {} : { cooperativeId: { in: actor.scope } };
  }

  private logins(rows: Account[], limit: number) {
    return rows
      .filter((row) => row.lastLoginAt)
      .sort((a, b) => b.lastLoginAt!.getTime() - a.lastLoginAt!.getTime())
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        name: row.name,
        username: row.username,
        role: this.access.role(row.role as RoleId)?.shortName ?? row.role,
        unit: row.unit,
        lastLoginAt: iso(row.lastLoginAt),
      }));
  }

  private view(me: Account, row: Account, names: Map<string, string>): UserAccountDto {
    const role = this.access.role(row.role as RoleId) ?? baselineRoles['member'];
    return {
      ...this.accounts.toDto(row),
      roleName: role.name,
      roleShortName: role.shortName,
      createdByName: row.createdById ? (names.get(row.createdById) ?? '') : '',
      canManage: this.access.canManageAccount(ref(me), ref(row)),
      canDelete: this.access.canDeleteAccount(ref(me), ref(row)),
    };
  }
}
