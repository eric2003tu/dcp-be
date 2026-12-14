import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextRef, nextValue, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, today, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { FileRef } from '../common/schemas.js';
import type { Harvest, Plan, Product, Sale } from '../generated/prisma/client.js';
import { CoopChainsService } from './coop-chains.service.js';
import type { SaveProductDto } from './dto/catalogue.dto.js';
import type {
  LandOwner,
  PaymentMethod,
  PaymentStatus,
  RecordKind,
  ReserveYieldDto,
  ReviewRecordDto,
  SaveHarvestDto,
  SavePlanDto,
  SalePaymentDto,
  SaveSaleDto,
} from './dto/records.dto.js';

const MODULE = 'Production';
const KEY: Record<RecordKind, string> = { plan: 'production.plan', harvest: 'production.harvest', sale: 'production.sale' };
const LABEL: Record<RecordKind, string> = { plan: 'Plan', harvest: 'Harvest', sale: 'Sale' };
const TABLE = { plan: 'Plan', harvest: 'Harvest', sale: 'Sale' } as const;

/** A harvest batch in one of these states means its plan's harvest was completed. */
const COMPLETED = ['Pending validation', 'Validated'];

/** "own": only the actor's own records; "all": any producer of the cooperative. */
type Reach = 'own' | 'all';

/** Whose records the role reaches: everyone's with "all" (or staff with "yes"), else its own. */
const reachOf = (actor: Actor): Reach =>
  actor.level === 'all' || (actor.level === 'yes' && actor.group === 'Cooperative staff') ? 'all' : 'own';

const kg = (value: number) => `${value.toLocaleString('en-US')} kg`;
const ha = (value: number) => `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ha`;

/** Plan lines as stored (JSON), each with its proofs of payment. */
export type StoredInput = { item: string; unit: string; qty: number; unitPrice: number; total: number; files: FileRef[] };
export type StoredLabour = { activity: string; people: number; days: number; dailyRate: number; total: number; files: FileRef[] };

export const linesOf = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const withIds = <T extends { files?: FileRef[] }>(line: T) => {
  const files = Array.isArray(line.files) ? line.files : [];
  return { ...line, files, fileIds: files.map((file) => file.id) };
};

/** What the harvests of a plan add up to. */
export type PlanFigures = { harvested: number; harvestedArea: number; harvestComplete: boolean };
const NO_HARVEST: PlanFigures = { harvested: 0, harvestedArea: 0, harvestComplete: false };

/** Kilograms a harvest keeps back. */
export const reservedOf = (row: Pick<Harvest, 'reservedFood' | 'reservedSeeds' | 'reservedCooperative'>) =>
  round2(row.reservedFood + row.reservedSeeds + row.reservedCooperative);

type Payment = { paymentStatus: PaymentStatus; amountPaid: number; paymentMethod: PaymentMethod | ''; payment: string };

/**
 * Production records: the cooperative's products, members' production
 * plans, harvests and sales. Members act on their own records unless their
 * role covers everyone's, validated records are final, nobody validates
 * their own record, a plan's batches cover at most its land, and a producer
 * cannot sell more than their stock: validated harvest on their own land,
 * less what they kept back and what they sold.
 */
@Injectable()
export class RecordsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly chains: CoopChainsService,
    private readonly files: FilesService,
  ) {}

  // ── Mapping ──────────────────────────────────────────────────────────

  productDto(row: Product) {
    return {
      ...meta(row),
      valueChain: row.valueChain,
      category: row.category,
      name: row.name,
      variety: row.variety,
      unit: row.unit,
      status: row.status as 'Active' | 'Inactive',
    };
  }

  planDto(row: Plan, figures: PlanFigures = NO_HARVEST) {
    const inputs = num(row.inputsTotal);
    const labour = num(row.labourTotal);
    const details = row.details && typeof row.details === 'object' && !Array.isArray(row.details) ? row.details : {};
    return {
      ...meta(row),
      member: row.member,
      season: row.season,
      productId: row.productId,
      product: row.product,
      cluster: row.cluster,
      valueChain: row.valueChain,
      cropCategory: row.cropCategory,
      area: row.area,
      planned: row.planned,
      start: day(row.start),
      end: day(row.end),
      landOwner: row.landOwner as LandOwner,
      inputs: linesOf<StoredInput>(row.inputs).map(withIds),
      labour: linesOf<StoredLabour>(row.labour).map(withIds),
      details: details as Record<string, string | number>,
      totals: { inputs, labour, total: round2(inputs + labour) },
      ...figures,
      status: row.status as 'Pending validation' | 'Validated' | 'Returned' | 'Cancelled',
      reviewedBy: row.reviewedBy,
      reason: row.reason,
    };
  }

  harvestDto(row: Harvest) {
    const reserved = reservedOf(row);
    return {
      ...meta(row),
      member: row.member,
      planId: row.planId,
      productId: row.productId,
      product: row.product,
      date: day(row.date),
      batch: row.batch,
      grade: row.grade,
      area: row.area,
      quantity: row.quantity,
      loss: row.loss,
      net: row.net,
      reserved: { food: row.reservedFood, seeds: row.reservedSeeds, cooperative: row.reservedCooperative, total: reserved },
      reservedBy: row.reservedBy,
      reservedAt: iso(row.reservedAt),
      availableForSale: round2(Math.max(0, row.net - reserved)),
      status: row.status as 'In progress' | 'Pending validation' | 'Validated' | 'Returned' | 'Cancelled',
      reviewedBy: row.reviewedBy,
      reason: row.reason,
    };
  }

  saleDto(row: Sale) {
    const amount = num(row.amount);
    // Sales recorded before the payment fields: "Unpaid", or paid in full by the method in `payment`.
    const legacyPaid = row.payment !== '' && row.payment !== 'Unpaid';
    const amountPaid = row.amountPaid !== null ? num(row.amountPaid) : legacyPaid ? amount : 0;
    return {
      ...meta(row),
      member: row.member,
      productId: row.productId,
      product: row.product,
      date: day(row.date),
      buyer: row.buyer,
      quantity: row.quantity,
      price: num(row.price),
      amount,
      paymentStatus: (row.paymentStatus || (legacyPaid ? 'Paid' : 'Not paid')) as PaymentStatus,
      amountPaid,
      balance: round2(Math.max(0, amount - amountPaid)),
      paymentMethod: (row.paymentMethod || (legacyPaid ? row.payment : '')) as PaymentMethod | '',
      payment: row.payment,
      status: row.status as 'Pending validation' | 'Validated' | 'Returned' | 'Cancelled',
      reviewedBy: row.reviewedBy,
      reason: row.reason,
    };
  }

  // ── Reading ──────────────────────────────────────────────────────────

  async products() {
    const actor = await this.actors.current();
    const rows = await this.db.product.findMany({ where: scopeWhere(actor.scope), orderBy: { name: 'asc' } });
    return rows.map((row) => this.productDto(row));
  }

  async plans() {
    const actor = await this.actors.authorize('production.plan.view', 'production.plan.create', 'production.plan.validate');
    const rows = await this.db.plan.findMany({ where: scopeWhere(actor.scope), orderBy: { createdAt: 'desc' } });
    const figures = await this.planFigures(this.db, rows.map((row) => row.id));
    return rows.map((row) => this.planDto(row, figures.get(row.id)));
  }

  /** Per plan: validated net harvest, land covered by its batches, and whether its harvest was completed. */
  async planFigures(db: Db, planIds: string[]) {
    const map = new Map<string, PlanFigures>();
    if (!planIds.length) return map;
    const batches = await db.harvest.findMany({
      where: { planId: { in: planIds }, status: { not: 'Cancelled' } },
      select: { planId: true, status: true, net: true, area: true },
    });
    for (const batch of batches) {
      const entry = map.get(batch.planId) ?? { ...NO_HARVEST };
      if (batch.status === 'Validated') entry.harvested = round2(entry.harvested + batch.net);
      entry.harvestedArea = round2(entry.harvestedArea + batch.area);
      entry.harvestComplete ||= COMPLETED.includes(batch.status);
      map.set(batch.planId, entry);
    }
    return map;
  }

  /** Roles that act only on their own harvests see their own; validators and staff see everyone's. */
  async harvests() {
    const actor = await this.actors.authorize('production.harvest.view', 'production.harvest.record', 'production.harvest.validate');
    const own = !(await this.seesAll('harvest', actor));
    const rows = await this.db.harvest.findMany({
      where: { ...scopeWhere(actor.scope), ...(own ? { member: actor.name } : {}) },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.harvestDto(row));
  }

  async sales() {
    const actor = await this.actors.authorize('production.sale.view', 'production.sale.record', 'production.sale.validate');
    const own = !(await this.seesAll('sale', actor));
    const rows = await this.db.sale.findMany({
      where: { ...scopeWhere(actor.scope), ...(own ? { member: actor.name } : {}) },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.saleDto(row));
  }

  /**
   * A producer's stock (kg): validated net harvest on their own land, less
   * what they kept back (food, seeds, the cooperative's share) and their
   * sales not cancelled. Yield on cooperative land is the cooperative's.
   */
  async stockOf(db: Db, cooperativeId: string, member: string, productId: string, except = '') {
    const cooperativeLand = await db.plan.findMany({
      where: { cooperativeId, member, productId, landOwner: 'Cooperative' },
      select: { id: true },
    });
    const [harvested, sold] = await Promise.all([
      db.harvest.aggregate({
        where: {
          cooperativeId,
          member,
          productId,
          status: 'Validated',
          ...(cooperativeLand.length ? { planId: { notIn: cooperativeLand.map((plan) => plan.id) } } : {}),
        },
        _sum: { net: true, reservedFood: true, reservedSeeds: true, reservedCooperative: true },
      }),
      db.sale.aggregate({
        where: { cooperativeId, member, productId, status: { not: 'Cancelled' }, ...(except ? { id: { not: except } } : {}) },
        _sum: { quantity: true },
      }),
    ]);
    const kept = (harvested._sum.reservedFood ?? 0) + (harvested._sum.reservedSeeds ?? 0) + (harvested._sum.reservedCooperative ?? 0);
    return round2((harvested._sum.net ?? 0) - kept - (sold._sum.quantity ?? 0));
  }

  async stock(member: string, productId: string) {
    const actor = await this.actors.authorize('production.sale.record', 'production.sale.view', 'production.sale.validate');
    const product = await this.db.product.findUnique({ where: { id: productId } });
    if (!product || !actsOn(actor, product.cooperativeId)) throw RuleException.notFound('Product not found.');
    return { member, productId, product: product.name, stock: await this.stockOf(this.db, product.cooperativeId, member, productId) };
  }

  // ── Products ─────────────────────────────────────────────────────────

  async saveProduct(id: string | null, input: SaveProductDto) {
    const actor = await this.actors.authorize(id ? 'production.crop.update' : 'production.crop.create');
    if (!actor.cooperativeId) throw RuleException.forbidden('Products belong to a cooperative.');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `products:${actor.cooperativeId}`);
      // A cooperative's products use only its own value chains (registered or accepted by RCA).
      if (!(await this.chains.usableNames(tx, actor.cooperativeId)).includes(input.valueChain)) {
        throw new RuleException("Choose one of the cooperative's value chains. Request another one from RCA first.", {
          valueChain: "Not one of the cooperative's value chains.",
        });
      }
      const duplicate = await tx.product.findFirst({
        where: {
          cooperativeId: actor.cooperativeId,
          name: { equals: input.name, mode: 'insensitive' },
          ...(id ? { id: { not: id } } : {}),
        },
      });
      if (duplicate) throw RuleException.conflict('This product already exists.', { name: 'Already in the list.' });
      if (id) {
        await this.find(tx, actor, 'Product', id);
        const row = await tx.product.update({ where: { id }, data: { ...input, ...touched(actor) } });
        await this.audit.log(actor, { action: `Updated product ${row.id}: ${row.name}`, module: MODULE, recordId: row.id, detail: `${row.valueChain} · ${row.category}` }, tx);
        return { message: 'Product updated.', product: this.productDto(row) };
      }
      const productId = `PRD-${String(await nextValue(tx, 'PRD')).padStart(3, '0')}`;
      const row = await tx.product.create({ data: { ...created(actor, productId), ...input, status: 'Active' } });
      await this.audit.log(actor, { action: `Added product ${row.id}: ${row.name}`, module: MODULE, recordId: row.id, detail: `${row.valueChain} · ${row.category}` }, tx);
      return { message: 'Product added.', product: this.productDto(row) };
    });
  }

  async setProductStatus(id: string, status: 'Active' | 'Inactive') {
    const actor = await this.actors.authorize('production.crop.update');
    return this.db.$transaction(async (tx) => {
      await this.find(tx, actor, 'Product', id);
      const row = await tx.product.update({ where: { id }, data: { status, ...touched(actor) } });
      await this.audit.log(actor, { action: `${status === 'Active' ? 'Activated' : 'Deactivated'} product ${row.id}: ${row.name}`, module: MODULE, recordId: row.id }, tx);
      return { message: status === 'Active' ? 'Product active.' : 'Product deactivated.', product: this.productDto(row) };
    });
  }

  // ── Plans ────────────────────────────────────────────────────────────

  /**
   * Records or updates a plan: its land, target, dates within the season,
   * inputs and labour (with proofs of payment) and the fields of its cluster.
   * The server computes the totals. One plan per producer, crop and season
   * (cancelled plans do not count).
   */
  async savePlan(id: string | null, input: SavePlanDto) {
    const actor = await this.actors.authorize(id ? 'production.plan.update' : 'production.plan.create');
    if (!actor.cooperativeId) throw RuleException.forbidden('Plans belong to a cooperative.');
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const item = id ? ((await this.findRecord(tx, actor, reach, 'plan', id)) as Plan) : null;
      if (item && (item.status === 'Validated' || item.status === 'Cancelled')) {
        throw new RuleException(`A ${item.status.toLowerCase()} plan cannot be changed.`);
      }
      const product = await tx.product.findFirst({ where: { id: input.productId, cooperativeId: actor.cooperativeId, status: 'Active' } });
      if (!product) throw new RuleException('Choose an active product.', { productId: 'Required.' });
      const season = await tx.season.findFirst({ where: { name: input.season } });
      if (!season || season.status !== 'Open') throw new RuleException('Choose an open season.', { season: 'Closed.' });
      const from = day(season.from);
      const to = day(season.to);
      const outside: Record<string, string> = {};
      for (const key of ['start', 'end'] as const) {
        if (input[key] && (input[key] < from || input[key] > to)) outside[key] = `Within the season: ${from} to ${to}.`;
      }
      if (Object.keys(outside).length) throw new RuleException(`${season.name} runs from ${from} to ${to}: the plan's dates must be within it.`, outside);

      const member = item?.member ?? (reach === 'own' || !input.member ? actor.name : input.member);
      // One plan per producer, crop and season: serialised, so two requests cannot both create one.
      await lockKey(tx, `plan:${actor.cooperativeId}:${member}:${input.season}:${product.id}`);
      const duplicate = await tx.plan.findFirst({
        where: {
          cooperativeId: actor.cooperativeId,
          member,
          season: input.season,
          productId: product.id,
          status: { not: 'Cancelled' },
          ...(item ? { id: { not: item.id } } : {}),
        },
        select: { id: true },
      });
      if (duplicate) {
        throw RuleException.conflict(
          `${member} already has a plan for ${product.name} in ${input.season} (${duplicate.id}). Update that plan instead: one plan per crop in a season.`,
          { productId: 'Already planned this season.' },
        );
      }

      const proofs = await this.proofs(tx, actor, input, item);
      const inputs: StoredInput[] = input.inputs.map(({ fileIds, ...line }) => ({
        ...line,
        total: round2(line.qty * line.unitPrice),
        files: proofs(fileIds),
      }));
      const labour: StoredLabour[] = input.labour.map(({ fileIds, ...line }) => ({
        ...line,
        total: round2(line.people * line.days * line.dailyRate),
        files: proofs(fileIds),
      }));
      const inputsTotal = round2(inputs.reduce((sum, line) => sum + line.total, 0));
      const labourTotal = round2(labour.reduce((sum, line) => sum + line.total, 0));
      const fields = {
        season: input.season,
        productId: product.id,
        product: product.name,
        valueChain: product.valueChain,
        cluster: await this.clusterOf(tx, actor.cooperativeId, product.valueChain),
        cropCategory: product.category,
        area: input.area,
        planned: input.planned,
        start: input.start ? toDay(input.start) : null,
        end: input.end ? toDay(input.end) : null,
        landOwner: input.landOwner,
        inputs,
        labour,
        details: input.details,
        inputsTotal,
        labourTotal,
      };
      const summary = `${member} · ${product.name} · ${input.season} · ${ha(input.area)} (${input.landOwner === 'Cooperative' ? 'cooperative land' : 'own land'}) · ${kg(input.planned)} · ${rwf(round2(inputsTotal + labourTotal))}`;
      if (item) {
        const row = await tx.plan.update({
          where: { id: item.id },
          data: { ...fields, status: 'Pending validation', reason: '', ...touched(actor) },
        });
        await this.log(tx, actor, row, `Updated production plan ${row.id}`, summary);
        return { message: 'Plan updated. It waits for validation again.', plan: this.planDto(row) };
      }
      const row = await tx.plan.create({
        data: { ...created(actor, await nextRef(tx, 'PP')), member, ...fields, status: 'Pending validation' },
      });
      await this.log(tx, actor, row, `Recorded production plan ${row.id}`, summary);
      return { message: 'Plan recorded. The Chairperson validates it.', plan: this.planDto(row) };
    });
  }

  /**
   * The proofs of the plan's lines: ones the plan already has stay, new ones
   * must have been uploaded by the actor for the cooperative.
   */
  private async proofs(tx: Tx, actor: Actor, input: SavePlanDto, item: Plan | null) {
    const known = new Map<string, FileRef>();
    if (item) {
      for (const line of [...linesOf<StoredInput>(item.inputs), ...linesOf<StoredLabour>(item.labour)]) {
        for (const file of line.files ?? []) known.set(file.id, file);
      }
    }
    const wanted = [...new Set([...input.inputs, ...input.labour].flatMap((line) => line.fileIds))];
    const added = wanted.filter((fileId) => !known.has(fileId));
    for (const file of await this.files.attach(tx, actor, { keep: [], added })) known.set(file.id, file);
    return (fileIds: string[]) => [...new Set(fileIds)].map((fileId) => known.get(fileId)!).filter(Boolean);
  }

  /** The cluster of a value chain: from the cooperative's registered chains, else the national catalogue. */
  private async clusterOf(db: Db, cooperativeId: string, valueChain: string) {
    const own = await db.coopValueChain.findFirst({ where: { cooperativeId, valueChain }, select: { cluster: true } });
    if (own?.cluster) return own.cluster;
    const national = await db.catalogueValueChain.findFirst({
      where: { name: { equals: valueChain, mode: 'insensitive' } },
      select: { cluster: { select: { name: true } } },
    });
    return national?.cluster.name ?? '';
  }

  // ── Harvests ─────────────────────────────────────────────────────────

  /**
   * Records a batch, or changes one in progress or returned. The batches of
   * a plan together cover at most its land; the harvest is complete once
   * they cover all of it (automatically, or when asked, never before).
   * Completing sends every batch of the plan for validation, and the plan
   * then takes no new batch.
   */
  async saveHarvest(id: string | null, input: SaveHarvestDto) {
    const actor = await this.actors.authorize(id ? 'production.harvest.update' : 'production.harvest.record');
    if (input.complete) await this.actors.authorize('production.harvest.complete');
    if (!actor.cooperativeId) throw RuleException.forbidden('Harvests belong to a cooperative.');
    if (input.date > today()) throw new RuleException('A harvest cannot be in the future.', { date: 'Future date.' });
    const reach = reachOf(actor);
    const canComplete = input.complete || (await this.actors.can('production.harvest.complete'));
    return this.db.$transaction(async (tx) => {
      const existing = id ? ((await this.findRecord(tx, actor, reach, 'harvest', id)) as Harvest) : null;
      if (existing && ['Validated', 'Cancelled', 'Pending validation'].includes(existing.status)) {
        throw new RuleException(`A harvest that is ${existing.status.toLowerCase()} cannot be changed.`);
      }
      const plan = await tx.plan.findFirst({ where: { id: input.planId, cooperativeId: actor.cooperativeId } });
      if (!plan || plan.status !== 'Validated') {
        throw new RuleException('Choose a validated production plan.', { planId: 'Required.' });
      }
      const member = existing?.member ?? (reach === 'own' || !input.member ? actor.name : input.member);
      if (plan.member !== member) {
        throw new RuleException(existing ? 'Choose a plan of the same producer.' : `The plan belongs to ${plan.member}.`, {
          planId: "Another producer's plan.",
        });
      }
      // The plan's batches one request at a time, so two batches cannot both take the last land.
      await lockRow(tx, 'Plan', plan.id);
      const others = (
        await tx.harvest.findMany({
          where: { planId: plan.id, status: { not: 'Cancelled' } },
          select: { id: true, area: true, status: true },
        })
      ).filter((batch) => batch.id !== existing?.id);
      const done = others.find((batch) => COMPLETED.includes(batch.status));
      // Correcting a batch of the plan stays possible; a new batch (or moving one) is refused.
      if (done && existing?.planId !== plan.id) {
        throw RuleException.conflict(`The harvest of plan ${plan.id} was completed (${done.id}). No more harvest can be recorded on it.`, {
          planId: "This plan's harvest is complete.",
        });
      }
      const before = round2(others.reduce((sum, batch) => sum + batch.area, 0));
      const left = round2(Math.max(0, plan.area - before));
      const area = round2(input.area);
      if (area > left) {
        throw new RuleException(`Plan ${plan.id} covers ${ha(plan.area)}; ${ha(before)} are already harvested.`, {
          area: `Only ${ha(left)} of the plan are left to harvest.`,
        });
      }
      const covered = round2(before + area);
      const reached = covered >= round2(plan.area);
      if (input.complete && !reached) {
        throw RuleException.conflict(`Harvest the planned land first (${covered} of ${plan.area} ha).`, {
          area: `${ha(round2(plan.area - covered))} of the plan are still to harvest.`,
        });
      }
      const complete = input.complete || (reached && canComplete);
      const fields = {
        planId: plan.id,
        productId: plan.productId,
        product: plan.product,
        date: toDay(input.date),
        batch: input.batch,
        grade: input.grade,
        area,
        quantity: input.quantity,
        loss: input.loss,
        net: round2(input.quantity - input.loss),
        status: complete ? 'Pending validation' : 'In progress',
        reason: '',
      };
      const row = existing
        ? await tx.harvest.update({ where: { id: existing.id }, data: { ...fields, ...touched(actor) } })
        : await tx.harvest.create({ data: { ...created(actor, await nextRef(tx, 'HV')), member, ...fields } });
      // Completing the plan's harvest sends its earlier batches for validation too.
      const sent = complete
        ? (
            await tx.harvest.updateMany({
              where: { planId: plan.id, status: 'In progress', id: { not: row.id } },
              data: { status: 'Pending validation', ...touched(actor) },
            })
          ).count
        : 0;
      const what = `${existing ? 'Updated' : 'Recorded'} harvest ${row.id}`;
      await this.log(
        tx,
        actor,
        row,
        complete ? `${what} and completed the harvest of plan ${plan.id}${input.complete ? '' : ' (planned land reached)'}` : `${what} (batch in progress)`,
        `${row.member} · ${row.product} · batch ${row.batch} · ${ha(area)} · net ${kg(row.net)} · ${covered} of ${plan.area} ha${sent ? ` · ${sent} earlier batch${sent === 1 ? '' : 'es'} sent for validation` : ''}`,
      );
      const message = !complete
        ? existing
          ? `Harvest updated. ${ha(round2(plan.area - covered))} of the plan are left to harvest.`
          : `Harvest batch recorded. ${ha(round2(plan.area - covered))} of the plan are left to harvest.`
        : input.complete
          ? 'Harvest complete. It waits for validation.'
          : 'The planned land is fully harvested: the harvest is complete and waits for validation.';
      return { message, harvest: this.harvestDto(row) };
    });
  }

  /**
   * What the producer keeps back from a harvest: for food, for seeds, and
   * the cooperative's share. The rest is available for sale. Yield already
   * sold cannot be kept back.
   */
  async reserve(id: string, input: ReserveYieldDto) {
    const actor = await this.actors.authorize('production.harvest.update');
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const item = (await this.findRecord(tx, actor, reach, 'harvest', id)) as Harvest;
      if (item.status === 'Cancelled') throw new RuleException('This harvest is cancelled.');
      const plan = await tx.plan.findUnique({ where: { id: item.planId }, select: { landOwner: true } });
      if (plan?.landOwner === 'Cooperative') {
        throw new RuleException("This harvest is on the cooperative's land: its yield belongs to the cooperative.");
      }
      const food = round2(input.food);
      const seeds = round2(input.seeds);
      const cooperative = round2(input.cooperative);
      const total = round2(food + seeds + cooperative);
      if (total > item.net) {
        throw new RuleException(`The net harvest is ${kg(item.net)}: no more than that can be kept back.`, {
          food: `${kg(total)} in all: at most ${kg(item.net)}.`,
        });
      }
      if (item.status === 'Validated') {
        // The kept-back yield leaves the stock: it cannot take what is already sold.
        await lockKey(tx, `stock:${item.cooperativeId}:${item.member}:${item.productId}`);
        const stock = await this.stockOf(tx, item.cooperativeId, item.member, item.productId);
        const more = round2(total - reservedOf(item));
        if (more > stock) {
          throw new RuleException(`${item.member} has ${kg(stock)} of ${item.product} left: sold yield cannot be kept back.`, {
            food: `At most ${kg(round2(reservedOf(item) + stock))} in all.`,
          });
        }
      }
      const row = await tx.harvest.update({
        where: { id },
        data: {
          reservedFood: food,
          reservedSeeds: seeds,
          reservedCooperative: cooperative,
          reservedBy: actor.name,
          reservedAt: new Date(),
          ...touched(actor),
        },
      });
      await this.log(
        tx,
        actor,
        row,
        `Kept back yield of harvest ${row.id}`,
        `${row.member} · ${row.product} · food ${kg(food)}, seeds ${kg(seeds)}, cooperative ${kg(cooperative)} · ${kg(round2(row.net - total))} available for sale`,
      );
      const harvest = this.harvestDto(row);
      return { message: `Saved: ${kg(harvest.availableForSale)} available for sale.`, harvest, availableForSale: harvest.availableForSale };
    });
  }

  // ── Sales ────────────────────────────────────────────────────────────

  async saveSale(id: string | null, input: SaveSaleDto) {
    const actor = await this.actors.authorize(id ? 'production.sale.update' : 'production.sale.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Sales belong to a cooperative.');
    if (input.date > today()) throw new RuleException('A sale cannot be in the future.', { date: 'Future date.' });
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: input.productId, cooperativeId: actor.cooperativeId } });
      if (!product) throw new RuleException('Choose the product.', { productId: 'Required.' });
      const existing = id ? ((await this.findRecord(tx, actor, reach, 'sale', id)) as Sale) : null;
      if (existing && existing.status !== 'Pending validation' && existing.status !== 'Returned') {
        throw new RuleException(`A ${existing.status.toLowerCase()} sale cannot be changed.`);
      }
      const member = existing?.member ?? (reach === 'own' || !input.member ? actor.name : input.member);
      // One producer's stock at a time, so two sales cannot both spend it.
      await lockKey(tx, `stock:${actor.cooperativeId}:${member}:${product.id}`);
      const stock = await this.stockOf(tx, actor.cooperativeId, member, product.id, existing?.id);
      if (input.quantity > stock) {
        throw new RuleException(
          `${member} has ${kg(stock)} of ${product.name} to sell (validated harvest on their own land, less what is kept back and sold): a sale cannot be larger.`,
          { quantity: `At most ${kg(stock)}.` },
        );
      }
      const amount = Math.round(input.quantity * input.price);
      const fields = {
        productId: product.id,
        product: product.name,
        date: toDay(input.date),
        buyer: input.buyer,
        quantity: input.quantity,
        price: input.price,
        amount,
        ...this.payment(input, amount),
        status: 'Pending validation',
        reason: '',
      };
      const detail = (row: Sale) =>
        `${row.member} · ${kg(row.quantity)} ${row.product} to ${row.buyer} · ${rwf(num(row.amount))} · ${row.paymentStatus}${num(row.amountPaid) && row.paymentStatus !== 'Paid' ? ` (${rwf(num(row.amountPaid))} received)` : ''}`;
      if (existing) {
        const row = await tx.sale.update({ where: { id: existing.id }, data: { ...fields, ...touched(actor) } });
        await this.log(tx, actor, row, `Updated sale ${row.id}`, detail(row));
        return { message: 'Sale updated. It waits for validation.', sale: this.saleDto(row) };
      }
      const row = await tx.sale.create({ data: { ...created(actor, await nextRef(tx, 'SL')), member, ...fields } });
      await this.log(tx, actor, row, `Recorded sale ${row.id}`, detail(row));
      return { message: 'Sale recorded. It waits for validation.', sale: this.saleDto(row) };
    });
  }

  /**
   * Records what the buyer paid, also on a validated sale (the quantity and
   * price stay as validated): e.g. the balance of a partly paid sale.
   */
  async recordPayment(id: string, input: SalePaymentDto) {
    const actor = await this.actors.authorize('production.sale.update');
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const sale = (await this.findRecord(tx, actor, reach, 'sale', id)) as Sale;
      if (sale.status === 'Cancelled') throw new RuleException('This sale is cancelled.');
      const payment = this.payment(input, num(sale.amount));
      const before = this.saleDto(sale);
      const row = await tx.sale.update({ where: { id }, data: { ...payment, ...touched(actor) } });
      await this.log(
        tx,
        actor,
        row,
        `Recorded payment of sale ${row.id}`,
        `${before.paymentStatus} (${rwf(before.amountPaid)}) → ${payment.paymentStatus} (${rwf(payment.amountPaid)})${payment.paymentMethod ? ` by ${payment.paymentMethod.toLowerCase()}` : ''}`,
      );
      return { message: payment.paymentStatus === 'Paid' ? 'Sale paid in full.' : 'Payment saved.', sale: this.saleDto(row) };
    });
  }

  /** Payment status, amount received and method, checked against the sale's amount. */
  private payment(input: Pick<SaveSaleDto, 'paymentStatus' | 'amountPaid' | 'paymentMethod' | 'payment'>, amount: number): Payment {
    const legacy = input.payment ?? 'Unpaid';
    const status: PaymentStatus = input.paymentStatus ?? (legacy === 'Unpaid' ? 'Not paid' : 'Paid');
    const method = input.paymentMethod ?? (legacy === 'Unpaid' ? '' : legacy);
    const paid = input.amountPaid === undefined ? undefined : round2(input.amountPaid);
    const fields: Record<string, string> = {};
    let amountPaid = 0;
    if (status === 'Paid' || status === 'Partially paid') {
      if (!method) fields['paymentMethod'] = 'Choose how it was paid.';
      if (status === 'Paid') {
        if (paid !== undefined && paid !== amount) fields['amountPaid'] = `A sale paid in full received ${rwf(amount)}.`;
        amountPaid = amount;
      } else if (paid === undefined || paid <= 0 || paid >= amount) {
        fields['amountPaid'] = `More than zero and less than ${rwf(amount)}.`;
      } else {
        amountPaid = paid;
      }
    } else if (paid) {
      fields['amountPaid'] = status === 'Pending' ? 'Nothing is received yet while pending.' : 'Nothing is received on an unpaid sale.';
    }
    if (Object.keys(fields).length) throw new RuleException('Check the payment of the sale.', fields);
    const received = status === 'Paid' || status === 'Partially paid';
    return {
      paymentStatus: status,
      amountPaid,
      paymentMethod: received || status === 'Pending' ? (method as PaymentMethod | '') : '',
      // The single field older clients read: the method once money came in, else "Unpaid".
      payment: received && method ? method : 'Unpaid',
    };
  }

  // ── Cancel and validate (all three records) ──────────────────────────

  async cancel(kind: RecordKind, id: string, reason: string) {
    const actor = await this.actors.authorize(`${KEY[kind]}.cancel`);
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const item = await this.findRecord(tx, actor, reach, kind, id);
      if (item.status === 'Validated' || item.status === 'Cancelled') {
        throw new RuleException(`A ${item.status.toLowerCase()} ${LABEL[kind].toLowerCase()} cannot be cancelled.`);
      }
      if (kind === 'plan' && (await tx.harvest.count({ where: { planId: id, status: { not: 'Cancelled' } } }))) {
        throw new RuleException('Harvests are recorded against this plan: it cannot be cancelled.');
      }
      const data = { status: 'Cancelled', reason, ...touched(actor) };
      const row =
        kind === 'plan'
          ? await tx.plan.update({ where: { id }, data })
          : kind === 'harvest'
            ? await tx.harvest.update({ where: { id }, data })
            : await tx.sale.update({ where: { id }, data });
      await this.log(tx, actor, row, `Cancelled ${LABEL[kind].toLowerCase()} ${row.id}`, `Reason: ${reason}`);
      return { message: `${LABEL[kind]} cancelled.`, record: this.dto(kind, row) };
    });
  }

  /** The Chairperson (or Vice-Chair) validates or returns a record; never their own. */
  async review(kind: RecordKind, id: string, input: ReviewRecordDto) {
    const actor = await this.actors.authorize(`${KEY[kind]}.validate`);
    if (input.decision === 'return' && input.reason.length < 5) {
      throw new RuleException('Say what must be corrected.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await this.findRecord(tx, actor, 'all', kind, id);
      if (item.status !== 'Pending validation') {
        throw new RuleException(`Only a ${LABEL[kind].toLowerCase()} waiting for validation can be reviewed.`);
      }
      if (item.member === actor.name) {
        throw RuleException.forbidden(`You cannot validate your own ${LABEL[kind].toLowerCase()}. The Vice-Chairperson does.`);
      }
      if (input.decision === 'validate' && kind === 'sale') {
        const sale = item as Sale;
        await lockKey(tx, `stock:${sale.cooperativeId}:${sale.member}:${sale.productId}`);
        if (sale.quantity > (await this.stockOf(tx, sale.cooperativeId, sale.member, sale.productId, sale.id))) {
          throw new RuleException('The producer no longer has this quantity in stock.');
        }
      }
      const data = {
        status: input.decision === 'validate' ? 'Validated' : 'Returned',
        reason: input.decision === 'return' ? input.reason : '',
        reviewedBy: actor.name,
        ...touched(actor),
      };
      const row =
        kind === 'plan'
          ? await tx.plan.update({ where: { id }, data })
          : kind === 'harvest'
            ? await tx.harvest.update({ where: { id }, data })
            : await tx.sale.update({ where: { id }, data });
      await this.log(
        tx,
        actor,
        row,
        `${input.decision === 'validate' ? 'Validated' : 'Returned'} ${LABEL[kind].toLowerCase()} ${row.id} of ${row.member}`,
        `${input.decision === 'return' ? `Reason: ${input.reason}` : ''}${capacity(actor)}`,
      );
      return {
        message: input.decision === 'validate' ? `${LABEL[kind]} validated.` : `${LABEL[kind]} returned for correction.`,
        record: this.dto(kind, row),
      };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** Whose records of this kind the actor reaches (for the market and reports too). */
  reachOf(actor: Actor): Reach {
    return reachOf(actor);
  }

  private dto(kind: RecordKind, row: Plan | Harvest | Sale) {
    return kind === 'plan' ? this.planDto(row as Plan) : kind === 'harvest' ? this.harvestDto(row as Harvest) : this.saleDto(row as Sale);
  }

  async seesAll(kind: 'harvest' | 'sale', actor: Actor) {
    if (actor.scope === 'all' || !actor.cooperativeId) return true;
    if (await this.actors.can(`${KEY[kind]}.validate`)) return true;
    const level = this.actors.levelOf(`${KEY[kind]}.record`) ?? this.actors.levelOf(`${KEY[kind]}.view`);
    return level === 'all' || (level === 'yes' && actor.group === 'Cooperative staff');
  }

  private async find(tx: Tx, actor: Actor, table: 'Product', id: string) {
    await lockRow(tx, table, id);
    const item = await tx.product.findUnique({ where: { id } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Product not found.');
    return item;
  }

  private async findRecord(tx: Tx, actor: Actor, reach: Reach, kind: RecordKind, id: string): Promise<Plan | Harvest | Sale> {
    await lockRow(tx, TABLE[kind], id);
    const item =
      kind === 'plan'
        ? await tx.plan.findUnique({ where: { id } })
        : kind === 'harvest'
          ? await tx.harvest.findUnique({ where: { id } })
          : await tx.sale.findUnique({ where: { id } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound(`${LABEL[kind]} not found.`);
    if (reach === 'own' && item.member !== actor.name) {
      throw RuleException.forbidden(`You can only change your own ${LABEL[kind].toLowerCase()}s.`);
    }
    return item;
  }

  private log(tx: Tx, actor: Actor, row: { id: string; cooperativeId: string }, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }
}
