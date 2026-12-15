import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { MemberIdService } from '../membership/member-id.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { MeetingsService } from './meetings.service.js';
import type { RosterService } from './roster.service.js';

const ME = 'Jeanne Uwase';
/** 5 Dec 2026 09:00 in Kigali is 07:00 UTC. */
const START = new Date('2026-12-05T07:00:00.000Z');
const minutes = (value: number) => new Date(START.getTime() + value * 60_000);

type Invitee = { id: number; name: string; response: string; reason: string; respondedAt: Date | null };

function meetingRow(data: Record<string, unknown> = {}, invitees: Partial<Invitee>[] = [{ name: ME }]) {
  return {
    id: 'GA-2026-04',
    cooperativeId: 'coop-1',
    createdBy: 'Emmanuel Habimana',
    createdAt: new Date('2026-11-01T08:00:00.000Z'),
    updatedBy: 'Emmanuel Habimana',
    updatedAt: new Date('2026-11-15T08:00:00.000Z'),
    source: 'Entered in DCS',
    title: 'Annual general assembly',
    description: '',
    type: 'General Assembly',
    date: new Date('2026-12-05T00:00:00.000Z'),
    time: '09:00',
    endTime: '12:00',
    timeZone: 'Africa/Kigali',
    venue: 'Cooperative hall',
    quorumRule: '2/3',
    status: 'Scheduled',
    invitationsSentBy: 'Emmanuel Habimana',
    invitationsSentAt: new Date('2026-11-15T09:00:00.000Z'),
    present: [] as string[],
    attendanceVerifiedBy: '',
    quorum: 'Not yet held',
    quorumValidatedBy: '',
    statusReason: '',
    agenda: [] as string[],
    chairperson: '',
    minuteTaker: '',
    onlineLink: '',
    ...data,
    invitees: invitees.map((invitee, index) => ({
      id: index + 1,
      meetingId: 'GA-2026-04',
      response: 'Pending',
      reason: '',
      respondedAt: null,
      name: `Invitee ${index}`,
      ...invitee,
    })),
  };
}

function setup({
  row = meetingRow(),
  lastChange = null as Record<string, unknown> | null,
  attendance = null as Record<string, unknown> | null,
  organiser = false,
} = {}) {
  let counter = 0;
  const tx = {
    $queryRaw: vi.fn((first: unknown) => Promise.resolve(Array.isArray(first) ? [{ value: ++counter }] : [{ found: 1 }])),
    meeting: {
      findUnique: vi.fn().mockResolvedValue(row),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...row, ...data })),
    },
    meetingInvitee: { update: vi.fn() },
    meetingResponseChange: {
      findFirst: vi.fn().mockResolvedValue(lastChange),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 1, ...data })),
    },
    meetingAttendance: {
      findUnique: vi.fn().mockResolvedValue(attendance),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 1, ...data })),
    },
  };
  const db = {
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    meetingInvitationLink: { findUnique: vi.fn(), update: vi.fn() },
  };
  const actor = { id: 'acc-1', name: ME, role: 'member', group: 'Members', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };
  const actors = { authorize: vi.fn().mockResolvedValue(actor), can: vi.fn().mockResolvedValue(organiser) };
  const audit = { log: vi.fn() };
  const memberIds = { confirmed: vi.fn((_actor: unknown, token?: string) => Promise.resolve(Boolean(token))) };
  const service = new MeetingsService(
    db as unknown as PrismaService,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
    {} as RosterService,
    { meeting: vi.fn().mockResolvedValue(undefined) } as unknown as Notifier,
    memberIds as unknown as MemberIdService,
  );
  return { service, tx, db, audit, memberIds };
}

describe('MeetingsService.respond', () => {
  it('records the answer in the history and gives a receipt', async () => {
    const { service, tx, memberIds } = setup();
    const result = await service.respond('GA-2026-04', { response: 'Accepted', reason: '', verificationToken: 'proof' }, minutes(-120));

    expect(memberIds.confirmed).toHaveBeenCalledWith(expect.objectContaining({ name: ME }), 'proof');
    expect(tx.meetingResponseChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ reference: 'RSP-2026-001', name: ME, from: 'Pending', to: 'Accepted', channel: 'web', memberIdConfirmed: true }),
    });
    expect(result.receipt).toEqual({ reference: 'RSP-2026-001', response: 'Accepted', at: minutes(-120).toISOString(), channel: 'web' });
    expect(result.message).toContain('Accepting is not attendance');
  });

  it('refuses answers from the start of the meeting (409)', async () => {
    const { service, tx } = setup();
    await expect(service.respond('GA-2026-04', { response: 'Declined', reason: 'Travelling' }, START)).rejects.toMatchObject({
      status: 409,
      message: 'The meeting has started; responses are closed.',
    });
    expect(tx.meetingInvitee.update).not.toHaveBeenCalled();
  });

  it('refuses answers once the meeting is no longer scheduled (409)', async () => {
    const { service } = setup({ row: meetingRow({ status: 'Postponed' }) });
    await expect(service.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-600))).rejects.toMatchObject({ status: 409 });
  });

  it('records nothing new for the same answer twice', async () => {
    const last = { reference: 'RSP-2026-007', to: 'Accepted', at: minutes(-900), channel: 'web' };
    const { service, tx } = setup({ row: meetingRow({}, [{ name: ME, response: 'Accepted' }]), lastChange: last });
    const result = await service.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60));

    expect(tx.meetingResponseChange.create).not.toHaveBeenCalled();
    expect(result.receipt.reference).toBe('RSP-2026-007');
  });

  it('shows other invitees’ decline reasons to organisers only', async () => {
    const row = meetingRow({}, [{ name: ME }, { name: 'Odette', response: 'Declined', reason: 'Funeral' }]);
    const member = await setup({ row }).service.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60));
    expect(member.meeting.invitees.find((invitee) => invitee.name === 'Odette')?.reason).toBe('');
    const organiser = await setup({ row, organiser: true }).service.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60));
    expect(organiser.meeting.invitees.find((invitee) => invitee.name === 'Odette')?.reason).toBe('Funeral');
  });
});

describe('MeetingsService.checkIn', () => {
  it('checks the invitee in during the window and adds them to the attendance', async () => {
    const { service, tx } = setup();
    const result = await service.checkIn('GA-2026-04', { method: 'web' }, minutes(-10));

    expect(result).toMatchObject({ status: 'Checked in', reference: 'CHK-2026-001' });
    expect(tx.meetingAttendance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: ME, method: 'web', status: 'Attended' }),
    });
    expect(tx.meeting.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ present: [ME] }) }));
  });

  it('answers a second check-in with the first one, recording nothing new', async () => {
    const { service, tx } = setup({ attendance: { status: 'Attended', reference: 'CHK-2026-004', at: minutes(-30), method: 'web' } });
    const result = await service.checkIn('GA-2026-04', { method: 'web' }, minutes(5));
    expect(result).toMatchObject({ status: 'Already checked in', reference: 'CHK-2026-004', at: minutes(-30).toISOString() });
    expect(tx.meetingAttendance.create).not.toHaveBeenCalled();
  });

  it('opens one hour before the start and closes at the end (409 outside)', async () => {
    await expect(setup().service.checkIn('GA-2026-04', { method: 'web' }, minutes(-61))).rejects.toMatchObject({ status: 409 });
    await expect(setup().service.checkIn('GA-2026-04', { method: 'web' }, minutes(-60))).resolves.toMatchObject({ status: 'Checked in' });
    await expect(setup().service.checkIn('GA-2026-04', { method: 'web' }, minutes(181))).rejects.toMatchObject({ status: 409 });
  });

  it('closes once the Supervisory Committee verified the attendance', async () => {
    const { service } = setup({ row: meetingRow({ attendanceVerifiedBy: 'Alice Mukeshimana' }) });
    await expect(service.checkIn('GA-2026-04', { method: 'web' }, minutes(10))).rejects.toMatchObject({ status: 409 });
  });

  it('refuses people who are not invited (403)', async () => {
    const { service } = setup({ row: meetingRow({}, [{ name: 'Someone else' }]) });
    await expect(service.checkIn('GA-2026-04', { method: 'web' }, minutes(0))).rejects.toMatchObject({ status: 403 });
  });
});

describe('MeetingsService.openInvitation', () => {
  const link = (data: Record<string, unknown> = {}) => ({
    tokenHash: 'hash',
    meetingId: 'GA-2026-04',
    name: ME,
    expiresAt: minutes(60 * 24 * 7),
    usedAt: null,
    meeting: { cooperativeId: 'coop-1' },
    ...data,
  });

  it('gives the meeting of a link sent to the signed-in person', async () => {
    const { service, db } = setup();
    db.meetingInvitationLink.findUnique.mockResolvedValue(link());
    await expect(service.openInvitation('pZ3kq9V1xR7mT2bN8cW4yL6hJ0aD5sFe', START)).resolves.toEqual({ meetingId: 'GA-2026-04' });
    expect(db.meetingInvitationLink.update).toHaveBeenCalled();
  });

  it('answers 404 for a link of someone else and 410 once expired', async () => {
    const { service, db } = setup();
    db.meetingInvitationLink.findUnique.mockResolvedValue(link({ name: 'Odette' }));
    await expect(service.openInvitation('pZ3kq9V1xR7mT2bN8cW4yL6hJ0aD5sFe', START)).rejects.toMatchObject({ status: 404 });
    db.meetingInvitationLink.findUnique.mockResolvedValue(link({ expiresAt: minutes(-1) }));
    await expect(service.openInvitation('pZ3kq9V1xR7mT2bN8cW4yL6hJ0aD5sFe', START)).rejects.toMatchObject({ status: 410 });
  });
});
