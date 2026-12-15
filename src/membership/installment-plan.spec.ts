import { arrearsStep, deactivationOn, installmentsOf, kigaliToday, overdueSince, planOf, purchasesOf } from './installment-plan.js';

describe('installment plans', () => {
  const purchase = { reference: 'SC-2401', date: '2026-08-20', total: 25_000, installments: 5 };

  it('splits a purchase into monthly installments, the last one taking the rounding', () => {
    const plan = planOf([{ ...purchase, total: 10_000, installments: 3 }], 0, 0, '2026-08-20')!;
    expect(plan.installments).toBe(3);
    expect(plan.firstDue).toBe('2026-08-20');
    expect(plan.due.map((item) => [item.date, item.amount])).toEqual([
      ['2026-08-20', 3333.33],
      ['2026-09-20', 3333.33],
      ['2026-10-20', 3333.34],
    ]);
  });

  it('covers the earliest installments with verified payments, then those waiting for verification', () => {
    const plan = planOf([purchase], 10_000, 5000, '2026-12-01')!;
    expect(plan.due.map((item) => item.status)).toEqual(['Paid', 'Paid', 'Awaiting verification', 'Overdue', 'Due']);
    expect(overdueSince(plan)).toBe('2026-11-20');
  });

  it('is not overdue on the due day itself, nor with nothing bought', () => {
    expect(overdueSince(planOf([purchase], 20_000, 0, '2026-12-20'))).toBe('');
    expect(planOf([], 0, 0, '2026-12-20')).toBeNull();
  });

  it('reads the number of installments from older payments that did not store it', () => {
    expect(installmentsOf({ installments: null, type: 'Installment 1 of 3' })).toBe(3);
    expect(installmentsOf({ installments: null, type: 'Full payment' })).toBe(1);
    expect(installmentsOf({ installments: 4, type: 'Installment 1 of 3' })).toBe(4);
  });

  it('takes purchases only from payments that bought shares and were not rejected', () => {
    const rows = [
      { id: 'SC-1', shares: 2, status: 'Paid', date: '2026-01-01', type: 'Full payment', offerId: 'OFF-1', installments: 1 },
      { id: 'SC-2', shares: 0, status: 'Paid', date: '2026-02-01', type: 'Installment', offerId: '', installments: null },
      { id: 'SC-3', shares: 3, status: 'Rejected', date: '2026-03-01', type: 'Full payment', offerId: 'OFF-1', installments: 1 },
    ];
    expect(purchasesOf(rows, () => 5000)).toEqual([{ reference: 'SC-1', date: '2026-01-01', total: 10_000, installments: 1 }]);
  });

  it('gives today in Kigali (UTC+2)', () => {
    expect(kigaliToday(Date.parse('2026-12-31T22:30:00Z'))).toBe('2027-01-01');
    expect(kigaliToday(Date.parse('2026-12-31T21:30:00Z'))).toBe('2026-12-31');
  });
});

describe('arrears', () => {
  const active = { status: 'Active', overdueSince: '', warnedOn: '', warnings: 0 };

  it('deactivates no sooner than the grace period after the first warning', () => {
    expect(deactivationOn('2026-11-20', '', '2026-11-21')).toBe('2026-12-05');
    // Old arrears found late: the member still gets the whole grace period.
    expect(deactivationOn('2026-06-01', '2026-12-01', '2026-12-01')).toBe('2026-12-15');
    expect(deactivationOn('', '', '2026-12-01')).toBe('');
  });

  it('warns first, reminds a week before the end, then deactivates', () => {
    expect(arrearsStep(active, '2026-11-20', '2026-11-21')).toMatchObject({ kind: 'warn', reminder: false, deactivationOn: '2026-12-05' });
    const warned = { status: 'Active', overdueSince: '2026-11-20', warnedOn: '2026-11-21', warnings: 1 };
    expect(arrearsStep(warned, '2026-11-20', '2026-11-25')).toEqual({ kind: 'none' });
    expect(arrearsStep(warned, '2026-11-20', '2026-11-28')).toMatchObject({ kind: 'warn', reminder: true });
    const reminded = { ...warned, warnings: 2 };
    expect(arrearsStep(reminded, '2026-11-20', '2026-12-01')).toEqual({ kind: 'none' });
    expect(arrearsStep(reminded, '2026-11-20', '2026-12-05')).toEqual({ kind: 'deactivate', since: '2026-11-20' });
  });

  it('never deactivates without a warning first', () => {
    expect(arrearsStep(active, '2026-01-01', '2026-12-01')).toMatchObject({ kind: 'warn', reminder: false });
  });

  it('starts again for a different missed installment and clears once paid', () => {
    const warned = { status: 'Active', overdueSince: '2026-10-20', warnedOn: '2026-10-21', warnings: 2 };
    expect(arrearsStep(warned, '2026-11-20', '2026-11-21')).toMatchObject({ kind: 'warn', reset: true, reminder: false });
    expect(arrearsStep(warned, '', '2026-11-21')).toEqual({ kind: 'clear' });
    expect(arrearsStep(active, '', '2026-11-21')).toEqual({ kind: 'none' });
  });

  it('leaves members who are not active alone', () => {
    expect(arrearsStep({ ...active, status: 'Inactive' }, '2026-11-20', '2026-12-30')).toEqual({ kind: 'none' });
  });
});
