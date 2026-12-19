import type { AccessLevel } from '../access/permissions.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { Actor } from '../common/actor.js';
import type { Db } from '../database/tx.js';
import type { Prisma } from '../generated/prisma/client.js';

/** The modules the approvals are filtered by. */
export const INBOX_MODULES = ['governance', 'compliance', 'membership', 'production', 'finance'] as const;
export type InboxModule = (typeof INBOX_MODULES)[number];

/** Whose work it is: the signed-in person, or someone the weekly summary is for. */
export type Person = Pick<Actor, 'id' | 'name' | 'role' | 'group' | 'cooperativeId' | 'scope'>;

export type WaitingContext = {
  db: Db;
  notices: Pick<NoticesService, 'holders'>;
  person: Person;
  /** Limits records to the cooperatives the person acts on. */
  scope: { cooperativeId?: { in: string[] } };
  /** How the matrix gives the person the permission of the source. */
  level: AccessLevel;
};

/** One record that waits for the person. */
export type WaitingRow = {
  /** Its id, e.g. HB-2026-014. */
  ref: string;
  /** The record it belongs to, when its decision is made there (a candidate's election). */
  of?: string;
  title: string;
  /** Who it comes from; '' when nobody in particular. */
  from: string;
  /** Waits since. */
  at: Date;
  amount?: Prisma.Decimal | number | null;
  due?: Date | null;
  /** Its own page, when there is one; otherwise the page of the source. */
  href?: string;
};

/** The request that decides on a record. */
export type Decide = {
  /** `{decision}` in the path stands for the chosen decision; without it the decision goes in the body. */
  path: (row: WaitingRow) => string;
  decisions: string[];
  method?: 'POST' | 'PATCH';
  /** The field of the body that holds the decision; '' when the request needs none. */
  field?: string;
};

type About = {
  /** Stable key, e.g. "harvests". */
  key: string;
  module: InboxModule;
  /** The matrix activity a person needs for it. */
  permission: string;
  /** "Harvest" and "Harvests", followed by `todo` ("to validate"). */
  one: string;
  many: string;
  todo: string;
  /** What the page shows about it, in a few words. */
  detail: string;
  href: string;
  /** How it is decided; left out for work that is not a decision (a task). */
  decide?: Decide;
  /** Never a deputy's, even when the matrix lets one stand in. */
  ownOffice?: boolean;
  /** Decided as a list: the inbox shows one line for all of them. */
  together?: boolean;
};

/** A kind of work that waits for people: what it is, who does it and how to find it. */
export type Source = About & {
  count(ctx: WaitingContext): Promise<number>;
  /** The oldest `take` records. */
  rows(ctx: WaitingContext, take: number): Promise<WaitingRow[]>;
};

type Spec<W extends object, R> = About & {
  /** The records that wait for this person; null when none can. */
  where: (ctx: WaitingContext) => W | null | Promise<W | null>;
  count: (db: Db, where: W) => Promise<number>;
  find: (db: Db, where: W, take: number) => Promise<R[]>;
  row: (record: R) => WaitingRow;
};

/** A source read from one table. */
export function source<W extends object, R>({ where, count, find, row, ...about }: Spec<W, R>): Source {
  return {
    ...about,
    async count(ctx) {
      const wanted = await where(ctx);
      return wanted ? count(ctx.db, wanted) : 0;
    },
    async rows(ctx, take) {
      const wanted = await where(ctx);
      return wanted ? (await find(ctx.db, wanted, take)).map(row) : [];
    },
  };
}

/** "Harvests to validate" */
export const labelOf = (item: Pick<Source, 'many' | 'todo'>) => `${item.many} ${item.todo}`;
/** "Harvest to validate" */
export const singleOf = (item: Pick<Source, 'one' | 'todo'>) => `${item.one} ${item.todo}`;

/** Oldest first: what waited longest comes first. */
export const OLDEST = { updatedAt: 'asc' } as const;

export const encoded = (row: Pick<WaitingRow, 'ref'>) => encodeURIComponent(row.ref);
