import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, today, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { BankAccount, Prisma, Transaction, Transfer } from '../generated/prisma/client.js';
import { NoticesService } from '../accounts/notices.service.js';
import { expenseRule, whoAuthorises } from './expense-approval.js';
import type {
  AccountStatus,
  AuthoriseExpenseDto,
  BankAccountStatusDto,
  DecideAccountDto,
  DecideTransferDto,
  RequestTransferDto,
  ReviewTransactionDto,
  SaveBankAccountDto,
  SaveFinanceSettingsDto,
  SaveTransactionDto,
  TransactionQueryDto,
} from './dto/finance.dto.js';

const MODULE = 'Finance';
/** Statuses whose movement counts in the balance (a reversed entry stays, its reversal cancels it). */
const COUNTED = ['Validated', 'Reversed'];
/** Accounts whose balance is the cooperative's money: approved and not closed. */
export const OPEN_ACCOUNTS = ['Active', 'Frozen'];
const PAGE = '/finance/transactions';

const LIMIT = { expenseLimit: true, expenseLimitSetBy: true, expenseLimitSetAt: true, expenseLimitResolution: true } as const;
const NOT_AUTHORISED = { authorisedBy: '', authorisedAt: null, authorisationNote: '' };

/** Account number with only the last digits visible. */
export const maskAccount = (number: string) =>
  number.length > 4 ? `${'•'.repeat(Math.max(4, number.length - 4))}${number.slice(-4)}` : number;

/**
 * The cooperative's bank accounts, every money movement on them, and
 * transfers between them. Balances are never typed in: they are the opening
 * balance plus validated movements. Validated entries are never edited; a
 * mistake is corrected by a reversal. An approved transfer posts both sides
 * in one transaction (all or nothing).
 *
 * Roles review (R12, R13): an expense is authorised before the Board
 * validates it (the Manager up to the cooperative's limit, the Chairperson
 * above it), and a bank account moves money only once the Chairperson
 * approved it and its signatories.
 */
@Injectable()
export class FinanceService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
  ) {}

  // ── Mapping ──────────────────────────────────────────────────────────

  accountDto(row: BankAccount, balance: number, showNumber: boolean) {
    return {
      ...meta(row),
      bank: row.bank,
      accountName: row.accountName,
      number: showNumber ? row.number : maskAccount(row.number),
      purpose: row.purpose,
      currency: 'RWF' as const,
      openingBalance: num(row.openingBalance),
      openingDate: day(row.openingDate),
      signatories: row.signatories,
      status: row.status as AccountStatus,
      statusReason: row.statusReason,
      approvedBy: row.approvedBy,
      approvedAt: iso(row.approvedAt),
      balance,
    };
  }

  /** `authoriser`: who authorises an expense still waiting for it, when it is known. */
  transactionDto(row: Transaction, authoriser: '' | 'Manager' | 'Chairperson' = '') {
    return {
      ...meta(row),
      reference: row.id,
      accountId: row.accountId,
      type: row.type as 'Income' | 'Expense' | 'Transfer in' | 'Transfer out' | 'Reversal',
      direction: (row.direction === 1 ? 1 : -1) as 1 | -1,
      category: row.category,
      description: row.description,
      party: row.party,
      amount: num(row.amount),
      date: day(row.date),
      method: row.method,
      files: FilesService.refs(row.files),
      status: row.status as 'Pending validation' | 'Validated' | 'Returned' | 'Rejected' | 'Reversed',
      recordedBy: row.recordedBy,
      authorisedBy: row.authorisedBy,
      authorisedAt: iso(row.authorisedAt),
      authorisationNote: row.authorisationNote,
      authoriser,
      validatedBy: row.validatedBy,
      reason: row.reason,
      reversalOf: row.reversalOf,
      transferId: row.transferId,
    };
  }

  transferDto(row: Transfer) {
    return {
      ...meta(row),
      reference: row.id,
      fromAccountId: row.fromAccountId,
      toAccountId: row.toAccountId,
      amount: num(row.amount),
      reason: row.reason,
      status: row.status as 'Pending approval' | 'Approved' | 'Rejected',
      requestedBy: row.requestedBy,
      decidedBy: row.decidedBy,
      decisionNote: row.decisionNote,
    };
  }

  // ── Balances ─────────────────────────────────────────────────────────

  /** Opening balance plus validated movements, computed in the database. */
  async balanceOf(db: Db, accountId: string): Promise<number> {
    const [account, moves] = await Promise.all([
      db.bankAccount.findUniqueOrThrow({ where: { id: accountId }, select: { openingBalance: true } }),
      db.transaction.groupBy({ by: ['direction'], where: { accountId, status: { in: COUNTED } }, _sum: { amount: true } }),
    ]);
    const movement = moves.reduce((sum, row) => sum + row.direction * num(row._sum.amount), 0);
    return round2(num(account.openingBalance) + movement);
  }

  async balances(db: Db, accountIds: string[]) {
    const [accounts, moves] = await Promise.all([
      db.bankAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, openingBalance: true } }),
      db.transaction.groupBy({
        by: ['accountId', 'direction'],
        where: { accountId: { in: accountIds }, status: { in: COUNTED } },
        _sum: { amount: true },
      }),
    ]);
    return new Map(
      accounts.map((account) => [
        account.id,
        round2(
          num(account.openingBalance) +
            moves.filter((m) => m.accountId === account.id).reduce((sum, m) => sum + m.direction * num(m._sum.amount), 0),
        ),
      ]),
    );
  }

  // ── Reading ──────────────────────────────────────────────────────────

  async accounts() {
    const actor = await this.actors.authorize(
      'finance.bank-account.view',
      'finance.bank-account.set',
      'finance.bank-account.approve',
      'finance.transaction.view',
      'finance.income.view',
      'finance.income.record',
      'finance.expense.record',
      'finance.transfer.initiate',
    );
    const showNumber = (await this.actors.can('finance.bank-account.set')) || (await this.actors.can('finance.bank-account.approve'));
    const rows = await this.db.bankAccount.findMany({ where: scopeWhere(actor.scope), orderBy: { createdAt: 'asc' } });
    const balances = await this.balances(this.db, rows.map((row) => row.id));
    return rows.map((row) => this.accountDto(row, balances.get(row.id) ?? 0, showNumber));
  }

  async transactions(query: TransactionQueryDto) {
    const actor = await this.actors.authorize('finance.transaction.view', 'finance.income.view', 'finance.income.record', 'finance.expense.record');
    const incomeOnly = !(await this.actors.can('finance.transaction.view')) && !(await this.actors.can('finance.expense.record'));
    const rows = await this.db.transaction.findMany({
      where: {
        ...scopeWhere(actor.scope),
        ...(incomeOnly ? { type: 'Income' } : {}),
        ...(query.accountId ? { accountId: query.accountId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.from || query.to
          ? { date: { ...(query.from ? { gte: toDay(query.from) } : {}), ...(query.to ? { lte: toDay(query.to) } : {}) } }
          : {}),
      },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    const waits = (row: Transaction) => row.type === 'Expense' && row.status === 'Pending validation' && !row.authorisedBy;
    const rule = actor.cooperativeId && rows.some(waits) ? await expenseRule(this.db, this.notices, actor.cooperativeId) : null;
    return rows.map((row) => this.transactionDto(row, rule && waits(row) ? (rule.isChairs(row) ? 'Chairperson' : 'Manager') : ''));
  }

  async transfers() {
    const actor = await this.actors.authorize('finance.transaction.view', 'finance.transfer.initiate', 'finance.transfer.approve');
    const rows = await this.db.transfer.findMany({ where: scopeWhere(actor.scope), orderBy: { createdAt: 'desc' } });
    return rows.map((row) => this.transferDto(row));
  }

  async overview(query: TransactionQueryDto) {
    const [accounts, transactions, transfers] = await Promise.all([
      this.accounts(),
      this.transactions(query),
      this.transfers().catch(() => []),
    ]);
    return { accounts, transactions, transfers };
  }

  // ── Accounts (the Board) ─────────────────────────────────────────────

  async saveAccount(id: string | null, input: SaveBankAccountDto) {
    const actor = await this.actors.authorize('finance.bank-account.set');
    // Whoever approves accounts needs nobody else's approval; anyone else sends it to the Chairperson.
    const approver = await this.actors.can('finance.bank-account.approve');
    return this.db.$transaction(async (tx) => {
      const existing = id ? await this.account(tx, actor, id) : null;
      if (existing?.status === 'Closed') throw new RuleException('A closed account cannot be changed.');
      const owner = existing?.cooperativeId || actor.cooperativeId || input.cooperativeId;
      if (!owner) throw new RuleException('Check the highlighted fields.', { cooperativeId: 'Choose the cooperative the account belongs to.' });
      if (!existing && !actsOn(actor, owner)) throw RuleException.forbidden('You cannot add accounts for this cooperative.');
      if (await tx.bankAccount.findFirst({ where: { number: input.number, ...(id ? { id: { not: id } } : {}) } })) {
        throw RuleException.conflict('This account number is already registered.', { number: 'Already registered.' });
      }
      // Signatories are active Board members of the cooperative (or were already signatories).
      const board = new Set(
        (
          await tx.account.findMany({
            where: { cooperativeId: owner, status: 'Active', role: { startsWith: 'bod-' } },
            select: { name: true },
          })
        ).map((row) => row.name),
      );
      const strangers = input.signatories.filter((name) => !board.has(name) && !existing?.signatories.includes(name));
      if (strangers.length) {
        throw new RuleException('Check the highlighted fields.', { signatories: `Not on this cooperative's Board: ${strangers.join(', ')}.` });
      }
      const data = {
        bank: input.bank,
        accountName: input.accountName,
        number: input.number,
        purpose: input.purpose,
        openingBalance: input.openingBalance,
        openingDate: toDay(input.openingDate),
        signatories: [...new Set(input.signatories)],
      };
      if (existing) {
        // The opening balance is history: it cannot change once money has moved.
        const moved = await tx.transaction.count({ where: { accountId: existing.id, status: { not: 'Rejected' } } });
        if (moved && num(existing.openingBalance) !== input.openingBalance) {
          throw new RuleException('The opening balance cannot change once transactions are recorded.', { openingBalance: 'Locked.' });
        }
        // What the Chairperson approved is the bank, the number and who signs: a change of those is approved again.
        const again =
          existing.status === 'Rejected' ||
          existing.bank !== data.bank ||
          existing.accountName !== data.accountName ||
          existing.number !== data.number ||
          [...existing.signatories].sort().join('|') !== [...data.signatories].sort().join('|');
        const approval = !again
          ? {}
          : approver
            ? { approvedBy: actor.name, approvedAt: new Date(), ...(OPEN_ACCOUNTS.includes(existing.status) ? {} : { status: 'Active', statusReason: '' }) }
            : { status: 'Pending approval', statusReason: '', approvedBy: '', approvedAt: null };
        const row = await tx.bankAccount.update({ where: { id: existing.id }, data: { ...data, ...approval, ...touched(actor) } });
        await this.log(tx, actor, row, `Updated bank account ${row.bank} · ${row.purpose}`, `Signatories: ${row.signatories.join(', ')}${capacity(actor)}`);
        const waits = again && !approver;
        if (waits) await this.askApproval(tx, actor, row);
        return {
          message: waits
            ? 'Bank account updated. No money moves on it until the Chairperson approves the change.'
            : 'Bank account updated.',
          account: this.accountDto(row, await this.balanceOf(tx, row.id), true),
        };
      }
      const row = await tx.bankAccount.create({
        data: {
          ...created(actor, `ACC-${randomUUID().slice(0, 8)}`, owner),
          ...data,
          currency: 'RWF',
          ...(approver ? { status: 'Active', approvedBy: actor.name, approvedAt: new Date() } : { status: 'Pending approval' }),
        },
      });
      await this.log(
        tx,
        actor,
        row,
        `Added bank account ${row.bank} · ${row.purpose}`,
        `Signatories: ${row.signatories.join(', ')}; opening ${rwf(input.openingBalance)} on ${input.openingDate}${capacity(actor)}`,
      );
      if (!approver) await this.askApproval(tx, actor, row);
      return {
        message: approver ? 'Bank account added.' : 'Bank account added. The Chairperson approves it and its signatories before money moves on it.',
        account: this.accountDto(row, input.openingBalance, true),
      };
    });
  }

  /** The Chairperson (the Vice in their absence) approves an account and its signatories, or rejects it. */
  async decideAccount(id: string, input: DecideAccountDto) {
    const actor = await this.actors.authorize('finance.bank-account.approve');
    const approve = input.decision === 'approve';
    if (!approve && input.reason.length < 5) throw new RuleException('Give the reason.', { reason: 'Required (5 characters or more).' });
    return this.db.$transaction(async (tx) => {
      const item = await this.account(tx, actor, id);
      if (item.status !== 'Pending approval') throw RuleException.conflict('This account is not waiting for approval.');
      if (item.updatedBy === actor.name) throw RuleException.forbidden('You recorded this account: someone else must approve it.');
      const row = await tx.bankAccount.update({
        where: { id },
        data: {
          ...(approve
            ? { status: 'Active', statusReason: '', approvedBy: actor.name, approvedAt: new Date() }
            : { status: 'Rejected', statusReason: input.reason }),
          ...touched(actor),
        },
      });
      const label = `${row.bank} · ${row.purpose}`;
      await this.log(
        tx,
        actor,
        row,
        `${approve ? 'Approved' : 'Rejected'} bank account ${label}`,
        `${approve ? `Signatories: ${row.signatories.join(', ')}${input.reason ? `. Note: ${input.reason}` : ''}` : `Reason: ${input.reason}`}${capacity(actor)}`,
      );
      await this.notices.toPeople(
        tx,
        row.cooperativeId,
        [item.createdBy, item.updatedBy],
        {
          kind: 'update',
          title: `Bank account ${label} ${approve ? 'approved' : 'rejected'}`,
          detail: approve ? 'Money can move on it now.' : `Reason: ${input.reason}`,
          href: PAGE,
        },
        { except: actor.name },
      );
      return {
        message: approve ? 'Bank account approved: money can move on it now.' : 'Bank account rejected. Whoever recorded it sees your reason.',
        account: this.accountDto(row, await this.balanceOf(tx, id), true),
      };
    });
  }

  private askApproval(tx: Tx, actor: Actor, row: BankAccount) {
    return this.notices.toHolders(
      tx,
      row.cooperativeId,
      'finance.bank-account.approve',
      {
        kind: 'update',
        title: `Bank account ${row.bank} · ${row.purpose} to approve`,
        detail: `${actor.name} sent it with the signatories ${row.signatories.join(', ')}.`,
        href: PAGE,
      },
      { except: actor.name },
    );
  }

  /** Freezing, unfreezing and closing are the Chairperson's (the Vice's in their absence). */
  async setAccountStatus(id: string, input: BankAccountStatusDto) {
    const actor = await this.actors.authorize('finance.bank-account.approve');
    return this.db.$transaction(async (tx) => {
      const item = await this.account(tx, actor, id);
      if (item.status === 'Closed') throw new RuleException('A closed account cannot be changed.');
      if (!OPEN_ACCOUNTS.includes(item.status) && input.next !== 'Closed') throw RuleException.conflict('This account is not approved yet.');
      if (item.status === input.next) throw new RuleException(`The account is already ${input.next.toLowerCase()}.`);
      if (input.next === 'Closed') {
        if ((await this.balanceOf(tx, id)) !== 0) {
          throw new RuleException('Move the money out first: an account can be closed only at a zero balance.');
        }
        if (await tx.transaction.count({ where: { accountId: id, status: 'Pending validation' } })) {
          throw new RuleException('Transactions on this account wait for validation.');
        }
      }
      const row = await tx.bankAccount.update({ where: { id }, data: { status: input.next, statusReason: input.reason, ...touched(actor) } });
      const verb = input.next === 'Frozen' ? 'Froze' : input.next === 'Closed' ? 'Closed' : 'Unfroze';
      await this.log(tx, actor, row, `${verb} bank account ${row.bank} · ${row.purpose}`, `Reason: ${input.reason}${capacity(actor)}`);
      return {
        message:
          input.next === 'Frozen' ? 'Account frozen: no money can move on it.' : input.next === 'Closed' ? 'Account closed.' : 'Account active again.',
        account: this.accountDto(row, await this.balanceOf(tx, id), true),
      };
    });
  }

  // ── Income and expenses ──────────────────────────────────────────────

  async saveTransaction(id: string | null, input: SaveTransactionDto) {
    const income = input.type === 'Income';
    const actor = await this.actors.authorize(
      income ? (id ? 'finance.income.update' : 'finance.income.record') : id ? 'finance.expense.update' : 'finance.expense.record',
    );
    if (input.date > today()) throw new RuleException('A transaction cannot be in the future.', { date: 'Future date.' });
    return this.db.$transaction(async (tx) => {
      await this.usableAccount(tx, actor, input.accountId);
      const fields = {
        accountId: input.accountId,
        category: input.category,
        description: input.description,
        party: input.party,
        amount: input.amount,
        date: toDay(input.date),
        method: input.method,
      };
      if (id) {
        await lockRow(tx, 'Transaction', id);
        const item = await tx.transaction.findUnique({ where: { id } });
        if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Transaction not found.');
        if (item.status !== 'Pending validation' && item.status !== 'Returned') {
          throw new RuleException(
            `A ${item.status.toLowerCase()} transaction cannot be edited${item.status === 'Validated' ? ': reverse it instead' : ''}.`,
          );
        }
        if (item.type !== input.type) throw new RuleException('The type cannot change.');
        const files = await this.files.attach(tx, actor, input.files, FilesService.refs(item.files));
        const row = await tx.transaction.update({
          where: { id },
          data: {
            ...fields,
            status: 'Pending validation',
            reason: '',
            // What was authorised is the expense as it was: a changed one is authorised again.
            ...NOT_AUTHORISED,
            files: files as Prisma.InputJsonValue,
            ...touched(actor),
          },
        });
        await this.logTxn(tx, actor, row, `Updated ${input.type.toLowerCase()} ${row.id}: ${rwf(num(row.amount))}`);
        const next = await this.askNext(tx, actor, row);
        return { message: `${input.type} ${row.id} updated. ${next}`, transaction: this.transactionDto(row) };
      }
      const reference = await nextRef(tx, 'TR', { pad: 4 });
      const files = await this.files.attach(tx, actor, input.files);
      const row = await tx.transaction.create({
        data: {
          ...created(actor, reference),
          type: input.type,
          direction: income ? 1 : -1,
          ...fields,
          files: files as Prisma.InputJsonValue,
          status: 'Pending validation',
          recordedBy: actor.name,
        },
      });
      await this.logTxn(tx, actor, row, `Recorded ${input.type.toLowerCase()} ${row.id}: ${rwf(num(row.amount))}`);
      const next = await this.askNext(tx, actor, row);
      return { message: `${input.type} ${row.id} recorded. ${next}`, transaction: this.transactionDto(row) };
    });
  }

  // ── Expense authorisation (R12) ──────────────────────────────────────

  async settings() {
    const actor = await this.actors.current();
    if (!actor.cooperativeId) throw RuleException.forbidden('Each cooperative has its own finance settings.');
    return this.settingsDto(await this.db.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId }, select: LIMIT }));
  }

  /** The Board records the limit it decided, with its resolution. */
  async saveSettings(input: SaveFinanceSettingsDto) {
    const actor = await this.actors.authorize('finance.transaction.validate');
    if (!actor.cooperativeId) throw RuleException.forbidden('Each cooperative sets its own limit.');
    return this.db.$transaction(async (tx) => {
      const before = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId }, select: LIMIT });
      const row = await tx.cooperative.update({
        where: { id: actor.cooperativeId },
        data: {
          expenseLimit: input.expenseApprovalLimitRwf,
          expenseLimitResolution: input.resolution,
          expenseLimitSetBy: actor.name,
          expenseLimitSetAt: new Date(),
        },
        select: LIMIT,
      });
      await this.audit.log(
        actor,
        {
          action: `Set the expense approval limit to ${rwf(input.expenseApprovalLimitRwf)}`,
          module: MODULE,
          recordId: actor.cooperativeId,
          detail: `Was ${rwf(num(before.expenseLimit))}. Resolution ${input.resolution}${capacity(actor)}`,
        },
        tx,
      );
      return {
        message: `Expenses above ${rwf(input.expenseApprovalLimitRwf)} are now authorised by the Chairperson.`,
        settings: this.settingsDto(row),
      };
    });
  }

  private settingsDto(row: { expenseLimit: Prisma.Decimal; expenseLimitSetBy: string; expenseLimitSetAt: Date | null; expenseLimitResolution: string }) {
    return {
      expenseApprovalLimitRwf: num(row.expenseLimit),
      resolution: row.expenseLimitResolution,
      setBy: row.expenseLimitSetBy,
      setAt: iso(row.expenseLimitSetAt),
    };
  }

  /**
   * An expense is authorised before it is paid, never by whoever recorded it:
   * by the Manager up to the cooperative's limit, by the Chairperson above
   * it. The Chairperson also authorises what the Manager recorded, whatever
   * the amount, since the Manager cannot authorise their own.
   */
  async authoriseExpense(id: string, input: AuthoriseExpenseDto) {
    const actor = await this.actors.authorize('finance.expense.authorise');
    const authorise = input.decision === 'authorise';
    if (!authorise && input.reason.length < 5) throw new RuleException('Give the reason.', { reason: 'Required (5 characters or more).' });
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Transaction', id);
      const item = await tx.transaction.findUnique({ where: { id } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Transaction not found.');
      if (item.type !== 'Expense') throw new RuleException('Only an expense is authorised.');
      if (item.status !== 'Pending validation') throw RuleException.conflict('This expense is no longer waiting.');
      if (item.authorisedBy) throw RuleException.conflict(`${item.authorisedBy} already authorised this expense.`);
      if (item.recordedBy === actor.name) throw RuleException.forbidden('You recorded this expense: someone else must authorise it.');
      const { limit, chair } = await whoAuthorises(tx, this.notices, item);
      // The Chairperson's level is "conditional"; without such a role, whoever authorises expenses decides.
      if (chair && actor.level !== 'conditional' && this.notices.holders('finance.expense.authorise', ['conditional']).length) {
        throw RuleException.forbidden(`This expense is above ${rwf(limit)}: the Chairperson authorises it.`);
      }
      if (!chair && actor.level === 'conditional') {
        throw RuleException.forbidden(`Expenses up to ${rwf(limit)} are authorised by the Manager.`);
      }
      const row = await tx.transaction.update({
        where: { id },
        data: {
          ...(authorise
            ? { authorisedBy: actor.name, authorisedAt: new Date(), authorisationNote: input.reason }
            : { status: 'Rejected', validatedBy: actor.name, reason: input.reason }),
          ...touched(actor),
        },
      });
      await this.logTxn(
        tx,
        actor,
        row,
        `${authorise ? 'Authorised' : 'Rejected'} expense ${row.id}: ${rwf(num(row.amount))}`,
        input.reason ? `${authorise ? 'Note' : 'Reason'}: ${input.reason}` : '',
      );
      if (authorise) {
        await this.askValidation(tx, actor, row);
      }
      await this.notices.toPeople(
        tx,
        row.cooperativeId,
        [row.recordedBy],
        {
          kind: 'update',
          title: `Expense ${row.id} ${authorise ? 'authorised' : 'rejected'}`,
          detail: authorise ? `${rwf(num(row.amount))} to ${row.party}. The Board validates it once it is paid.` : `Reason: ${input.reason}`,
          href: PAGE,
        },
        { except: actor.name },
      );
      return {
        message: authorise ? `Expense ${row.id} authorised. The Board validates it.` : `Expense ${row.id} rejected.`,
        transaction: this.transactionDto(row),
      };
    });
  }

  /** Tells whoever takes the next step of a recorded transaction; answers with the sentence for the recorder. */
  private async askNext(tx: Tx, actor: Actor, row: Transaction) {
    if (row.type !== 'Expense') {
      await this.askValidation(tx, actor, row);
      return 'The Board validates it.';
    }
    const { chair, limit } = await whoAuthorises(tx, this.notices, row);
    await this.notices.toHolders(
      tx,
      row.cooperativeId,
      'finance.expense.authorise',
      {
        kind: 'update',
        title: `Expense ${row.id} to authorise: ${rwf(num(row.amount))}`,
        detail: `${row.description}, to ${row.party}. Recorded by ${row.recordedBy}.`,
        href: PAGE,
      },
      { except: actor.name, levels: chair ? ['conditional'] : ['yes', 'all', 'own'] },
    );
    return chair
      ? `The Chairperson authorises it before it is paid${num(row.amount) > limit ? ` (above ${rwf(limit)})` : ''}.`
      : 'The Manager authorises it before it is paid.';
  }

  private askValidation(tx: Tx, actor: Actor, row: Transaction) {
    return this.notices.toHolders(
      tx,
      row.cooperativeId,
      'finance.transaction.validate',
      {
        kind: 'update',
        title: `${row.type} ${row.id} to validate: ${rwf(num(row.amount))}`,
        detail: `${row.description}, ${row.direction === 1 ? 'from' : 'to'} ${row.party}. Recorded by ${row.recordedBy}.`,
        href: PAGE,
      },
      { except: actor.name },
    );
  }

  /** The Board validates, returns or rejects a transaction; never its own, never past the balance. */
  async reviewTransaction(id: string, input: ReviewTransactionDto) {
    const actor = await this.actors.authorize('finance.transaction.validate', 'finance.income.validate');
    if (input.decision !== 'validate' && input.reason.length < 5) {
      throw new RuleException('Give the reason.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await tx.transaction.findUnique({ where: { id } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Transaction not found.');
      // Lock the account first: validations on it run one at a time, so the balance check holds.
      await lockRow(tx, 'BankAccount', item.accountId);
      await lockRow(tx, 'Transaction', id);
      const current = await tx.transaction.findUniqueOrThrow({ where: { id } });
      if (current.type === 'Expense' && !(await this.actors.can('finance.transaction.validate'))) {
        throw RuleException.forbidden('Your role validates income only.');
      }
      if (current.status !== 'Pending validation') throw new RuleException('Only a transaction waiting for validation can be reviewed.');
      if (current.recordedBy === actor.name) throw RuleException.forbidden('You recorded this transaction: someone else must validate it.');
      if (input.decision === 'validate') {
        if (current.type === 'Expense' && !current.authorisedBy) {
          throw RuleException.conflict('This expense is not authorised yet: it is authorised before it is paid, then validated.');
        }
        await this.usableAccount(tx, actor, current.accountId);
        const balance = await this.balanceOf(tx, current.accountId);
        if (current.direction === -1 && num(current.amount) > balance) {
          throw new RuleException(`Not enough money on the account (balance ${rwf(balance)}).`);
        }
      }
      const status = input.decision === 'validate' ? 'Validated' : input.decision === 'return' ? 'Returned' : 'Rejected';
      const row = await tx.transaction.update({
        where: { id },
        data: { status, validatedBy: actor.name, reason: input.decision === 'validate' ? '' : input.reason, ...touched(actor) },
      });
      await this.logTxn(
        tx,
        actor,
        row,
        `${input.decision === 'validate' ? 'Validated' : input.decision === 'return' ? 'Returned' : 'Rejected'} ${row.type.toLowerCase()} ${row.id}`,
        input.decision === 'validate' ? '' : `Reason: ${input.reason}`,
      );
      await this.notices.toPeople(
        tx,
        row.cooperativeId,
        [row.recordedBy],
        {
          kind: 'update',
          title: `${row.type} ${row.id} ${status.toLowerCase()}`,
          detail: input.decision === 'validate' ? `${rwf(num(row.amount))}: the balance is updated.` : `Reason: ${input.reason}`,
          href: PAGE,
        },
        { except: actor.name },
      );
      return { message: `Transaction ${status.toLowerCase()}.`, transaction: this.transactionDto(row) };
    });
  }

  /** Cancels a validated transaction with an opposite entry; the original is kept and marked reversed. */
  async reverseTransaction(id: string, reason: string) {
    const actor = await this.actors.authorize('finance.transaction.validate');
    return this.db.$transaction(async (tx) => {
      const item = await tx.transaction.findUnique({ where: { id } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Transaction not found.');
      await lockRow(tx, 'BankAccount', item.accountId);
      await lockRow(tx, 'Transaction', id);
      const current = await tx.transaction.findUniqueOrThrow({ where: { id } });
      if (current.status !== 'Validated' || current.type === 'Reversal') {
        throw new RuleException('Only a validated transaction can be reversed.');
      }
      if (current.transferId) throw new RuleException('Transfers are corrected with a new transfer in the other direction.');
      if (current.direction === 1 && num(current.amount) > (await this.balanceOf(tx, current.accountId))) {
        throw new RuleException('Not enough money on the account to reverse this income.');
      }
      const reference = await nextRef(tx, 'TR', { pad: 4 });
      const reversal = await tx.transaction.create({
        data: {
          ...created(actor, reference, current.cooperativeId),
          accountId: current.accountId,
          type: 'Reversal',
          direction: current.direction === 1 ? -1 : 1,
          category: current.category,
          description: `Reversal of ${current.id}: ${reason}`,
          party: current.party,
          amount: current.amount,
          date: toDay(today()),
          method: current.method,
          status: 'Validated',
          recordedBy: actor.name,
          validatedBy: actor.name,
          reason,
          reversalOf: current.id,
        },
      });
      const row = await tx.transaction.update({ where: { id }, data: { status: 'Reversed', reason, ...touched(actor) } });
      await this.logTxn(tx, actor, row, `Reversed ${row.type.toLowerCase()} ${row.id} with ${reversal.id}`, `Reason: ${reason}`);
      return {
        message: `Transaction reversed by ${reversal.id}.`,
        transaction: this.transactionDto(row),
        reversal: this.transactionDto(reversal),
      };
    });
  }

  // ── Transfers ────────────────────────────────────────────────────────

  async requestTransfer(input: RequestTransferDto) {
    const actor = await this.actors.authorize('finance.transfer.initiate');
    return this.db.$transaction(async (tx) => {
      const from = await this.usableAccount(tx, actor, input.fromAccountId);
      const to = await this.usableAccount(tx, actor, input.toAccountId);
      if (from.cooperativeId !== to.cooperativeId) throw new RuleException('Both accounts must belong to the same cooperative.');
      const balance = await this.balanceOf(tx, from.id);
      if (input.amount > balance) {
        throw new RuleException(`Not enough money on the source account (balance ${rwf(balance)}).`, { amount: 'Too high.' });
      }
      const reference = await nextRef(tx, 'TF', { pad: 4 });
      const row = await tx.transfer.create({
        data: { ...created(actor, reference, from.cooperativeId), ...input, status: 'Pending approval', requestedBy: actor.name },
      });
      await this.audit.log(
        actor,
        {
          action: `Requested transfer ${row.id}: ${rwf(input.amount)}`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `${from.bank} · ${from.purpose} → ${to.bank} · ${to.purpose}: ${input.reason}`,
        },
        tx,
      );
      return { message: `Transfer ${row.id} requested. The Board approves it.`, transfer: this.transferDto(row) };
    });
  }

  /**
   * Approving posts both sides at once: money out of the source, into the
   * destination. Nothing is posted if any check fails. A transfer is decided once.
   */
  async decideTransfer(id: string, input: DecideTransferDto) {
    const actor = await this.actors.authorize('finance.transfer.approve');
    if (input.decision === 'reject' && input.note.length < 5) {
      throw new RuleException('Give the reason.', { note: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const transfer = await tx.transfer.findUnique({ where: { id } });
      if (!transfer || !actsOn(actor, transfer.cooperativeId)) throw RuleException.notFound('Transfer not found.');
      // Always lock in the same order (by id), so two transfers never deadlock.
      for (const accountId of [transfer.fromAccountId, transfer.toAccountId].sort()) await lockRow(tx, 'BankAccount', accountId);
      await lockRow(tx, 'Transfer', id);
      const current = await tx.transfer.findUniqueOrThrow({ where: { id } });
      if (current.status !== 'Pending approval') throw new RuleException('This transfer is already decided.');
      if (current.requestedBy === actor.name) throw RuleException.forbidden('You requested this transfer: someone else must approve it.');
      if (input.decision === 'approve') {
        const from = await this.usableAccount(tx, actor, current.fromAccountId);
        const to = await this.usableAccount(tx, actor, current.toAccountId);
        if (num(current.amount) > (await this.balanceOf(tx, from.id))) {
          throw new RuleException('Not enough money on the source account any more.');
        }
        for (const [side, account, other] of [
          [-1, from, to],
          [1, to, from],
        ] as const) {
          const reference = await nextRef(tx, 'TR', { pad: 4 });
          await tx.transaction.create({
            data: {
              ...created(actor, reference, current.cooperativeId),
              accountId: account.id,
              type: side === -1 ? 'Transfer out' : 'Transfer in',
              direction: side,
              category: 'Transfer',
              description: `${current.id}: ${current.reason}`,
              party: `${other.bank} · ${other.purpose}`,
              amount: current.amount,
              date: toDay(today()),
              method: 'Bank transfer',
              status: 'Validated',
              recordedBy: current.requestedBy,
              validatedBy: actor.name,
              transferId: current.id,
            },
          });
        }
      }
      const row = await tx.transfer.update({
        where: { id },
        data: { status: input.decision === 'approve' ? 'Approved' : 'Rejected', decidedBy: actor.name, decisionNote: input.note, ...touched(actor) },
      });
      await this.audit.log(
        actor,
        {
          action: `${input.decision === 'approve' ? 'Approved' : 'Rejected'} transfer ${row.id}: ${rwf(num(row.amount))}`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `${input.note}${capacity(actor)}`,
        },
        tx,
      );
      return {
        message: input.decision === 'approve' ? 'Transfer approved: both accounts are updated.' : 'Transfer rejected.',
        transfer: this.transferDto(row),
      };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async account(tx: Tx, actor: Actor, id: string) {
    await lockRow(tx, 'BankAccount', id);
    const item = await tx.bankAccount.findUnique({ where: { id } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Bank account not found.');
    return item;
  }

  private async usableAccount(tx: Tx, actor: Actor, id: string) {
    const item = await tx.bankAccount.findUnique({ where: { id } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Bank account not found.');
    if (item.status === 'Pending approval') {
      throw RuleException.conflict(`${item.bank} · ${item.purpose} waits for the Chairperson's approval: no money can move on it yet.`);
    }
    if (item.status !== 'Active') {
      throw new RuleException(`${item.bank} · ${item.purpose} is ${item.status.toLowerCase()}: no money can move on it.`);
    }
    return item;
  }

  private log(tx: Tx, actor: Actor, row: BankAccount, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }

  private logTxn(tx: Tx, actor: Actor, row: Transaction, action: string, extra = '') {
    return this.audit.log(
      actor,
      {
        action,
        module: MODULE,
        recordId: row.id,
        cooperativeId: row.cooperativeId,
        detail: [`${row.category} · ${row.description} · ${row.party}`, extra, capacity(actor).trim()].filter(Boolean).join(' · '),
      },
      tx,
    );
  }
}
