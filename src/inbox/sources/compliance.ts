import { REVIEW_LAST } from '../../compliance/dto/compliance.dto.js';
import { encoded, OLDEST, source, type Source } from '../waiting.js';

const KIND = { audit: 'Audit', inspection: 'Inspection', arbitration: 'Dispute' } as Record<string, string>;
const PAGE = { audit: 'audits', inspection: 'inspections', arbitration: 'arbitration' } as Record<string, string>;
const page = (item: { kind: string; ref: string }) => `/compliance/${PAGE[item.kind] ?? 'audits'}/${encodeURIComponent(item.ref)}`;

/** The report of a case, kept as JSON: its status, and what it must not hold. */
const report = (status: string) => ({ report: { path: ['status'], equals: status } });
type Report = { preparedBy?: string; version?: number };

export const COMPLIANCE_SOURCES: Source[] = [
  source({
    key: 'requests',
    module: 'compliance',
    permission: 'compliance.request.decide',
    one: 'Request',
    many: 'Requests',
    todo: 'to accept or decline',
    detail: 'Audits, inspections and disputes asked for',
    href: '/compliance',
    decide: { path: (row) => `/compliance/cases/${encoded(row)}/decision`, decisions: ['accept', 'reject'] },
    // Audits and inspections are the Committee's; RCA decides on disputes. Nobody decides on their own request.
    where: ({ scope, person }) => ({
      ...scope,
      stage: 0,
      status: { not: 'Closed' },
      kind: { in: person.group === 'Supervisory Committee' ? ['audit', 'inspection'] : ['arbitration'] },
      OR: [{ requesterId: { not: person.id } }, { requesterId: null, requester: { not: person.name } }],
    }),
    count: (db, where) => db.complianceCase.count({ where }),
    find: (db, where, take) => db.complianceCase.findMany({ where, take, orderBy: { createdAt: 'asc' } }),
    row: (item) => ({ ref: item.ref, title: `${KIND[item.kind] ?? item.kind}: ${item.title}`, from: item.requester, at: item.createdAt, href: page(item) }),
  }),
  source({
    key: 'reports-review',
    module: 'compliance',
    permission: 'compliance.report.review',
    one: 'Report',
    many: 'Reports',
    todo: 'to review',
    detail: 'Prepared by another committee member',
    href: '/compliance',
    decide: { path: (row) => `/compliance/cases/${encoded(row)}/report/review`, decisions: ['accept', 'changes'] },
    where: ({ scope, person }) => ({ ...scope, status: { not: 'Closed' }, ...report('In review'), NOT: { report: { path: ['preparedBy'], equals: person.name } } }),
    count: (db, where) => db.complianceCase.count({ where }),
    find: (db, where, take) => db.complianceCase.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.ref, title: item.title, from: (item.report as Report | null)?.preparedBy ?? '', at: item.updatedAt, href: page(item) }),
  }),
  source({
    key: 'reports-sign',
    module: 'compliance',
    permission: 'compliance.report.sign',
    one: 'Report',
    many: 'Reports',
    todo: 'to sign',
    detail: 'Accepted: two signatures are needed',
    href: '/compliance',
    decide: { path: (row) => `/compliance/cases/${encoded(row)}/report/sign`, decisions: ['sign'], field: '' },
    where: ({ scope, person }) => ({
      ...scope,
      status: { not: 'Closed' },
      ...report('Accepted'),
      NOT: { report: { path: ['signatures'], array_contains: [{ by: person.name }] } },
    }),
    count: (db, where) => db.complianceCase.count({ where }),
    find: (db, where, take) => db.complianceCase.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.ref, title: item.title, from: (item.report as Report | null)?.preparedBy ?? '', at: item.updatedAt, href: page(item) }),
  }),
  source({
    key: 'actions',
    module: 'compliance',
    permission: 'compliance.action.verify',
    one: 'Corrective action',
    many: 'Corrective actions',
    todo: 'to verify',
    detail: 'Corrective actions marked as done',
    href: '/compliance/actions',
    decide: { path: (row) => `/compliance/actions/${encoded(row)}/verify`, decisions: ['verify', 'return'] },
    where: ({ scope, person }) => ({ ...scope, status: 'Awaiting verification', owner: { not: person.name } }),
    count: (db, where) => db.correctiveAction.count({ where }),
    find: (db, where, take) => db.correctiveAction.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.ref, title: item.action, from: item.owner, at: item.updatedAt, due: item.due }),
  }),
  source({
    key: 'my-actions',
    module: 'compliance',
    permission: 'compliance.action.update',
    one: 'Corrective action',
    many: 'Corrective actions',
    todo: 'to carry out',
    detail: 'You are responsible for them',
    href: '/compliance/actions',
    where: ({ scope, person }) => ({ ...scope, status: { in: ['Open', 'Planned'] }, owner: person.name }),
    count: (db, where) => db.correctiveAction.count({ where }),
    find: (db, where, take) => db.correctiveAction.findMany({ where, take, orderBy: { due: 'asc' } }),
    row: (item) => ({ ref: item.ref, title: item.action, from: '', at: item.updatedAt, due: item.due }),
  }),
  source({
    key: 'rca-reviews',
    module: 'compliance',
    permission: 'compliance.external-review.handle',
    one: 'RCA review',
    many: 'RCA reviews',
    todo: 'to handle',
    detail: 'Findings a Supervisory Committee sent to RCA',
    href: '/compliance/reviews',
    where: ({ scope }) => ({ ...scope, stage: { lt: REVIEW_LAST } }),
    count: (db, where) => db.externalReview.count({ where }),
    find: (db, where, take) => db.externalReview.findMany({ where, take, orderBy: { requestedOn: 'asc' } }),
    row: (item) => ({ ref: item.ref, title: `${item.caseRef}: ${item.finding}`, from: item.requestedBy, at: item.requestedOn }),
  }),
];
