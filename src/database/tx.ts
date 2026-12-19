import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from './prisma.service.js';

/** The client inside `$transaction(async (tx) => …)`. */
export type Tx = Prisma.TransactionClient;
/** Either the root client or a transaction: read helpers accept both. */
export type Db = PrismaService | Tx;

/**
 * Tables whose rows a workflow step locks. Listed here so a table name is
 * never built from input.
 */
const LOCKABLE = {
  Announcement: 'id',
  Meeting: 'id',
  Minutes: 'id',
  RuleDocument: 'id',
  Election: 'id',
  ElectionPlan: 'id',
  Member: 'id',
  ShareOffer: 'id',
  SharePayment: 'id',
  SharePayout: 'id',
  ShareCommitment: 'id',
  ShareValueChange: 'id',
  Cooperative: 'id',
  BankAccount: 'id',
  Transaction: 'id',
  Transfer: 'id',
  Plan: 'id',
  Harvest: 'id',
  Sale: 'id',
  MarketProduct: 'id',
  PurchaseRequest: 'id',
  ProductionContribution: 'id',
  ProductionConsolidation: 'id',
  Product: 'id',
  CoopValueChain: 'id',
  ComplianceCase: 'ref',
  ExternalReview: 'ref',
  CorrectiveAction: 'ref',
  Asset: 'id',
  Liability: 'id',
  ProfitStatement: 'id',
  BalanceSheet: 'id',
  LedgerEntry: 'id',
  DividendYear: 'id',
  Account: 'id',
} as const;

export type Lockable = keyof typeof LOCKABLE;

/**
 * Locks one row until the transaction ends (`SELECT … FOR UPDATE`), so two
 * requests acting on the same record run one after the other: the second
 * sees the first one's result. Returns whether the row exists.
 */
export async function lockRow(tx: Tx, table: Lockable, id: string): Promise<boolean> {
  const column = LOCKABLE[table];
  const rows = await tx.$queryRaw<{ found: number }[]>(
    Prisma.sql`SELECT 1 AS found FROM ${Prisma.raw(`"${table}"`)} WHERE ${Prisma.raw(`"${column}"`)} = ${id} FOR UPDATE`,
  );
  return rows.length > 0;
}

/** Locks several rows of a table, in id order so two lists never deadlock. */
export async function lockRows(tx: Tx, table: Lockable, ids: string[]): Promise<void> {
  const column = Prisma.raw(`"${LOCKABLE[table]}"`);
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE ${column} = ANY(${ids}) ORDER BY ${column} FOR UPDATE`);
}

/**
 * Serialises work on a key that has no row yet (e.g. "the open share offer of
 * cooperative X"): a transaction-scoped advisory lock.
 */
export async function lockKey(tx: Tx, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Next value of a named sequence, atomically (one upsert). */
export async function nextValue(db: Db, key: string, start = 0): Promise<number> {
  return nextValues(db, key, 1, start);
}

/** Takes `count` values of a named sequence at once; returns the first of them. */
export async function nextValues(db: Db, key: string, count: number, start = 0): Promise<number> {
  const rows = await db.$queryRaw<{ value: number }[]>`
    INSERT INTO "Counter" ("key", "value") VALUES (${key}, ${start + count})
    ON CONFLICT ("key") DO UPDATE SET "value" = "Counter"."value" + ${count}
    RETURNING "value"`;
  return Number(rows[0]!.value) - count + 1;
}

/** A reference such as `MTG-2026-004`: prefix, year and a sequence per prefix and year. */
export async function nextRef(
  db: Db,
  prefix: string,
  { year = new Date().getUTCFullYear(), pad = 3, start = 0 } = {},
): Promise<string> {
  const value = await nextValue(db, `${prefix}-${year}`, start);
  return `${prefix}-${year}-${String(value).padStart(pad, '0')}`;
}
