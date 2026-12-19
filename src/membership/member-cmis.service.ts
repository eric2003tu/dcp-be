import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { CmisClient, type CmisMemberUpdate } from '../cooperatives/cmis/cmis.client.js';
import type { Member } from '../generated/prisma/client.js';

const MODULE = 'Membership';

/** "Jeanne Uwase Mukamana" → first name "Jeanne", last name "Uwase Mukamana". */
const splitName = (name: string) => {
  const [firstName = name, ...rest] = name.trim().split(/\s+/);
  return { firstName, lastName: rest.join(' ') || firstName };
};

const toCmis = (member: Member): CmisMemberUpdate => ({
  nationalId: member.nationalId,
  ...splitName(member.name),
  gender: member.gender,
  birthYear: member.birthYear,
  phone: member.phone,
  email: member.email || null,
  role: 'Member',
  shares: member.shares,
  joinedDate: member.joined,
  disability: member.category.includes('PWD'),
});

/** Approved members and their shares, sent to the cooperative's CMIS record (M4). */
@Injectable()
export class MemberCmisService {
  private readonly logger = new Logger(MemberCmisService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly cmis: CmisClient,
  ) {}

  /** The Board Chair updates CMIS with chosen members, all approved. */
  async sync(numbers: string[]) {
    const actor = await this.actors.authorize('membership.member.cmis-update');
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's Board Chair updates CMIS.");
    const ids = [...new Set(numbers)];
    const [coop, members] = await Promise.all([
      this.db.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId }, select: { name: true, ref: true } }),
      this.db.member.findMany({ where: { id: { in: ids }, cooperativeId: actor.cooperativeId } }),
    ]);
    if (members.length !== ids.length) {
      const found = new Set(members.map((member) => member.id));
      throw RuleException.notFound(`Not in the register: ${ids.filter((id) => !found.has(id)).join(', ')}.`);
    }
    const notReady = members.filter((member) => member.stage !== 'Approved');
    if (notReady.length) throw RuleException.conflict(`Not approved yet: ${notReady.map((member) => member.id).join(', ')}.`);
    if (!coop.ref) throw RuleException.conflict(`${coop.name} has no RCA reference number, so CMIS cannot find it.`);
    const sent = await this.cmis.sendMembers(coop.ref, members.map(toCmis));
    await this.db.$transaction(async (tx) => {
      await tx.member.updateMany({ where: { id: { in: ids } }, data: { cmisSentAt: new Date() } });
      await this.audit.log(actor, { action: `Sent ${sent} member${sent === 1 ? '' : 's'} to CMIS`, module: MODULE, recordId: coop.ref!, detail: ids.slice(0, 20).join(', ') + (ids.length > 20 ? '…' : '') }, tx);
    });
    return { message: `${sent} member${sent === 1 ? '' : 's'} and their shares are updated in CMIS (${coop.ref}).`, sent };
  }

  /**
   * Keeps CMIS in step after a member's shares changed. Never fails the
   * change itself: when CMIS refuses, the Chair can still send them by hand.
   */
  async sharesChanged(cooperativeId: string, memberId: string) {
    try {
      const [coop, member] = await Promise.all([
        this.db.cooperative.findUnique({ where: { id: cooperativeId }, select: { ref: true } }),
        this.db.member.findUnique({ where: { id: memberId } }),
      ]);
      if (!coop?.ref || !member || member.stage !== 'Approved') return;
      await this.cmis.sendMembers(coop.ref, [toCmis(member)]);
      await this.db.member.update({ where: { id: memberId }, data: { cmisSentAt: new Date() } });
    } catch (error) {
      this.logger.warn(`CMIS was not updated for ${memberId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
