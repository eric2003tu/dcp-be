import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import { STAFF_ROLES } from '../access/roles.js';

/**
 * The people of a cooperative invited to its general assemblies and allowed
 * to vote: its active members (register) and the active accounts of its
 * members, board and committee; with `withStaff`, also its employees (e.g. to
 * own action items).
 */
@Injectable()
export class RosterService {
  constructor(private readonly db: PrismaService) {}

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
    return [...new Set([...accounts, ...members].map((row) => row.name))].sort((a, b) => a.localeCompare(b));
  }
}
