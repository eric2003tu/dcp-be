import type { Db } from '../database/tx.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { Actor } from '../common/actor.js';
import { num } from '../common/money.js';
import type { Prisma } from '../generated/prisma/client.js';

const KEY = 'finance.expense.authorise';

type Expense = { cooperativeId: string; amount: Prisma.Decimal | number; recordedBy: string };

/** Active people of the cooperative who authorise expenses up to the limit (the Manager). */
async function managersOf(db: Db, notices: Pick<NoticesService, 'holders'>, cooperativeId: string) {
  const rows = await db.account.findMany({
    where: { cooperativeId, status: 'Active', role: { in: notices.holders(KEY, ['yes', 'all', 'own']) } },
    select: { name: true },
  });
  return rows.map((row) => row.name);
}

const limitOf = async (db: Db, cooperativeId: string) =>
  num((await db.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { expenseLimit: true } })).expenseLimit);

/**
 * Who authorises an expense (R12): the Chairperson above the cooperative's
 * limit, the Manager below it. An expense only its own recorder could
 * authorise goes to the Chairperson too, so it never waits for nobody.
 */
export async function whoAuthorises(db: Db, notices: Pick<NoticesService, 'holders'>, expense: Expense) {
  const { limit, isChairs } = await expenseRule(db, notices, expense.cooperativeId);
  return { limit, chair: isChairs(expense) };
}

/** The rule of one cooperative, for many expenses at once. */
export async function expenseRule(db: Db, notices: Pick<NoticesService, 'holders'>, cooperativeId: string) {
  const [limit, managers] = await Promise.all([limitOf(db, cooperativeId), managersOf(db, notices, cooperativeId)]);
  const isChairs = (expense: Pick<Expense, 'amount' | 'recordedBy'>) =>
    num(expense.amount) > limit || !managers.some((name) => name !== expense.recordedBy);
  return { limit, isChairs };
}

/** The expenses waiting for this person's authorisation, as a `where`; null when there are none to ask for. */
export async function expensesToAuthorise(
  db: Db,
  notices: Pick<NoticesService, 'holders'>,
  actor: Pick<Actor, 'name' | 'cooperativeId' | 'level'>,
): Promise<Prisma.TransactionWhereInput | null> {
  if (!actor.cooperativeId) return null;
  const waiting = { cooperativeId: actor.cooperativeId, type: 'Expense', status: 'Pending validation', authorisedBy: '' };
  const [limit, managers] = await Promise.all([limitOf(db, actor.cooperativeId), managersOf(db, notices, actor.cooperativeId)]);
  if (actor.level !== 'conditional') return { ...waiting, amount: { lte: limit }, recordedBy: { not: actor.name } };
  // Recorded by the only person who could authorise it, or nobody can.
  const alone = managers.length === 0 ? [{}] : managers.length === 1 ? [{ recordedBy: managers[0]! }] : [];
  return { ...waiting, recordedBy: { not: actor.name }, OR: [{ amount: { gt: limit } }, ...alone] };
}
