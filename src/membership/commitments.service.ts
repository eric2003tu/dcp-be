import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, nextRef, nextValue } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { RuleException } from '../common/rule.exception.js';
import { scopeWhere } from '../common/actor.js';
import { created, meta } from '../common/meta.js';
import { day, kigaliToday, toDay } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import { sharesText } from '../governance/share-limit.js';
import type { ShareCommitment } from '../generated/prisma/client.js';
import { installmentAmount } from './installment-plan.js';
import { ShareCapitalService } from './share-capital.service.js';
import type { CreateCommitmentDto, ShareCommitmentDto } from './dto/share-capital.dto.js';

const MODULE = 'Membership';

/**
 * Share commitments (M5): the member, or the Manager, Accountant or Cashier
 * for them, commits to a number of shares and pays the first installment. The
 * payment plan follows from it, and the arrears job watches the due dates.
 */
@Injectable()
export class CommitmentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly shares: ShareCapitalService,
  ) {}

  toDto(row: ShareCommitment): ShareCommitmentDto {
    return {
      ...meta(row),
      memberNumber: row.memberNumber,
      member: row.member,
      shares: row.shares,
      shareValue: num(row.shareValue),
      installments: row.installments,
      frequency: row.frequency === 'Week' ? 'Week' : 'Month',
      start: day(row.start),
      recordedBy: row.recordedBy,
      status: row.status as ShareCommitmentDto['status'],
    };
  }

  /** Your own commitments, or the cooperative's for whoever handles payments. */
  async list() {
    const actor = await this.actors.authorize(
      'membership.contribution.view',
      'membership.commitment.record',
      'membership.contribution.sc-verify',
      'membership.contribution.approve',
    );
    const seesAll = await this.shares.seesAllPayments();
    const rows = await this.db.shareCommitment.findMany({
      where: { ...scopeWhere(actor.scope), ...(seesAll ? {} : { member: actor.name }) },
      orderBy: [{ start: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  async create(input: CreateCommitmentDto) {
    const actor = await this.actors.authorize('membership.contribution.full', 'membership.contribution.installment', 'membership.commitment.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only members of a cooperative buy its shares.');
    const { firstPayment } = input;
    this.shares.checkMethod(firstPayment.method, firstPayment.transactionId);
    this.shares.checkProof(firstPayment.proof);
    const records = await this.actors.can('membership.commitment.record');
    return this.db.$transaction(async (tx) => {
      const member = await tx.member.findUnique({ where: { id: input.memberNumber } });
      if (!member || member.cooperativeId !== actor.cooperativeId) {
        throw new RuleException('Choose a member of the cooperative.', { memberNumber: 'Not in the register.' });
      }
      if (member.name !== actor.name && !records) throw RuleException.forbidden('You can only commit to shares for yourself.');
      if (member.status !== 'Active') throw RuleException.forbidden(`${member.name} is not an active member, so they cannot commit to shares.`);
      await lockKey(tx, `shares:${actor.cooperativeId}:${member.name}`);
      await this.shares.checkLimit(tx, actor.cooperativeId, member, input.shares);
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId }, select: { shareValue: true } });
      const total = input.shares * num(coop.shareValue);
      const first = installmentAmount(total, input.installments);
      if (firstPayment.amount < first || firstPayment.amount > total) {
        throw new RuleException(
          input.installments === 1 ? `The shares cost ${rwf(total)}: pay all of it, or choose installments.` : `The first payment is at least ${rwf(first)} and at most ${rwf(total)}.`,
          { amount: input.installments === 1 ? `Enter ${rwf(total)}.` : `From ${rwf(first)} to ${rwf(total)}.` },
        );
      }
      const today = toDay(kigaliToday());
      const commitment = await tx.shareCommitment.create({
        data: {
          ...created(actor, await nextRef(tx, 'COM')),
          memberNumber: member.id,
          member: member.name,
          shares: input.shares,
          shareValue: coop.shareValue,
          installments: input.installments,
          frequency: input.frequency,
          start: today,
          recordedBy: actor.name,
          consentAt: new Date(),
          status: 'Active',
        },
      });
      const payment = await tx.sharePayment.create({
        data: {
          ...created(actor, `SC-${await nextValue(tx, 'SC', 2400)}`),
          member: member.name,
          shares: input.shares,
          amount: firstPayment.amount,
          type: input.installments === 1 ? 'Full payment' : `Installment 1 of ${input.installments}`,
          installments: input.installments,
          frequency: input.frequency,
          commitmentId: commitment.id,
          method: firstPayment.method,
          transactionId: firstPayment.transactionId,
          date: today,
          status: 'Awaiting verification',
          proof: await this.files.attach(tx, actor, { keep: [], added: firstPayment.proof.added }),
        },
      });
      const plan = input.installments === 1 ? 'paid at once' : `${input.installments} installments, one a ${input.frequency.toLowerCase()}`;
      await this.audit.log(
        actor,
        {
          action: `Recorded the share commitment ${commitment.id} of ${member.name}`,
          module: MODULE,
          recordId: commitment.id,
          detail: `${sharesText(input.shares)} for ${rwf(total)}, ${plan}. First payment ${payment.id}: ${rwf(firstPayment.amount)}`,
        },
        tx,
      );
      await this.shares.announcePayment(tx, actor, payment);
      return {
        message: `${member.name === actor.name ? 'You committed' : `${member.name} committed`} to ${sharesText(input.shares)} (${rwf(total)}), ${plan}. The Supervisory Committee verifies payment ${payment.id}.`,
        commitment: this.toDto(commitment),
      };
    });
  }
}
