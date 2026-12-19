import type { ActorService } from '../access/actor.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../common/actor.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { minutesPdf } from './minutes-pdf.js';
import { audienceFor, contentProblems, readsMinutes, recipientsOf, resolutionsOf } from './minutes-rules.js';
import { MinutesService, type MinutesRow } from './minutes.service.js';
import type { RosterService } from './roster.service.js';

const SECRETARY = 'Claudine Mukamana';
const CHAIR = 'Emmanuel Habimana';
const ABSENT = 'Jeanne Uwase';
const AT = new Date('2026-12-05T10:00:00.000Z');

const meetingOf = (data: Record<string, unknown> = {}) => ({
  id: 'GA-2026-04',
  cooperativeId: 'coop-1',
  title: 'Annual general assembly',
  type: 'General Assembly of October',
  date: new Date('2026-10-05T00:00:00.000Z'),
  time: '09:00',
  endTime: '12:00',
  timeZone: 'Africa/Kigali',
  quorumRule: '2/3',
  quorum: 'Met',
  chairperson: CHAIR,
  minuteTaker: SECRETARY,
  onlineLink: '',
  description: '',
  venue: 'Cooperative hall',
  status: 'Completed',
  inviteAudience: '',
  agenda: ['Accounts', 'Repairs'],
  present: [CHAIR, SECRETARY, 'Alice'],
  invitees: [CHAIR, SECRETARY, 'Alice', ABSENT].map((name, index) => ({ id: index + 1, name, response: 'Accepted', reason: '' })),
  startedAt: AT,
  heldAt: AT,
  ...data,
});

const row = (data: Record<string, unknown> = {}) =>
  ({
    id: 'MIN-GA-2026-04',
    cooperativeId: 'coop-1',
    createdAt: AT,
    updatedAt: AT,
    createdBy: SECRETARY,
    updatedBy: SECRETARY,
    source: 'Entered in DCS',
    meetingId: 'GA-2026-04',
    meetingTitle: 'Annual general assembly',
    reference: '',
    openingRemarks: '',
    summary: 'The members reviewed the season.',
    agendaDiscussions: [],
    resolutions: ['The accounts are approved.'],
    resolutionDetails: [],
    apologies: [],
    attachments: [],
    files: [],
    audience: 'All members',
    status: 'Pending validation',
    takenBy: SECRETARY,
    reviewedBy: '',
    reviewedAt: null,
    validatedBy: '',
    validatedAt: null,
    returnReason: '',
    sharedWith: [] as string[],
    actionItems: [],
    requests: [] as Record<string, unknown>[],
    meeting: meetingOf(),
    ...data,
  }) as unknown as MinutesRow;

function setup({ item = row(), name = SECRETARY, held = [] as string[], cooperativeId = 'coop-1', meeting = meetingOf() } = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: item.id }]),
    cooperative: { findUnique: vi.fn().mockResolvedValue({ name: 'Abakundakawa' }) },
    meeting: { findUnique: vi.fn().mockResolvedValue(meeting) },
    minutesRequest: { create: vi.fn(), update: vi.fn() },
    minutesActionItem: { update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    minutes: {
      findUnique: vi.fn().mockImplementation(({ include }: { include?: unknown }) => Promise.resolve(include ? item : null)),
      create: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...item, ...data, actionItems: [] })),
      update: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...item, ...data })),
    },
  };
  const db = { minutes: { findMany: vi.fn().mockResolvedValue([item]) }, $transaction: (work: (client: typeof tx) => unknown) => Promise.resolve(work(tx)) };
  const actor = { id: 'acc', name, role: 'member', group: 'Members', cooperativeId, scope: cooperativeId ? [cooperativeId] : 'all', deputy: false };
  const actors = { authorize: vi.fn().mockResolvedValue(actor), can: vi.fn((key: string) => Promise.resolve(held.includes(key))) };
  const roster = {
    designations: vi.fn().mockResolvedValue(new Map([[`coop-1/${CHAIR}`, 'BOD Chairperson']])),
    people: vi.fn().mockResolvedValue({ everyone: [CHAIR, SECRETARY, 'Alice', ABSENT], board: [CHAIR, SECRETARY], committee: ['Alice'] }),
  };
  const notices = { toPeople: vi.fn(), toHolders: vi.fn() };
  const notifier = { people: vi.fn().mockResolvedValue(undefined), minutesReport: vi.fn(), minutesPublished: vi.fn().mockResolvedValue(undefined), undeliverable: vi.fn().mockReturnValue(null) };
  const service = new MinutesService(
    db as unknown as PrismaService,
    actors as unknown as ActorService,
    { log: vi.fn() } as unknown as AuditService,
    { attach: vi.fn().mockResolvedValue([]) } as unknown as FilesService,
    roster as unknown as RosterService,
    notices as unknown as NoticesService,
    notifier as unknown as Notifier,
  );
  return { service, tx, notices, notifier };
}

const draft = (data: Record<string, unknown> = {}) => ({
  meetingId: 'GA-2026-04',
  summary: 'The members reviewed the season.',
  resolutions: ['The accounts are approved.'],
  agendaDiscussions: [],
  apologies: [],
  actionItems: [],
  reference: '',
  openingRemarks: '',
  files: { keep: [], added: [] },
  audience: '' as const,
  submit: false,
  ...data,
});

describe('who reads minutes', () => {
  const validated = row({ status: 'Validated' });
  const reader = (name: string, group: Actor['group'] = 'Members', cooperativeId = 'coop-1') => ({ name, group, cooperativeId });

  it('is the people present and those they were shared with', () => {
    expect(readsMinutes(validated, reader('Alice'), false)).toBe(true);
    expect(readsMinutes(validated, reader(ABSENT), false)).toBe(false);
    expect(readsMinutes(row({ status: 'Validated', sharedWith: [ABSENT] }), reader(ABSENT), false)).toBe(true);
    expect(readsMinutes(row(), reader('Alice'), false)).toBe(false);
  });

  it('is oversight for a general assembly, not for a Board meeting', () => {
    expect(readsMinutes(validated, reader('Officer', 'Oversight', ''), false)).toBe(true);
    const board = row({ status: 'Validated', meeting: meetingOf({ type: 'Board meeting' }) });
    expect(readsMinutes(board, reader('Officer', 'Oversight', ''), false)).toBe(false);
  });

  it('defaults to everybody after an assembly and to the Board otherwise', () => {
    expect(audienceFor({ type: 'General Assembly of March', inviteAudience: '' })).toBe('All members');
    expect(audienceFor({ type: 'Board meeting', inviteAudience: '' })).toBe('Board of Directors');
  });

  it('tells an absent invitee only that the minutes exist', async () => {
    const { service } = setup({ item: validated, name: ABSENT });
    const [seen] = await service.list();
    expect(seen).toMatchObject({ restricted: true, summary: '', resolutions: [], attendees: [], meetingTitle: 'Annual general assembly' });
    const present = setup({ item: validated, name: 'Alice' });
    await expect(present.service.list()).resolves.toMatchObject([{ restricted: false, attendees: expect.arrayContaining([{ name: CHAIR, designation: 'BOD Chairperson' }]) }]);
    await expect(setup({ item: validated, name: 'Stranger' }).service.list()).resolves.toEqual([]);
  });
});

describe('the content of minutes', () => {
  it('is checked against the meeting', () => {
    const resolution = { text: 'Approved', decision: 'Adopted' as const, votes: { for: 3, against: 1, abstain: 0 }, agendaItem: '' };
    const problems = contentProblems(
      { resolutions: [resolution], agendaDiscussions: [{ item: 'Elections', summary: 'x' }], apologies: [{ name: 'Stranger', reason: '' }] },
      meetingOf(),
    );
    expect(Object.keys(problems)).toEqual(['resolutions', 'agendaDiscussions', 'apologies']);
    expect(contentProblems({ resolutions: [{ ...resolution, votes: { for: 2, against: 1, abstain: 0 } }], agendaDiscussions: [], apologies: [] }, meetingOf())).toEqual({});
  });

  it('keeps reading resolutions written before they had details', () => {
    expect(resolutionsOf({ resolutions: ['A'], resolutionDetails: null })).toEqual([{ text: 'A', decision: 'Adopted', votes: null, agendaItem: '' }]);
  });

  it('can be taken only once the meeting is held', async () => {
    const planned = setup({ meeting: meetingOf({ status: 'Scheduled' }) });
    await expect(planned.service.create(draft())).rejects.toMatchObject({ status: 409 });
    const { service, tx } = setup();
    await expect(service.create(draft())).resolves.toMatchObject({ message: 'Minutes saved as a draft.' });
    expect(tx.minutes.create.mock.calls[0]![0].data).toMatchObject({ audience: 'All members', status: 'Draft' });
  });

  it('needs a decision before it is sent for validation', async () => {
    const { service } = setup();
    await expect(service.create(draft({ resolutions: [], submit: true }))).rejects.toMatchObject({ fields: { resolutions: expect.any(String) } });
  });

  it('keeps what an update leaves out', async () => {
    const details = [{ text: 'The accounts are approved.', decision: 'Adopted', votes: { for: 2, against: 0, abstain: 1 }, agendaItem: 'Accounts' }];
    const { service, tx } = setup({ item: row({ status: 'Draft', resolutionDetails: details }) });
    await service.update('MIN-GA-2026-04', { summary: 'A longer summary of the season.', resolutions: ['The accounts are approved.'] });
    const { data } = tx.minutes.update.mock.calls[0]![0];
    expect(data).toMatchObject({ resolutionDetails: details });
    expect(data).not.toHaveProperty('status');
    expect(tx.minutesActionItem.deleteMany).not.toHaveBeenCalled();
  });
});

describe('validated minutes', () => {
  const validated = (data: Record<string, unknown> = {}) => row({ status: 'Validated', validatedBy: CHAIR, validatedAt: AT, ...data });

  it('are not validated by the person who took them', async () => {
    await expect(setup().service.decide('MIN-GA-2026-04', { decision: 'validate', reason: '' })).rejects.toMatchObject({ status: 403 });
    await expect(setup({ name: CHAIR }).service.decide('MIN-GA-2026-04', { decision: 'validate', reason: '' })).resolves.toMatchObject({ minutes: { status: 'Validated' } });
  });

  it('are shared with everyone they are for, never by SMS', async () => {
    const { service, tx } = setup({ item: validated(), name: CHAIR });
    await expect(service.share('MIN-GA-2026-04', { channels: ['sms'], message: '' })).rejects.toMatchObject({ status: 400 });
    await expect(service.share('MIN-GA-2026-04', { channels: ['in-app'], message: '' })).resolves.toEqual({ message: 'Shared with 4 members.', recipients: 4 });
    expect(tx.minutes.update.mock.calls[0]![0].data).toMatchObject({ sharedWith: [ABSENT] });
    await expect(setup({ name: CHAIR }).service.share('MIN-GA-2026-04', { channels: ['in-app'], message: '' })).rejects.toMatchObject({ status: 409 });
  });

  it('are emailed as a PDF to the addresses given', async () => {
    const { service, notifier } = setup({ item: validated() });
    await expect(service.email('MIN-GA-2026-04', { to: ['a@example.rw', 'not an address'], message: '', attach: 'pdf' })).rejects.toMatchObject({ status: 422 });
    await expect(service.email('MIN-GA-2026-04', { to: [], message: '', attach: 'pdf' })).rejects.toMatchObject({ status: 422 });
    await service.email('MIN-GA-2026-04', { to: ['A@example.rw', 'a@example.rw'], message: '', attach: 'pdf' });
    const [addresses, report] = notifier.minutesReport.mock.calls[0]! as [string[], { pdf: Buffer }];
    expect(addresses).toEqual(['a@example.rw']);
    expect(report.pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('are asked for once by someone who missed the meeting, and the Secretary answers', async () => {
    const asking = setup({ item: validated(), name: ABSENT });
    await expect(asking.service.ask('MIN-GA-2026-04', 'I was travelling that day.')).resolves.toMatchObject({ minutes: { restricted: true } });
    expect(asking.tx.minutesRequest.create).toHaveBeenCalled();
    await expect(setup({ item: validated(), name: 'Alice' }).service.ask('MIN-GA-2026-04', 'I lost my copy.')).rejects.toMatchObject({ status: 409 });
    await expect(setup({ item: validated(), name: 'Stranger' }).service.ask('MIN-GA-2026-04', 'Curious.')).rejects.toMatchObject({ status: 403 });

    const waiting = { id: 5, name: ABSENT, reason: 'Travelling', at: AT, status: 'Waiting', answeredBy: '', answer: '' };
    const again = setup({ item: validated({ requests: [waiting] }), name: ABSENT });
    await expect(again.service.ask('MIN-GA-2026-04', 'I was travelling that day.')).rejects.toMatchObject({ status: 409 });
    const { service, tx } = setup({ item: validated({ requests: [waiting] }) });
    await service.answer('MIN-GA-2026-04', ABSENT, { decision: 'share', answer: '' });
    expect(tx.minutes.update.mock.calls[0]![0].data).toMatchObject({ sharedWith: [ABSENT] });
    const answered = setup({ item: validated({ requests: [{ ...waiting, status: 'Refused' }] }) });
    await expect(answered.service.answer('MIN-GA-2026-04', ABSENT, { decision: 'share', answer: '' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('tasks of validated minutes', () => {
  const item = row({
    status: 'Validated',
    sharedWith: [ABSENT],
    actionItems: [{ id: 'task-1', task: 'Repair the store', owner: 'Alice', due: AT, done: false, status: 'Open', doneBy: '', doneAt: null }],
  });

  it('are marked done by the person responsible, or whoever keeps the minutes', async () => {
    for (const person of [{ name: 'Alice' }, { name: SECRETARY, held: ['governance.minutes.take'] }]) {
      const { service, tx } = setup({ item, ...person });
      await service.setActionItemDone(item.id, 'task-1', true);
      expect(tx.minutesActionItem.update).toHaveBeenCalledWith({
        where: { id: 'task-1' },
        data: { done: true, status: 'Done', doneBy: person.name, doneAt: expect.any(Date) },
      });
    }
  });

  it('are not changed by another reader', async () => {
    const { service, tx } = setup({ item, name: ABSENT });
    await expect(service.setActionItemDone(item.id, 'task-1', true)).rejects.toMatchObject({ status: 403 });
    expect(tx.minutesActionItem.update).not.toHaveBeenCalled();
  });
});

describe('the minutes report', () => {
  it('names each wrong address, and each distinct one once', () => {
    expect(recipientsOf([' A@b.rw', 'a@b.rw', 'b@c', ''])).toEqual({ to: ['a@b.rw'], wrong: ['b@c'] });
  });

  it('prints minutes with every part filled', async () => {
    const { service } = setup();
    const full = row({
      status: 'Validated',
      reference: '054/MC/2026',
      openingRemarks: 'Murakaza neza — welcome.',
      agendaDiscussions: [{ item: 'Repairs', summary: 'Three quotations.' }],
      resolutionDetails: [{ text: 'The accounts are approved.', decision: 'Adopted', votes: { for: 2, against: 1, abstain: 0 }, agendaItem: 'Accounts' }],
      apologies: [{ name: ABSENT, reason: 'Travelling' }],
      actionItems: [{ id: 'a', task: 'Ask for quotations', owner: 'Alice', due: AT, status: 'Open', agendaItem: 'Repairs', urgent: true, done: false, doneBy: '', doneAt: null }],
    });
    const pdf = await minutesPdf({ minutes: service.toDto(full), meeting: full.meeting, cooperative: 'Abakundakawa' });
    expect(pdf.length).toBeGreaterThan(1500);
  });
});
