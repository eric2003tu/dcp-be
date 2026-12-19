import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere, type Actor } from '../common/actor.js';
import type { Prisma } from '../generated/prisma/client.js';
import { inPreparation, isAssembly, MEETING_STATUSES, MEETING_TYPES } from './meeting-rules.js';

/** The people who prepare and decide meetings: the Secretary and the Chairperson (or a stand-in). */
const OFFICER_KEYS = ['governance.meeting.schedule', 'governance.meeting.invite', 'governance.meeting.update'];
export const MEETING_READ_KEYS = [
  'governance.meeting.view',
  'governance.invitation.view',
  'governance.attendee.verify',
  'governance.meeting.resume',
  ...OFFICER_KEYS,
];

/** Who reads a meeting: decline reasons are for the organisers, and each invitee's own. */
export type MeetingViewer = { name: string; officer: boolean; seesReasons: boolean };

const ASSEMBLIES = MEETING_TYPES.filter(isAssembly);
const PREPARING = MEETING_STATUSES.filter(inPreparation);

/**
 * Who sees a meeting (owner, 2026-12-09): the Secretary and the Chairperson
 * every one; anybody else nothing before it is published, and then only the
 * people invited. The Supervisory Committee also follows the published ones,
 * whose attendance it verifies; oversight follows general assemblies.
 */
@Injectable()
export class MeetingAccessService {
  constructor(private readonly actors: ActorService) {}

  async viewer(actor: Actor): Promise<MeetingViewer> {
    const [officer, verifies] = await Promise.all([this.any(OFFICER_KEYS), this.actors.can('governance.attendee.verify')]);
    return { name: actor.name, officer, seesReasons: officer || verifies };
  }

  /** The meetings a person may list, search or count. */
  async where(actor: Actor): Promise<Prisma.MeetingWhereInput> {
    const scope = scopeWhere(actor.scope);
    if (await this.any(OFFICER_KEYS)) return scope;
    const published: Prisma.MeetingWhereInput = { ...scope, status: { notIn: PREPARING } };
    if (await this.actors.can('governance.attendee.verify')) return published;
    const mine: Prisma.MeetingWhereInput[] = [{ invitees: { some: { name: actor.name } } }];
    if (!actor.cooperativeId) mine.push({ type: { in: ASSEMBLIES } });
    if (await this.actors.can('governance.meeting.resume')) mine.push({ status: 'Postponed' });
    return { ...published, OR: mine };
  }

  private async any(keys: string[]) {
    return (await Promise.all(keys.map((key) => this.actors.can(key)))).some(Boolean);
  }
}
