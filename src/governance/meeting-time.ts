import { day } from '../common/dates.js';

/** Meetings are in Rwanda time unless the organiser chose another zone. */
export const DEFAULT_TIME_ZONE = 'Africa/Kigali';
export const TIME_ZONES = ['Africa/Kigali', 'UTC'] as const;

/** How long a meeting counts as running when it has no end time. */
export const MEETING_HOURS = 3;
/** Self check-in opens this long before the start, and closes at the end. */
export const CHECK_IN_OPENS_MINUTES = 60;
/** An emailed invitation link keeps working this long after the meeting ends. */
export const INVITATION_LINK_DAYS = 7;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The zone's offset from UTC at `instant`, in milliseconds (local − UTC). */
function offsetOf(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((entry) => entry.type === type)?.value);
  const local = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return local - (instant - (instant % 1000));
}

/** The instant of a wall-clock day and time (YYYY-MM-DD, HH:MM) in `timeZone`. */
export function instantIn(date: string, time: string, timeZone: string = DEFAULT_TIME_ZONE): Date {
  const wall = Date.parse(`${date}T${time}:00.000Z`);
  const first = wall - offsetOf(wall, timeZone);
  // A second pass settles the offset on days the zone changes it.
  return new Date(wall - offsetOf(first, timeZone));
}

type Scheduled = { date: Date | string; time: string; endTime?: string; timeZone?: string };

/** Start and end of the meeting, and when self check-in opens (server time, meeting zone). */
export function meetingTimes(meeting: Scheduled) {
  const date = typeof meeting.date === 'string' ? meeting.date : day(meeting.date);
  const zone = meeting.timeZone || DEFAULT_TIME_ZONE;
  const start = instantIn(date, /^\d{2}:\d{2}$/.test(meeting.time) ? meeting.time : '00:00', zone);
  const end = meeting.endTime ? instantIn(date, meeting.endTime, zone) : new Date(start.getTime() + MEETING_HOURS * HOUR);
  return { start, end, checkInOpens: new Date(start.getTime() - CHECK_IN_OPENS_MINUTES * MINUTE) };
}

/** A time for messages, in the meeting's zone, e.g. "5 Dec 2026, 09:00". */
export const localTime = (instant: Date, timeZone: string = DEFAULT_TIME_ZONE) =>
  instant.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });

/** The zone as people read it: "Kigali time" or the zone's name. */
export const zoneLabel = (timeZone: string) => (timeZone === DEFAULT_TIME_ZONE ? 'Kigali time' : timeZone.replace(/_/g, ' '));
