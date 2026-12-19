import type { Db } from '../database/tx.js';

/** "No member may hold more than five times the share value" until RCA sets another limit. */
export const DEFAULT_MAX_SHARES = 5;

/** RCA's limit on the shares one member may hold in a cooperative (R18). */
export async function maxSharesPerMember(db: Db): Promise<number> {
  const rules = await db.governanceRules.findUnique({ where: { id: 1 }, select: { maxSharesPerMember: true } });
  return rules?.maxSharesPerMember ?? DEFAULT_MAX_SHARES;
}

export const sharesText = (count: number) => `${count} share${count === 1 ? '' : 's'}`;
