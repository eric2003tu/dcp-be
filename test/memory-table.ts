/**
 * A database table in memory, for service tests that follow a record through
 * many steps. It knows the few Prisma calls and filters the services use:
 * equality, `in`, `not`, `gt`, `gte`, `lt`, relations and compound keys.
 */
export type Row = Record<string, unknown>;

const isPlain = (value: unknown): value is Row => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/** A number or a date inside the given limits. */
function within(value: unknown, { gt, gte, lt }: Row): boolean {
  if (value === null || value === undefined) return false;
  const at = Number(value);
  return (gt === undefined || at > Number(gt)) && (gte === undefined || at >= Number(gte)) && (lt === undefined || at < Number(lt));
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    if (wanted === undefined) return true;
    // A compound key, e.g. { planId_accountId: { planId, accountId } }.
    if (key.includes('_') && isPlain(wanted)) return matches(row, wanted);
    if (!isPlain(wanted)) return row[key] === wanted;
    if (Array.isArray(wanted['in'])) return wanted['in'].includes(row[key]);
    if ('not' in wanted) return row[key] !== wanted['not'];
    if (['gt', 'gte', 'lt'].some((limit) => limit in wanted)) return within(row[key], wanted);
    return isPlain(row[key]) && matches(row[key], wanted);
  });
}

/** The value a column gets from an update: `push`, `increment`, a database null or the value itself. */
function next(current: unknown, change: unknown): unknown {
  if (isPlain(change) && 'push' in change) return [...(current as unknown[]), change['push']];
  if (isPlain(change) && 'increment' in change) return (current as number) + (change['increment'] as number);
  const isDbNull = change !== null && typeof change === 'object' && !isPlain(change) && !Array.isArray(change) && !(change instanceof Date);
  return isDbNull ? null : change;
}

export function memoryTable(defaults: () => Row = () => ({}), relations: (row: Row) => Row = () => ({})) {
  const rows: Row[] = [];
  const view = (row: Row): Row => ({ ...row, ...relations(row) });
  const list = (where?: Row) => rows.filter((row) => matches(view(row), where));
  const first = (where?: Row) => {
    const [row] = list(where);
    return row ? view(row) : null;
  };
  const update = (row: Row, data: Row) => {
    for (const [key, change] of Object.entries(data)) row[key] = next(row[key], change);
    return view(row);
  };
  const create = (data: Row) => {
    const row = { ...defaults(), ...data };
    rows.push(row);
    return view(row);
  };
  const keyOf = (row: Row, columns: string[]) => JSON.stringify(columns.map((column) => row[column]));
  return {
    rows,
    findMany: ({ where, distinct }: { where?: Row; distinct?: string[] } = {}) => {
      const found = list(where).map(view);
      if (!distinct) return Promise.resolve(found);
      return Promise.resolve([...new Map(found.map((row) => [keyOf(row, distinct), row])).values()]);
    },
    findUnique: ({ where }: { where: Row }) => Promise.resolve(first(where)),
    /** The newest row, as the services only ask for the latest one. */
    findFirst: ({ where }: { where?: Row } = {}) => Promise.resolve(list(where).map(view).at(-1) ?? null),
    findUniqueOrThrow: ({ where }: { where: Row }) => {
      const row = first(where);
      return row ? Promise.resolve(row) : Promise.reject(new Error('No row.'));
    },
    count: ({ where }: { where?: Row } = {}) => Promise.resolve(list(where).length),
    create: ({ data }: { data: Row }) => Promise.resolve(create(data)),
    update: ({ where, data }: { where: Row; data: Row }) => Promise.resolve(update(list(where)[0]!, data)),
    updateMany: ({ where, data }: { where?: Row; data: Row }) => {
      const found = list(where);
      found.forEach((row) => update(row, data));
      return Promise.resolve({ count: found.length });
    },
    deleteMany: ({ where }: { where?: Row } = {}) => {
      const found = list(where);
      found.forEach((row) => rows.splice(rows.indexOf(row), 1));
      return Promise.resolve({ count: found.length });
    },
    upsert: ({ where, create: data, update: change }: { where: Row; create: Row; update: Row }) => {
      const [row] = list(where);
      return Promise.resolve(row ? update(row, change) : create(data));
    },
    groupBy: ({ by, where }: { by: string[]; where?: Row }) => {
      const groups = new Map<string, Row & { _count: { _all: number } }>();
      for (const row of list(where)) {
        const key = keyOf(row, by);
        const group = groups.get(key) ?? { ...Object.fromEntries(by.map((column) => [column, row[column]])), _count: { _all: 0 } };
        group._count._all++;
        groups.set(key, group);
      }
      return Promise.resolve([...groups.values()]);
    },
  };
}
