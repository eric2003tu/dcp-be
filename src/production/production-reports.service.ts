import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere, type Actor } from '../common/actor.js';
import { day } from '../common/dates.js';
import { num, round2 } from '../common/money.js';
import { planStatus } from './plan-state.js';
import { linesOf, RecordsService, type StoredInput, type StoredLabour } from './records.service.js';
import { yieldByProducer, yieldTotals } from './yield.js';
import type { HarvestReportQueryDto, LandOwner, PlanReportQueryDto } from './dto/records.dto.js';

const same = (a: string, b: string | undefined) => !b || a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

/**
 * Production reports members and leaders may read: the production plan
 * report (land, inputs, labour and their costs, by cluster, value chain, crop
 * category, crop and season) and the harvest report (what each producer
 * harvested, kept back, sold and has left).
 */
@Injectable()
export class ProductionReportsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly records: RecordsService,
  ) {}

  async planReport(query: PlanReportQueryDto) {
    const actor = await this.actors.authorize('production.plan.view', 'production.plan.create', 'production.dashboard.view');
    const reach = await this.records.reportReach('plan', actor);
    const where = scopeWhere(actor.scope);
    const [plans, products, seasons, ownChains, catalogue] = await Promise.all([
      this.db.plan.findMany({
        where: { ...where, status: { not: 'Cancelled' }, ...(query.season ? { season: query.season } : {}), ...(reach === 'own' ? { member: actor.name } : {}) },
        orderBy: [{ season: 'desc' }, { member: 'asc' }],
      }),
      this.db.product.findMany({ where, select: { id: true, category: true } }),
      this.db.season.findMany({ select: { name: true, from: true, to: true } }),
      this.db.coopValueChain.findMany({ where, select: { cooperativeId: true, valueChain: true, cluster: true } }),
      this.db.catalogueValueChain.findMany({ select: { name: true, cluster: { select: { name: true } } } }),
    ]);
    // Plans made before the cluster and category were kept get them from the catalogue and the product.
    const categoryOf = new Map(products.map((product) => [product.id, product.category]));
    const ownCluster = new Map(ownChains.map((chain) => [`${chain.cooperativeId}|${chain.valueChain}`, chain.cluster]));
    const nationalCluster = new Map(catalogue.map((chain) => [chain.name.toLowerCase(), chain.cluster.name]));
    const seasonOf = new Map(seasons.map((season) => [season.name, season]));
    const figures = await this.records.planFigures(this.db, plans.map((plan) => plan.id));

    const rows = plans
      .map((plan) => {
        const season = seasonOf.get(plan.season);
        const inputs = linesOf<StoredInput>(plan.inputs).map(({ files, ...line }) => ({ ...line, fileIds: (files ?? []).map((file) => file.id) }));
        const labour = linesOf<StoredLabour>(plan.labour).map(({ files, ...line }) => ({ ...line, fileIds: (files ?? []).map((file) => file.id) }));
        const inputsTotal = num(plan.inputsTotal);
        const labourTotal = num(plan.labourTotal);
        return {
          id: plan.id,
          cooperativeId: plan.cooperativeId,
          cooperative: '',
          member: plan.member,
          season: plan.season,
          start: day(plan.start) || day(season?.from),
          end: day(plan.end) || day(season?.to),
          cluster:
            plan.cluster ||
            ownCluster.get(`${plan.cooperativeId}|${plan.valueChain}`) ||
            nationalCluster.get(plan.valueChain.toLowerCase()) ||
            '',
          valueChain: plan.valueChain,
          category: plan.cropCategory || categoryOf.get(plan.productId) || '',
          crop: plan.product,
          area: plan.area,
          planned: plan.planned,
          landOwner: plan.landOwner as LandOwner,
          status: planStatus(plan),
          inputs,
          labour,
          inputsTotal,
          labourTotal,
          grandTotal: round2(inputsTotal + labourTotal),
          harvested: figures.get(plan.id)?.harvested ?? 0,
        };
      })
      .filter(
        (row) =>
          same(row.cluster, query.cluster) &&
          same(row.valueChain, query.valueChain) &&
          same(row.category, query.category) &&
          same(row.crop, query.crop),
      );

    const names = await this.cooperativeNames(rows.map((row) => row.cooperativeId));
    for (const row of rows) row.cooperative = names.get(row.cooperativeId) ?? row.cooperativeId;
    const season = query.season ? seasonOf.get(query.season) : undefined;
    const sum = (pick: (row: (typeof rows)[number]) => number) => round2(rows.reduce((total, row) => total + pick(row), 0));
    return {
      cooperative: await this.reportTitle(actor, names),
      season: season ? { name: season.name, start: day(season.from), end: day(season.to) } : null,
      // District and sector officers follow the totals, without members' records.
      rows: reach === 'none' ? [] : rows,
      totals: {
        plans: rows.length,
        producers: new Set(rows.map((row) => `${row.cooperativeId}|${row.member}`)).size,
        area: sum((row) => row.area),
        planned: sum((row) => row.planned),
        inputs: sum((row) => row.inputsTotal),
        labour: sum((row) => row.labourTotal),
        total: sum((row) => row.grandTotal),
      },
    };
  }

  /** Per producer and product: harvested, kept back (food, seeds, cooperative), available, sold, unsold and offered. */
  async harvestReport(query: HarvestReportQueryDto) {
    const actor = await this.actors.authorize(
      'production.harvest.view',
      'production.harvest.record',
      'production.harvest.validate',
      'production.dashboard.view',
    );
    // Producers who reach only their own harvests see only their own figures.
    const reach = await this.records.reportReach('harvest', actor);
    const member = reach === 'own' ? actor.name : query.member;
    const rows = await yieldByProducer(this.db, {
      ...scopeWhere(actor.scope),
      ...(member ? { member } : {}),
      ...(query.productId ? { productId: query.productId } : {}),
    });
    const names = await this.cooperativeNames(rows.map((row) => row.cooperativeId));
    return {
      cooperative: await this.reportTitle(actor, names),
      rows: (reach === 'none' ? [] : rows).map((row) => ({ ...row, cooperativeName: names.get(row.cooperativeId) ?? row.cooperativeId })),
      totals: yieldTotals(rows),
    };
  }

  private async cooperativeNames(ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<string, string>();
    const rows = await this.db.cooperative.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /** The actor's cooperative, the one cooperative the report covers, or how many it covers. */
  private async reportTitle(actor: Actor, names: Map<string, string>) {
    if (actor.cooperativeId) {
      return (
        names.get(actor.cooperativeId) ??
        (await this.db.cooperative.findUnique({ where: { id: actor.cooperativeId }, select: { name: true } }))?.name ??
        actor.unit
      );
    }
    if (names.size === 1) return [...names.values()][0]!;
    return names.size ? `${names.size} cooperatives` : actor.unit;
  }
}
