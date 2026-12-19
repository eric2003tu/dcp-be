import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service.js';
import type { AccessLevel } from '../access/permissions.js';
import type { RoleId } from '../access/roles.js';
import type { Db } from '../database/tx.js';
import { unitCovers } from '../common/actor.js';
import type { NoticeInput } from './accounts.service.js';

/** Who a notice leaves out: usually whoever took the step. */
type Except = { except?: string };

/**
 * In-app notices of the record workflows (the bell): to a person by name, or
 * to everyone of a cooperative whose role takes the next step. Written in the
 * transaction of the change, so a notice never announces something that was
 * not saved.
 */
@Injectable()
export class NoticesService {
  constructor(private readonly access: AccessService) {}

  /** To the active account of that name in the cooperative, if there is one. */
  toPerson(db: Db, cooperativeId: string, name: string, notice: NoticeInput) {
    return this.toPeople(db, cooperativeId, [name], notice);
  }

  async toPeople(db: Db, cooperativeId: string, names: string[], notice: NoticeInput, { except }: Except = {}) {
    const wanted = [...new Set(names)].filter((name) => name && name !== except);
    if (!wanted.length) return 0;
    const accounts = await db.account.findMany({ where: { cooperativeId, name: { in: wanted }, status: 'Active' }, select: { id: true } });
    return this.write(db, accounts, notice);
  }

  /**
   * To the people of the cooperative who hold a permission themselves
   * (deputies, who act only in someone's absence, are not disturbed), or who
   * hold it at one of `levels`.
   */
  async toHolders(db: Db, cooperativeId: string, permission: string, notice: NoticeInput, { except, levels }: Except & { levels?: AccessLevel[] } = {}) {
    const roles = this.holders(permission, levels);
    if (!roles.length) return 0;
    const accounts = await db.account.findMany({
      where: { cooperativeId, role: { in: roles }, status: 'Active', ...(except ? { name: { not: except } } : {}) },
      select: { id: true },
    });
    return this.write(db, accounts, notice);
  }

  /** To the active people of the national bodies (RCA, the administrators) whose role holds a permission. */
  async toNational(db: Db, permission: string, notice: NoticeInput) {
    const roles = this.holders(permission).filter((role) => this.access.role(role).scope === 'national');
    if (!roles.length) return 0;
    const accounts = await db.account.findMany({ where: { role: { in: roles }, status: 'Active' }, select: { id: true } });
    return this.write(db, accounts, notice);
  }

  /**
   * To the people outside the cooperative who oversee it and hold a
   * permission: RCA, and the officers of its district and sector. Returns who
   * was told.
   */
  async toOverseers(db: Db, cooperativeId: string, permission: string, notice: NoticeInput) {
    const roles = this.holders(permission).filter((role) => this.access.role(role).scope !== 'cooperative');
    if (!roles.length) return [];
    const [place, accounts] = await Promise.all([
      db.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { district: true, sector: true } }),
      db.account.findMany({ where: { role: { in: roles }, status: 'Active' }, select: { id: true, name: true, role: true, unit: true } }),
    ]);
    const told = accounts.filter((account) => {
      const { scope } = this.access.role(account.role as RoleId);
      return scope === 'national' || (scope !== 'cooperative' && unitCovers(scope, account.unit, place));
    });
    await this.write(db, told, notice);
    return told.map((account) => ({ name: account.name, role: this.access.role(account.role as RoleId).shortName }));
  }

  /** One insert for everyone: a whole cooperative can be told at once. */
  private async write(db: Db, accounts: { id: string }[], notice: NoticeInput) {
    if (accounts.length) await db.accountNotice.createMany({ data: accounts.map((account) => ({ accountId: account.id, ...notice })) });
    return accounts.length;
  }

  /** Roles that hold a permission, deputies left out unless `levels` asks for them. */
  holders(permission: string, levels: AccessLevel[] = ['yes', 'own', 'all', 'conditional']) {
    return this.access.roleIds().filter((role) => {
      const level = this.access.accessFor(role, permission);
      return level !== null && levels.includes(level);
    });
  }
}
