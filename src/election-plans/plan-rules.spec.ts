import { dueMoves, outcomes, planProblems, quorumRequired, type PlanDates } from './plan-rules.js';

const DATES: PlanDates = {
  invitation: '2027-01-05T07:00:00.000Z',
  applicationDeadline: '2027-01-12T15:00:00.000Z',
  verificationDeadline: '2027-01-18T15:00:00.000Z',
  electionDate: '2027-01-25',
  votingStart: '2027-01-25T06:00:00.000Z',
  votingEnd: '2027-01-25T15:00:00.000Z',
};
const plan = (data = {}) => ({
  title: 'Board election 2027',
  venue: 'Cooperative hall',
  positions: [{ id: 'p1', title: 'Chairperson', seats: 1, requirementIds: [] }],
  dates: DATES,
  ...data,
});

describe('election plan rules', () => {
  it('accepts a complete plan and names every field of an incomplete one', () => {
    expect(planProblems(plan())).toEqual({});
    expect(
      Object.keys(
        planProblems(
          plan({
            title: ' ',
            venue: '',
            positions: [{ id: 'p1', title: '', seats: 2, maxCandidates: 1, requirementIds: [] }],
            dates: { ...DATES, invitation: '', votingEnd: DATES.votingStart },
          }),
        ),
      ).sort(),
    ).toEqual(['invitation', 'positions.0.maxCandidates', 'positions.0.title', 'title', 'venue', 'votingEnd']);
  });

  it('lets voting start on the day of the election, not before it', () => {
    expect(planProblems(plan({ dates: { ...DATES, electionDate: '2027-01-26' } }))).toHaveProperty('votingStart');
  });

  it('moves a plan on by its calendar, several steps after a pause', () => {
    const at = (value: string) => new Date(value);
    expect(dueMoves('Invited', DATES, at('2027-01-05T06:59:59Z'))).toEqual([]);
    expect(dueMoves('Invited', DATES, at('2027-01-05T07:00:00Z')).map((move) => move.to)).toEqual(['Applications Open']);
    expect(dueMoves('Invited', DATES, at('2027-02-01T00:00:00Z')).map((move) => move.to)).toEqual(['Applications Open', 'Applications Closed']);
    expect(dueMoves('Candidates published', DATES, at('2027-02-01T00:00:00Z')).map((move) => move.to)).toEqual(['Voting Open', 'Voting Closed']);
    expect(dueMoves('Applications Closed', DATES, at('2027-02-01T00:00:00Z'))).toEqual([]);
  });

  it.each([
    ['2/3 of the members', 100, 67],
    ['Two-thirds of the members', 99, 66],
    ['50% + 1', 101, 51],
    ['50% + 1', 100, 51],
    ['Absolute majority', 100, 51],
    ['Half of the members', 101, 51],
    ['At least 40 members', 100, 40],
    ['As the bylaws say', 100, null],
    ['', 100, null],
  ])('reads the quorum "%s" of %i members as %s', (rule, members, required) => {
    expect(quorumRequired(rule, members)).toBe(required);
  });

  it('elects the top seats with at least one vote', () => {
    const { outcome, tied } = outcomes([{ id: 'a', votes: 30 }, { id: 'b', votes: 60 }, { id: 'c', votes: 10 }, { id: 'd', votes: 0 }], 2);
    expect(outcome.get('b')).toEqual({ votes: 60, percent: 60, passed: true });
    expect(outcome.get('a')).toMatchObject({ passed: true });
    expect(outcome.get('c')).toMatchObject({ passed: false });
    expect(outcomes([{ id: 'a', votes: 0 }], 1).outcome.get('a')).toEqual({ votes: 0, percent: 0, passed: false });
    expect(tied).toEqual([]);
  });

  it('does not choose between candidates tied for the last seat', () => {
    const { outcome, tied } = outcomes([{ id: 'a', votes: 9 }, { id: 'b', votes: 5 }, { id: 'c', votes: 5 }], 2);
    expect([...outcome].filter(([, item]) => item.passed).map(([id]) => id)).toEqual(['a']);
    expect(tied).toEqual(['b', 'c']);
  });
});
