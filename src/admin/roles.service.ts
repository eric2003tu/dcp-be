import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AccessService } from '../access/access.service.js';
import { ActorService } from '../access/actor.service.js';
import { LOCKED_ROLES, ROLE_IDS, isRoleId, roles as published, type RoleId } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { TokenService } from '@nestjs/authentication';
import type { RoleStatusDto, UpdateRoleDto } from './dto/admin.dto.js';

const MODULE = 'User management';

/**
 * Role management by the System Administrator (matrix rows "Update, Activate,
 * Deactivate, Assign role"). The 18 roles of the published matrix are the
 * baseline; changes are saved per role and apply from the next request.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly tokens: TokenService,
  ) {}

  async list() {
    await this.access.ensureFresh();
    const counts = await this.db.account.groupBy({ by: ['role'], _count: { _all: true } });
    return ROLE_IDS.map((id) => {
      const role = this.access.role(id);
      return {
        ...role,
        publishedName: published[id].name,
        publishedShortName: published[id].shortName,
        changed: this.access.roleChanged(id),
        locked: LOCKED_ROLES.has(id),
        accounts: counts.find((row) => row.role === id)?._count._all ?? 0,
        privileges: this.access.granted(id).length,
      };
    });
  }

  async update(id: string, input: UpdateRoleDto) {
    const actor = await this.actors.authorize('users.role.update');
    const role = this.role(id);
    const current = this.access.role(role);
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
          name: input.name === published[role].name ? null : input.name,
          shortName: input.shortName === published[role].shortName ? null : input.shortName,
          description: input.description || null,
          updatedBy: actor.name,
        },
        update: {
          name: input.name === published[role].name ? null : input.name,
          shortName: input.shortName === published[role].shortName ? null : input.shortName,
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
    if (!isRoleId(id)) throw RuleException.notFound('Unknown role.');
    return id;
  }
}
