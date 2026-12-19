import type { AccessLevel } from '../access/permissions.js';
import type { RoleGroup, RoleId } from '../access/roles.js';

/**
 * Who performs an action, resolved from the signed-in account and the
 * permission the action needs.
 */
export type Actor = {
  id: string;
  name: string;
  role: RoleId;
  roleName: string;
  roleShortName: string;
  group: RoleGroup;
  /** The actor's own cooperative; '' for RCA, district and sector staff. */
  cooperativeId: string;
  unit: string;
  /** Cooperatives the actor may see and act on. */
  scope: 'all' | string[];
  /** How the matrix grants the permission that was checked (yes, own, all, deputy, conditional). */
  level: AccessLevel;
};

/** Whether the actor may act on a record of `cooperativeId`. */
export function actsOn(actor: Pick<Actor, 'cooperativeId' | 'scope'>, cooperativeId: string) {
  if (actor.cooperativeId) return actor.cooperativeId === cooperativeId;
  return actor.scope === 'all' || actor.scope.includes(cooperativeId);
}

/** A Prisma `where` limiting rows to the cooperatives in scope. */
export function scopeWhere(scope: Actor['scope']): { cooperativeId?: { in: string[] } } {
  return scope === 'all' ? {} : { cooperativeId: { in: scope } };
}

export const inScope = (scope: Actor['scope'], cooperativeId: string) =>
  scope === 'all' || scope.includes(cooperativeId);

/** Whether the unit of a district or sector officer covers a cooperative, e.g. "Huye District". */
export function unitCovers(scope: 'district' | 'sector', unit: string, place: { district: string; sector: string }) {
  const area = scope === 'district' ? place.district : place.sector;
  return Boolean(area) && unit.toLowerCase().includes(area.toLowerCase());
}

/** "(acting in the responsible leader's absence)" when the matrix gives deputy access. */
export const capacity = (actor: Pick<Actor, 'level'>) =>
  actor.level === 'deputy' ? " (acting in the responsible leader's absence)" : '';
