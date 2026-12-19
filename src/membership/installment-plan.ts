import { addDays, addMonths } from '../common/dates.js';
import { round2 } from '../common/money.js';

/**
 * Share installment plans and arrears (member features plan, M2).
 *
 * A member who buys shares in N installments pays the first one at purchase
 * and one more every month (or every week, when the share commitment says
 * so). Payments are applied to the installments in date order. An installment
 * whose date has passed without being covered makes the member overdue: they
 * are warned at once, reminded after 15 days, and deactivated after a month
 * (owner's shares workflow, 2026-12-13), never sooner than two weeks after
 * the first warning.
 */

export type Frequency = 'Week' | 'Month';
/** An unpaid installment ends the membership this many days after its due date. */
export const ARREARS_MAX_DAYS = 31;
/** The reminder goes out this many days after the missed due date. */
export const ARREARS_REMINDER_DAYS = 15;
/** At least this long between the first warning and the deactivation (arrears found late). */
export const ARREARS_NOTICE_DAYS = 14;


/** The due date of an installment: `count` weeks or months after the first one. */
export const addPeriod = (value: string, count: number, frequency: Frequency) =>
  frequency === 'Week' ? addDays(value, 7 * count) : addMonths(value, count);

/** A purchase of shares (its first payment), with how many installments it is paid in. */
export type Purchase = {
  reference: string;
  /** YYYY-MM-DD: the first installment is due that day. */
  date: string;
  /** shares × share value of the offer. */
  total: number;
  installments: number;
  /** Between two installments; monthly unless the commitment says weekly. */
  frequency?: Frequency;
};

export type InstallmentStatus = 'Paid' | 'Awaiting verification' | 'Due' | 'Overdue';

export type Installment = {
  /** The purchase (its first payment's reference). */
  reference: string;
  number: number;
  of: number;
  date: string;
  amount: number;
  status: InstallmentStatus;
};

export type InstallmentPlan = {
  installments: number;
  firstDue: string;
  due: Installment[];
};

/** "Installment 1 of 3" → 3; "Full payment" → 1. */
export const installmentsOf = (row: { installments: number | null; type: string }) =>
  row.installments ?? Number(/\bof (\d+)\b/i.exec(row.type)?.[1] ?? 1);

type PaymentRow = {
  id: string;
  shares: number;
  status: string;
  /** YYYY-MM-DD. */
  date: string;
  type: string;
  offerId: string;
  installments: number | null;
  frequency?: string | null;
  commitmentId?: string;
};

/**
 * The purchases among a member's payments: those that bought shares and were
 * not rejected. Their total is shares × the share value of their offer or
 * commitment.
 */
export function purchasesOf(payments: PaymentRow[], shareValueOf: (payment: PaymentRow) => number): Purchase[] {
  return payments
    .filter((row) => row.shares > 0 && row.status !== 'Rejected')
    .map((row) => ({
      reference: row.id,
      date: row.date,
      total: round2(row.shares * shareValueOf(row)),
      installments: installmentsOf(row),
      ...(row.frequency === 'Week' ? { frequency: 'Week' as const } : {}),
    }));
}

/** Every installment but the last, which also takes the remainder. */
export const installmentAmount = (total: number, count: number) => (count > 1 ? Math.floor(total / count) : total);

/**
 * The installments of every purchase, in date order, each marked paid,
 * waiting for the Board's verification, due or overdue. Verified payments
 * cover the earliest installments first, then payments waiting for
 * verification (a member is not in arrears because the Board has not checked
 * a payment yet).
 */
export function planOf(purchases: Purchase[], paid: number, awaiting: number, today: string): InstallmentPlan | null {
  const items: Omit<Installment, 'status'>[] = [];
  for (const purchase of purchases) {
    const count = Math.max(1, Math.trunc(purchase.installments));
    // Whole francs; the remainder goes on the last installment.
    const part = installmentAmount(purchase.total, count);
    for (let index = 0; index < count; index++) {
      items.push({
        reference: purchase.reference,
        number: index + 1,
        of: count,
        date: addPeriod(purchase.date, index, purchase.frequency ?? 'Month'),
        amount: index < count - 1 ? part : round2(purchase.total - part * (count - 1)),
      });
    }
  }
  if (!items.length) return null;
  items.sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference) || a.number - b.number);
  let cumulative = 0;
  const due = items.map((item): Installment => {
    cumulative = round2(cumulative + item.amount);
    const status: InstallmentStatus =
      cumulative <= paid + 0.005
        ? 'Paid'
        : cumulative <= paid + awaiting + 0.005
          ? 'Awaiting verification'
          : item.date < today
            ? 'Overdue'
            : 'Due';
    return { ...item, status };
  });
  return { installments: due.length, firstDue: due[0]!.date, due };
}

/** The due date of the earliest installment not paid in time, or '' when none is late. */
export const overdueSince = (plan: InstallmentPlan | null) => plan?.due.find((item) => item.status === 'Overdue')?.date ?? '';

/**
 * The day an overdue member is deactivated: a month after the missed
 * installment, and never sooner than two weeks after the first warning (or
 * after today, before any warning was sent).
 */
export function deactivationOn(since: string, warnedOn: string, today: string) {
  if (!since) return '';
  return [addDays(since, ARREARS_MAX_DAYS), addDays(warnedOn || today, ARREARS_NOTICE_DAYS)].sort().at(-1)!;
}

/** The day of the reminder: 15 days after the missed installment, and a week after a late first warning. */
const reminderOn = (since: string, warnedOn: string) => [addDays(since, ARREARS_REMINDER_DAYS), addDays(warnedOn, 7)].sort().at(-1)!;

export type ArrearsState = {
  status: string;
  /** YYYY-MM-DD or ''. */
  overdueSince: string;
  /** YYYY-MM-DD of the first warning, or ''. */
  warnedOn: string;
  warnings: number;
};

export type ArrearsStep =
  | { kind: 'none' }
  | { kind: 'clear' }
  | { kind: 'warn'; since: string; deactivationOn: string; reminder: boolean; reset: boolean }
  | { kind: 'deactivate'; since: string };

/**
 * What the arrears job does for one member today. It is idempotent: running
 * it twice on the same day changes nothing the second time.
 */
export function arrearsStep(state: ArrearsState, since: string, today: string): ArrearsStep {
  if (!since) return state.overdueSince || state.warnings ? { kind: 'clear' } : { kind: 'none' };
  if (state.status !== 'Active') return { kind: 'none' };
  // A different missed installment (an earlier one was paid): start again.
  const reset = state.overdueSince !== since;
  const warnedOn = reset ? '' : state.warnedOn;
  const warnings = reset ? 0 : state.warnings;
  if (!warnedOn || warnings === 0) {
    return { kind: 'warn', since, deactivationOn: deactivationOn(since, today, today), reminder: false, reset };
  }
  const end = deactivationOn(since, warnedOn, today);
  if (today >= end) return { kind: 'deactivate', since };
  if (warnings < 2 && today >= reminderOn(since, warnedOn)) {
    return { kind: 'warn', since, deactivationOn: end, reminder: true, reset: false };
  }
  return { kind: 'none' };
}
