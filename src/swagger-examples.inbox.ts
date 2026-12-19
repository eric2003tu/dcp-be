/** Examples of the inbox: approvals, the bell and the updates since the last visit. */
const item = {
  id: 'harvests:HB-2026-014',
  kind: 'action',
  title: 'Harvest to validate: Maize, 1,200 kg',
  detail: 'From Jeanne Uwase. Harvest batches recorded by members.',
  href: '/production/harvests',
  at: '2026-12-17T09:00:00.000Z',
  count: 1,
  read: false,
};
const news = {
  id: 'notice:7c1e4b9a-2d6f-4f0e-9a51-3b8d5c7e6f10',
  kind: 'news',
  title: 'Minutes validated: Board meeting of December',
  detail: 'Three resolutions. Open the minutes to read them.',
  href: '/governance/minutes',
  at: '2026-12-16T15:30:00.000Z',
  count: 1,
  read: true,
};

export const INBOX_EXAMPLES: Record<string, unknown> = {
  ApprovalItem: {
    id: 'harvests:HB-2026-014',
    module: 'production',
    kind: 'Harvest',
    todo: 'to validate',
    title: 'Maize, 1,200 kg',
    from: 'Jeanne Uwase',
    amount: null,
    submittedAt: '2026-12-17T09:00:00.000Z',
    dueAt: null,
    privilege: 'production.harvest.validate',
    asDeputy: false,
    decision: { method: 'POST', path: '/production/harvest/HB-2026-014/review', field: 'decision', decisions: ['validate', 'return'] },
    href: '/production/harvests',
  },
  Notification: item,
  Updates: { items: [item, news], lastSeenAt: '2026-12-15T18:00:00.000Z' },
  SeenUpdates: { ids: [item.id, news.id] },
  ConveneMeeting: { decision: 'return', reason: 'Add the budget of 2027 to the agenda.' },
};
