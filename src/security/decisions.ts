/**
 * Decisions, for approval codes: matrix activities whose last word decides
 * something. A route that changes data and whose activities (its
 * `@Permission()` keys) are all decisions needs an approval code when the
 * System Administrator turns approval codes on.
 *
 * Covered, for example: approving transfers and value chains, validating
 * statements, plans, harvests, sales and minutes, verifying payments and
 * corrective actions, publishing share offers, signing reports, deciding
 * arbitration, closing elections, archiving cooperatives, deleting accounts,
 * activating and deactivating roles, privileges and members. Routes that
 * also serve non-decision activities (an edit that may also complete, say)
 * are left out, so a code is never asked for an ordinary edit.
 */
export const DECISION_VERBS: ReadonlySet<string> = new Set([
  'approve',
  'validate',
  'verify',
  'publish',
  'sign',
  'decide',
  'reject',
  'reverse',
  'freeze',
  'close',
  'archive',
  'delete',
  'activate',
  'deactivate',
]);

/**
 * Activities whose last word sounds like a decision but that are everyday
 * work: changing a product on the market asks for no code.
 */
const EVERYDAY: ReadonlySet<string> = new Set(['production.market.publish']);

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether a matrix activity key (`module.object.verb`) is a decision. */
export const isDecisionKey = (key: string) => !EVERYDAY.has(key) && DECISION_VERBS.has(key.slice(key.lastIndexOf('.') + 1));

/** Whether a request to a route with these activities is a decision that needs an approval code. */
export function isDecisionRoute(method: string, keys: readonly string[] | undefined): boolean {
  if (READS.has(method.toUpperCase()) || !keys?.length) return false;
  return keys.every(isDecisionKey);
}
