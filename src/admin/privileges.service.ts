import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, type Tx } from '../database/tx.js';
import { AccessService, type AccessMap } from '../access/access.service.js';
import { ActorService } from '../access/actor.service.js';
import type { AccessLevel } from '../access/permissions.js';
import type { RoleId } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { slug } from '../common/slug.js';
import type { Actor } from '../common/actor.js';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  AssignCellsDto,
  AvailabilityDto,
  CreatePrivilegeDto,
  PrivilegesStatusDto,
  UpdatePrivilegeDto,
} from './dto/admin.dto.js';

const MODULE = 'User management';
const LEVEL_WORD: Record<AccessLevel, string> = {
  yes: 'Yes',
  own: 'Own',
  all: 'All',
  deputy: 'In absence',
  conditional: 'Conditional',
};
const AVAILABILITY_WORD = { live: 'Live', development: 'Under development', offline: 'Offline' } as const;

type Cell = { key: string; role: RoleId; level: AccessLevel | '' };

/**
 * Privilege management by the System Administrator: create, update,
 * activate, deactivate and assign. Every change is logged with its old and
 * new value and applies to every check from the next request. The published
 * matrix stays the baseline: only the differences are stored.
 */
@Injectable()
export class PrivilegesService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    await this.access.ensureFresh();
    return this.access.privilegeRows();
  }

  async create(input: CreatePrivilegeDto) {
    const actor = await this.actors.authorize('users.privilege.create');
    const key = `custom.${input.module}.${slug(input.label)}`;
    if (this.access.privilegeRow(key)) {
      throw RuleException.conflict('A privilege with this name already exists in this module.', {
        label: 'Choose another name.',
      });
    }
    const developing = input.availability === 'development';
    await this.db.$transaction(async (tx) => {
      await tx.customPrivilege.create({
        data: { key, module: input.module, label: input.label, note: input.note, createdBy: actor.name },
      });
      if (developing) {
        await tx.privilegeChange.create({
          data: {
            key,
            availability: 'development',
            availabilityNote: 'Being built. It becomes available when developers finish it.',
            availabilityUntil: input.until,
            notify: true,
            availabilityBy: actor.name,
            availabilityAt: new Date(),
            updatedBy: actor.name,
          },
        });
      }
      await this.audit.log(
        actor,
        {
          action: `Created privilege "${input.label}"`,
          module: MODULE,
          recordId: key,
          detail: `Module: ${input.module}${input.note ? `; description: ${input.note}` : ''}; ${developing ? `under development${input.until ? ` (expected ${input.until})` : ''}` : 'live'}. No role holds it yet.`,
        },
        tx,
      );
    });
    await this.access.reload();
    return { key, message: `Privilege "${input.label}" created. Assign it to roles next.` };
  }

  async update(key: string, input: UpdatePrivilegeDto) {
    const actor = await this.actors.authorize('users.privilege.update');
    const row = this.existing(key);
    const changes: string[] = [];
    if (input.label !== row.label) changes.push(`name: ${row.label} → ${input.label}`);
    if (input.note !== row.note) changes.push(`description: ${row.note || '—'} → ${input.note || '—'}`);
    if (!changes.length) return { message: 'Nothing changed.' };
    await this.db.$transaction(async (tx) => {
      if (row.custom) {
        await tx.customPrivilege.update({ where: { key }, data: { label: input.label, note: input.note } });
      } else {
        await this.change(tx, actor, key, { label: input.label, note: input.note });
      }
      await this.audit.log(
        actor,
        { action: `Updated privilege "${input.label}"`, module: MODULE, recordId: key, detail: changes.join('; ') },
        tx,
      );
    });
    await this.access.reload();
    return { message: 'Privilege updated.' };
  }

  async setActive(keys: string[], active: boolean) {
    const actor = await this.actors.authorize(active ? 'users.privilege.activate' : 'users.privilege.deactivate');
    const rows = keys.map((key) => this.existing(key));
    if (rows.length === 1 && !active && rows[0]!.locked) {
      throw new RuleException(
        'This privilege keeps the System Administrator able to manage users and privileges. It cannot be deactivated.',
      );
    }
    const targets = rows.filter((row) => row.active !== active && (active || !row.locked));
    if (!targets.length) return { message: active ? 'Already active.' : 'Nothing to deactivate (protected or already inactive).' };
    await this.db.$transaction(async (tx) => {
      await lockKey(tx, 'privileges');
      for (const row of targets) {
        await this.change(tx, actor, row.key, { active });
        await this.audit.log(
          actor,
          {
            action: `${active ? 'Activated' : 'Deactivated'} privilege "${row.label}"`,
            module: MODULE,
            recordId: row.key,
            detail: active
              ? 'The roles assigned to it hold it again.'
              : 'No role holds it while it is deactivated; the assignment is kept.',
          },
          tx,
        );
      }
    });
    await this.access.reload();
    const skipped = rows.length - targets.length;
    return {
      message: `${active ? 'Activated' : 'Deactivated'} ${targets.length} privilege${targets.length === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped: protected or unchanged)` : ''}.`,
    };
  }

  setManyActive(input: PrivilegesStatusDto) {
    return this.setActive(input.keys, input.active);
  }

  /** Who holds one privilege and how; roles left out lose it. */
  async assign(key: string, access: Record<string, AccessLevel | ''>) {
    this.existing(key);
    await this.access.ensureFresh();
    for (const role of Object.keys(access)) this.roleId(role);
    const cells: Cell[] = this.access.roleIds().map((role) => ({ key, role, level: access[role] ?? '' }));
    return this.assignCells({ cells });
  }

  /** One role's privileges in one go: key → level, or '' to take it away. */
  async assignRole(role: string, changes: Record<string, AccessLevel | ''>) {
    return this.assignCells({ cells: Object.entries(changes).map(([key, level]) => ({ key, role, level })) });
  }

  /** Changed cells of the matrix; one history entry per privilege, listing its changed roles. */
  async assignCells(input: AssignCellsDto) {
    const actor = await this.actors.authorize('users.privilege.assign');
    if (!input.cells.length) return { message: 'Nothing changed.' };
    await this.access.ensureFresh();
    const cells: Cell[] = input.cells.map((cell) => ({ ...cell, role: this.roleId(cell.role) }));
    for (const cell of cells) {
      const row = this.existing(cell.key);
      if (!cell.level && cell.role === 'system-admin' && row.locked) {
        throw new RuleException(
          `The System Administrator must keep "${row.label}", or nobody could manage users and privileges.`,
        );
      }
    }
    const log = new Map<string, string[]>();
    await this.db.$transaction(async (tx) => {
      await lockKey(tx, 'privileges');
      const next = new Map<string, AccessMap>();
      for (const cell of cells) {
        const current = next.get(cell.key) ?? { ...this.existing(cell.key).assigned };
        const from = current[cell.role] ?? '';
        if (from === cell.level) continue;
        if (cell.level) current[cell.role] = cell.level;
        else delete current[cell.role];
        next.set(cell.key, current);
        const lines = log.get(cell.key) ?? [];
        lines.push(
          `${this.access.role(cell.role).shortName}: ${from ? LEVEL_WORD[from] : '—'} → ${cell.level ? LEVEL_WORD[cell.level] : '—'}`,
        );
        log.set(cell.key, lines);
      }
      for (const [key, access] of next) {
        if (!log.has(key)) continue;
        await this.change(tx, actor, key, { access: access as Prisma.InputJsonValue });
        await this.audit.log(
          actor,
          {
            action: `Changed who holds privilege "${this.existing(key).label}"`,
            module: MODULE,
            recordId: key,
            detail: log.get(key)!.join('; '),
          },
          tx,
        );
      }
    });
    await this.access.reload();
    const count = [...log.values()].reduce((sum, lines) => sum + lines.length, 0);
    return {
      message: count
        ? `Saved ${count} change${count === 1 ? '' : 's'} in ${log.size} privilege${log.size === 1 ? '' : 's'}.`
        : 'Nothing changed.',
    };
  }

  /** Live, being built, or taken offline (e.g. while an error is fixed); the assignment is kept. */
  async setAvailability(key: string, input: AvailabilityDto) {
    const live = input.availability === 'live';
    const actor = await this.actors.authorize(live ? 'users.privilege.activate' : 'users.privilege.deactivate');
    const row = this.existing(key);
    if (!live && row.locked) {
      throw new RuleException(
        'This privilege keeps the System Administrator able to manage users and privileges. It must stay live.',
      );
    }
    const fields: Record<string, string> = {};
    if (input.availability === 'offline' && input.note.length < 5) {
      fields['note'] = 'Say why it is offline. The roles that use it will read this.';
    }
    assertFields(fields);
    await this.db.$transaction(async (tx) => {
      await this.change(
        tx,
        actor,
        key,
        live
          ? { availability: 'live', availabilityNote: '', availabilityUntil: '', notify: true, availabilityBy: '', availabilityAt: null }
          : {
              availability: input.availability,
              availabilityNote: input.note,
              availabilityUntil: input.until,
              notify: input.notify,
              availabilityBy: actor.name,
              availabilityAt: new Date(),
            },
      );
      await this.audit.log(
        actor,
        {
          action: live
            ? `Brought privilege "${row.label}" back online`
            : `Set privilege "${row.label}" to ${AVAILABILITY_WORD[input.availability].toLowerCase()}`,
          module: MODULE,
          recordId: key,
          detail: [
            `${AVAILABILITY_WORD[row.availability]} → ${AVAILABILITY_WORD[input.availability]}`,
            input.note && !live && `reason: ${input.note}`,
            input.until && !live && `expected back: ${input.until}`,
            !live && (input.notify ? 'roles that hold it are notified' : 'roles not notified'),
          ]
            .filter(Boolean)
            .join('; '),
        },
        tx,
      );
    });
    await this.access.reload();
    return {
      message: live
        ? `"${row.label}" is live again.`
        : `"${row.label}" is ${AVAILABILITY_WORD[input.availability].toLowerCase()}${input.notify ? '; its roles are notified' : ''}.`,
    };
  }

  /** Back to the published matrix: drops every change to a privilege of the matrix. */
  async reset(key: string) {
    const actor = await this.actors.authorize('users.privilege.update', 'users.privilege.assign');
    const row = this.existing(key);
    if (row.custom) throw new RuleException('Privileges created in DCS have no published version.');
    await this.db.$transaction(async (tx) => {
      await tx.privilegeChange.deleteMany({ where: { key } });
      await this.audit.log(
        actor,
        { action: `Reset privilege "${row.label}" to the published matrix`, module: MODULE, recordId: key },
        tx,
      );
    });
    await this.access.reload();
    return { message: 'Privilege reset to the published matrix.' };
  }

  /** Deletes a privilege created in DCS. Privileges of the published matrix are only deactivated. */
  async remove(key: string) {
    const actor = await this.actors.authorize('users.privilege.deactivate');
    const row = this.existing(key);
    if (!row.custom) {
      throw new RuleException('Privileges of the published matrix cannot be deleted. Deactivate it instead.');
    }
    await this.db.$transaction(async (tx) => {
      await tx.customPrivilege.delete({ where: { key } });
      await tx.privilegeChange.deleteMany({ where: { key } });
      await this.audit.log(actor, { action: `Deleted privilege "${row.label}"`, module: MODULE, recordId: key }, tx);
    });
    await this.access.reload();
  }

  private existing(key: string) {
    const row = this.access.privilegeRow(key);
    if (!row) throw RuleException.notFound('This privilege no longer exists.');
    return row;
  }

  /** A role as it applies now (one of the published matrix or one created in DCS). */
  private roleId(id: string): RoleId {
    if (!this.access.hasRole(id)) throw RuleException.notFound(`Unknown role "${id}".`);
    return id;
  }

  private async change(
    tx: Tx,
    actor: Actor,
    key: string,
    data: Omit<Prisma.PrivilegeChangeUncheckedCreateInput, 'key' | 'updatedBy'>,
  ) {
    await tx.privilegeChange.upsert({
      where: { key },
      create: { key, ...data, updatedBy: actor.name },
      update: { ...data, updatedBy: actor.name },
    });
  }
}
