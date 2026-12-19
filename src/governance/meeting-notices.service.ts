import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { NoticesService } from '../accounts/notices.service.js';
import type { Actor } from '../common/actor.js';
import type { Tx } from '../database/tx.js';
import { PrismaService } from '../database/prisma.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import type { MeetingDto } from './dto/meeting.dto.js';
import { INVITATION_LINK_DAYS, meetingTimes } from './meeting-time.js';

const DAY_MS = 86_400_000;
export type MeetingChange = 'invited' | 'postponed' | 'resumed' | 'cancelled' | 'updated' | 'reminder';
/** The changes people answer: their email carries their own secure link. */
const ASKS_AGAIN: MeetingChange[] = ['invited', 'resumed', 'updated', 'reminder'];

type About = { id: string; cooperativeId: string };
export const meetingPage = (id: string, page = '') => `/governance/meetings/${encodeURIComponent(id)}${page}`;
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Tells people about a meeting: the bell, written with the change itself, and
 * an email sent once the change is saved (it never fails the request).
 */
@Injectable()
export class MeetingNoticesService {
  constructor(
    private readonly db: PrismaService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
  ) {}

  /** In the bell of these people. */
  tell(tx: Tx, row: About, names: string[], title: string, detail: string, { except, page = '' }: { except?: string; page?: string } = {}) {
    return this.notices.toPeople(tx, row.cooperativeId, names, { kind: 'update', title, detail, about: row.id, href: meetingPage(row.id, page) }, except ? { except } : {});
  }

  /**
   * In the bell and by email of whoever takes the next step. Stand-ins are
   * told only when nobody of the cooperative holds the right themselves.
   */
  async next(tx: Tx, actor: Actor, row: About, permission: string, title: string, detail: string, page = '') {
    const notice = { kind: 'update' as const, title, detail, about: row.id, href: meetingPage(row.id, page) };
    const told = await this.notices.toHolders(tx, row.cooperativeId, permission, notice, { except: actor.name });
    if (!told) await this.notices.toHolders(tx, row.cooperativeId, permission, notice, { except: actor.name, levels: ['deputy'] });
    const roles = told ? this.notices.holders(permission) : this.notices.holders(permission, ['deputy']);
    return () =>
      void this.notifier
        .people(row.cooperativeId, { roles }, { subject: title, lines: [detail], action: { label: 'Open the meeting', path: meetingPage(row.id, page) } })
        .catch(() => undefined);
  }

  /**
   * Emails the invitees who have an account, after the change is saved. An
   * invitation, a new date or a changed time carries each person's own secure
   * link (`/meetings/invite/<token>`).
   */
  email(meeting: MeetingDto, change: MeetingChange, { reason, names }: { reason?: string; names?: string[] } = {}) {
    const to = (names ?? meeting.invitees.map((invitee) => invitee.name)).filter((name) => change !== 'invited' || name !== meeting.invitationsSentBy);
    void (ASKS_AGAIN.includes(change) ? this.issueLinks(meeting, to).catch(() => undefined) : Promise.resolve(undefined))
      .then((links) =>
        this.notifier.meeting(meeting.cooperativeId, to, {
          change,
          title: meeting.title,
          type: meeting.type,
          date: meeting.date,
          time: meeting.endTime ? `${meeting.time}–${meeting.endTime}` : meeting.time,
          venue: meeting.onlineLink ? `${meeting.venue} (or online)` : meeting.venue,
          ...(reason ? { reason } : {}),
          ...(links ? { links } : {}),
        }),
      )
      .catch(() => undefined);
  }

  /**
   * Makes one secure link per invitee with an account (they are the ones
   * emailed): an unguessable token, kept only as a hash, that expires a week
   * after the meeting. Returns the path of each person's link.
   */
  private async issueLinks(meeting: MeetingDto, names: string[]): Promise<Record<string, string>> {
    const accounts = await this.db.account.findMany({
      where: { cooperativeId: meeting.cooperativeId, status: 'Active', name: { in: names } },
      select: { name: true },
    });
    const expiresAt = new Date(meetingTimes(meeting).end.getTime() + INVITATION_LINK_DAYS * DAY_MS);
    const links: Record<string, string> = {};
    const rows = [...new Set(accounts.map((account) => account.name))].map((name) => {
      const token = randomBytes(24).toString('base64url');
      links[name] = `/meetings/invite/${token}`;
      return { tokenHash: hashToken(token), meetingId: meeting.id, name, expiresAt };
    });
    if (rows.length) {
      await this.db.meetingInvitationLink.deleteMany({ where: { meetingId: meeting.id, expiresAt: { lt: new Date() } } });
      await this.db.meetingInvitationLink.createMany({ data: rows });
    }
    return links;
  }
}
