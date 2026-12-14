import { BASELINE } from '../access/permissions.js';
import { isDecisionKey, isDecisionRoute } from './decisions.js';

describe('decisions (approval codes)', () => {
  it('recognises decisions by the last word of the activity', () => {
    const decisions = BASELINE.map((item) => item.key).filter(isDecisionKey);
    expect(decisions).toEqual(
      expect.arrayContaining([
        'finance.transfer.approve',
        'finance.profit.validate',
        'membership.contribution.verify',
        'membership.offer.publish',
        'compliance.report.sign',
        'compliance.arbitration.decide',
        'governance.election.close',
        'users.account.delete',
        'users.role.deactivate',
      ]),
    );
    expect(decisions).not.toEqual(
      expect.arrayContaining(['production.plan.create', 'users.security.set', 'governance.minutes.review']),
    );
  });

  it('asks for a code only when every activity of a changing route is a decision', () => {
    expect(isDecisionRoute('POST', ['finance.transfer.approve'])).toBe(true);
    expect(isDecisionRoute('DELETE', ['users.account.delete'])).toBe(true);
    expect(isDecisionRoute('POST', ['users.privilege.activate', 'users.privilege.deactivate'])).toBe(true);
    // An edit that may also be a decision stays an edit.
    expect(isDecisionRoute('PATCH', ['governance.announcement.update', 'governance.announcement.close'])).toBe(false);
    // Reads never need one, nor routes without activities.
    expect(isDecisionRoute('GET', ['finance.profit.validate'])).toBe(false);
    expect(isDecisionRoute('POST', undefined)).toBe(false);
    expect(isDecisionRoute('POST', [])).toBe(false);
  });
});
