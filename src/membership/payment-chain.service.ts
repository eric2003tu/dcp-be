import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, type Actor } from '../common/actor.js';
import { touched } from '../common/meta.js';
import { kigaliToday, toDay } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import type { SharePayment } from '../generated/prisma/client.js';
import { MemberCmisService } from './member-cmis.service.js';
import { MemberDocumentsService } from './member-documents.service.js';
import { WITH_COMMITTEE, type PaymentStatus } from './payment-status.js';
import { ShareCapitalService } from './share-capital.service.js';
import type { PaymentStepDto } from './dto/share-capital.dto.js';

const MODULE = 'Membership';
const SHARES = '/membership/shares';

export type PaymentStep = 'verify' | 'approve' | 'return' | 'reject';
const STEPS: Record<PaymentStep, { permission: string; from: PaymentStatus[]; to: PaymentStatus; done: string }> = {
  verify: { permission: 'membership.contribution.sc-verify', from: WITH_COMMITTEE, to: 'With the Chair', done: 'Verified' },
  approve: { permission: 'membership.contribution.approve', from: ['With the Chair'], to: 'Paid', done: 'Approved' },
  return: { permission: 'membership.contribution.approve', from: ['With the Chair'], to: 'Returned', done: 'Returned to the Committee' },
  reject: { permission: 'membership.contribution.approve', from: ['With the Chair'], to: 'Rejected', done: 'Rejected' },
};

/**
 * The payment chain (M6): the Supervisory Committee verifies a payment with
 * its proof, then the Board Chair approves it (it counts, and shares bought
 * with it are added), returns it to the Committee or rejects it. When the
 * last franc is approved, the commitment is completed and the member's card
 * and share certificate are issued.
 */
@Injectable()
export class PaymentChainService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
    private readonly shares: ShareCapitalService,
    private readonly documents: MemberDocumentsService,
    private readonly cmis: MemberCmisService,
  ) {}

  async move(reference: string, name: PaymentStep, input: PaymentStepDto) {
    const step = STEPS[name];
    const actor = await this.actors.authorize(step.permission);
    if (name === 'verify' && input.decision === 'reject') {
      throw RuleException.conflict('The Supervisory Committee verifies payments; only the Board Chair rejects them.');
    }
    if ((name === 'return' || name === 'reject') && input.reason.length < 5) {
      throw new RuleException('Say why (5 characters or more).', { reason: 'Required (5 characters or more).' });
    }
    const result = await this.db.$transaction(async (tx) => {
      const found = await tx.sharePayment.findUnique({ where: { id: reference }, select: { cooperativeId: true, member: true } });
      // One payment of a member at a time: the balance and the commitments are worked out from all of them.
      if (found) await lockKey(tx, `shares:${found.cooperativeId}:${found.member}`);
      await lockRow(tx, 'SharePayment', reference);
      const item = await tx.sharePayment.findUnique({ where: { id: reference } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Payment not found.');
      if (item.member === actor.name) throw RuleException.forbidden(`You cannot ${name} your own payment.`);
      if (!step.from.includes(item.status as PaymentStatus)) throw RuleException.conflict(`The payment is ${this.where(item.status)}.`);
      if (name === 'approve' && item.committeeBy === actor.name) throw RuleException.forbidden('You verified this payment: someone else must approve it.');

      const row = await tx.sharePayment.update({
        where: { id: reference },
        data: {
          status: step.to,
          ...(name === 'verify'
            ? { committeeBy: actor.name, committeeOn: toDay(kigaliToday()), rejectReason: '' }
            : { verifiedBy: actor.name, verifiedOn: toDay(kigaliToday()), rejectReason: name === 'approve' ? '' : input.reason }),
          ...touched(actor),
        },
      });
      await this.audit.log(
        actor,
        {
          action: `${step.done} share payment ${row.id} of ${row.member}`,
          module: MODULE,
          recordId: row.id,
          detail: `${rwf(num(row.amount))}${name === 'approve' && row.shares ? `; ${row.shares} shares added` : ''}${input.reason ? `. Reason: ${input.reason}` : ''}${capacity(actor)}`,
        },
        tx,
      );
      const approved = name === 'approve' ? await this.count(tx, actor, row) : { memberId: '', issued: [] as string[] };
      if (name === 'reject' && row.commitmentId) {
        // Without its first payment there is no commitment.
        await tx.shareCommitment.updateMany({ where: { id: row.commitmentId }, data: { status: 'Lapsed', ...touched(actor) } });
      }
      await this.announce(tx, actor, row, name, input.reason, approved.issued);
      return { message: this.message(name, row, approved.issued), payment: this.shares.paymentDto(row), memberId: approved.memberId };
    });
    const { memberId, ...answer } = result;
    const { payment } = answer;
    if (name === 'approve' || name === 'reject') {
      void this.notifier
        .payment(payment.cooperativeId, payment.member, {
          reference: payment.reference,
          amount: rwf(payment.amount),
          verified: name === 'approve',
          reason: payment.rejectReason,
        })
        .catch(() => undefined);
    }
    if (memberId) void this.cmis.sharesChanged(payment.cooperativeId, memberId);
    return answer;
  }

  /** An approved payment counts: shares, completed commitments, card and certificate. */
  private async count(tx: Tx, actor: Actor, row: SharePayment) {
    const member = await tx.member.findFirst({ where: { cooperativeId: row.cooperativeId, name: row.member } });
    if (!member) throw new RuleException(`${row.member} is not in the member register.`);
    if (row.shares > 0) await tx.member.update({ where: { id: member.id }, data: { shares: { increment: row.shares }, ...touched(actor) } });
    const active = await tx.shareCommitment.findMany({ where: { cooperativeId: row.cooperativeId, member: row.member, status: 'Active' } });
    if (active.length) {
      const { plan } = await this.shares.balance(tx, row.cooperativeId, row.member);
      const firsts = await tx.sharePayment.findMany({ where: { commitmentId: { in: active.map((item) => item.id) } }, select: { id: true, commitmentId: true } });
      const unpaid = new Set((plan?.due ?? []).filter((item) => item.status !== 'Paid').map((item) => item.reference));
      const done = firsts.filter((first) => !unpaid.has(first.id)).map((first) => first.commitmentId);
      if (done.length) await tx.shareCommitment.updateMany({ where: { id: { in: done } }, data: { status: 'Completed', ...touched(actor) } });
    }
    return { memberId: member.id, issued: await this.documents.issueWhenPaid(tx, actor, row.member) };
  }

  private async announce(tx: Tx, actor: Actor, row: SharePayment, name: PaymentStep, reason: string, issued: string[]) {
    const amount = rwf(num(row.amount));
    if (name === 'verify') {
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'membership.contribution.approve',
        { kind: 'update', title: `Share payment ${row.id} to approve`, detail: `${row.member}: ${amount}, verified by ${actor.name}.`, href: SHARES },
        { except: row.member },
      );
      return;
    }
    if (name === 'return') {
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'membership.contribution.sc-verify',
        { kind: 'update', title: `Share payment ${row.id} returned`, detail: `${row.member}: ${amount}. ${actor.name}: ${reason}`, href: SHARES },
        { except: row.member },
      );
      return;
    }
    await this.notices.toPerson(tx, row.cooperativeId, row.member, {
      kind: 'membership',
      title: name === 'approve' ? `Share payment ${row.id} approved` : `Share payment ${row.id} rejected`,
      detail:
        name === 'approve'
          ? `${amount} now counts towards your shares.${issued.length ? ' Your shares are fully paid: your membership card and share certificate are ready.' : ''}`
          : `${amount}. Reason: ${reason}`,
      href: '/membership/me',
    });
  }

  private message(name: PaymentStep, row: SharePayment, issued: string[]) {
    switch (name) {
      case 'verify':
        return 'Payment verified and sent to the Board Chair.';
      case 'approve':
        return `Payment approved${row.shares ? `: ${row.shares} shares added to ${row.member}` : ''}.${issued.length ? ` Shares fully paid: ${issued.join(' and ')} issued.` : ''}`;
      case 'return':
        return 'Payment returned to the Supervisory Committee with your reason.';
      case 'reject':
        return 'Payment rejected. The member sees your reason.';
    }
  }

  private where(status: string) {
    const places: Record<string, string> = {
      'Awaiting verification': 'still with the Supervisory Committee',
      Returned: 'back with the Supervisory Committee',
      'With the Chair': 'already verified: it waits for the Board Chair',
      Paid: 'already approved',
      Rejected: 'already rejected',
    };
    return places[status] ?? status.toLowerCase();
  }
}
