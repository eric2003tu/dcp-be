import { iso } from './dates.js';
import type { Actor } from './actor.js';

type MetaRow = {
  id: string;
  cooperativeId: string;
  createdBy: string;
  createdAt: Date;
  updatedBy: string;
  updatedAt: Date;
  source: string;
};

/** The RecordMeta fields of a row, as the API returns them. */
export const meta = (row: MetaRow) => ({
  id: row.id,
  cooperativeId: row.cooperativeId,
  createdBy: row.createdBy,
  createdAt: iso(row.createdAt),
  updatedBy: row.updatedBy,
  updatedAt: iso(row.updatedAt),
  source: row.source,
});

/** Columns for a new record entered by `actor`. */
export const created = (
  actor: Pick<Actor, 'name' | 'cooperativeId'>,
  id: string,
  cooperativeId = actor.cooperativeId,
  source = 'Entered in DCS',
) => ({ id, cooperativeId, createdBy: actor.name, updatedBy: actor.name, source });

/** Columns for a change by `actor` (updatedAt is set by Prisma). */
export const touched = (actor: Pick<Actor, 'name'>) => ({ updatedBy: actor.name });
