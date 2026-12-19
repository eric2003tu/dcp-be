import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { inScope, scopeWhere } from '../common/actor.js';
import { addMonths, day, daysBetween, kigaliToday } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import { electionResults } from './elections.service.js';
import { MeetingAccessService } from './meeting-access.service.js';
import { MEETING_TYPES } from './meeting-rules.js';
import type { DashboardQueryDto, GovernanceDashboardDto } from './dto/governance-dashboard.dto.js';

type Ballot = { voterId: string; voter: string };
type Meeting = { status: string; quorum: string; present: string[]; invitees: unknown[] };

/** Closed, whether or not its results are published. */
const counted = (status: string) => status === 'Closed' || status === 'Results published';
const wasHeld = (status: string) => status === 'Voting' || counted(status);
const percentOf = (part: number, whole: number) => (whole ? Math.min(100, Math.round((part / whole) * 100)) : null);

/** Every meeting in exactly one group; one the Secretary still prepares is left out. */
export function meetingFigures(meetings: Meeting[]) {
  const inStatus = (...statuses: string[]) => meetings.filter((meeting) => statuses.includes(meeting.status));
  const held = inStatus('Completed');
  const groups = {
    held: held.length,
    upcoming: inStatus('Scheduled', 'In progress').length,
    pendingInvitations: inStatus('Pending').length,
    postponed: inStatus('Postponed').length,
    cancelled: inStatus('Cancelled').length,
  };
  const sum = (count: (meeting: Meeting) => number) => held.reduce((total, meeting) => total + count(meeting), 0);
  return {
    total: Object.values(groups).reduce((total, count) => total + count, 0),
    ...groups,
    averageAttendancePercent: percentOf(sum((meeting) => meeting.present.length), sum((meeting) => meeting.invitees.length)),
    quorumMet: held.filter((meeting) => meeting.quorum === 'Met').length,
  };
}

/**
 * Figures for the governance dashboard (matrix: "View Governance Dashboard")
 * for the cooperatives in the reader's scope.
 */
@Injectable()
export class GovernanceDashboardService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly access: MeetingAccessService,
  ) {}

  async overview(query: DashboardQueryDto = {}): Promise<GovernanceDashboardDto> {
    const actor = await this.actors.authorize('governance.dashboard.view');
    const cooperativeId = query.cooperativeId || actor.cooperativeId;
    if (cooperativeId && !inScope(actor.scope, cooperativeId)) throw RuleException.forbidden('This cooperative is outside your area.');
    const scope = cooperativeId ? [cooperativeId] : actor.scope;
    const where = scopeWhere(scope);
    const now = kigaliToday();
    const [elections, meetings, visible, minutes, announcements, members, cooperatives, rules] = await Promise.all([
      this.db.election.findMany({ where, include: { candidates: true, leadersSubmission: true, ballots: { select: { voterId: true, voter: true } } } }),
      this.db.meeting.findMany({ where: { ...where, status: { notIn: ['Draft', 'Reverted'] } }, include: { invitees: true } }),
      // Names of meetings only for the people who may see them; the counts are for everyone.
      this.access.where(actor).then((seen) => this.db.meeting.findMany({ where: { AND: [where, seen] }, select: { id: true } })),
      this.db.minutes.findMany({ where, include: { actionItems: true } }),
      this.db.announcement.findMany({ where, select: { status: true, publishOn: true, expiresOn: true } }),
      this.db.member.findMany({ where, select: { cooperativeId: true, name: true, gender: true, status: true } }),
      this.db.cooperative.findMany({ where: scope === 'all' ? {} : { id: { in: scope } } }),
      this.db.governanceRules.findUnique({ where: { id: 1 } }),
    ]);
    const coopName = new Map(cooperatives.map((coop) => [coop.id, coop.name]));
    const genderOf = new Map(members.map((m) => [`${m.cooperativeId}/${m.name}`, m.gender]));
    const seen = new Set(visible.map((meeting) => meeting.id));

    // ── One election: turnout, by sex ──
    const bySex = (cooperative: string, ballots: Ballot[]) => {
      const voters = new Map(ballots.map((ballot) => [ballot.voterId, ballot.voter]));
      const sexes = [...voters.values()].map((name) => genderOf.get(`${cooperative}/${name}`));
      const female = sexes.filter((sex) => sex === 'Female').length;
      const male = sexes.filter((sex) => sex === 'Male').length;
      return { voted: voters.size, byGender: { female, male, notRecorded: voters.size - female - male } };
    };
    const held = elections.filter((e) => wasHeld(e.status));
    const chosen = query.electionId
      ? elections.find((e) => e.id === query.electionId)
      : cooperativeId
        ? [...held].sort((a, b) => b.votingDay.getTime() - a.votingDay.getTime())[0]
        : undefined;
    if (query.electionId && !chosen) throw RuleException.notFound('Election not found.');
    const turnout = chosen ? bySex(chosen.cooperativeId, chosen.ballots) : null;

    // ── Elections ──
    let eligible = 0;
    const voted = { total: 0, male: 0, female: 0, unknown: 0 };
    for (const election of held) {
      eligible += election.eligible;
      const voters = new Map(election.ballots.map((b) => [b.voterId, b.voter]));
      // Ballots recorded in DCS, or the most votes cast for one position (results entered before DCS kept ballots).
      const cast = Math.max(voters.size, ...electionResults(election).map((r) => r.total));
      voted.total += cast;
      for (const name of voters.values()) {
        const gender = genderOf.get(`${election.cooperativeId}/${name}`);
        if (gender === 'Male') voted.male++;
        else if (gender === 'Female') voted.female++;
      }
    }
    voted.unknown = Math.max(0, voted.total - voted.male - voted.female);
    // Only results released to members (Closed polls are still being checked).
    const results = elections
      .filter((e) => e.status === 'Results published')
      .flatMap((e) =>
        electionResults(e)
          .filter((r) => r.candidates.length > 0)
          .map((r) => ({
            election: e.title,
            electionId: e.id,
            cooperative: coopName.get(e.cooperativeId) ?? e.cooperativeId,
            votingDay: day(e.votingDay),
            position: r.position,
            total: r.total,
            winner: r.winner?.id ?? '',
            candidates: r.candidates.map((c) => ({ id: c.id, name: c.name, votes: c.votes })),
          })),
      );

    // ── Meetings ──
    const byStatus = {
      total: meetings.length,
      completed: meetings.filter((m) => m.status === 'Completed').length,
      pending: meetings.filter((m) => ['Pending', 'Scheduled', 'In progress'].includes(m.status)).length,
      postponed: meetings.filter((m) => m.status === 'Postponed').length,
      cancelled: meetings.filter((m) => m.status === 'Cancelled').length,
    };
    const sent = meetings.filter((m) => m.invitationsSentAt);
    const invites = sent.flatMap((m) => m.invitees);
    const completed = meetings.filter((m) => m.status === 'Completed');

    // ── Leaders' term: last closed Board election + term length ──
    const termYears = rules?.termYears ?? 5;
    const period = { from: query.from ?? addMonths(query.to ?? now, -12), to: query.to };
    const terms = cooperatives
      .map((coop) => {
        const last = elections
          .filter((e) => e.cooperativeId === coop.id && counted(e.status) && e.type === 'Board of Directors')
          .sort((a, b) => a.votingDay.getTime() - b.votingDay.getTime())
          .at(-1);
        // The term RCA approved, or the voting day plus the length of a term.
        const approved = last?.leadersSubmission?.status === 'Approved by RCA' ? day(last.leadersSubmission.termEnd) : '';
        const voted = last ? day(last.votingDay) : '';
        const ends = approved || (voted && `${Number(voted.slice(0, 4)) + termYears}${voted.slice(4)}`);
        return { id: coop.id, cooperative: coop.name, district: coop.district, ends, daysLeft: ends ? daysBetween(now, ends) : null };
      })
      .sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));

    const items = minutes.filter((m) => m.status === 'Validated').flatMap((m) => m.actionItems);

    return {
      cooperativeId,
      members: members.filter((member) => member.status === 'Active').length,
      election:
        chosen && turnout
          ? {
              electionId: chosen.id,
              title: chosen.title,
              votingDay: day(chosen.votingDay),
              status: chosen.status,
              eligible: chosen.eligible,
              voted: turnout.voted,
              turnoutPercent: percentOf(turnout.voted, chosen.eligible),
              byGender: turnout.byGender,
            }
          : null,
      elections: {
        count: elections.length,
        held: held.length,
        upcoming: elections.filter((e) => !counted(e.status) && day(e.votingDay) >= now).length,
        eligible,
        voted,
        results,
      },
      meetings: {
        ...meetingFigures(meetings.filter((m) => day(m.date) >= period.from && (!period.to || day(m.date) <= period.to))),
        byStatus,
        byType: MEETING_TYPES.map((type) => ({ type, count: meetings.filter((m) => m.type === type).length })),
        invitations: {
          meetings: sent.length,
          sent: invites.length,
          confirmed: invites.filter((i) => i.response === 'Accepted').length,
          declined: invites.filter((i) => i.response === 'Declined').length,
          pending: invites.filter((i) => i.response === 'Pending').length,
        },
        attendance: {
          invited: completed.reduce((sum, m) => sum + m.invitees.length, 0),
          attended: completed.reduce((sum, m) => sum + m.present.length, 0),
        },
        quorum: {
          held: completed.length,
          met: completed.filter((m) => m.quorum === 'Met').length,
          notMet: meetings.filter((m) => m.quorum === 'Not met').length,
        },
        postponedList: meetings
          .filter((m) => m.status === 'Postponed' && seen.has(m.id))
          .map((m) => ({ id: m.id, title: m.title, cooperative: coopName.get(m.cooperativeId) ?? m.cooperativeId, date: day(m.date), reason: m.statusReason })),
        nextMeetings: meetings
          .filter((m) => m.status === 'Scheduled' && day(m.date) >= now && seen.has(m.id))
          .sort((a, b) => a.date.getTime() - b.date.getTime())
          .slice(0, 5)
          .map((m) => ({
            id: m.id,
            title: m.title,
            type: m.type,
            cooperative: coopName.get(m.cooperativeId) ?? m.cooperativeId,
            date: day(m.date),
            confirmed: m.invitees.filter((i) => i.response === 'Accepted').length,
            invited: m.invitees.length,
          })),
      },
      terms,
      minutesPending: minutes.filter((m) => m.status === 'Pending validation').length,
      announcementsLive: announcements.filter(
        (a) => (a.status === 'Published' || (a.status === 'Scheduled' && day(a.publishOn) <= now)) && day(a.expiresOn) >= now,
      ).length,
      actionItems: {
        total: items.length,
        done: items.filter((i) => i.done).length,
        overdue: items.filter((i) => !i.done && day(i.due) < now).length,
      },
    };
  }
}
