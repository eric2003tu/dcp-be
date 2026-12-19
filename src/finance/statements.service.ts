import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { BalanceSheet, LedgerEntry, Prisma, ProfitStatement } from '../generated/prisma/client.js';
import { FinanceService, OPEN_ACCOUNTS } from './finance.service.js';
import type { CalculateProfitDto, ReviewStatementDto, SaveBalanceSheetDto, SaveLedgerEntryDto } from './dto/statements.dto.js';

const MODULE = 'Finance';
type Line = { section: 'Assets' | 'Liabilities' | 'Equity'; item: string; amount: number };

/** Profit, balance sheet and ledger book: recorded or calculated by staff, validated by the Board. */
@Injectable()
export class StatementsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly finance: FinanceService,
  ) {}

  // ── Profit ───────────────────────────────────────────────────────────

  profitDto(row: ProfitStatement) {
    return {
      ...meta(row),
      period: row.period,
      from: day(row.from),
      to: day(row.to),
      accountId: row.accountId,
      income: num(row.income),
      expenses: num(row.expenses),
      profit: num(row.profit),
      status: row.status as 'Pending validation' | 'Validated' | 'Returned',
      calculatedBy: row.calculatedBy,
      validatedBy: row.validatedBy,
      reason: row.reason,
    };
  }

  async profits() {
    const actor = await this.actors.authorize('finance.profit.view', 'finance.profit.calculate', 'finance.profit.validate');
    const rows = await this.db.profitStatement.findMany({ where: scopeWhere(actor.scope), orderBy: { to: 'desc' } });
    return rows.map((row) => this.profitDto(row));
  }

  /**
   * Income minus expenses validated in the period. Reversed entries and their
   * reversals cancel out, so neither counts; transfers between the
   * cooperative's own accounts are not income or expenses.
   */
  async calculateProfit(input: CalculateProfitDto) {
    const actor = await this.actors.authorize('finance.profit.calculate');
    if (!actor.cooperativeId) throw RuleException.forbidden('Profits are calculated by the cooperative.');
    return this.db.$transaction(async (tx) => {
      if (input.accountId) {
        const account = await tx.bankAccount.findUnique({ where: { id: input.accountId } });
        if (!account || account.cooperativeId !== actor.cooperativeId) throw new RuleException('Choose an account of the cooperative.', { accountId: 'Not found.' });
      }
      const where = {
        cooperativeId: actor.cooperativeId,
        status: 'Validated',
        date: { gte: toDay(input.from), lte: toDay(input.to) },
        ...(input.accountId ? { accountId: input.accountId } : {}),
      };
      const [income, expenses] = await Promise.all([
        tx.transaction.aggregate({ where: { ...where, type: 'Income' }, _sum: { amount: true } }),
        tx.transaction.aggregate({ where: { ...where, type: 'Expense' }, _sum: { amount: true } }),
      ]);
      const totals = { income: num(income._sum.amount), expenses: num(expenses._sum.amount) };
      const row = await tx.profitStatement.create({
        data: {
          ...created(actor, await nextRef(tx, 'PRF')),
          period: input.period,
          from: toDay(input.from),
          to: toDay(input.to),
          accountId: input.accountId,
          ...totals,
          profit: round2(totals.income - totals.expenses),
          status: 'Pending validation',
          calculatedBy: actor.name,
        },
      });
      await this.audit.log(
        actor,
        {
          action: `Calculated profit ${row.id} for ${row.period}`,
          module: MODULE,
          recordId: row.id,
          detail: `Income ${rwf(totals.income)} − expenses ${rwf(totals.expenses)} = ${rwf(num(row.profit))}`,
        },
        tx,
      );
      return { message: `Profit for ${row.period}: ${rwf(num(row.profit))}. The Chairperson validates it.`, profit: this.profitDto(row) };
    });
  }

  async reviewProfit(id: string, input: ReviewStatementDto) {
    const actor = await this.actors.authorize('finance.profit.validate');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, 'ProfitStatement', id, (t) => t.profitStatement.findUnique({ where: { id } }));
      this.checkReview(actor, item.status, item.calculatedBy, input);
      const row = await tx.profitStatement.update({ where: { id }, data: this.reviewData(actor, input) });
      await this.logReview(tx, actor, input, `profit ${row.id} (${row.period})`, row.id);
      return { message: `Profit ${input.decision === 'validate' ? 'validated' : 'returned'}.`, profit: this.profitDto(row) };
    });
  }

  // ── Balance sheet ────────────────────────────────────────────────────

  sheetDto(row: BalanceSheet) {
    const lines = (Array.isArray(row.lines) ? row.lines : []) as Line[];
    const sum = (section: Line['section']) => round2(lines.filter((l) => l.section === section).reduce((s, l) => s + l.amount, 0));
    const totals = { assets: sum('Assets'), liabilities: sum('Liabilities'), equity: sum('Equity') };
    return {
      ...meta(row),
      asOf: day(row.asOf),
      lines,
      totals: { ...totals, balanced: totals.assets === round2(totals.liabilities + totals.equity) },
      status: row.status as 'Pending validation' | 'Validated' | 'Returned',
      recordedBy: row.recordedBy,
      validatedBy: row.validatedBy,
      reason: row.reason,
    };
  }

  async balanceSheets() {
    const actor = await this.actors.authorize('finance.balance-sheet.view', 'finance.balance-sheet.record', 'finance.balance-sheet.validate');
    const rows = await this.db.balanceSheet.findMany({ where: scopeWhere(actor.scope), orderBy: { asOf: 'desc' } });
    return rows.map((row) => this.sheetDto(row));
  }

  /** A starting point from the records: bank balances, assets' book value, receivables, debts and share capital. */
  async suggestBalanceSheet(asOf: string) {
    const actor = await this.actors.authorize('finance.balance-sheet.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Balance sheets belong to a cooperative.');
    const coop = actor.cooperativeId;
    const [accounts, assets, depreciation, liabilities, paidInstallments, capital] = await Promise.all([
      this.db.bankAccount.findMany({ where: { cooperativeId: coop, status: { in: OPEN_ACCOUNTS } }, select: { id: true } }),
      this.db.asset.aggregate({ where: { cooperativeId: coop, status: { not: 'Disposed' }, acquired: { lte: toDay(asOf) } }, _sum: { cost: true } }),
      this.db.depreciation.aggregate({ where: { cooperativeId: coop }, _sum: { charge: true } }),
      this.db.liability.findMany({ where: { cooperativeId: coop, status: 'Active' }, select: { id: true, direction: true, principal: true } }),
      this.db.loanInstallment.groupBy({ by: ['liabilityId'], where: { status: 'Paid', liability: { cooperativeId: coop } }, _sum: { principal: true } }),
      this.db.sharePayment.aggregate({ where: { cooperativeId: coop, status: 'Paid', date: { lte: toDay(asOf) } }, _sum: { amount: true } }),
    ]);
    const balances = await this.finance.balances(this.db, accounts.map((a) => a.id));
    const outstanding = (direction: string) =>
      round2(
        liabilities
          .filter((l) => l.direction === direction)
          .reduce((sum, l) => sum + num(l.principal) - num(paidInstallments.find((p) => p.liabilityId === l.id)?._sum.principal), 0),
      );
    const cash = round2([...balances.values()].reduce((sum, value) => sum + value, 0));
    const fixed = round2(num(assets._sum.cost) - num(depreciation._sum.charge));
    const receivables = outstanding('Owed to the cooperative');
    const debts = outstanding('Owed by the cooperative');
    const shareCapital = num(capital._sum.amount);
    const lines: Line[] = [
      { section: 'Assets', item: 'Cash and bank', amount: cash },
      { section: 'Assets', item: 'Fixed assets (book value)', amount: Math.max(0, fixed) },
      { section: 'Assets', item: 'Receivables', amount: receivables },
      { section: 'Liabilities', item: 'Loans and payables', amount: debts },
      { section: 'Equity', item: 'Share capital', amount: shareCapital },
      {
        section: 'Equity',
        item: 'Reserves and retained profit',
        amount: round2(cash + Math.max(0, fixed) + receivables - debts - shareCapital),
      },
    ];
    return { asOf, lines };
  }

  async saveBalanceSheet(id: string | null, input: SaveBalanceSheetDto) {
    const actor = await this.actors.authorize(id ? 'finance.balance-sheet.update' : 'finance.balance-sheet.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Balance sheets belong to a cooperative.');
    const lines = input.lines as unknown as Prisma.InputJsonValue;
    return this.db.$transaction(async (tx) => {
      if (id) {
        const item = await this.find(tx, actor, 'BalanceSheet', id, (t) => t.balanceSheet.findUnique({ where: { id } }));
        if (item.status === 'Validated') throw new RuleException('A validated balance sheet is final. Record a new one.');
        const row = await tx.balanceSheet.update({
          where: { id },
          data: { asOf: toDay(input.asOf), lines, status: 'Pending validation', reason: '', ...touched(actor) },
        });
        await this.audit.log(actor, { action: `Updated balance sheet ${row.id} at ${input.asOf}`, module: MODULE, recordId: row.id, detail: `${input.lines.length} lines` }, tx);
        return { message: 'Balance sheet updated. The Chairperson validates it.', balanceSheet: this.sheetDto(row) };
      }
      const row = await tx.balanceSheet.create({
        data: {
          ...created(actor, await nextRef(tx, 'BS')),
          asOf: toDay(input.asOf),
          lines,
          status: 'Pending validation',
          recordedBy: actor.name,
        },
      });
      await this.audit.log(actor, { action: `Recorded balance sheet ${row.id} at ${input.asOf}`, module: MODULE, recordId: row.id, detail: `${input.lines.length} lines` }, tx);
      return { message: 'Balance sheet recorded. The Chairperson validates it.', balanceSheet: this.sheetDto(row) };
    });
  }

  async reviewBalanceSheet(id: string, input: ReviewStatementDto) {
    const actor = await this.actors.authorize('finance.balance-sheet.validate');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, 'BalanceSheet', id, (t) => t.balanceSheet.findUnique({ where: { id } }));
      this.checkReview(actor, item.status, item.recordedBy, input);
      if (input.decision === 'validate' && !this.sheetDto(item).totals.balanced) {
        throw new RuleException('Assets must equal liabilities plus equity before the balance sheet is validated.');
      }
      const row = await tx.balanceSheet.update({ where: { id }, data: this.reviewData(actor, input) });
      await this.logReview(tx, actor, input, `balance sheet ${row.id}`, row.id);
      return { message: `Balance sheet ${input.decision === 'validate' ? 'validated' : 'returned'}.`, balanceSheet: this.sheetDto(row) };
    });
  }

  // ── Ledger book ──────────────────────────────────────────────────────

  async ledger() {
    const actor = await this.actors.authorize('finance.ledger.view', 'finance.ledger.record', 'finance.ledger.validate');
    const rows = await this.db.ledgerEntry.findMany({ where: scopeWhere(actor.scope), orderBy: [{ cooperativeId: 'asc' }, { date: 'asc' }, { id: 'asc' }] });
    const running = new Map<string, number>();
    return rows
      .map((row) => {
        let balance = running.get(row.cooperativeId) ?? 0;
        if (row.status === 'Validated') balance = round2(balance + num(row.debit) - num(row.credit));
        running.set(row.cooperativeId, balance);
        return this.ledgerDto(row, balance);
      })
      .reverse();
  }

  ledgerDto(row: LedgerEntry, balance: number) {
    return {
      ...meta(row),
      date: day(row.date),
      entry: row.entry,
      debit: num(row.debit),
      credit: num(row.credit),
      balance,
      status: row.status as 'Pending validation' | 'Validated' | 'Returned',
      recordedBy: row.recordedBy,
      validatedBy: row.validatedBy,
      reason: row.reason,
    };
  }

  async saveLedgerEntry(id: string | null, input: SaveLedgerEntryDto) {
    const actor = await this.actors.authorize(id ? 'finance.ledger.update' : 'finance.ledger.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('The ledger belongs to a cooperative.');
    const data = { date: toDay(input.date), entry: input.entry, debit: input.debit, credit: input.credit };
    return this.db.$transaction(async (tx) => {
      if (id) {
        const item = await this.find(tx, actor, 'LedgerEntry', id, (t) => t.ledgerEntry.findUnique({ where: { id } }));
        if (item.status === 'Validated') throw new RuleException('A validated entry is final. Record a correcting entry.');
        const row = await tx.ledgerEntry.update({ where: { id }, data: { ...data, status: 'Pending validation', reason: '', ...touched(actor) } });
        await this.audit.log(actor, { action: `Updated ledger entry ${row.id}: ${row.entry}`, module: MODULE, recordId: row.id }, tx);
        return { message: 'Ledger entry updated.', entry: this.ledgerDto(row, 0) };
      }
      const row = await tx.ledgerEntry.create({
        data: { ...created(actor, await nextRef(tx, 'LG', { pad: 4 })), ...data, status: 'Pending validation', recordedBy: actor.name },
      });
      await this.audit.log(
        actor,
        { action: `Recorded ledger entry ${row.id}: ${row.entry}`, module: MODULE, recordId: row.id, detail: `debit ${rwf(input.debit)}, credit ${rwf(input.credit)}` },
        tx,
      );
      return { message: 'Ledger entry recorded. It waits for validation.', entry: this.ledgerDto(row, 0) };
    });
  }

  async reviewLedgerEntry(id: string, input: ReviewStatementDto) {
    const actor = await this.actors.authorize('finance.ledger.validate');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, 'LedgerEntry', id, (t) => t.ledgerEntry.findUnique({ where: { id } }));
      this.checkReview(actor, item.status, item.recordedBy, input);
      const row = await tx.ledgerEntry.update({ where: { id }, data: this.reviewData(actor, input) });
      await this.logReview(tx, actor, input, `ledger entry ${row.id}`, row.id);
      return { message: `Ledger entry ${input.decision === 'validate' ? 'validated' : 'returned'}.`, entry: this.ledgerDto(row, 0) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async find<T extends { cooperativeId: string }>(
    tx: Tx,
    actor: Actor,
    table: 'ProfitStatement' | 'BalanceSheet' | 'LedgerEntry',
    id: string,
    load: (tx: Tx) => Promise<T | null>,
  ): Promise<T> {
    await lockRow(tx, table, id);
    const item = await load(tx);
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Record not found.');
    return item;
  }

  private checkReview(actor: Actor, status: string, author: string, input: ReviewStatementDto) {
    if (status !== 'Pending validation') throw new RuleException('Only a record waiting for validation can be reviewed.');
    if (author === actor.name) throw RuleException.forbidden('You recorded this: someone else must validate it.');
    if (input.decision === 'return' && input.reason.length < 5) {
      throw new RuleException('Say what must be corrected.', { reason: 'Required (5 characters or more).' });
    }
  }

  private reviewData(actor: Actor, input: ReviewStatementDto) {
    return {
      status: input.decision === 'validate' ? 'Validated' : 'Returned',
      validatedBy: actor.name,
      reason: input.decision === 'return' ? input.reason : '',
      ...touched(actor),
    };
  }

  private logReview(tx: Tx, actor: Actor, input: ReviewStatementDto, what: string, recordId: string) {
    return this.audit.log(
      actor,
      {
        action: `${input.decision === 'validate' ? 'Validated' : 'Returned'} ${what}`,
        module: MODULE,
        recordId,
        detail: input.decision === 'return' ? `Reason: ${input.reason}` : '',
      },
      tx,
    );
  }
}
