import type { Db } from '../database/tx.js';
import { num, round2 } from '../common/money.js';
import type { MemberStandingDto } from './dto/member-document.dto.js';

/**
 * Each member's share capital: the shares they hold, what they owe for them
 * and how much of it is verified. Used for cards and certificates, and for
 * the "full share capital paid" check of election candidates.
 */
export async function shareStandings(db: Db, cooperativeId: string, member?: string): Promise<MemberStandingDto[]> {
  const [coop, members, paid] = await Promise.all([
    db.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { shareValue: true } }),
    db.member.findMany({ where: { cooperativeId, ...(member ? { name: member } : {}) }, orderBy: { id: 'asc' } }),
    db.sharePayment.groupBy({
      by: ['member'],
      where: { cooperativeId, status: 'Paid', ...(member ? { member } : {}) },
      _sum: { amount: true },
    }),
  ]);
  const shareValue = num(coop.shareValue);
  return members.map((row) => {
    const due = round2(row.shares * shareValue);
    const total = num(paid.find((entry) => entry.member === row.name)?._sum.amount);
    // Fully paid: shares bought and every franc of them verified.
    return { name: row.name, number: row.id, status: row.status, shares: row.shares, due, paid: total, fullyPaid: row.shares > 0 && total >= due };
  });
}
