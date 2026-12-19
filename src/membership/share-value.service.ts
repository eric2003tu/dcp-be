import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { iso, today, toDay } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import type { ShareValueChange } from '../generated/prisma/client.js';
import type { ShareValueChangeDto, ShareValueDecisionDto, ShareValueDto } from './dto/share-capital.dto.js';

const MODULE = 'Membership';
const SHARES = '/membership/shares';

/**
 * The value of one share. The Board Chair sets it at once; anyone else
 * allowed to enter it (with the General Assembly resolution) asks, and the
 * value applies once the Chair approves it (R6).
 */
@Injectable()
export class ShareValueService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
  ) {}

  private toDto(row: ShareValueChange): ShareValueChangeDto {
    return {
      ...meta(row),
      previous: num(row.previous),
      shareValue: num(row.shareValue),
      gaResolution: row.gaResolution,
      status: row.status as ShareValueChangeDto['status'],
      decidedBy: row.decidedBy,
      decidedAt: iso(row.decidedAt),
      reason: row.reason,
    };
  }

  /** The value today and the changes asked for, newest first. */
  async get() {
    const actor = await this.actors.authorize('membership.share-value.set', 'membership.offer.publish', 'membership.contribution.view');
    if (!actor.cooperativeId) throw RuleException.forbidden('Choose a cooperative first: the share value belongs to one.');
    const [coop, changes] = await Promise.all([
      this.db.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId }, select: { shareValue: true, shareValueSetBy: true, shareValueSetAt: true } }),
      this.db.shareValueChange.findMany({ where: { cooperativeId: actor.cooperativeId }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    return { shareValue: num(coop.shareValue), setBy: coop.shareValueSetBy, setAt: iso(coop.shareValueSetAt), changes: changes.map((row) => this.toDto(row)) };
  }

  async set(input: ShareValueDto) {
    const actor = await this.actors.authorize('membership.share-value.set');
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's Board sets the share value.");
    // The Chair approves share values, so the Chair's own entry applies at once.
    const decides = await this.actors.can('membership.offer.publish');
    if (!decides && input.gaResolution.length < 3) {
      throw new RuleException('Enter the number of the General Assembly resolution that set the value.', { gaResolution: 'Required.' });
    }
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Cooperative', actor.cooperativeId);
      await this.refuseWhileOffered(tx, actor.cooperativeId);
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
      const previous = num(coop.shareValue);
      if (previous === input.shareValue) return { message: 'Nothing changed.', shareValue: previous };
      const waiting = await tx.shareValueChange.findFirst({ where: { cooperativeId: coop.id, status: 'Waiting' } });
      if (waiting) throw RuleException.conflict(`A new share value (${rwf(num(waiting.shareValue))}) already waits for the Board Chair.`);
      const change = await tx.shareValueChange.create({
        data: {
          ...created(actor, await nextRef(tx, 'SV', { pad: 2 })),
          previous,
          shareValue: input.shareValue,
          gaResolution: input.gaResolution,
          requestedById: actor.id,
          ...(decides ? { status: 'Approved', decidedBy: actor.name, decidedAt: new Date() } : { status: 'Waiting' }),
        },
      });
      const note = `${rwf(previous)} → ${rwf(input.shareValue)}${input.gaResolution ? ` · GA resolution ${input.gaResolution}` : ''}${capacity(actor)}`;
      if (decides) {
        await this.apply(tx, actor, change, note);
        return { message: `One share is now worth ${rwf(input.shareValue)}.`, shareValue: input.shareValue, change: this.toDto(change) };
      }
      await this.audit.log(actor, { action: 'Asked to change the share value', module: MODULE, recordId: change.id, detail: note }, tx);
      await this.notices.toHolders(
        tx,
        coop.id,
        'membership.offer.publish',
        { kind: 'update', title: 'New share value to approve', detail: `${actor.name}: ${note}`, href: SHARES },
        { except: actor.name },
      );
      return {
        message: `The Board Chair was asked to approve ${rwf(input.shareValue)} per share. ${rwf(previous)} applies until then.`,
        shareValue: previous,
        change: this.toDto(change),
      };
    });
  }

  async decide(id: string, input: ShareValueDecisionDto) {
    const actor = await this.actors.authorize('membership.offer.publish');
    const approve = input.decision === 'approve';
    if (!approve && input.reason.length < 5) throw new RuleException('Say why the value is not approved (5 characters or more).', { reason: 'Say why.' });
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ShareValueChange', id);
      const change = await tx.shareValueChange.findUnique({ where: { id } });
      if (!change || !actsOn(actor, change.cooperativeId)) throw RuleException.notFound('This change of the share value no longer exists.');
      if (change.status !== 'Waiting') throw RuleException.conflict(`This change is already ${change.status.toLowerCase()}.`);
      if (change.requestedById === actor.id) throw RuleException.forbidden('Someone else must decide on the value you entered.');
      if (approve) await this.refuseWhileOffered(tx, change.cooperativeId);
      const row = await tx.shareValueChange.update({
        where: { id },
        data: { status: approve ? 'Approved' : 'Rejected', decidedBy: actor.name, decidedAt: new Date(), reason: input.reason, ...touched(actor) },
      });
      const value = rwf(num(row.shareValue));
      if (approve) await this.apply(tx, actor, row, `${rwf(num(row.previous))} → ${value}, entered by ${row.createdBy}${capacity(actor)}`);
      else await this.audit.log(actor, { action: 'Did not approve the new share value', module: MODULE, recordId: id, detail: `${value}. Reason: ${input.reason}${capacity(actor)}` }, tx);
      await this.notices.toPerson(tx, row.cooperativeId, row.createdBy, {
        kind: 'update',
        title: approve ? 'New share value approved' : 'New share value not approved',
        detail: approve ? `One share is now worth ${value}.` : `${value} per share. Reason: ${input.reason}`,
        href: SHARES,
      });
      return {
        message: approve ? `One share is now worth ${value}.` : 'The new value was not approved. The share value stays as it was.',
        shareValue: num(approve ? row.shareValue : row.previous),
        change: this.toDto(row),
      };
    });
  }

  private async apply(tx: Tx, actor: Actor, change: ShareValueChange, detail: string) {
    await tx.cooperative.update({
      where: { id: change.cooperativeId },
      data: { shareValue: change.shareValue, shareValueSetBy: actor.name, shareValueSetAt: new Date() },
    });
    await this.audit.log(actor, { action: 'Set the share value', module: MODULE, recordId: change.cooperativeId, detail }, tx);
  }

  private async refuseWhileOffered(tx: Tx, cooperativeId: string) {
    const open = await tx.shareOffer.findFirst({ where: { cooperativeId, status: 'Open', closesOn: { gte: toDay(today()) } }, select: { id: true } });
    if (open) throw new RuleException('A share offer is open at the current value. Close it before changing the share value.');
  }
}
