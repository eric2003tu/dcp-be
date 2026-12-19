import { applicationPhase, calendarProblems, kigaliMoment, missingFromPlan, momentLabel, nextStatuses, requirementItems, screeningOutcome, shiftMoment } from './election-plan.js';

const plan = {
  applicationsOpen: '2026-12-01T08:00',
  applicationsClose: '2026-12-15T17:00',
  candidatesPublish: '2026-12-18T09:00',
  appealsOpen: '2026-12-18T09:00',
  appealsClose: '2026-12-20T17:00',
  officialListPublish: '2026-12-22T09:00',
  resultsPublish: '2026-12-29T10:00',
  votingDay: '2026-12-28',
  votingStart: '08:00',
  votingEnd: '16:00',
};

describe('the calendar of a plan', () => {
  it('accepts every step in its order, and moments not set yet', () => {
    expect(calendarProblems(plan, '2026-12-01')).toEqual({});
    expect(calendarProblems({ votingDay: '2026-12-28' }, '2026-12-01')).toEqual({});
  });

  it('names each step out of order', () => {
    const fields = calendarProblems(
      { ...plan, applicationsClose: '2026-12-28T09:00', appealsOpen: '2026-12-17T09:00', officialListPublish: '2026-12-19T09:00', resultsPublish: '2026-12-28T15:00' },
      '2026-12-01',
    );
    expect(Object.keys(fields).sort()).toEqual(['appealsOpen', 'applicationsClose', 'candidatesPublish', 'officialListPublish', 'resultsPublish']);
  });

  it('lets a date that passed since the plan was saved stay, but not a new one', () => {
    expect(calendarProblems(plan, '2026-12-05', plan)).toEqual({});
    expect(calendarProblems(plan, '2026-12-05')).toHaveProperty('applicationsOpen');
  });

  it('lists what is missing before it is sent', () => {
    expect(missingFromPlan(plan)).toEqual([]);
    expect(missingFromPlan({ ...plan, appealsClose: '', votingEnd: '' })).toEqual(['end of appeals', 'voting hours']);
  });

  it('takes applications from their start to their deadline, in Kigali time', () => {
    expect(kigaliMoment(new Date('2026-12-15T14:59:00Z'))).toBe('2026-12-15T16:59');
    expect(applicationPhase(plan, '2026-12-01T07:59')).toBe('before');
    expect(applicationPhase(plan, '2026-12-15T16:59')).toBe('open');
    expect(applicationPhase(plan, '2026-12-15T17:00')).toBe('after');
    expect(applicationPhase({ applicationsOpen: '', applicationsClose: '' }, '2026-12-15T17:00')).toBe('open');
  });

  it('writes and moves moments', () => {
    expect(momentLabel('2026-12-15T17:00')).toBe('15 Dec 2026, 17:00');
    expect(momentLabel('')).toBe('');
    expect(shiftMoment('2026-12-29T10:00', 5)).toBe('2027-01-03T10:00');
  });
});

describe('requirements and steps', () => {
  it('numbers the requirements as the application form does', () => {
    const items = requirementItems([{ id: 'c1', text: 'Shares paid', required: true }], { maxConsecutiveTerms: 2 }, [
      { kind: 'document', code: 'cv', label: 'CV', required: true, appliesTo: 'both' },
    ]);
    expect(items.map((item) => item.id)).toEqual(['n:0', 'n:terms', 'p:0']);
    expect(requirementItems([], { maxConsecutiveTerms: 0 }, [])).toEqual([]);
  });

  it('asks only for the required ones', () => {
    expect(screeningOutcome([{ ok: true, required: true }, { ok: false, required: false }])).toBe('Meets the requirements');
    expect(screeningOutcome([{ ok: false, required: true }])).toBe('Does not meet the requirements');
  });

  it('ends at voting: nothing moves a plan afterwards', () => {
    expect(nextStatuses('Planning')).toContain('Committee review');
    expect(nextStatuses('Postponed')).toEqual(['Planning', 'Cancelled']);
    for (const status of ['Voting', 'Closed', 'Results published', 'Cancelled']) expect(nextStatuses(status)).toEqual([]);
  });
});
