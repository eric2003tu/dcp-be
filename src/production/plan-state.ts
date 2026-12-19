import type { Plan } from '../generated/prisma/client.js';
import { day, kigaliToday } from '../common/dates.js';

export const PLAN_STATUSES = ['Open', 'Closed', 'Cancelled'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Who closed a plan nobody closed by hand. */
export const CLOSED_BY_SYSTEM = 'DCS';

/** The first day of the month of `at`: a plan that ended before it is over. */
export const monthStart = (at: string) => `${at.slice(0, 7)}-01`;

/**
 * Owner's rule (2026-12-13): a plan is open up to and including its last
 * month, then closed. The answer does not wait for the nightly sweep that
 * writes it down.
 */
export function planStatus(plan: Pick<Plan, 'status' | 'end'>, at = kigaliToday()): PlanStatus {
  if (plan.status === 'Cancelled' || plan.status === 'Closed') return plan.status;
  const end = day(plan.end);
  return end && end < monthStart(at) ? 'Closed' : 'Open';
}
