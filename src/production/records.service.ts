import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextRef, nextValue, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { FilesService } from '../files/files.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, isDay, iso, kigaliToday, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { FileRef } from '../common/schemas.js';
import type { Harvest, Plan, Product, Sale } from '../generated/prisma/client.js';
import { taxesOf, type SaleTax } from './consolidation.js';
import { CoopChainsService } from './coop-chains.service.js';
import { CLOSED_BY_SYSTEM, monthStart, planStatus } from './plan-state.js';
import type { SaveProductDto } from './dto/catalogue.dto.js';
import type {
  BuyerLocationDto,
  HarvestMode,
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
  VerifySalePaymentDto,
} from './dto/records.dto.js';

const MODULE = 'Production';
const KEY: Record<RecordKind, string> = { plan: 'production.plan', harvest: 'production.harvest', sale: 'production.sale' };
const LABEL: Record<RecordKind, string> = { plan: 'Plan', harvest: 'Harvest', sale: 'Sale' };
const TABLE = { plan: 'Plan', harvest: 'Harvest', sale: 'Sale' } as const;

/** A harvest batch in one of these states means its plan's harvest was completed. */
export const COMPLETED = ['Pending validation', 'Validated'];

const HREF: Record<RecordKind, string> = { plan: '/production/plans', harvest: '/production/harvests', sale: '/production/sales' };

/** Who reads the records of each kind (whose they see is `seesAll`). */
const READS: Record<RecordKind, [string, ...string[]]> = {
  plan: ['production.plan.details', 'production.plan.view', 'production.plan.create'],
  harvest: ['production.harvest.details', 'production.harvest.view', 'production.harvest.record', 'production.harvest.validate'],
  sale: ['production.sale.details', 'production.sale.view', 'production.sale.record', 'production.sale.validate'],
};

/** Why a harvest does not change any more. */
const LOCKED: Record<string, string> = {
  'Pending validation': 'This harvest is complete and waits for validation: it cannot be changed or cancelled.',
  Validated: 'This harvest is complete and validated: it cannot be changed or cancelled.',
};

/** A payment that has to be confirmed again. */
const UNCONFIRMED = { paymentVerifiedBy: '', paymentVerifiedAt: null, paymentNote: '' };

const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthOf = (value: Date | null) => (value ? MONTH.format(value) : 'its season');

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
 * role covers everyone's. A plan is open until its last month is over and its
 * harvest is recorded once it is closed; a plan's batches cover at most its
 * land, and a complete harvest is final. Nobody verifies or validates their
 * own record, and a producer cannot sell more than their stock: validated
 * harvest on their own land, less what they kept back and what they sold.
 */
@Injectable()
export class RecordsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly chains: CoopChainsService,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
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
      status: planStatus(row),
      closedAt: iso(row.closedAt),
      closedBy: row.closedBy,
      closeReason: row.closeReason,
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
      mode: row.mode as HarvestMode,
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
      harvestId: row.harvestId,
      contributionId: row.contributionId,
      date: day(row.date),
      buyer: row.buyer,
      buyerPhone: row.buyerPhone,
      buyerLocation: row.buyerLocation as BuyerLocationDto | null,
      quantity: row.quantity,
      price: num(row.price),
      amount,
      paymentStatus: (row.paymentStatus || (legacyPaid ? 'Paid' : 'Not paid')) as PaymentStatus,
      amountPaid,
      balance: round2(Math.max(0, amount - amountPaid)),
      paymentMethod: (row.paymentMethod || (legacyPaid ? row.payment : '')) as PaymentMethod | '',
      payment: row.payment,
      paymentVerifiedBy: row.paymentVerifiedBy,
      paymentVerifiedAt: iso(row.paymentVerifiedAt),
      paymentNote: row.paymentNote,
      verifiedBy: row.verifiedBy,
      ...(row.taxes ? { taxes: row.taxes as SaleTax[] } : {}),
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
    const actor = await this.actors.authorize(...READS.plan);
    const own = !(await this.seesAll('plan', actor));
    const rows = await this.db.plan.findMany({
      where: { ...scopeWhere(actor.scope), ...(own ? { member: actor.name } : {}) },
      orderBy: { createdAt: 'desc' },
    });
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

  /** Members see their own harvests; both committees and staff see everyone's. */
  async harvests() {
    const actor = await this.actors.authorize(...READS.harvest);
    const own = !(await this.seesAll('harvest', actor));
    const rows = await this.db.harvest.findMany({
      where: { ...scopeWhere(actor.scope), ...(own ? { member: actor.name } : {}) },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.harvestDto(row));
  }

  async sales() {
    const actor = await this.actors.authorize(...READS.sale);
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
   * sales not cancelled. Yield on cooperative land is the cooperative's: the
   * cooperative sells it as a producer of its own. Approved contributions are
   * counted apart, each with its own quantity.
   */
  async stockOf(db: Db, cooperativeId: string, member: string, productId: string, except = '') {
    const cooperativeLand =
      member === (await this.cooperativeName(db, cooperativeId))
        ? []
        : await db.plan.findMany({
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
        where: { cooperativeId, member, productId, contributionId: '', status: { not: 'Cancelled' }, ...(except ? { id: { not: except } } : {}) },
        _sum: { quantity: true },
      }),
    ]);
    const kept = (harvested._sum.reservedFood ?? 0) + (harvested._sum.reservedSeeds ?? 0) + (harvested._sum.reservedCooperative ?? 0);
    return round2((harvested._sum.net ?? 0) - kept - (sold._sum.quantity ?? 0));
  }

  async stock(member: string, productId: string) {
    const actor = await this.actors.authorize(...READS.sale);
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
   * (cancelled plans do not count). A plan is open as soon as it is recorded,
   * nobody validates it, and only an open plan changes. Staff record the
   * cooperative's own plans: the cooperative is then the producer.
   */
  async savePlan(id: string | null, input: SavePlanDto) {
    const actor = await this.actors.authorize(id ? 'production.plan.update' : 'production.plan.create');
    if (!actor.cooperativeId) throw RuleException.forbidden('Plans belong to a cooperative.');
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const item = id ? ((await this.findRecord(tx, actor, reach, 'plan', id)) as Plan) : null;
      if (item && planStatus(item) !== 'Open') {
        throw RuleException.conflict(`A ${planStatus(item).toLowerCase()} plan cannot be changed.`);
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

      const producer = await this.producerOf(tx, actor, reach, input, item);
      const { member } = producer;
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
        // A plan without its own dates follows its season: it closes after its last month.
        start: input.start ? toDay(input.start) : season.from,
        end: input.end ? toDay(input.end) : season.to,
        landOwner: input.landOwner,
        ...producer,
        unitPrice: Number(input.details['unitPrice']) || 0,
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
          data: { ...fields, status: 'Open', reason: '', ...touched(actor) },
        });
        await this.log(tx, actor, row, `Updated production plan ${row.id}`, summary);
        return { message: 'Plan updated.', plan: this.planDto(row) };
      }
      const row = await tx.plan.create({ data: { ...created(actor, await nextRef(tx, 'PP')), ...fields, status: 'Open' } });
      await this.log(tx, actor, row, `Recorded production plan ${row.id}`, summary);
      return { message: `Plan recorded. It is open until the end of ${monthOf(row.end)}; its harvest is recorded then.`, plan: this.planDto(row) };
    });
  }

  /**
   * Whose plan it is: the cooperative itself on its own land (staff only), the
   * active member with the Member ID given, else the producer named.
   */
  private async producerOf(tx: Tx, actor: Actor, reach: Reach, input: SavePlanDto, item: Plan | null) {
    const text = (key: string) => String(input.details[key] ?? '').trim();
    this.planningDates(input, text('plannedOn'), text('expectedHarvest'));
    if (input.landOwner === 'Cooperative') {
      if (reach === 'own') throw RuleException.forbidden("Only the cooperative's staff record its own plans.");
      const own = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId }, select: { name: true, ref: true } });
      const cooperativeRef = text('cooperativeRef');
      if (cooperativeRef && cooperativeRef !== own.ref) {
        throw new RuleException('Check the highlighted fields.', { cooperativeRef: "This is not your cooperative's reference number." });
      }
      return { member: own.name, memberNumber: '', cooperativeRef };
    }
    const memberNumber = text('memberNumber').toUpperCase();
    if (!memberNumber) {
      const member = item?.landOwner === 'Member' ? item.member : reach === 'own' || !input.member ? actor.name : input.member;
      return { member, memberNumber: item?.memberNumber ?? '', cooperativeRef: '' };
    }
    const found = await tx.member.findFirst({ where: { id: memberNumber, cooperativeId: actor.cooperativeId } });
    if (!found || found.status !== 'Active') {
      throw new RuleException('Check the highlighted fields.', { memberNumber: 'No active member with this ID in your cooperative.' });
    }
    if (reach === 'own' && found.name !== actor.name) throw RuleException.forbidden('You can only plan your own land.');
    if (item?.landOwner === 'Member' && item.member !== found.name) {
      throw new RuleException(`This plan belongs to ${item.member}.`, { memberNumber: "Another producer's number." });
    }
    return { member: found.name, memberNumber, cooperativeRef: '' };
  }

  /** The date of planning and the expected harvest, when the plan has them. */
  private planningDates(input: SavePlanDto, plannedOn: string, expectedHarvest: string) {
    const fields: Record<string, string> = {};
    if (plannedOn && !isDay(plannedOn)) fields['plannedOn'] = 'Choose the date of planning.';
    else if (plannedOn > kigaliToday()) fields['plannedOn'] = 'The date cannot be in the future.';
    if (expectedHarvest && !isDay(expectedHarvest)) fields['expectedHarvest'] = 'Choose the expected harvest date.';
    else if (expectedHarvest && expectedHarvest < plannedOn) fields['expectedHarvest'] = 'The harvest comes after the date of planning.';
    else if (expectedHarvest && input.start && expectedHarvest.slice(0, 7) < input.start.slice(0, 7)) {
      fields['expectedHarvest'] = "The harvest cannot be before the plan's first month.";
    }
    if (Object.keys(fields).length) throw new RuleException('Check the highlighted fields.', fields);
  }

  /** Closes an open plan before its last month, so its harvest can be recorded. */
  async closePlan(id: string, reason: string) {
    const actor = await this.actors.authorize('production.plan.update');
    return this.db.$transaction(async (tx) => {
      const item = (await this.findRecord(tx, actor, reachOf(actor), 'plan', id)) as Plan;
      if (planStatus(item) !== 'Open') throw RuleException.conflict(`This plan is already ${planStatus(item).toLowerCase()}.`);
      const row = await tx.plan.update({
        where: { id },
        data: { status: 'Closed', closedAt: new Date(), closedBy: actor.name, closeReason: reason, ...touched(actor) },
      });
      await this.log(tx, actor, row, `Closed production plan ${row.id} before its last month`, `${row.member} · ${row.product} · Reason: ${reason}`);
      if (row.member !== actor.name) {
        await this.notices.toPerson(tx, row.cooperativeId, row.member, {
          kind: 'update',
          title: `Your plan ${row.id} is closed`,
          detail: `${row.product}, ${row.season}. You can record its harvest now. Reason: ${reason}`,
          about: row.id,
          href: HREF.harvest,
        });
      }
      return { message: 'Plan closed. Its harvest can be recorded now.', plan: this.planDto(row) };
    });
  }

  /**
   * Writes down the plans whose last month is over as closed and tells their
   * producers (nightly job). Reads and harvests work it out themselves, so a
   * missed night changes nothing for them.
   */
  async closeDuePlans(): Promise<number> {
    const due = { status: 'Open', end: { lt: toDay(monthStart(kigaliToday())) } };
    return this.db.$transaction(async (tx) => {
      const plans = await tx.plan.updateManyAndReturn({
        where: due,
        data: { status: 'Closed', closedAt: new Date(), closedBy: CLOSED_BY_SYSTEM, updatedBy: CLOSED_BY_SYSTEM },
        select: { id: true, cooperativeId: true, member: true },
      });
      const byCooperative = new Map<string, typeof plans>();
      for (const plan of plans) byCooperative.set(plan.cooperativeId, [...(byCooperative.get(plan.cooperativeId) ?? []), plan]);
      for (const [cooperativeId, list] of byCooperative) {
        await this.audit.record(
          {
            actor: CLOSED_BY_SYSTEM,
            action: `Closed ${list.length} production plan${list.length === 1 ? '' : 's'} after the last month`,
            module: MODULE,
            cooperativeId,
            detail: list.map((plan) => plan.id).join(', '),
          },
          tx,
        );
        await this.notices.toPeople(
          tx,
          cooperativeId,
          list.map((plan) => plan.member),
          {
            kind: 'update',
            title: 'Your production plan is closed',
            detail: 'Its last month is over. Record what you harvested.',
            href: HREF.harvest,
          },
        );
      }
      return plans.length;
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
  async clusterOf(db: Db, cooperativeId: string, valueChain: string) {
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
   * Records a batch of a closed plan (or its whole harvest at once), or
   * changes one in progress or returned. The batches of a plan together cover
   * at most its land. The harvest is complete when they cover all of it, when
   * it was harvested at once, or when the producer says so: every batch then
   * goes for validation, none changes any more and the plan takes no new one.
   */
  async saveHarvest(id: string | null, input: SaveHarvestDto) {
    const actor = await this.actors.authorize(id ? 'production.harvest.update' : 'production.harvest.record');
    const once = input.mode === 'Once';
    if (input.complete || once) await this.actors.authorize('production.harvest.complete');
    if (!actor.cooperativeId) throw RuleException.forbidden('Harvests belong to a cooperative.');
    if (input.date > kigaliToday()) throw new RuleException('A harvest cannot be in the future.', { date: 'Future date.' });
    const reach = reachOf(actor);
    const canComplete = input.complete || once || (await this.actors.can('production.harvest.complete'));
    return this.db.$transaction(async (tx) => {
      const existing = id ? ((await this.findRecord(tx, actor, reach, 'harvest', id)) as Harvest) : null;
      if (existing && ['Validated', 'Cancelled', 'Pending validation'].includes(existing.status)) {
        throw RuleException.conflict(LOCKED[existing.status] ?? 'This harvest is cancelled.');
      }
      const plan = await tx.plan.findFirst({ where: { id: input.planId, cooperativeId: actor.cooperativeId } });
      if (!plan) throw new RuleException('Choose a closed production plan.', { planId: 'Required.' });
      const state = planStatus(plan);
      if (state !== 'Closed') {
        throw RuleException.conflict(
          state === 'Open'
            ? 'This plan is still open. Its harvest is recorded once the plan is closed (after its last month).'
            : 'This plan was cancelled.',
          { planId: 'Choose a closed production plan.' },
        );
      }
      const member = existing?.member ?? (reach === 'own' ? actor.name : input.member || plan.member);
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
      const area = round2(once ? plan.area : input.area);
      if (area > left) {
        throw new RuleException(`Plan ${plan.id} covers ${ha(plan.area)}; ${ha(before)} are already harvested.`, {
          area: `Only ${ha(left)} of the plan are left to harvest.`,
        });
      }
      const covered = round2(before + area);
      const reached = covered >= round2(plan.area);
      // A corrected batch of a complete harvest goes straight back for validation.
      const complete = input.complete || once || Boolean(done) || (reached && canComplete);
      const kept = this.keptBack(input, existing, plan, await this.cooperativeName(tx, actor.cooperativeId));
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
        mode: input.mode ?? (area >= round2(plan.area) && !others.length ? 'Once' : 'Batches'),
        ...kept,
        ...(existing && reservedOf(existing) === reservedOf(kept) ? {} : { reservedBy: actor.name, reservedAt: new Date() }),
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
        complete ? `${what} and completed the harvest of plan ${plan.id}${input.complete || once || done ? '' : ' (planned land reached)'}` : `${what} (batch in progress)`,
        `${row.member} · ${row.product} · batch ${row.batch} · ${ha(area)} · net ${kg(row.net)} · ${covered} of ${plan.area} ha${sent ? ` · ${sent} earlier batch${sent === 1 ? '' : 'es'} sent for validation` : ''}`,
      );
      if (complete) {
        await this.notices.toHolders(
          tx,
          row.cooperativeId,
          'production.harvest.validate',
          {
            kind: 'update',
            title: `The harvest of plan ${plan.id} waits for validation`,
            detail: `${row.member} · ${row.product} · ${kg(row.net)}`,
            about: row.id,
            href: HREF.harvest,
          },
          { except: actor.name },
        );
      }
      const message = !complete
        ? existing
          ? `Harvest updated. ${ha(round2(plan.area - covered))} of the plan are left to harvest.`
          : `Harvest batch recorded. ${ha(round2(plan.area - covered))} of the plan are left to harvest.`
        : input.complete || once || done
          ? 'Harvest complete. It waits for validation.'
          : 'The planned land is fully harvested: the harvest is complete and waits for validation.';
      return { message, harvest: this.harvestDto(row) };
    });
  }

  /** What a harvest keeps back when it is saved: never more than what is left after the damage. */
  private keptBack(input: SaveHarvestDto, existing: Harvest | null, plan: Plan, cooperative: string) {
    const reservedFood = round2(input.reservedFood ?? existing?.reservedFood ?? 0);
    const reservedSeeds = round2(input.reservedSeeds ?? existing?.reservedSeeds ?? 0);
    const reservedCooperative = existing?.reservedCooperative ?? 0;
    const total = round2(reservedFood + reservedSeeds + reservedCooperative);
    const net = round2(input.quantity - input.loss);
    if (total > net) {
      throw new RuleException(`The net harvest is ${kg(net)}: no more than that can be kept back.`, {
        reservedFood: `${kg(total)} in all: at most ${kg(net)}.`,
      });
    }
    if (total && plan.landOwner === 'Cooperative' && plan.member !== cooperative) {
      throw new RuleException("This harvest is on the cooperative's land: its yield belongs to the cooperative.");
    }
    return { reservedFood, reservedSeeds, reservedCooperative };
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
      if (plan?.landOwner === 'Cooperative' && item.member !== (await this.cooperativeName(tx, item.cooperativeId))) {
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

  /**
   * Records or corrects a sale of a validated harvest or of an approved
   * contribution: at most what is left of it, and never more than the
   * producer's stock. The Supervisory Committee verifies it, then the Board
   * approves it; a change starts both again.
   */
  async saveSale(id: string | null, input: SaveSaleDto) {
    const actor = await this.actors.authorize(id ? 'production.sale.update' : 'production.sale.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Sales belong to a cooperative.');
    if (input.date > kigaliToday()) throw new RuleException('A sale cannot be in the future.', { date: 'Future date.' });
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const existing = id ? ((await this.findRecord(tx, actor, reach, 'sale', id)) as Sale) : null;
      if (existing && existing.status !== 'Pending validation' && existing.status !== 'Returned') {
        throw RuleException.conflict(`A ${existing.status === 'Validated' ? 'approved' : existing.status.toLowerCase()} sale cannot be changed.`);
      }
      const source = await this.saleSource(tx, actor, input, existing);
      const member = source?.member ?? existing!.member;
      if (existing && existing.member !== member) throw new RuleException(`This sale is ${existing.member}'s.`, { harvestId: "Another producer's harvest." });
      if (reach === 'own' && member !== actor.name) throw RuleException.forbidden('You can only record your own sales.');
      if (input.member && input.member !== member) throw new RuleException(`What is sold belongs to ${member}.`, { member: `Choose ${member}.` });
      if (source && source.productId !== input.productId) throw new RuleException('Choose the product of what is sold.', { productId: `It is ${source.product}.` });
      if (source && input.date < source.date) throw new RuleException('The sale cannot be before the harvest.', { date: `From ${source.date}.` });
      const product = await tx.product.findFirst({ where: { id: input.productId, cooperativeId: actor.cooperativeId } });
      if (!product) throw new RuleException('Choose the product.', { productId: 'Required.' });

      // One producer's stock at a time, so two sales cannot both spend it.
      await lockKey(tx, `stock:${actor.cooperativeId}:${member}:${product.id}`);
      const left = await this.leftToSell(tx, source, { cooperativeId: actor.cooperativeId, member, productId: product.id }, existing?.id);
      if (input.quantity > left) {
        throw new RuleException(`Only ${kg(left)} of ${product.name} are left to sell: a sale cannot be larger.`, { quantity: `At most ${kg(left)}.` });
      }
      const amount = Math.round(input.quantity * input.price);
      const fields = {
        productId: product.id,
        product: product.name,
        harvestId: input.harvestId,
        contributionId: input.contributionId,
        date: toDay(input.date),
        buyer: input.buyer,
        buyerPhone: input.buyerPhone,
        buyerLocation: input.buyerLocation,
        quantity: input.quantity,
        price: input.price,
        amount,
        ...this.payment(input, amount),
        ...UNCONFIRMED,
        status: 'Pending validation',
        verifiedBy: '',
        reason: '',
      };
      const detail = (row: Sale) =>
        `${row.member} · ${kg(row.quantity)} ${row.product} to ${row.buyer} · ${rwf(num(row.amount))} · ${row.paymentStatus}${num(row.amountPaid) && row.paymentStatus !== 'Paid' ? ` (${rwf(num(row.amountPaid))} received)` : ''}`;
      const row = existing
        ? await tx.sale.update({ where: { id: existing.id }, data: { ...fields, ...touched(actor) } })
        : await tx.sale.create({ data: { ...created(actor, await nextRef(tx, 'SL')), member, ...fields } });
      await this.log(tx, actor, row, `${existing ? 'Updated' : 'Recorded'} sale ${row.id}`, detail(row));
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'production.sale.verify',
        { kind: 'update', title: `Sale ${row.id} waits to be verified`, detail: detail(row), about: row.id, href: HREF.sale },
        { except: actor.name },
      );
      return { message: `Sale ${existing ? 'updated' : 'recorded'}. The Supervisory Committee verifies it, then the Board approves it.`, sale: this.saleDto(row) };
    });
  }

  /**
   * The harvest or the contribution a sale sells from; null for a sale
   * recorded before it was asked, which keeps its producer.
   */
  private async saleSource(tx: Tx, actor: Actor, input: Pick<SaveSaleDto, 'harvestId' | 'contributionId'>, existing: Sale | null) {
    const { harvestId, contributionId } = input;
    const where = { cooperativeId: actor.cooperativeId };
    if (harvestId) {
      const harvest = await tx.harvest.findFirst({ where: { id: harvestId, ...where } });
      if (!harvest || harvest.status !== 'Validated') {
        throw new RuleException('Choose a harvest that is complete and validated.', { harvestId: harvest ? 'Not validated yet.' : 'Required.' });
      }
      return {
        key: 'harvestId' as const,
        id: harvestId,
        member: harvest.member,
        productId: harvest.productId,
        product: harvest.product,
        date: day(harvest.date),
        forSale: round2(Math.max(0, harvest.net - reservedOf(harvest))),
      };
    }
    if (contributionId) {
      const item = await tx.productionContribution.findFirst({ where: { id: contributionId, ...where } });
      if (!item || item.status !== 'Approved') {
        throw new RuleException('Choose an approved contribution.', { contributionId: item ? 'Not approved yet.' : 'Required.' });
      }
      return {
        key: 'contributionId' as const,
        id: contributionId,
        member: item.member,
        productId: item.productId,
        product: item.product,
        date: day(item.date),
        forSale: item.quantity,
      };
    }
    if (existing && !existing.harvestId && !existing.contributionId) return null;
    throw new RuleException('Choose the harvest or the contribution that is sold.', { harvestId: 'Choose what is sold.' });
  }

  /** What may still be sold, kg: what is left of the harvest or contribution, and of the producer's stock. */
  private async leftToSell(
    tx: Tx,
    source: Awaited<ReturnType<RecordsService['saleSource']>>,
    of: { cooperativeId: string; member: string; productId: string },
    except = '',
  ) {
    const limits: number[] = [];
    if (source) {
      const sold = await tx.sale.aggregate({
        where: {
          cooperativeId: of.cooperativeId,
          status: { not: 'Cancelled' },
          ...(source.key === 'harvestId' ? { harvestId: source.id } : { contributionId: source.id }),
          ...(except ? { id: { not: except } } : {}),
        },
        _sum: { quantity: true },
      });
      limits.push(source.forSale - (sold._sum.quantity ?? 0));
    }
    // A contribution has its own quantity; a harvest is part of the producer's stock.
    if (source?.key !== 'contributionId') limits.push(await this.stockOf(tx, of.cooperativeId, of.member, of.productId, except));
    return round2(Math.max(0, Math.min(...limits)));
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
      // A payment that changed is confirmed again.
      const row = await tx.sale.update({ where: { id }, data: { ...payment, ...UNCONFIRMED, ...touched(actor) } });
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

  /**
   * The accountant or cashier confirms that the money of a sale came in, or
   * sends it back: never whoever recorded or sold it. A validated sale keeps
   * its place; only its payment is corrected.
   */
  async verifyPayment(id: string, input: VerifySalePaymentDto) {
    const actor = await this.actors.authorize('production.sale.verify-payment');
    if (input.decision === 'return' && input.comment.length < 5) {
      throw new RuleException('Say what must be corrected.', { comment: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const item = (await this.findRecord(tx, actor, 'all', 'sale', id)) as Sale;
      if (item.status === 'Cancelled') throw RuleException.conflict('This sale is cancelled.');
      if ([item.member, item.createdBy].includes(actor.name)) {
        throw RuleException.forbidden('Somebody else confirms the payment of a sale you recorded.');
      }
      const { amountPaid } = this.saleDto(item);
      const confirm = input.decision === 'confirmed';
      if (confirm && !(amountPaid > 0)) throw RuleException.conflict('No payment is recorded on this sale yet.');
      if (confirm && round2(input.amountReceived) !== amountPaid) {
        throw new RuleException(`The sale says ${rwf(amountPaid)} were paid. Return it when another amount came in.`, {
          amountReceived: `Recorded: ${rwf(amountPaid)}.`,
        });
      }
      const row = await tx.sale.update({
        where: { id },
        data: confirm
          ? { paymentVerifiedBy: actor.name, paymentVerifiedAt: new Date(), paymentNote: input.comment, ...touched(actor) }
          : {
              ...UNCONFIRMED,
              paymentNote: input.comment,
              ...(item.status === 'Pending validation' ? { status: 'Returned', reason: input.comment, verifiedBy: '' } : {}),
              ...touched(actor),
            },
      });
      await this.log(
        tx,
        actor,
        row,
        `${confirm ? 'Confirmed' : 'Returned'} the payment of sale ${row.id}`,
        `${row.member} · recorded ${rwf(amountPaid)} · received ${rwf(input.amountReceived)}${input.comment ? ` · ${input.comment}` : ''}`,
      );
      if (!confirm) {
        await this.tellProducer(tx, actor, row, `The payment of your sale ${row.id} must be corrected`, `${row.product} to ${row.buyer}. ${input.comment}`, HREF.sale);
      }
      return { message: confirm ? 'Payment confirmed.' : 'Sale sent back to correct its payment.', sale: this.saleDto(row) };
    });
  }

  /** The Supervisory Committee verifies a sale before the Board approves it. */
  async verifySale(id: string) {
    const actor = await this.actors.authorize('production.sale.verify');
    return this.db.$transaction(async (tx) => {
      const item = (await this.findRecord(tx, actor, 'all', 'sale', id)) as Sale;
      if (item.status !== 'Pending validation') throw RuleException.conflict(`This sale is ${item.status.toLowerCase()}: it is not waiting to be verified.`);
      if (item.verifiedBy) throw RuleException.conflict(`${item.verifiedBy} has verified this sale.`);
      if (item.member === actor.name) throw RuleException.forbidden('Somebody else verifies your own sale.');
      const row = await tx.sale.update({ where: { id }, data: { verifiedBy: actor.name, ...touched(actor) } });
      const detail = `${row.member} · ${kg(row.quantity)} ${row.product} to ${row.buyer} · ${rwf(num(row.amount))}`;
      await this.log(tx, actor, row, `Verified sale ${row.id}`, `${detail}${capacity(actor)}`);
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'production.sale.validate',
        { kind: 'update', title: `Sale ${row.id} waits for your approval`, detail, about: row.id, href: HREF.sale },
        { except: actor.name },
      );
      return { message: 'Sale verified. The Board approves it.', sale: this.saleDto(row) };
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

  // ── Cancel and validate ──────────────────────────────────────────────

  async cancel(kind: RecordKind, id: string, reason: string) {
    const actor = await this.actors.authorize(`${KEY[kind]}.cancel`);
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const item = await this.findRecord(tx, actor, reach, kind, id);
      const refused = this.cancelRefusal(kind, item);
      if (refused) throw RuleException.conflict(refused);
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

  /** Only open plans, harvests not complete yet and sales not approved yet are cancelled. */
  private cancelRefusal(kind: RecordKind, item: Plan | Harvest | Sale) {
    if (item.status === 'Cancelled') return `This ${LABEL[kind].toLowerCase()} is already cancelled.`;
    if (kind === 'plan') return planStatus(item as Plan) === 'Open' ? '' : 'A closed plan cannot be cancelled.';
    if (kind === 'harvest') return LOCKED[item.status] ?? '';
    return item.status === 'Validated' ? 'An approved sale cannot be cancelled.' : '';
  }

  /**
   * The Chairperson (or Vice-Chair) validates or returns a harvest, and
   * approves or returns a sale the Supervisory Committee has verified; never
   * their own. Approving a sale fixes its taxes from the quantity sold.
   */
  async review(kind: 'harvest' | 'sale', id: string, input: ReviewRecordDto) {
    const actor = await this.actors.authorize(`${KEY[kind]}.validate`);
    const accept = input.decision === 'validate';
    if (!accept && input.reason.length < 5) {
      throw new RuleException('Say what must be corrected.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const item = (await this.findRecord(tx, actor, 'all', kind, id)) as Harvest | Sale;
      if (item.status !== 'Pending validation') {
        throw RuleException.conflict(`Only a ${LABEL[kind].toLowerCase()} waiting for validation can be reviewed.`);
      }
      if (item.member === actor.name) {
        throw RuleException.forbidden(`You cannot validate your own ${LABEL[kind].toLowerCase()}. The Vice-Chairperson does.`);
      }
      const reviewed = {
        status: accept ? 'Validated' : 'Returned',
        reason: accept ? '' : input.reason,
        reviewedBy: actor.name,
        ...touched(actor),
      };
      const row =
        kind === 'harvest'
          ? await tx.harvest.update({ where: { id }, data: reviewed })
          : await tx.sale.update({ where: { id }, data: { ...reviewed, ...(await this.approval(tx, item as Sale, accept)) } });
      const word = !accept ? 'Returned' : kind === 'sale' ? 'Approved' : 'Validated';
      await this.log(
        tx,
        actor,
        row,
        `${word} ${LABEL[kind].toLowerCase()} ${row.id} of ${row.member}`,
        `${accept ? '' : `Reason: ${input.reason}`}${capacity(actor)}`,
      );
      await this.tellProducer(
        tx,
        actor,
        row,
        `Your ${LABEL[kind].toLowerCase()} ${row.id} is ${word.toLowerCase()}`,
        accept ? (kind === 'sale' ? `${row.product}: its receipt is ready.` : `${row.product}: what you did not keep can be sold.`) : `${row.product}. Correct it: ${input.reason}`,
        HREF[kind],
      );
      return {
        message: accept ? `${LABEL[kind]} ${word.toLowerCase()}.` : `${LABEL[kind]} returned for correction.`,
        record: this.dto(kind, row),
      };
    });
  }

  /** What changes on a sale when the Board decides: its taxes, or the checks it goes through again. */
  private async approval(tx: Tx, sale: Sale, accept: boolean) {
    if (!sale.verifiedBy) throw RuleException.conflict('The Supervisory Committee verifies this sale before the Board decides.');
    if (!accept) return { verifiedBy: '' };
    await lockKey(tx, `stock:${sale.cooperativeId}:${sale.member}:${sale.productId}`);
    if (!sale.contributionId && sale.quantity > (await this.stockOf(tx, sale.cooperativeId, sale.member, sale.productId, sale.id))) {
      throw RuleException.conflict('The producer no longer has this quantity in stock.');
    }
    const types = await tx.saleTaxType.findMany({ where: { status: 'Active' }, orderBy: { name: 'asc' } });
    return {
      taxes: taxesOf(
        { quantity: sale.quantity, amount: num(sale.amount) },
        types.map((type) => ({ name: type.name, basis: type.basis, rate: num(type.rate) })),
      ),
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** Whose records of this kind the actor reaches (for the market and reports too). */
  reachOf(actor: Actor): Reach {
    return reachOf(actor);
  }

  private dto(kind: RecordKind, row: Plan | Harvest | Sale) {
    return kind === 'plan' ? this.planDto(row as Plan) : kind === 'harvest' ? this.harvestDto(row as Harvest) : this.saleDto(row as Sale);
  }

  /** Whether the actor reads every member's records of this kind: both committees, staff and oversight. */
  async seesAll(kind: RecordKind, actor: Actor) {
    if (actor.scope === 'all' || !actor.cooperativeId) return true;
    for (const step of ['details', 'validate']) if (await this.actors.can(`${KEY[kind]}.${step}`)) return true;
    const levels = ['view', 'record', 'update'].map((step) => this.actors.levelOf(`${KEY[kind]}.${step}`));
    return levels.includes('all') || (levels.includes('yes') && actor.group === 'Cooperative staff');
  }

  /** Whose records a report may show: members' (all), one's own, or only totals (none: DCO and BDE). */
  async reportReach(kind: RecordKind, actor: Actor): Promise<Reach | 'none'> {
    for (const key of READS[kind]) if (await this.actors.can(key)) return (await this.seesAll(kind, actor)) ? 'all' : 'own';
    return 'none';
  }

  private async cooperativeName(db: Db, id: string) {
    return (await db.cooperative.findUnique({ where: { id }, select: { name: true } }))?.name ?? '';
  }

  private async tellProducer(tx: Tx, actor: Actor, row: { id: string; cooperativeId: string; member: string; createdBy: string }, title: string, detail: string, href: string) {
    await this.notices.toPeople(
      tx,
      row.cooperativeId,
      [row.member, row.createdBy],
      { kind: 'update', title, detail, about: row.id, href },
      { except: actor.name },
    );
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
