import { instantIn, localTime, meetingTimes } from './meeting-time.js';

describe('meeting times', () => {
  it('reads a day and time as Kigali time (UTC+2)', () => {
    expect(instantIn('2026-12-05', '09:00').toISOString()).toBe('2026-12-05T07:00:00.000Z');
    expect(instantIn('2026-12-05', '09:00', 'UTC').toISOString()).toBe('2026-12-05T09:00:00.000Z');
  });

  it('ends at the end time, or three hours after the start without one', () => {
    const timed = meetingTimes({ date: '2026-12-05', time: '09:00', endTime: '12:30', timeZone: 'Africa/Kigali' });
    expect(timed.end.toISOString()).toBe('2026-12-05T10:30:00.000Z');
    const open = meetingTimes({ date: new Date('2026-12-05T00:00:00.000Z'), time: '09:00', endTime: '' });
    expect(open.end.toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(open.checkInOpens.toISOString()).toBe('2026-12-05T06:00:00.000Z');
  });

  it('shows a time in the meeting zone', () => {
    expect(localTime(new Date('2026-12-05T07:00:00.000Z'))).toBe('5 Dec 2026, 09:00');
  });
});
