import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere } from '../common/actor.js';
import { day, daysBetween, today } from '../common/dates.js';
import { MEETING_TYPES } from './dto/meeting.dto.js';
import { electionResults } from './elections.service.js';
import type { GovernanceDashboardDto } from './dto/governance-dashboard.dto.js';

/**
 * Figures for the governance dashboard (matrix: "View Governance Dashboard")
 * for the cooperatives in the reader's scope.
 */
@Injectable()
export class GovernanceDashboardService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
  ) {}

  async overview(): Promise<GovernanceDashboardDto> {
    const actor = await this.actors.authorize('governance.dashboard.view');
    const where = scopeWhere(actor.scope);
    const now = today();
    const [elections, meetings, minutes, announcements, members, cooperatives, rules] = await Promise.all([
      this.db.election.findMany({ where, include: { candidates: true, ballots: { select: { voterId: true, voter: true } } } }),
      this.db.meeting.findMany({ where: { ...where, status: { not: 'Draft' } }, include: { invitees: true } }),
      this.db.minutes.findMany({ where, include: { actionItems: true } }),
      this.db.announcement.findMany({ where, select: { status: true, publishOn: true, expiresOn: true } }),
      this.db.member.findMany({ where, select: { cooperativeId: true, name: true, gender: true } }),
      this.db.cooperative.findMany({ where: actor.scope === 'all' ? {} : { id: { in: actor.scope } } }),
      this.db.governanceRules.findUnique({ where: { id: 1 } }),
    ]);
    const coopName = new Map(cooperatives.map((coop) => [coop.id, coop.name]));
    const genderOf = new Map(members.map((m) => [`${m.cooperativeId}/${m.name}`, m.gender]));

    // ── Elections ──
    const counted = (status: string) => status === 'Closed' || status === 'Results published';
    const held = elections.filter((e) => e.status === 'Voting' || counted(e.status));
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
      pending: meetings.filter((m) => m.status === 'Scheduled').length,
      postponed: meetings.filter((m) => m.status === 'Postponed').length,
      cancelled: meetings.filter((m) => m.status === 'Cancelled').length,
    };
    const sent = meetings.filter((m) => m.invitationsSentAt);
    const invites = sent.flatMap((m) => m.invitees);
    const completed = meetings.filter((m) => m.status === 'Completed');

    // ── Leaders' term: last closed Board election + term length ──
    const termYears = rules?.termYears ?? 5;
    const terms = cooperatives
      .map((coop) => {
        const last = elections
          .filter((e) => e.cooperativeId === coop.id && counted(e.status) && e.type === 'Board of Directors')
          .map((e) => day(e.votingDay))
          .sort()
          .at(-1);
        const ends = last ? `${Number(last.slice(0, 4)) + termYears}${last.slice(4)}` : '';
        return { id: coop.id, cooperative: coop.name, district: coop.district, ends, daysLeft: ends ? daysBetween(now, ends) : null };
      })
      .sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));

    const items = minutes.filter((m) => m.status === 'Validated').flatMap((m) => m.actionItems);

    return {
      elections: {
        count: elections.length,
        held: held.length,
        upcoming: elections.filter((e) => !counted(e.status) && day(e.votingDay) >= now).length,
        eligible,
        voted,
        results,
      },
      meetings: {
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
          .filter((m) => m.status === 'Postponed')
          .map((m) => ({ id: m.id, title: m.title, cooperative: coopName.get(m.cooperativeId) ?? m.cooperativeId, date: day(m.date), reason: m.statusReason })),
        nextMeetings: meetings
          .filter((m) => m.status === 'Scheduled' && day(m.date) >= now)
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
