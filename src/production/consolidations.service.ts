import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { RuleException } from '../common/rule.exception.js';
import { capacity, scopeWhere, type Actor } from '../common/actor.js';
import { day, iso, kigaliToday } from '../common/dates.js';
import { num, round2 } from '../common/money.js';
import type { ProductionConsolidation } from '../generated/prisma/client.js';
import { COMPLETED, RecordsService } from './records.service.js';
import {
  consolidatedId,
  consolidateHarvests,
  consolidatePlans,
  consolidateSales,
  seasonOfDay,
  type ConsolidationKind,
  type SeasonHarvest,
  type SeasonPlan,
  type SeasonSales,
} from './consolidation.js';
import type { ConsolidateDto, ConsolidationStep } from './dto/flow.dto.js';

type Status = 'Consolidated' | 'Verified' | 'Approved' | 'Returned';
type SeasonRecord = SeasonPlan | SeasonHarvest | SeasonSales;

const MODULE = 'Production';
const NAME: Record<ConsolidationKind, string> = { plan: 'production plan', harvest: 'harvest', sale: 'sales' };
const HREF: Record<ConsolidationKind, string> = { plan: '/production/plans', harvest: '/production/harvests', sale: '/production/sales' };
const NOTHING: Record<ConsolidationKind, string> = {
  plan: 'This season has no plan to consolidate.',
  harvest: 'No harvest of this season is marked complete yet. Only complete harvests are consolidated.',
  sale: 'No sale of this season is approved yet. Only approved sales are consolidated.',
};

const key = (kind: ConsolidationKind, step: string) => `production.${kind}.${step}`;

/**
 * One consolidated plan, harvest and sales record per season and cooperative
 * (owner's work flows, 2026-12-14 and 2026-12-17): staff add the season up,
 * the Supervisory Committee verifies it, the Board approves it, and either
 * sends it back. The figures are fixed when staff consolidate, so everyone
 * reads the same ones; members' entries only go to those who may see them.
 */
@Injectable()
export class ConsolidationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
    private readonly records: RecordsService,
  ) {}

  async list(kind: ConsolidationKind) {
    const actor = await this.actors.authorize(key(kind, 'details'), key(kind, 'consolidated'));
    const details = await this.actors.can(key(kind, 'details'));
    const rows = await this.db.productionConsolidation.findMany({ where: { kind, ...scopeWhere(actor.scope) }, orderBy: { updatedAt: 'desc' } });
    const names = await this.names(rows.map((row) => row.cooperativeId));
    return rows.map((row) => this.toDto(row, names.get(row.cooperativeId) ?? '', details));
  }

  /** Adds a season up: the first time, or again after it was returned. */
  async consolidate({ kind, season }: ConsolidateDto) {
    const actor = await this.actors.authorize(key(kind, 'consolidate'));
    const { cooperativeId } = actor;
    if (!cooperativeId) throw RuleException.forbidden("Only the cooperative's own staff consolidate its records.");
    const code = consolidatedId(kind, season);
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `consolidation:${cooperativeId}:${code}`);
      const before = await tx.productionConsolidation.findUnique({ where: { cooperativeId_code: { cooperativeId, code } } });
      if (before && before.status !== 'Returned') throw RuleException.conflict(`${code} is already ${before.status.toLowerCase()}.`);
      const record = await this.addUp(tx, kind, cooperativeId, season);
      if (!record) throw RuleException.conflict(NOTHING[kind]);
      const data = {
        kind,
        season,
        status: 'Consolidated',
        consolidatedBy: actor.name,
        verifiedBy: '',
        approvedBy: '',
        reason: '',
        record,
      };
      const row = before
        ? await tx.productionConsolidation.update({ where: { id: before.id }, data })
        : await tx.productionConsolidation.create({ data: { cooperativeId, code, ...data } });
      await this.log(tx, actor, row, `${before ? 'Consolidated again' : 'Consolidated'} the ${NAME[kind]} of ${season}`, this.summary(kind, record));
      await this.tellHolders(tx, actor, row, 'verify', 'waits to be verified');
      return { message: `${season} is consolidated: ${code}. The Supervisory Committee verifies it.`, consolidation: await this.one(tx, row) };
    });
  }

  /** Committee: verify or return what staff consolidated. Board: approve or return what it verified. */
  async move(code: string, step: ConsolidationStep, reason: string) {
    const actor = await this.actors.current();
    if (!actor.cooperativeId) throw RuleException.forbidden('Only the people of the cooperative review its consolidated records.');
    if (step === 'return' && reason.length < 5) {
      throw new RuleException('Say what must be corrected.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `consolidation:${actor.cooperativeId}:${code}`);
      const item = await tx.productionConsolidation.findUnique({ where: { cooperativeId_code: { cooperativeId: actor.cooperativeId, code } } });
      if (!item) throw RuleException.notFound('This consolidated record no longer exists.');
      const kind = item.kind as ConsolidationKind;
      const committee = item.status === 'Consolidated';
      // Who holds the step it waits for; checked before its state, so a role learns only what concerns it.
      const decider = await this.actors.authorize(key(kind, step === 'return' ? (committee ? 'verify' : 'approve') : step));
      const possible: readonly ConsolidationStep[] = committee ? ['verify', 'return'] : item.status === 'Verified' ? ['approve', 'return'] : [];
      if (!possible.includes(step)) throw RuleException.conflict(`${code} is ${item.status.toLowerCase()}: this step is not possible now.`);
      const row = await tx.productionConsolidation.update({
        where: { id: item.id },
        data:
          step === 'verify'
            ? { status: 'Verified', verifiedBy: actor.name, reason: '' }
            : step === 'approve'
              ? { status: 'Approved', approvedBy: actor.name, reason: '' }
              : { status: 'Returned', verifiedBy: '', reason },
      });
      const word = row.status.toLowerCase();
      await this.log(tx, actor, row, `${row.status} the consolidated ${NAME[kind]} of ${row.season}`, `${step === 'return' ? `Reason: ${reason}` : ''}${capacity(decider)}`);
      if (step === 'verify') await this.tellHolders(tx, actor, row, 'approve', 'waits for your approval');
      else {
        await this.notices.toPerson(tx, row.cooperativeId, row.consolidatedBy, {
          kind: 'update',
          title: `${code} is ${word}`,
          detail: step === 'return' ? `Correct the records of ${row.season} and consolidate them again. ${reason}` : `The ${NAME[kind]} of ${row.season}.`,
          about: code,
          href: HREF[kind],
        });
      }
      return { message: `${code} is ${word}.`, consolidation: await this.one(tx, row) };
    });
  }

  // ── Adding up ────────────────────────────────────────────────────────

  private addUp(tx: Tx, kind: ConsolidationKind, cooperativeId: string, season: string): Promise<SeasonRecord | null> {
    if (kind === 'plan') return this.plans(tx, cooperativeId, season);
    return kind === 'harvest' ? this.harvests(tx, cooperativeId, season) : this.sales(tx, cooperativeId, season);
  }

  private async plans(tx: Tx, cooperativeId: string, season: string) {
    const rows = await tx.plan.findMany({ where: { cooperativeId, season, status: { not: 'Cancelled' } }, orderBy: { id: 'asc' } });
    if (!rows.length) return null;
    return consolidatePlans(
      season,
      rows.map((row) => ({
        id: row.id,
        member: row.member,
        product: row.product,
        valueChain: row.valueChain,
        area: row.area,
        target: row.planned,
        cost: round2(num(row.inputsTotal) + num(row.labourTotal)),
        income: Math.round(row.planned * num(row.unitPrice)),
      })),
    );
  }

  private async harvests(tx: Tx, cooperativeId: string, season: string) {
    const plans = await tx.plan.findMany({ where: { cooperativeId, season }, select: { id: true, valueChain: true } });
    const chains = new Map(plans.map((plan) => [plan.id, plan.valueChain]));
    const rows = await tx.harvest.findMany({ where: { planId: { in: [...chains.keys()] }, status: { not: 'Cancelled' } }, orderBy: { id: 'asc' } });
    const complete = new Set(rows.filter((row) => COMPLETED.includes(row.status)).map((row) => row.planId));
    const done = rows.filter((row) => complete.has(row.planId));
    if (!done.length) return null;
    return consolidateHarvests(
      season,
      done.map((row) => ({
        id: row.id,
        planId: row.planId,
        member: row.member,
        product: row.product,
        valueChain: chains.get(row.planId) ?? '',
        grade: row.grade,
        quantity: row.quantity,
        loss: row.loss,
        food: row.reservedFood,
        seeds: row.reservedSeeds,
        available: this.records.harvestDto(row).availableForSale,
      })),
      rows.length - done.length,
    );
  }

  private async sales(tx: Tx, cooperativeId: string, season: string) {
    const [seasons, rows, products] = await Promise.all([
      tx.season.findMany({ select: { name: true, from: true, to: true } }),
      tx.sale.findMany({ where: { cooperativeId, status: { not: 'Cancelled' } }, orderBy: { id: 'asc' } }),
      tx.product.findMany({ where: { cooperativeId }, select: { id: true, valueChain: true } }),
    ]);
    const calendar = seasons.map((item) => ({ name: item.name, from: day(item.from), to: day(item.to) }));
    const inSeason = rows.filter((row) => seasonOfDay(calendar, day(row.date)) === season);
    const approved = inSeason.filter((row) => row.status === 'Validated');
    if (!approved.length) return null;
    const chains = new Map(products.map((product) => [product.id, product.valueChain]));
    return consolidateSales(
      season,
      approved.map((row) => {
        const sale = this.records.saleDto(row);
        return {
          id: sale.id,
          member: sale.member,
          product: sale.product,
          valueChain: chains.get(sale.productId) ?? '',
          quantity: sale.quantity,
          amount: sale.amount,
          paid: sale.amountPaid,
          tax: (sale.taxes ?? []).reduce((sum, tax) => sum + tax.amount, 0),
        };
      }),
      inSeason.length - approved.length,
    );
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  toDto(row: ProductionConsolidation, cooperative: string, details: boolean) {
    const record = row.record as unknown as SeasonRecord;
    return {
      id: row.code,
      cooperativeId: row.cooperativeId,
      cooperative,
      kind: row.kind as ConsolidationKind,
      season: row.season,
      status: row.status as Status,
      consolidatedBy: row.consolidatedBy,
      verifiedBy: row.verifiedBy,
      approvedBy: row.approvedBy,
      reason: row.reason,
      updatedAt: iso(row.updatedAt),
      record: details ? record : { ...record, entries: [] },
    };
  }

  private async one(tx: Tx, row: ProductionConsolidation) {
    const names = new Map(
      (await tx.cooperative.findMany({ where: { id: row.cooperativeId }, select: { id: true, name: true } })).map((item) => [item.id, item.name]),
    );
    return this.toDto(row, names.get(row.cooperativeId) ?? '', await this.actors.can(key(row.kind as ConsolidationKind, 'details')));
  }

  private async names(ids: string[]) {
    const rows = await this.db.cooperative.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  private summary(kind: ConsolidationKind, record: SeasonRecord) {
    const kg = (value: number) => `${value.toLocaleString('en-US')} kg`;
    if (kind === 'plan') {
      const plan = record as SeasonPlan;
      return `${plan.plans} plans · ${plan.members} members · ${plan.area} ha · target ${kg(plan.target)}`;
    }
    if (kind === 'harvest') {
      const harvest = record as SeasonHarvest;
      return `${harvest.plans} complete plans · ${harvest.members} members · ${kg(harvest.quantity)} · ${harvest.inProgress} batches left out`;
    }
    const sales = record as SeasonSales;
    return `${sales.sales} approved sales · ${kg(sales.quantity)} · ${sales.amount.toLocaleString('en-US')} RWF · ${sales.waiting} left out`;
  }

  private tellHolders(tx: Tx, actor: Actor, row: ProductionConsolidation, step: 'verify' | 'approve', waits: string) {
    const kind = row.kind as ConsolidationKind;
    return this.notices.toHolders(
      tx,
      row.cooperativeId,
      key(kind, step),
      {
        kind: 'update',
        title: `${row.code} ${waits}`,
        detail: `The consolidated ${NAME[kind]} of ${row.season}, ${kigaliToday()}.`,
        about: row.code,
        href: HREF[kind],
      },
      { except: actor.name },
    );
  }

  private log(tx: Tx, actor: Actor, row: ProductionConsolidation, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.code, cooperativeId: row.cooperativeId, detail }, tx);
  }
}
