import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import { lockRows } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { RuleException } from '../common/rule.exception.js';
import { capacity } from '../common/actor.js';
import { touched } from '../common/meta.js';
import { withStatus } from './member-fields.js';
import { MembersService } from './members.service.js';
import type { MemberStage, MemberStep, MemberStepsDto } from './dto/member.dto.js';

const MODULE = 'Membership';
const REGISTER = '/membership/members';

type Step = {
  permission: string;
  from: MemberStage[];
  to: MemberStage;
  /** "Sent", "Verified"… for the log and the answer. */
  done: string;
  /** Whose turn it is after the step. */
  next?: { permission: string; title: string };
  needsReason?: boolean;
};

/**
 * The registration chain (owner, 2026-12-13): the BOD Secretary sends new
 * members to the Supervisory Committee; the Committee verifies them with the
 * General Assembly resolution; the Board Chair approves (the members become
 * active), returns them to the Committee, or rejects them.
 */
export const STEPS: Record<MemberStep, Step> = {
  submit: {
    permission: 'membership.member.submit',
    from: ['Registered', 'Returned'],
    to: 'With the Committee',
    done: 'Sent to the Supervisory Committee',
    next: { permission: 'membership.member.sc-verify', title: 'New members to verify' },
  },
  verify: {
    permission: 'membership.member.sc-verify',
    from: ['With the Committee'],
    to: 'With the Chair',
    done: 'Verified for the Board Chair',
    next: { permission: 'membership.member.approve', title: 'New members to approve' },
  },
  approve: {
    permission: 'membership.member.approve',
    from: ['With the Chair'],
    to: 'Approved',
    done: 'Approved',
    next: { permission: 'membership.member.submit', title: 'New members approved' },
  },
  return: {
    permission: 'membership.member.approve',
    from: ['With the Chair'],
    to: 'Returned',
    done: 'Returned to the Committee',
    next: { permission: 'membership.member.submit', title: 'New members returned' },
    needsReason: true,
  },
  reject: {
    permission: 'membership.member.approve',
    from: ['With the Chair'],
    to: 'Rejected',
    done: 'Rejected',
    next: { permission: 'membership.member.submit', title: 'New members rejected' },
    needsReason: true,
  },
};

const listed = (items: { id: string }[]) => items.slice(0, 10).map((item) => item.id).join(', ') + (items.length > 10 ? ` and ${items.length - 10} more` : '');
const count = (total: number) => `${total} member${total === 1 ? '' : 's'}`;

@Injectable()
export class MemberStepsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
    private readonly members: MembersService,
  ) {}

  /** Moves one member or a whole list one step: all of them, or none. */
  async move(input: MemberStepsDto) {
    const step = STEPS[input.step];
    const actor = await this.actors.authorize(step.permission);
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's leaders take this step.");
    if (step.needsReason && input.reason.length < 5) throw new RuleException('Say why (5 characters or more).', { reason: 'Say why (5 characters or more).' });
    const ids = [...new Set(input.numbers)];
    const rows = await this.db.$transaction(
      async (tx) => {
        await lockRows(tx, 'Member', ids);
        const found = await tx.member.findMany({ where: { id: { in: ids }, cooperativeId: actor.cooperativeId }, orderBy: { id: 'asc' } });
        if (found.length !== ids.length) {
          const known = new Set(found.map((member) => member.id));
          throw RuleException.notFound(`Not in the register: ${ids.filter((id) => !known.has(id)).join(', ')}.`);
        }
        const wrong = found.filter((member) => !step.from.includes(member.stage as MemberStage));
        if (wrong.length) {
          throw RuleException.conflict(`Nothing changed. Not at this step: ${wrong.slice(0, 10).map((member) => `${member.id} (${member.stage})`).join(', ')}.`);
        }
        if (input.step === 'approve') {
          const own = found.filter((member) => member.registeredById === actor.id);
          if (own.length) throw RuleException.forbidden(`You registered ${listed(own)}: someone else must approve.`);
        }
        const resolution = input.step === 'verify' ? await this.files.attach(tx, actor, { keep: [], added: input.resolution.added }) : null;
        if (resolution && !resolution.length) throw new RuleException('Attach the General Assembly resolution.', { resolution: 'Attach the GA resolution.' });

        const status = input.step === 'approve' ? 'Active' : input.step === 'reject' ? 'Inactive' : null;
        await tx.member.updateMany({
          where: { id: { in: ids } },
          data: {
            stage: step.to,
            stageReason: step.needsReason ? input.reason : '',
            ...(resolution ? { resolution } : {}),
            ...(status ? { status, statusReason: status === 'Inactive' ? `Registration rejected: ${input.reason}` : '' } : {}),
            ...touched(actor),
          },
        });
        if (status) {
          const change = withStatus([], { by: actor.name, status, reason: status === 'Active' ? 'Registration approved' : input.reason });
          await tx.$executeRaw(Prisma.sql`UPDATE "Member" SET "statusHistory" = "statusHistory" || ${JSON.stringify(change)}::jsonb WHERE "id" = ANY(${ids})`);
        }
        await this.audit.log(
          actor,
          {
            action: `${step.done}: ${found.length === 1 ? `member ${found[0]!.id} ${found[0]!.name}` : count(found.length)}`,
            module: MODULE,
            recordId: found[0]!.id,
            detail: [listed(found), input.reason && `Reason: ${input.reason}`, resolution && `Resolution: ${resolution.map((file) => file.name).join(', ')}`]
              .filter(Boolean)
              .join(' · ') + capacity(actor),
          },
          tx,
        );
        const notice = {
          kind: 'update' as const,
          title: step.next!.title,
          detail: `${actor.name}: ${count(found.length)} (${listed(found)}).${input.reason ? ` Reason: ${input.reason}` : ''}`,
          href: REGISTER,
        };
        await this.notices.toHolders(tx, actor.cooperativeId, step.next!.permission, notice, { except: actor.name });
        // A returned list goes back through the Committee, which should know why.
        if (input.step === 'return') await this.notices.toHolders(tx, actor.cooperativeId, 'membership.member.sc-verify', notice, { except: actor.name });
        if (input.step === 'approve') {
          await this.notices.toPeople(tx, actor.cooperativeId, found.map((member) => member.name), {
            kind: 'membership',
            title: 'Your membership is approved',
            detail: `${actor.name} approved your membership. You are now an active member.`,
            href: '/membership/me',
          });
        }
        return tx.member.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
      },
      { maxWait: 15_000, timeout: 30_000 },
    );
    const subject = rows.length === 1 ? rows[0]!.name : count(rows.length);
    const tail: Record<MemberStep, string> = {
      submit: 'sent to the Supervisory Committee.',
      verify: 'verified and sent to the Board Chair.',
      approve: rows.length === 1 ? 'is approved and active.' : 'are approved and active.',
      return: 'returned, with your reason.',
      reject: 'rejected, with your reason.',
    };
    return { message: `${subject} ${tail[input.step]}`, members: rows.map((row) => this.members.toDto(row, true)) };
  }
}
