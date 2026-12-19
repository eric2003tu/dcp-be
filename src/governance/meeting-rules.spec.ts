import { meetingFigures } from './governance-dashboard.service.js';
import { answerDeadlineOf, inviteesOf, kindProblems, quorumNeeded, startsFrom, timesProblems, timetable } from './meeting-rules.js';

const people = { everyone: ['Alice', 'Claudine', 'Emmanuel', 'Jeanne'], board: ['Claudine', 'Emmanuel'], committee: ['Alice'] };
const invites = (type: string, inviteAudience = '', inviteMembers: string[] = []) => inviteesOf({ type, inviteAudience, inviteMembers }, people);

describe('the kinds of meetings', () => {
  it('hold the two ordinary assemblies in their month, with the quorum of the law', () => {
    expect(kindProblems({ type: 'General Assembly of March', date: '2027-03-12', quorumRule: '2/3' })).toEqual({});
    expect(Object.keys(kindProblems({ type: 'General Assembly of October', date: '2027-03-12', quorumRule: '1/2' }))).toEqual(['date', 'quorumRule']);
    expect(kindProblems({ type: 'Extraordinary General Assembly', date: '2027-07-12', quorumRule: '3/4' })).toEqual({});
    expect(kindProblems({ type: 'Board meeting', date: '2027-07-12', quorumRule: '2/3' })).toEqual({});
  });

  it('decide who is invited, before the choice of the Secretary', () => {
    expect(invites('General Assembly of March', 'Specific members', ['Alice'])).toEqual(people.everyone);
    expect(invites('Supervisory Committee meeting', 'All members')).toEqual(['Alice']);
    expect(invites('Joint committees meeting')).toEqual(['Alice', 'Claudine', 'Emmanuel']);
    expect(invites('Board meeting', 'Specific members', ['Claudine', 'Jeanne'])).toEqual(['Claudine']);
    expect(invites('Other meeting')).toEqual(people.board);
    expect(invites('Other meeting', 'Specific members', ['Jeanne', 'Stranger'])).toEqual(['Jeanne']);
  });

  it('round the quorum up', () => {
    expect([quorumNeeded('2/3', 12), quorumNeeded('3/4', 5), quorumNeeded('1/2', 5)]).toEqual([8, 4, 3]);
  });
});

describe('the steps of a meeting', () => {
  it('follow the workflow', () => {
    expect(startsFrom('publish', 'Pending')).toBe(true);
    expect(startsFrom('publish', 'Draft')).toBe(false);
    expect(startsFrom('cancel', 'In progress')).toBe(false);
  });

  it('close the answers the evening before, or at the start of a meeting called at the last minute', () => {
    const start = new Date('2026-12-10T07:00:00.000Z');
    const meeting = { date: new Date('2026-12-10T00:00:00.000Z'), time: '09:00', endTime: '', timeZone: 'Africa/Kigali' };
    expect(answerDeadlineOf(meeting, new Date('2026-12-01T08:00:00.000Z'))).toEqual(new Date('2026-12-09T15:00:00.000Z'));
    expect(answerDeadlineOf(meeting, new Date('2026-12-09T18:00:00.000Z'))).toEqual(start);
  });

  it('time each agenda item from the start', () => {
    const topic = { kind: 'topic' as const, presenter: '' };
    const items = timetable('09:00', [{ ...topic, title: 'Opening', duration: 10 }, { ...topic, title: 'Accounts', duration: 45 }]);
    expect(items.map(({ start, end }) => `${start}-${end}`)).toEqual(['09:00-09:10', '09:10-09:55']);
  });

  it('refuse impossible times on the register', () => {
    const now = new Date('2026-12-10T10:00:00.000Z');
    const at = (time: string) => new Date(`2026-12-10T${time}:00.000Z`);
    expect(timesProblems({ inAt: at('07:00'), outAt: at('09:00') }, now)).toEqual({});
    expect(Object.keys(timesProblems({ inAt: at('09:00'), outAt: at('08:00') }, now))).toEqual(['outAt']);
    expect(Object.keys(timesProblems({ inAt: at('11:00'), outAt: null }, now))).toEqual(['inAt']);
    expect(Object.keys(timesProblems({ inAt: null, outAt: at('08:00') }, now))).toHaveLength(1);
  });
});

describe('the meeting figures of the dashboard', () => {
  const meeting = (status: string, data: Record<string, unknown> = {}) => ({ status, invitees: [], present: [], quorum: 'Not yet held', ...data });

  it('add up, leaving drafts out', () => {
    const invitees = [{ response: 'Accepted' }, { response: 'Declined' }, { response: 'Pending' }, { response: 'Accepted' }];
    const figures = meetingFigures([
      meeting('Completed', { invitees, present: ['a', 'b'], quorum: 'Met' }),
      meeting('Completed', { invitees, present: ['a', 'b', 'c', 'd'], quorum: 'Not met' }),
      meeting('Scheduled', { invitees }),
      meeting('In progress', { invitees }),
      meeting('Pending'),
      meeting('Postponed'),
      meeting('Cancelled'),
      meeting('Draft'),
      meeting('Reverted'),
    ] as unknown as Parameters<typeof meetingFigures>[0]);
    expect(figures).toMatchObject({ held: 2, pendingInvitations: 1, postponed: 1, cancelled: 1, averageAttendancePercent: 75, quorumMet: 1 });
    expect(figures.total).toBe(figures.held + figures.upcoming + figures.pendingInvitations + figures.postponed + figures.cancelled);
  });

  it('have no average before a meeting was held', () => {
    expect(meetingFigures([]).averageAttendancePercent).toBeNull();
  });
});
