import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow } from '../database/tx.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { day, kigaliToday, toDay } from '../common/dates.js';
import { round2, rwf } from '../common/money.js';
import { ShareCapitalService } from './share-capital.service.js';
import { SHARES_NOT_PAID, withStatus } from './member-fields.js';
import { arrearsStep } from './installment-plan.js';

const MODULE = 'Membership';
const SYSTEM = 'DCS (automatic)';
/** Wait after start-up before the first run, so it never slows the boot. */
const STARTUP_DELAY_MS = 60_000;

type Outcome = { warned: number; reminded: number; deactivated: number; cleared: number };
type Done =
  | null
  | { kind: 'clear' }
  | { kind: 'warn'; amount: string; since: string; deactivationOn: string; reminder: boolean }
  | { kind: 'deactivate'; amount: string; since: string };

/**
 * The share arrears job (member features plan, M2). Every morning, and once
 * after start-up (a sleeping instance misses its ticks), it checks each
 * member who bought shares in installments: an overdue member is warned,
 * reminded 15 days after the missed due date, then deactivated after a month
 * with the reason "Shares not paid", and their share commitments lapse. Each member is handled in its own transaction under a row lock,
 * so a second run (or a second instance) changes nothing.
 */
@Injectable()
export class ArrearsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ArrearsService.name);
  private running: Promise<Outcome> | null = null;

  constructor(
    private readonly db: PrismaService,
    private readonly shares: ShareCapitalService,
    private readonly audit: AuditService,
    private readonly accounts: AccountsService,
    private readonly notifier: Notifier,
  ) {}

  onApplicationBootstrap() {
    if (process.env['NODE_ENV'] === 'test' || process.env['VITEST']) return;
    setTimeout(() => void this.run().catch(() => undefined), STARTUP_DELAY_MS).unref();
  }

  @Cron('0 7 * * *', { name: 'share-arrears', timeZone: 'Africa/Kigali' })
  daily() {
    return this.run().catch(() => undefined);
  }

  /** One pass over the members; runs at most once at a time. */
  run(today = kigaliToday()): Promise<Outcome> {
    this.running ??= this.pass(today)
      .then((outcome) => {
        if (outcome.warned + outcome.reminded + outcome.deactivated + outcome.cleared) {
          this.logger.log(
            `Share arrears: ${outcome.warned} warned, ${outcome.reminded} reminded, ${outcome.deactivated} deactivated, ${outcome.cleared} cleared.`,
          );
        }
        return outcome;
      })
      .catch((error: unknown) => {
        this.logger.error(`Share arrears job failed: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(today: string): Promise<Outcome> {
    const outcome: Outcome = { warned: 0, reminded: 0, deactivated: 0, cleared: 0 };
    // Members who bought shares (a plan can only come from a purchase), and
    // those still marked overdue (to clear them once they paid).
    const [buyers, marked] = await Promise.all([
      this.db.sharePayment.findMany({
        where: { shares: { gt: 0 }, status: { not: 'Rejected' } },
        distinct: ['cooperativeId', 'member'],
        select: { cooperativeId: true, member: true },
      }),
      this.db.member.findMany({ where: { overdueSince: { not: null } }, select: { cooperativeId: true, name: true } }),
    ]);
    const keys = new Map<string, { cooperativeId: string; name: string }>();
    for (const row of buyers) keys.set(`${row.cooperativeId}/${row.member}`, { cooperativeId: row.cooperativeId, name: row.member });
    for (const row of marked) keys.set(`${row.cooperativeId}/${row.name}`, row);
    for (const key of keys.values()) {
      try {
        const done = await this.check(key.cooperativeId, key.name, today);
        if (done) outcome[done]++;
      } catch (error) {
        this.logger.warn(`Share arrears of ${key.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return outcome;
  }

  /** Checks one member; returns what was done. */
  async check(cooperativeId: string, name: string, today: string): Promise<keyof Outcome | null> {
    const done: Done = await this.db.$transaction(async (tx): Promise<Done> => {
        const found = await tx.member.findFirst({ where: { cooperativeId, name }, select: { id: true } });
        if (!found) return null;
        await lockRow(tx, 'Member', found.id);
        const member = await tx.member.findUniqueOrThrow({ where: { id: found.id } });
        const balance = await this.shares.balance(tx, cooperativeId, name, today);
        const since = balance.overdueSince;
        const overdue = round2(
          (balance.plan?.due ?? []).filter((item) => item.status === 'Overdue').reduce((sum, item) => sum + item.amount, 0),
        );
        const step = arrearsStep(
          {
            status: member.status,
            overdueSince: day(member.overdueSince),
            warnedOn: member.overdueWarnedAt ? kigaliToday(member.overdueWarnedAt.getTime()) : '',
            warnings: member.overdueWarnings,
          },
          since,
          today,
        );
        const account = await tx.account.findFirst({ where: { cooperativeId, name, status: 'Active' }, select: { id: true } });
        switch (step.kind) {
          case 'none':
            return null;
          case 'clear':
            await tx.member.update({ where: { id: member.id }, data: { overdueSince: null, overdueWarnedAt: null, overdueWarnings: 0 } });
            return { kind: 'clear' };
          case 'warn': {
            const first = step.reset || !member.overdueWarnedAt;
            await tx.member.update({
              where: { id: member.id },
              data: {
                overdueSince: toDay(step.since),
                overdueWarnedAt: first ? new Date() : member.overdueWarnedAt,
                overdueWarnings: (first ? 0 : member.overdueWarnings) + 1,
              },
            });
            await this.audit.record(
              {
                actor: SYSTEM,
                action: `${step.reminder ? 'Reminded' : 'Warned'} ${member.name} (${member.id}) about overdue share installments`,
                module: MODULE,
                recordId: member.id,
                cooperativeId,
                detail: `${rwf(overdue)} overdue since ${step.since}; deactivation on ${step.deactivationOn} if unpaid`,
              },
              tx,
            );
            if (account) {
              await this.accounts.pushNotice(tx, account.id, {
                kind: 'membership',
                title: step.reminder ? 'Reminder: share installments overdue' : 'Share installments overdue',
                detail: `${rwf(overdue)} overdue since ${step.since}. Pay it before ${step.deactivationOn}, or your membership is deactivated that day.`,
              });
            }
            return { kind: 'warn', amount: rwf(overdue), since: step.since, deactivationOn: step.deactivationOn, reminder: step.reminder };
          }
          case 'deactivate': {
            const reason = `${SHARES_NOT_PAID}: ${rwf(overdue)} of share installments overdue since ${step.since}.`;
            await tx.member.update({
              where: { id: member.id },
              data: {
                status: 'Inactive',
                statusReason: reason,
                statusHistory: withStatus(member.statusHistory, { by: SYSTEM, status: 'Inactive', reason }),
                updatedBy: SYSTEM,
              },
            });
            await tx.shareCommitment.updateMany({
              where: { cooperativeId, member: member.name, status: 'Active' },
              data: { status: 'Lapsed', updatedBy: SYSTEM },
            });
            await this.audit.record(
              {
                actor: SYSTEM,
                action: `Deactivated member ${member.id}: ${member.name}`,
                module: MODULE,
                recordId: member.id,
                cooperativeId,
                detail: `Reason: ${reason}`,
              },
              tx,
            );
            if (account) {
              await this.accounts.pushNotice(tx, account.id, {
                kind: 'membership',
                title: 'Your membership was deactivated',
                detail: `${reason} Pay what is overdue, then ask the Board to activate it again.`,
              });
            }
            return { kind: 'deactivate', amount: rwf(overdue), since: step.since };
          }
        }
      });
    // Emails go out once the change is saved.
    if (!done) return null;
    switch (done.kind) {
      case 'clear':
        return 'cleared';
      case 'warn':
        void this.notifier
          .sharesOverdue(cooperativeId, name, { amount: done.amount, since: done.since, deactivationOn: done.deactivationOn, reminder: done.reminder })
          .catch(() => undefined);
        return done.reminder ? 'reminded' : 'warned';
      case 'deactivate':
        void this.notifier.membershipSuspended(cooperativeId, name, { since: done.since, amount: done.amount }).catch(() => undefined);
        return 'deactivated';
    }
  }
}
