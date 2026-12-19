import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service.js';
import { STAFF_ROLES, type RoleGroup } from '../access/roles.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import type { MeetingPeople } from './meeting-rules.js';

const sorted = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b));

/**
 * The people of a cooperative invited to its general assemblies and allowed
 * to vote: its active members (register) and the active accounts of its
 * members, board and committee; with `withStaff`, also its employees (e.g. to
 * own action items).
 */
@Injectable()
export class RosterService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
  ) {}

  async roster(cooperativeId: string, { withStaff = false } = {}, db: Db = this.db): Promise<string[]> {
    if (!cooperativeId) return [];
    const [accounts, members] = await Promise.all([
      db.account.findMany({
        where: {
          cooperativeId,
          status: 'Active',
          ...(withStaff ? {} : { role: { notIn: STAFF_ROLES } }),
        },
        select: { name: true },
      }),
      db.member.findMany({ where: { cooperativeId, status: 'Active' }, select: { name: true } }),
    ]);
    return sorted([...accounts, ...members].map((row) => row.name));
  }

  /** Everyone, the Board and the Supervisory Committee of a cooperative, by name. */
  async people(cooperativeId: string, db: Db = this.db): Promise<MeetingPeople> {
    const [everyone, leaders] = await Promise.all([this.roster(cooperativeId, {}, db), this.leaders(cooperativeId, db)]);
    return { everyone, ...leaders };
  }

  private async leaders(cooperativeId: string, db: Db) {
    const roles = (group: RoleGroup) => this.access.roleIds().filter((role) => this.access.role(role).group === group);
    const [board, committee] = [roles('Board of Directors'), roles('Supervisory Committee')];
    const accounts = await db.account.findMany({
      where: { cooperativeId, status: 'Active', role: { in: [...board, ...committee] } },
      select: { name: true, role: true },
    });
    const of = (wanted: string[]) => sorted(accounts.filter((account) => wanted.includes(account.role)).map((account) => account.name));
    return { board: of(board), committee: of(committee) };
  }

  /** The invitation groups with their members and membership numbers ('' for a person outside the register). */
  async audiences(cooperativeId: string) {
    const [people, members] = await Promise.all([
      this.people(cooperativeId),
      this.db.member.findMany({ where: { cooperativeId, status: 'Active' }, select: { id: true, name: true } }),
    ]);
    const numbers = new Map(members.map((member) => [member.name, member.id]));
    const group = <A extends string>(audience: A, names: string[]) => ({
      audience,
      count: names.length,
      members: names.map((name) => ({ memberId: numbers.get(name) ?? '', name })),
    });
    return [
      group('All members', people.everyone),
      group('Board of Directors', people.board),
      group('Supervisory Committee', people.committee),
    ];
  }

  /** Names for people chosen by name or membership number, and the ones the cooperative does not have. */
  async resolve(cooperativeId: string, chosen: string[], db: Db = this.db): Promise<{ names: string[]; unknown: string[] }> {
    if (!chosen.length) return { names: [], unknown: [] };
    const [everyone, members] = await Promise.all([
      this.roster(cooperativeId, {}, db),
      db.member.findMany({ where: { cooperativeId, status: 'Active', id: { in: chosen } }, select: { id: true, name: true } }),
    ]);
    const known = new Set(everyone);
    const byNumber = new Map(members.map((member) => [member.id, member.name]));
    const names: string[] = [];
    const unknown: string[] = [];
    for (const entry of chosen) {
      const name = known.has(entry) ? entry : byNumber.get(entry);
      if (name) names.push(name);
      else unknown.push(entry);
    }
    return { names: [...new Set(names)], unknown };
  }

  /** The office each person holds, as the cooperative's accounts say it, e.g. "Treasurer". */
  async designations(names: string[], cooperativeIds: string[], db: Db = this.db): Promise<Map<string, string>> {
    if (!names.length) return new Map();
    const accounts = await db.account.findMany({
      where: { name: { in: names }, cooperativeId: { in: cooperativeIds } },
      select: { name: true, role: true, cooperativeId: true },
    });
    return new Map(accounts.map((account) => [`${account.cooperativeId}/${account.name}`, this.access.hasRole(account.role) ? this.access.role(account.role).name : '']));
  }
}
