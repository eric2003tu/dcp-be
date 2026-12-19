import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, kigaliToday, toDay } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import type { ProductionContribution } from '../generated/prisma/client.js';
import { RecordsService } from './records.service.js';
import type { ContributionStatus, ContributionStep, SaveContributionDto } from './dto/flow.dto.js';

const MODULE = 'Production';
const HREF = '/production/contributions';
const VERIFY = 'production.contribution.verify';
const APPROVE = 'production.contribution.approve';

const DONE: Record<ContributionStep, { status: ContributionStatus; action: string; message: string }> = {
  verify: { status: 'Verified', action: 'Verified', message: 'Contribution verified. The Board approves it.' },
  approve: { status: 'Approved', action: 'Approved', message: 'Contribution approved. It can be sold now.' },
  return: { status: 'Returned', action: 'Returned', message: 'Contribution returned for correction.' },
  reject: { status: 'Rejected', action: 'Rejected', message: 'Contribution rejected.' },
};

/**
 * Production members bring to the cooperative (owner's contribution work
 * flow, 2026-12-17): the member or staff record it, the Supervisory Committee
 * verifies or returns it, the Board approves, returns or rejects it. Only an
 * approved contribution can be sold. Nobody decides on their own.
 */
@Injectable()
export class ContributionsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
    private readonly records: RecordsService,
  ) {}

  toDto(row: ProductionContribution) {
    return {
      ...meta(row),
      member: row.member,
      memberNumber: row.memberNumber,
      phone: row.phone,
      season: row.season,
      cluster: row.cluster,
      valueChain: row.valueChain,
      category: row.category,
      productId: row.productId,
      product: row.product,
      variety: row.variety,
      unit: row.unit,
      date: day(row.date),
      quantity: row.quantity,
      price: num(row.price),
      value: num(row.value),
      grade: row.grade,
      status: row.status as ContributionStatus,
      verifiedBy: row.verifiedBy,
      approvedBy: row.approvedBy,
      reason: row.reason,
    };
  }

  async list() {
    const actor = await this.actors.authorize('production.contribution.view');
    const rows = await this.db.productionContribution.findMany({
      where: { ...scopeWhere(actor.scope), ...(actor.level === 'own' ? { member: actor.name } : {}) },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  /** The name, telephone, product and value come from the registers, never from the form. */
  async save(id: string | null, input: SaveContributionDto) {
    const actor = await this.actors.authorize(id ? 'production.contribution.update' : 'production.contribution.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Contributions belong to a cooperative.');
    if (input.date > kigaliToday()) throw new RuleException('Check the highlighted fields.', { date: 'The date cannot be in the future.' });
    const own = actor.level === 'own';
    return this.db.$transaction(async (tx) => {
      const existing = id ? await this.find(tx, actor, id) : null;
      if (existing && own && existing.member !== actor.name) throw RuleException.forbidden('You can only change your own contributions.');
      if (existing && existing.status !== 'Recorded' && existing.status !== 'Returned') {
        throw RuleException.conflict(`This contribution is ${existing.status.toLowerCase()}: it cannot be changed.`);
      }
      const memberNumber = input.memberNumber.toUpperCase();
      const member = await tx.member.findFirst({ where: { id: memberNumber, cooperativeId: actor.cooperativeId, status: 'Active' } });
      if (!member) throw new RuleException('Check the highlighted fields.', { memberNumber: 'No active member with this ID in your cooperative.' });
      if (own && member.name !== actor.name) {
        throw RuleException.forbidden('You can only record your own contribution.');
      }
      const product = await tx.product.findFirst({ where: { id: input.productId, cooperativeId: actor.cooperativeId } });
      if (!product || (product.status !== 'Active' && product.id !== existing?.productId)) {
        throw new RuleException('Check the highlighted fields.', { productId: 'Choose an active product.' });
      }
      const fields = {
        member: member.name,
        memberNumber,
        phone: member.phone,
        season: input.season,
        cluster: await this.records.clusterOf(tx, actor.cooperativeId, product.valueChain),
        valueChain: product.valueChain,
        category: product.category,
        productId: product.id,
        product: product.name,
        variety: product.variety,
        unit: product.unit,
        date: toDay(input.date),
        quantity: input.quantity,
        price: input.price,
        value: Math.round(input.quantity * input.price),
        grade: input.grade,
        status: 'Recorded',
        verifiedBy: '',
        approvedBy: '',
        reason: '',
      };
      const row = existing
        ? await tx.productionContribution.update({ where: { id: existing.id }, data: { ...fields, ...touched(actor) } })
        : await tx.productionContribution.create({ data: { ...created(actor, await nextRef(tx, 'PC')), ...fields } });
      await this.log(tx, actor, row, existing ? 'Updated' : 'Recorded');
      await this.notices.toHolders(tx, row.cooperativeId, VERIFY, this.notice(row, `Contribution ${row.id} waits to be verified`), { except: actor.name });
      return { message: `Contribution ${existing ? 'updated' : 'recorded'}. The Supervisory Committee verifies it.`, contribution: this.toDto(row) };
    });
  }

  /** The Committee acts on a recorded contribution, the Board on a verified one. */
  async move(id: string, step: ContributionStep, reason: string) {
    const actor = await this.actors.authorize(...this.keysOf(step));
    if ((step === 'return' || step === 'reject') && reason.length < 5) {
      throw new RuleException('Give the reason.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const committee = item.status === 'Recorded';
      const possible = committee ? ['verify', 'return'] : item.status === 'Verified' ? ['approve', 'return', 'reject'] : [];
      if (!possible.includes(step)) throw RuleException.conflict(`This contribution is ${item.status.toLowerCase()}: this step is not possible now.`);
      // Whoever has the current step returns it: the permission of the other step is not enough.
      const decider = await this.actors.authorize(committee ? VERIFY : APPROVE);
      if (item.member === actor.name) throw RuleException.forbidden('Somebody else decides on your own contribution.');
      const { status, action, message } = DONE[step];
      const row = await tx.productionContribution.update({
        where: { id },
        data: {
          status,
          reason,
          ...(step === 'verify' ? { verifiedBy: actor.name } : step === 'approve' ? { approvedBy: actor.name } : step === 'return' ? { verifiedBy: '' } : {}),
          ...touched(actor),
        },
      });
      await this.log(tx, actor, row, action, `${reason ? ` · Reason: ${reason}` : ''}${capacity(decider)}`);
      if (step === 'verify') {
        await this.notices.toHolders(tx, row.cooperativeId, APPROVE, this.notice(row, `Contribution ${row.id} waits for your approval`), { except: actor.name });
      } else {
        await this.notices.toPeople(
          tx,
          row.cooperativeId,
          [row.member, row.createdBy],
          this.notice(row, `Your contribution ${row.id} is ${status.toLowerCase()}`, reason),
          { except: actor.name },
        );
      }
      return { message, contribution: this.toDto(row) };
    });
  }

  private keysOf(step: ContributionStep): string[] {
    if (step === 'verify') return [VERIFY];
    return step === 'return' ? [VERIFY, APPROVE] : [APPROVE];
  }

  private notice(row: ProductionContribution, title: string, reason = '') {
    const detail = `${row.member} · ${row.quantity.toLocaleString('en-US')} ${row.unit} ${row.product}${reason ? ` · ${reason}` : ''}`;
    return { kind: 'update' as const, title, detail, about: row.id, href: HREF };
  }

  private async find(tx: Tx, actor: Actor, id: string) {
    await lockRow(tx, 'ProductionContribution', id);
    const item = await tx.productionContribution.findUnique({ where: { id } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('This contribution no longer exists.');
    return item;
  }

  private log(tx: Tx, actor: Actor, row: ProductionContribution, action: string, detail = '') {
    return this.audit.log(
      actor,
      {
        action: `${action} production contribution ${row.id}`,
        module: MODULE,
        recordId: row.id,
        cooperativeId: row.cooperativeId,
        detail: `${row.member} (${row.memberNumber}) · ${row.quantity} ${row.unit} ${row.product} · ${rwf(num(row.value))}${detail}`,
      },
      tx,
    );
  }
}
