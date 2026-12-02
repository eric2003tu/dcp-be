import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextValue, type Db } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import type { CoopValueChain } from '../generated/prisma/client.js';
import type { RequestValueChainDto, ReviewValueChainDto } from './dto/catalogue.dto.js';

const MODULE = 'Production';
export const USABLE = ['Registered', 'Approved'];

/**
 * The clusters and value chains each cooperative works in. RCA registers them
 * with the cooperative (CMIS); the Board can ask for another one, which RCA
 * accepts or rejects.
 */
@Injectable()
export class CoopChainsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  toDto(row: CoopValueChain) {
    return {
      ...meta(row),
      valueChainId: row.valueChainId,
      valueChain: row.valueChain,
      clusterId: row.clusterId,
      cluster: row.cluster,
      isic: row.isic,
      status: row.status as 'Registered' | 'Requested' | 'Approved' | 'Rejected',
      reason: row.reason,
      requestedBy: row.requestedBy,
      reviewedBy: row.reviewedBy,
      reviewNote: row.reviewNote,
    };
  }

  async list() {
    const actor = await this.actors.current();
    const rows = await this.db.coopValueChain.findMany({
      where: scopeWhere(actor.scope),
      orderBy: [{ cluster: 'asc' }, { valueChain: 'asc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  /** Names of the value chains a cooperative may use (products, plans). */
  async usableNames(db: Db, cooperativeId: string) {
    const rows = await db.coopValueChain.findMany({
      where: { cooperativeId, status: { in: USABLE } },
      select: { valueChain: true },
    });
    return rows.map((row) => row.valueChain);
  }

  async request(input: RequestValueChainDto) {
    const actor = await this.actors.authorize('production.value-chain.request');
    if (!actor.cooperativeId) throw RuleException.forbidden("Requests come from a cooperative's Board.");
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `value-chains:${actor.cooperativeId}`);
      const chain = await tx.catalogueValueChain.findUnique({ where: { id: input.valueChainId }, include: { cluster: true } });
      if (!chain) throw new RuleException('Choose a value chain from the national list.', { valueChainId: 'Required.' });
      const existing = await tx.coopValueChain.findFirst({
        where: { cooperativeId: actor.cooperativeId, valueChainId: chain.id, status: { not: 'Rejected' } },
      });
      if (existing) {
        throw RuleException.conflict(
          existing.status === 'Requested'
            ? 'This value chain is already requested and waiting for RCA.'
            : 'The cooperative already works in this value chain.',
        );
      }
      const id = `VC-${actor.cooperativeId}-${chain.id}-${await nextValue(tx, `vc:${actor.cooperativeId}`)}`;
      const row = await tx.coopValueChain.create({
        data: {
          ...created(actor, id),
          valueChainId: chain.id,
          valueChain: chain.name,
          clusterId: chain.clusterId,
          cluster: chain.cluster.name,
          isic: chain.isic,
          status: 'Requested',
          reason: input.reason,
          requestedBy: actor.name,
        },
      });
      await this.audit.log(
        actor,
        { action: `Requested value chain ${row.valueChain}`, module: MODULE, recordId: row.id, detail: `${input.reason}${capacity(actor)}` },
        tx,
      );
      return { message: 'Request sent to RCA.', chain: this.toDto(row) };
    });
  }

  async review(id: string, input: ReviewValueChainDto) {
    const actor = await this.actors.authorize('production.value-chain.approve');
    if (input.decision === 'reject' && input.note.length < 5) {
      throw new RuleException('Give the reason for rejecting.', { note: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'CoopValueChain', id);
      const item = await tx.coopValueChain.findUnique({ where: { id } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Request not found.');
      if (item.status !== 'Requested') throw new RuleException('This request is already decided.');
      const row = await tx.coopValueChain.update({
        where: { id },
        data: {
          status: input.decision === 'approve' ? 'Approved' : 'Rejected',
          reviewedBy: actor.name,
          reviewNote: input.note,
          ...touched(actor),
        },
      });
      await this.audit.log(
        actor,
        {
          action: `${input.decision === 'approve' ? 'Approved' : 'Rejected'} value chain ${row.valueChain} for the cooperative`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: input.note,
        },
        tx,
      );
      return { message: input.decision === 'approve' ? 'Value chain approved.' : 'Request rejected.', chain: this.toDto(row) };
    });
  }
}
