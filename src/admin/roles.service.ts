import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AccessService } from '../access/access.service.js';
import { ActorService } from '../access/actor.service.js';
import { CUSTOM_ROLE_PREFIX, LOCKED_ROLES, SCOPE_LABEL, type CustomRoleId, type RoleId } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { slug } from '../common/slug.js';
import { TokenService } from '@nestjs/authentication';
import type { CreateRoleDto, RoleStatusDto, UpdateRoleDto } from './dto/admin.dto.js';
import { PrivilegesService } from './privileges.service.js';

const MODULE = 'User management';

/**
 * Role management by the System Administrator (matrix rows "Create, Update,
 * Activate, Deactivate, Assign role"). The 18 roles of the published matrix
 * are the baseline; created roles are added to it, changes are saved per role
 * and apply from the next request.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly tokens: TokenService,
    private readonly privileges: PrivilegesService,
  ) {}

  async list() {
    await this.access.ensureFresh();
    const counts = await this.db.account.groupBy({ by: ['role'], _count: { _all: true } });
    return this.access.roleIds().map((id) => {
      const role = this.access.role(id);
      const published = this.access.publishedRole(id);
      return {
        ...role,
        publishedName: published.name,
        publishedShortName: published.shortName,
        changed: this.access.roleChanged(id),
        locked: LOCKED_ROLES.has(id),
        custom: this.access.isCustomRole(id),
        accounts: counts.find((row) => row.role === id)?._count._all ?? 0,
        privileges: this.access.granted(id).length,
      };
    });
  }

  /**
   * A new role with its group, data scope and privileges. It works like the
   * published roles from the next request: it can be given to accounts,
   * renamed, deactivated, and its privileges changed.
   */
  async create(input: CreateRoleDto) {
    const actor = await this.actors.authorize('users.role.create');
    await this.access.ensureFresh();
    const privileges = Object.entries(input.privileges);
    if (privileges.length && !this.access.can(actor.role, 'users.privilege.assign')) {
      throw RuleException.forbidden('Your role may create roles but not give privileges. Create it without privileges.');
    }
    const unknown = privileges.filter(([key]) => !this.access.privilegeRow(key)).map(([key]) => key);
    if (unknown.length) throw new RuleException(`Unknown privilege: ${unknown.join(', ')}.`);
    this.assertNamesFree(input);

    const id = await this.newId(input.shortName);
    await this.db.$transaction(async (tx) => {
      await tx.customRole.create({
        data: {
          id,
          name: input.name,
          shortName: input.shortName,
          group: input.group,
          scope: input.scope,
          createdBy: actor.name,
        },
      });
      // The description is kept where every role's is, so it is edited the same way.
      if (input.description) {
        await tx.roleSetting.create({ data: { roleId: id, description: input.description, updatedBy: actor.name } });
      }
      await this.audit.log(
        actor,
        {
          action: `Created role "${input.name}"`,
          module: MODULE,
          recordId: `role:${id}`,
          detail: `Short name: ${input.shortName}; group: ${input.group}; data: ${SCOPE_LABEL[input.scope]}; ${privileges.length} privilege${privileges.length === 1 ? '' : 's'}`,
        },
        tx,
      );
    });
    await this.access.reload();
    // The same assignment (checks, history per privilege) as the "Privileges by role" page.
    if (privileges.length) await this.privileges.assignRole(id, Object.fromEntries(privileges));
    return {
      id,
      message: `Role "${input.name}" created with ${privileges.length} privilege${privileges.length === 1 ? '' : 's'}. Give it to people in Users & access.`,
    };
  }

  async update(id: string, input: UpdateRoleDto) {
    const actor = await this.actors.authorize('users.role.update');
    const role = this.role(id);
    const current = this.access.role(role);
    this.assertNamesFree(input, role);
    const published = this.access.publishedRole(role);
    const changes = (
      [
        ['name', current.name, input.name],
        ['short name', current.shortName, input.shortName],
        ['description', current.description ?? '', input.description],
      ] as const
    )
      .filter(([, from, to]) => from !== to)
      .map(([label, from, to]) => `${label}: ${from || '—'} → ${to || '—'}`);
    if (!changes.length) return { message: 'Nothing changed.' };
    await this.db.$transaction(async (tx) => {
      await tx.roleSetting.upsert({
        where: { roleId: role },
        create: {
          roleId: role,
          name: input.name === published.name ? null : input.name,
          shortName: input.shortName === published.shortName ? null : input.shortName,
          description: input.description || null,
          updatedBy: actor.name,
        },
        update: {
          name: input.name === published.name ? null : input.name,
          shortName: input.shortName === published.shortName ? null : input.shortName,
          description: input.description || null,
          updatedBy: actor.name,
        },
      });
      await this.audit.log(
        actor,
        { action: `Updated role "${input.name}"`, module: MODULE, recordId: `role:${role}`, detail: changes.join('; ') },
        tx,
      );
    });
    await this.access.reload();
    return { message: 'Role updated.' };
  }

  /** A deactivated role holds no privilege; its users are signed out and see the reason at sign-in. */
  async setActive(id: string, input: RoleStatusDto) {
    const actor = await this.actors.authorize(input.active ? 'users.role.activate' : 'users.role.deactivate');
    const role = this.role(id);
    const reason = input.reason.trim();
    if (!input.active && LOCKED_ROLES.has(role)) {
      throw new RuleException('The System Administrator role cannot be deactivated.');
    }
    if (!input.active && reason.length < 5) {
      throw new RuleException('Check the highlighted fields.', {
        reason: 'Say why: its users read this when they try to sign in.',
      });
    }
    const current = this.access.role(role);
    if ((current.active !== false) === input.active) {
      return { message: `The role is already ${input.active ? 'active' : 'inactive'}.` };
    }
    await this.db.$transaction(async (tx) => {
      await tx.roleSetting.upsert({
        where: { roleId: role },
        create: { roleId: role, active: input.active, inactiveReason: input.active ? null : reason, updatedBy: actor.name },
        update: { active: input.active, inactiveReason: input.active ? null : reason, updatedBy: actor.name },
      });
      await this.audit.log(
        actor,
        {
          action: `${input.active ? 'Activated' : 'Deactivated'} role "${current.name}"`,
          module: MODULE,
          recordId: `role:${role}`,
          ...(input.active ? {} : { detail: `Reason: ${reason}` }),
        },
        tx,
      );
    });
    await this.access.reload();
    if (!input.active) {
      const holders = await this.db.account.findMany({ where: { role }, select: { id: true } });
      for (const holder of holders) await this.tokens.revokeAll(holder.id);
    }
    return {
      message: input.active
        ? 'Role activated. Its users can sign in again.'
        : 'Role deactivated. Its users are signed out and see the reason.',
    };
  }

  private role(id: string): RoleId {
    if (!this.access.hasRole(id)) throw RuleException.notFound('Unknown role.');
    return id;
  }

  /** Two roles may not share a name or short name: people pick roles by them. */
  private assertNamesFree(input: { name: string; shortName: string }, except?: RoleId) {
    const others = this.access.roles().filter((role) => role.id !== except);
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    const fields: Record<string, string> = {};
    const name = others.find((role) => same(role.name, input.name));
    if (name) fields['name'] = `"${name.name}" already has this name.`;
    const short = others.find((role) => same(role.shortName, input.shortName));
    if (short) fields['shortName'] = `"${short.name}" already uses this short name.`;
    if (Object.keys(fields).length) throw RuleException.conflict('Check the highlighted fields.', fields);
  }

  /** custom-<short name>, numbered when taken. */
  private async newId(shortName: string): Promise<CustomRoleId> {
    const base: CustomRoleId = `${CUSTOM_ROLE_PREFIX}${slug(shortName, 40) || 'role'}`;
    for (let n = 1; ; n++) {
      const id: CustomRoleId = n === 1 ? base : `${base}-${n}`;
      if (this.access.hasRole(id)) continue;
      if (!(await this.db.customRole.findUnique({ where: { id }, select: { id: true } }))) return id;
    }
  }
}
