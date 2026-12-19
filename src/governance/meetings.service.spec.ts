import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { MemberIdService } from '../membership/member-id.service.js';
import type { SaveMeetingDto } from './dto/meeting.dto.js';
import { MeetingAccessService } from './meeting-access.service.js';
import { MeetingAttendanceService } from './meeting-attendance.service.js';
import { MeetingInvitationsService } from './meeting-invitations.service.js';
import type { MeetingNoticesService } from './meeting-notices.service.js';
import { MeetingStepsService } from './meeting-steps.service.js';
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
    agendaItems: [],
    inviteAudience: '',
    inviteMembers: [] as string[],
    submittedBy: '',
    submittedAt: null,
    revertReason: '',
    publishedAt: null,
    answerDeadline: null as Date | null,
    remindedAt: null,
    startedAt: null,
    heldAt: null,
    attendance: [] as Record<string, unknown>[],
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
  /** What the signed-in role holds: everything (organiser), or nothing beyond the route. */
  organiser = false,
  name = ME,
} = {}) {
  let counter = 0;
  const tx = {
    $queryRaw: vi.fn((first: unknown) => Promise.resolve(Array.isArray(first) ? [{ value: ++counter }] : [{ found: 1 }])),
    meeting: {
      findUnique: vi.fn().mockResolvedValue(row),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...row, ...data })),
    },
    meetingInvitee: { update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    meetingResponseChange: {
      findFirst: vi.fn().mockResolvedValue(lastChange),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 1, ...data })),
    },
    meetingAttendance: {
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 1, ...data })),
    },
  };
  const db = {
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    meeting: { findUnique: vi.fn().mockResolvedValue(row) },
    meetingInvitationLink: { findUnique: vi.fn(), update: vi.fn() },
  };
  const actor = { id: 'acc-1', name, role: 'member', group: 'Members', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };
  const actors = { authorize: vi.fn().mockResolvedValue(actor), can: vi.fn().mockResolvedValue(organiser) };
  const audit = { log: vi.fn() };
  const memberIds = { confirmed: vi.fn((_actor: unknown, token?: string) => Promise.resolve(Boolean(token))) };
  const roster = {
    roster: vi.fn().mockResolvedValue(['Emmanuel', 'Claudine', ME, 'Alice']),
    people: vi.fn().mockResolvedValue({ everyone: ['Alice', 'Claudine', 'Emmanuel', ME], board: ['Claudine', 'Emmanuel'], committee: ['Alice'] }),
    resolve: vi.fn((_coop: string, chosen: string[]) => Promise.resolve({ names: chosen, unknown: [] })),
  };
  const notices = { tell: vi.fn(), next: vi.fn().mockResolvedValue(vi.fn()), email: vi.fn() };
  const [database, acting, people, told] = [
    db as unknown as PrismaService,
    actors as unknown as ActorService,
    roster as unknown as RosterService,
    notices as unknown as MeetingNoticesService,
  ];
  const access = new MeetingAccessService(acting);
  const meetings = new MeetingsService(database, acting, audit as unknown as AuditService, people, access, told);
  return {
    meetings,
    steps: new MeetingStepsService(database, acting, meetings, people, told),
    invitations: new MeetingInvitationsService(database, acting, meetings, access, told, memberIds as unknown as MemberIdService),
    attendances: new MeetingAttendanceService(database, acting, meetings, access, told),
    tx,
    db,
    actors,
    audit,
    notices,
    memberIds,
  };
}

const checkedIn = (data: Record<string, unknown> = {}) => ({
  id: 7,
  name: ME,
  status: 'Attended',
  method: 'web',
  reference: 'CHK-2026-004',
  at: minutes(-30),
  inAt: minutes(-30),
  outAt: null,
  inBy: ME,
  outBy: '',
  recordedBy: ME,
  ...data,
});

/** A meeting still ahead, whatever the day the tests run. */
const AHEAD = new Date('2099-03-10T00:00:00.000Z');

describe('answering an invitation', () => {
  it('records the answer in the history and gives a receipt', async () => {
    const { invitations, tx, memberIds } = setup();
    const result = await invitations.respond('GA-2026-04', { response: 'Accepted', reason: '', verificationToken: 'proof' }, minutes(-120));

    expect(memberIds.confirmed).toHaveBeenCalledWith(expect.objectContaining({ name: ME }), 'proof');
    expect(tx.meetingResponseChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ reference: 'RSP-2026-001', name: ME, from: 'Pending', to: 'Accepted', channel: 'web', memberIdConfirmed: true }),
    });
    expect(result.receipt).toEqual({ reference: 'RSP-2026-001', response: 'Accepted', at: minutes(-120).toISOString(), channel: 'web' });
    expect(result.message).toContain('Accepting is not attendance');
  });

  it('refuses answers from the start of the meeting (409)', async () => {
    const { invitations, tx } = setup();
    await expect(invitations.respond('GA-2026-04', { response: 'Declined', reason: 'Travelling' }, START)).rejects.toMatchObject({
      status: 409,
      message: 'The meeting has started; responses are closed.',
    });
    expect(tx.meetingInvitee.update).not.toHaveBeenCalled();
  });

  it('refuses answers once the meeting is no longer scheduled (409)', async () => {
    const { invitations } = setup({ row: meetingRow({ status: 'Postponed' }) });
    await expect(invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-600))).rejects.toMatchObject({ status: 409 });
  });

  it('refuses answers after the deadline of the meeting (409)', async () => {
    const { invitations } = setup({ row: meetingRow({ answerDeadline: minutes(-16 * 60) }) });
    await expect(invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60))).rejects.toMatchObject({ status: 409 });
    await expect(invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-17 * 60))).resolves.toBeDefined();
  });

  it('takes the answer of the Chairperson who published the meeting', async () => {
    const { invitations } = setup({ row: meetingRow({ invitationsSentBy: ME }) });
    await expect(invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60))).resolves.toBeDefined();
  });

  it('records nothing new for the same answer twice', async () => {
    const last = { reference: 'RSP-2026-007', to: 'Accepted', at: minutes(-900), channel: 'web' };
    const { invitations, tx } = setup({ row: meetingRow({}, [{ name: ME, response: 'Accepted' }]), lastChange: last });
    const result = await invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60));

    expect(tx.meetingResponseChange.create).not.toHaveBeenCalled();
    expect(result.receipt.reference).toBe('RSP-2026-007');
  });

  it('shows other invitees’ decline reasons to organisers only', async () => {
    const row = meetingRow({}, [{ name: ME }, { name: 'Odette', response: 'Declined', reason: 'Funeral' }]);
    const member = await setup({ row }).invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60));
    expect(member.meeting.invitees.find((invitee) => invitee.name === 'Odette')?.reason).toBe('');
    const organiser = await setup({ row, organiser: true }).invitations.respond('GA-2026-04', { response: 'Accepted', reason: '' }, minutes(-60));
    expect(organiser.meeting.invitees.find((invitee) => invitee.name === 'Odette')?.reason).toBe('Funeral');
  });
});

describe('checking in and out', () => {
  it('checks the invitee in during the window and adds them to the attendance', async () => {
    const { attendances, tx } = setup();
    const result = await attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(-10));

    expect(result).toMatchObject({ status: 'Checked in', reference: 'CHK-2026-001' });
    expect(tx.meetingAttendance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: ME, method: 'web', status: 'Attended', inAt: minutes(-10), inBy: ME }),
    });
    expect(tx.meeting.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ present: [ME] }) }));
  });

  it('answers a second check-in with the first one, recording nothing new', async () => {
    const { attendances, tx } = setup({ row: meetingRow({ attendance: [checkedIn()] }) });
    const result = await attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(5));
    expect(result).toMatchObject({ status: 'Already checked in', reference: 'CHK-2026-004', at: minutes(-30).toISOString() });
    expect(tx.meetingAttendance.create).not.toHaveBeenCalled();
  });

  it('opens one hour before the start and closes at the end (409 outside)', async () => {
    await expect(setup().attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(-61))).rejects.toMatchObject({ status: 409 });
    await expect(setup().attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(-60))).resolves.toMatchObject({ status: 'Checked in' });
    await expect(setup().attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(181))).rejects.toMatchObject({ status: 409 });
  });

  it('stays open past the planned end while the Chairperson keeps the meeting in progress', async () => {
    const { attendances } = setup({ row: meetingRow({ status: 'In progress' }) });
    await expect(attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(200))).resolves.toMatchObject({ status: 'Checked in' });
  });

  it('checks a person out once', async () => {
    const inside = setup({ row: meetingRow({ attendance: [checkedIn()] }) });
    await expect(inside.attendances.checkOut('GA-2026-04', minutes(90))).resolves.toMatchObject({ at: minutes(90).toISOString() });
    expect(inside.tx.meetingAttendance.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { outAt: minutes(90), outBy: ME } });
    const left = setup({ row: meetingRow({ attendance: [checkedIn({ outAt: minutes(60) })] }) });
    await expect(left.attendances.checkOut('GA-2026-04', minutes(90))).rejects.toMatchObject({ status: 409 });
    await expect(setup().attendances.checkOut('GA-2026-04', minutes(90))).rejects.toMatchObject({ status: 409 });
  });

  it('closes once the Supervisory Committee verified the attendance', async () => {
    const { attendances } = setup({ row: meetingRow({ attendanceVerifiedBy: 'Alice Mukeshimana' }) });
    await expect(attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(10))).rejects.toMatchObject({ status: 409 });
  });

  it('refuses people who are not invited (403)', async () => {
    const { attendances } = setup({ row: meetingRow({}, [{ name: 'Someone else' }]) });
    await expect(attendances.checkIn('GA-2026-04', { method: 'web' }, minutes(0))).rejects.toMatchObject({ status: 403 });
  });
});

describe('the attendance register', () => {
  const ID = 'GA-2026-04';
  const at = (value: number) => minutes(value).toISOString();

  it('records when a person came and left, and who wrote it', async () => {
    const { attendances, tx } = setup({ name: 'Eric Niyonzima' });
    await attendances.recordTimes(ID, { name: ME, inAt: at(-5), outAt: '' }, minutes(1));
    expect(tx.meetingAttendance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: ME, inAt: minutes(-5), outAt: null, inBy: 'Eric Niyonzima', outBy: '', method: 'committee' }),
    });
    expect(tx.meeting.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ present: [ME] }) }));
  });

  it('keeps who recorded the check-in when only the check-out changes', async () => {
    const { attendances, tx } = setup({ name: 'Eric Niyonzima', row: meetingRow({ present: [ME], attendance: [checkedIn()] }) });
    await attendances.recordTimes(ID, { name: ME, inAt: at(-30), outAt: at(40) }, minutes(45));
    expect(tx.meetingAttendance.update).toHaveBeenCalledWith({ where: { id: 7 }, data: expect.objectContaining({ inBy: ME, outBy: 'Eric Niyonzima' }) });
  });

  it('removes a check-in recorded by mistake', async () => {
    const { attendances, tx } = setup({ row: meetingRow({ present: [ME], attendance: [checkedIn()] }) });
    await attendances.recordTimes(ID, { name: ME, inAt: '', outAt: '' }, minutes(1));
    expect(tx.meetingAttendance.delete).toHaveBeenCalledWith({ where: { id: 7 } });
    expect(tx.meeting.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ present: [] }) }));
  });

  it('refuses times still to come and a check-out before the check-in (400)', async () => {
    const { attendances } = setup();
    await expect(attendances.recordTimes(ID, { name: ME, inAt: at(30), outAt: '' }, minutes(1))).rejects.toMatchObject({ status: 400 });
    await expect(attendances.recordTimes(ID, { name: ME, inAt: at(10), outAt: at(5) }, minutes(20))).rejects.toMatchObject({ status: 400 });
  });

  it('closes check-ins once verified, and keeps check-outs open while the meeting runs', async () => {
    const verified = meetingRow({ status: 'In progress', attendanceVerifiedBy: 'Alice', present: [ME], attendance: [checkedIn()] }, [{ name: ME }, { name: 'Odette' }]);
    const { attendances } = setup({ row: verified });
    await expect(attendances.recordTimes(ID, { name: 'Odette', inAt: at(0), outAt: '' }, minutes(10))).rejects.toMatchObject({ status: 409 });
    await expect(attendances.recordTimes(ID, { name: ME, inAt: at(-30), outAt: at(9) }, minutes(10))).resolves.toBeDefined();
  });

  it('verifies the attendance only once the meeting has started', async () => {
    await expect(setup().attendances.verify(ID, { present: [ME] })).rejects.toMatchObject({ status: 409 });
    const { attendances, tx } = setup({ row: meetingRow({ status: 'In progress' }) });
    await attendances.verify(ID, { present: [ME] });
    expect(tx.meeting.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ attendanceVerifiedBy: ME, present: [ME] }) }));
  });
});

describe('the workflow of a meeting', () => {
  const ID = 'GA-2026-04';
  const draft = (data: Record<string, unknown> = {}) =>
    meetingRow({ status: 'Draft', date: AHEAD, agenda: ['Opening'], invitationsSentAt: null, invitationsSentBy: '', ...data }, []);

  it('needs an agenda before it goes to the Chairperson, who is told', async () => {
    await expect(setup({ row: draft({ agenda: [] }) }).steps.send(ID)).rejects.toMatchObject({ status: 400 });
    const { steps, notices } = setup({ row: draft() });
    await expect(steps.send(ID)).resolves.toMatchObject({ meeting: { status: 'Pending' } });
    expect(notices.next.mock.calls[0]![3]).toBe('governance.meeting.invite');
  });

  it('is published only from the Chairperson’s desk', async () => {
    await expect(setup({ row: draft() }).steps.publish(ID)).rejects.toMatchObject({ status: 409, message: 'The Secretary sends the meeting to the Chairperson first.' });
  });

  it('invites every member to an assembly, whatever was asked', async () => {
    const { steps, tx } = setup({ row: draft({ status: 'Pending', inviteAudience: 'Specific members', inviteMembers: ['Alice'] }) });
    await steps.publish(ID);
    expect(tx.meetingInvitee.createMany.mock.calls[0]![0].data).toHaveLength(4);
  });

  it('invites only the chosen Board members to a Board meeting', async () => {
    const { steps, tx } = setup({ row: draft({ status: 'Pending', type: 'Board meeting', inviteAudience: 'Specific members', inviteMembers: ['Claudine', 'Alice'] }) });
    await steps.publish(ID);
    expect(tx.meetingInvitee.createMany).toHaveBeenCalledWith({ data: [{ meetingId: ID, name: 'Claudine' }] });
  });

  it('closes the answers at 17:00 the day before', async () => {
    const { steps } = setup({ row: draft({ status: 'Pending' }) });
    await expect(steps.publish(ID)).resolves.toMatchObject({ meeting: { answerDeadline: '2099-03-09T15:00:00.000Z', status: 'Scheduled' } });
  });

  it('adds only the people not invited yet when the invitations are sent again', async () => {
    const row = meetingRow({ date: AHEAD }, [{ name: ME }, { name: 'Alice' }]);
    const { steps, tx } = setup({ row });
    await steps.invite(ID, undefined);
    expect(tx.meetingInvitee.createMany).toHaveBeenCalledWith({ data: [{ meetingId: ID, name: 'Claudine' }, { meetingId: ID, name: 'Emmanuel' }] });
  });

  it('starts on its day only, and checks everybody out when it is held', async () => {
    await expect(setup({ row: meetingRow({ date: AHEAD }) }).steps.start(ID)).rejects.toMatchObject({ status: 409 });
    const { steps, tx } = setup({ row: meetingRow({ status: 'In progress' }) });
    await expect(steps.held(ID)).resolves.toMatchObject({ meeting: { status: 'Completed' } });
    expect(tx.meetingAttendance.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ outBy: 'End of the meeting' }) }),
    );
  });

  it('cannot be cancelled while it runs', async () => {
    await expect(setup({ row: meetingRow({ status: 'In progress' }) }).steps.cancel(ID, 'No quorum')).rejects.toMatchObject({ status: 409 });
  });
});

describe('changing a meeting', () => {
  const input = (data: Record<string, unknown> = {}) =>
    ({
      title: 'Annual general assembly',
      description: '',
      type: 'General Assembly of March',
      date: '2099-03-10',
      time: '09:00',
      endTime: '12:00',
      timeZone: 'Africa/Kigali',
      venue: 'Cooperative hall',
      agenda: ['Opening'],
      agendaItems: [],
      chairperson: '',
      minuteTaker: '',
      onlineLink: '',
      inviteAudience: '',
      inviteMembers: [],
      ...data,
    }) as unknown as SaveMeetingDto;
  const only = (key: string) => (wanted: string) => Promise.resolve(wanted === key);

  it('is the Secretary’s while preparing, then the Chairperson’s', async () => {
    const pending = setup({ row: meetingRow({ status: 'Pending', date: AHEAD, type: 'General Assembly of March', invitationsSentAt: null }) });
    pending.actors.can.mockImplementation(only('governance.meeting.schedule'));
    await expect(pending.meetings.update('GA-2026-04', input())).rejects.toMatchObject({ status: 403 });
    pending.actors.can.mockImplementation(only('governance.meeting.invite'));
    await expect(pending.meetings.update('GA-2026-04', input())).resolves.toMatchObject({ message: 'Meeting saved.' });
  });

  it('asks invitees to answer again when the date or time changes', async () => {
    const { meetings, tx, notices } = setup({ organiser: true, row: meetingRow({ date: AHEAD, type: 'General Assembly of March' }) });
    await meetings.update('GA-2026-04', input({ venue: 'School hall' }));
    expect(tx.meetingInvitee.updateMany).not.toHaveBeenCalled();
    expect(notices.email).toHaveBeenCalledWith(expect.anything(), 'updated');
    await meetings.update('GA-2026-04', input({ time: '10:00' }));
    expect(tx.meetingInvitee.updateMany).toHaveBeenCalledWith({ where: { meetingId: 'GA-2026-04' }, data: { response: 'Pending', reason: '', respondedAt: null } });
  });

  it('keeps an assembly in its month and at the quorum of the law', async () => {
    const { meetings } = setup({ organiser: true, row: meetingRow({ status: 'Draft', date: AHEAD, type: 'General Assembly of March', invitationsSentAt: null }) });
    await expect(meetings.update('GA-2026-04', input({ date: '2099-04-10' }))).rejects.toMatchObject({ fields: { date: expect.stringContaining('March') } });
    await expect(meetings.update('GA-2026-04', input({ quorumRule: '1/2' }))).rejects.toMatchObject({ fields: { quorumRule: expect.stringContaining('2/3') } });
  });

  it('cannot change once it runs', async () => {
    const { meetings } = setup({ organiser: true, row: meetingRow({ status: 'In progress' }) });
    await expect(meetings.update('GA-2026-04', input())).rejects.toMatchObject({ status: 409 });
  });
});

describe('who sees a meeting', () => {
  const where = async (held: string[], actor: Record<string, unknown> = {}) => {
    const actors = { can: vi.fn((key: string) => Promise.resolve(held.includes(key))) };
    const access = new MeetingAccessService(actors as unknown as ActorService);
    return access.where({ name: ME, cooperativeId: 'coop-1', scope: ['coop-1'], ...actor } as never);
  };
  const PUBLISHED = { notIn: ['Draft', 'Pending', 'Reverted'] };

  it('is everything for the people who prepare and decide meetings', async () => {
    await expect(where(['governance.meeting.schedule'])).resolves.toEqual({ cooperativeId: { in: ['coop-1'] } });
  });

  it('is the published meetings they are invited to for members', async () => {
    await expect(where([])).resolves.toEqual({ cooperativeId: { in: ['coop-1'] }, status: PUBLISHED, OR: [{ invitees: { some: { name: ME } } }] });
  });

  it('is the published general assemblies for oversight', async () => {
    const seen = await where([], { cooperativeId: '', scope: 'all' });
    expect(seen).toMatchObject({ status: PUBLISHED });
    expect(JSON.stringify(seen)).toContain('General Assembly of March');
    expect(JSON.stringify(seen)).not.toContain('Board meeting');
  });
});

describe('the emailed invitation link', () => {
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
    const { invitations, db } = setup();
    db.meetingInvitationLink.findUnique.mockResolvedValue(link());
    await expect(invitations.openInvitation('pZ3kq9V1xR7mT2bN8cW4yL6hJ0aD5sFe', START)).resolves.toEqual({ meetingId: 'GA-2026-04' });
    expect(db.meetingInvitationLink.update).toHaveBeenCalled();
  });

  it('answers 404 for a link of someone else and 410 once expired', async () => {
    const { invitations, db } = setup();
    db.meetingInvitationLink.findUnique.mockResolvedValue(link({ name: 'Odette' }));
    await expect(invitations.openInvitation('pZ3kq9V1xR7mT2bN8cW4yL6hJ0aD5sFe', START)).rejects.toMatchObject({ status: 404 });
    db.meetingInvitationLink.findUnique.mockResolvedValue(link({ expiresAt: minutes(-1) }));
    await expect(invitations.openInvitation('pZ3kq9V1xR7mT2bN8cW4yL6hJ0aD5sFe', START)).rejects.toMatchObject({ status: 410 });
  });
});
