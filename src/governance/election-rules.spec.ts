import {
  canWithdraw,
  consecutiveTerms,
  criterionApplies,
  electionEventVisible,
  isElectionEvent,
  kigali,
  kigaliLabel,
  proposalsOpen,
  reference,
  scheduleProblems,
  votingPhase,
  votingWindow,
} from './election-rules.js';

const at = (value: string) => new Date(value);

describe('voting window (Africa/Kigali, UTC+2)', () => {
  it('is the whole voting day in Kigali when no times are set', () => {
    const { opens, closes } = votingWindow({ votingDay: '2026-12-12', votingStart: '', votingEnd: '' });
    expect(opens.toISOString()).toBe('2026-12-11T22:00:00.000Z');
    expect(closes.toISOString()).toBe('2026-12-12T22:00:00.000Z');
  });

  it('uses the start and end times in Kigali', () => {
    const { opens, closes } = votingWindow({ votingDay: new Date('2026-12-12T00:00:00.000Z'), votingStart: '09:00', votingEnd: '15:00' });
    expect(opens.toISOString()).toBe('2026-12-12T07:00:00.000Z');
    expect(closes.toISOString()).toBe('2026-12-12T13:00:00.000Z');
  });

  it('is before, open, then after, by the server clock', () => {
    const plan = { votingDay: '2026-12-12', votingStart: '09:00', votingEnd: '15:00' };
    expect(votingPhase(plan, at('2026-12-12T06:59:59Z'))).toBe('before');
    expect(votingPhase(plan, at('2026-12-12T07:00:00Z'))).toBe('open');
    expect(votingPhase(plan, at('2026-12-12T12:59:59Z'))).toBe('open');
    expect(votingPhase(plan, at('2026-12-12T13:00:00Z'))).toBe('after');
  });

  it('starts the voting day two hours before UTC midnight', () => {
    // 23:30 UTC on the 11th is already 01:30 on the 12th in Kigali.
    expect(votingPhase({ votingDay: '2026-12-12' }, at('2026-12-11T23:30:00Z'))).toBe('open');
    expect(kigali(at('2026-12-11T23:30:00Z'))).toEqual({ day: '2026-12-12', time: '01:30' });
  });

  it('labels instants in Kigali time', () => {
    expect(kigaliLabel(at('2026-12-12T13:00:00Z'))).toBe('12 Dec 2026, 15:00');
  });
});

describe('schedule checks', () => {
  const plan = { votingDay: '2026-12-12', votingStart: '', votingEnd: '', applicationDeadline: '' };

  it('accepts a plan from today on', () => {
    expect(scheduleProblems(plan, '2026-12-12')).toEqual({});
  });

  it('refuses a past day, a closing time before the opening and a late deadline', () => {
    expect(
      scheduleProblems({ ...plan, votingStart: '15:00', votingEnd: '09:00', applicationDeadline: '2026-12-13' }, '2026-12-13'),
    ).toEqual({
      votingDay: 'Choose a day from today on.',
      votingEnd: 'Voting must close after it opens.',
      applicationDeadline: 'Applications must close by the voting day.',
    });
  });
});

describe('proposals and withdrawal', () => {
  it('takes proposals while planning, until the deadline day included', () => {
    const deadline = new Date('2026-12-05T00:00:00.000Z');
    expect(proposalsOpen({ status: 'Planning', applicationDeadline: deadline }, '2026-12-05')).toBe(true);
    expect(proposalsOpen({ status: 'Planning', applicationDeadline: deadline }, '2026-12-06')).toBe(false);
    expect(proposalsOpen({ status: 'Planning', applicationDeadline: null }, '2027-01-01')).toBe(true);
    expect(proposalsOpen({ status: 'Board review', applicationDeadline: null }, '2026-12-01')).toBe(false);
  });

  it('allows withdrawal only before voting starts (AT-08)', () => {
    const plan = { votingDay: '2026-12-12', votingStart: '09:00', votingEnd: '15:00' };
    expect(canWithdraw({ ...plan, status: 'Published' }, at('2026-12-12T06:59:00Z'))).toBe(true);
    expect(canWithdraw({ ...plan, status: 'Published' }, at('2026-12-12T07:00:00Z'))).toBe(false);
    expect(canWithdraw({ ...plan, status: 'Voting' }, at('2026-12-01T00:00:00Z'))).toBe(false);
  });
});

describe('term limits', () => {
  it('counts the terms in a row, newest first, stopping at the first election not won', () => {
    expect(consecutiveTerms([['Ana', 'Bea'], ['Ana'], ['Bea']], 'Ana')).toBe(2);
    expect(consecutiveTerms([['Bea'], ['Ana'], ['Ana']], 'Ana')).toBe(0);
    expect(consecutiveTerms([], 'Ana')).toBe(0);
  });

  it('applies criteria to the body elected', () => {
    expect(criterionApplies('both', 'Supervisory Committee')).toBe(true);
    expect(criterionApplies('board', 'Board of Directors')).toBe(true);
    expect(criterionApplies('board', 'Supervisory Committee')).toBe(false);
    expect(criterionApplies('committee', 'Supervisory Committee')).toBe(true);
  });
});

describe('references', () => {
  it('are random and readable', () => {
    const one = reference('ELC');
    expect(one).toMatch(/^ELC-[A-HJ-NP-Z2-9]{8}$/);
    expect(reference('ELC')).not.toBe(one);
  });
});

describe('election history', () => {
  const member = { id: 'm1', seesVoters: false, prepares: false };
  const secretary = { id: 's1', seesVoters: false, prepares: true };
  const admin = { id: 'a1', seesVoters: true, prepares: false };
  const event = (action: string, actorId = 'x') => ({ action, actorId });

  it('recognises election events', () => {
    expect(isElectionEvent({ module: 'Governance', recordId: 'EL-2026-001' })).toBe(true);
    expect(isElectionEvent({ module: 'Governance', recordId: 'GA-2026-004' })).toBe(false);
    expect(isElectionEvent({ module: 'Membership', recordId: 'EL-2026-001' })).toBe(false);
  });

  it('never shows members who voted or confirmed, but shows their own actions', () => {
    expect(electionEventVisible(event('Cast a vote in EL-2026-001'), member)).toBe(false);
    expect(electionEventVisible(event('Confirmed participation in EL-2026-001'), member)).toBe(false);
    expect(electionEventVisible(event('Cast a vote in EL-2026-001', 'm1'), member)).toBe(true);
    expect(electionEventVisible(event('Cast a vote in EL-2026-001'), admin)).toBe(true);
    expect(electionEventVisible(event('Cast a vote in EL-2026-001'), secretary)).toBe(false);
  });

  it('shows members the public steps only', () => {
    expect(electionEventVisible(event('Candidate list published to all members (EL-2026-001)'), member)).toBe(true);
    expect(electionEventVisible(event('Voting closed automatically in EL-2026-001: Board'), member)).toBe(true);
    expect(electionEventVisible(event('Published the results of EL-2026-001: Board'), member)).toBe(true);
    expect(electionEventVisible(event('Raised a claim on candidate Ana (Secretary) in EL-2026-001'), member)).toBe(false);
    expect(electionEventVisible(event('List returned to the Secretary (EL-2026-001)'), member)).toBe(false);
    expect(electionEventVisible(event('List returned to the Secretary (EL-2026-001)'), secretary)).toBe(true);
  });
});
