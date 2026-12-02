import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextRef, nextValue, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, today, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { Harvest, Plan, Product, Sale } from '../generated/prisma/client.js';
import { CoopChainsService } from './coop-chains.service.js';
import { SeasonsService } from './seasons.service.js';
import type { SaveProductDto } from './dto/catalogue.dto.js';
import type { RecordKind, ReviewRecordDto, SaveHarvestDto, SavePlanDto, SaveSaleDto } from './dto/records.dto.js';

const MODULE = 'Production';
const KEY: Record<RecordKind, string> = { plan: 'production.plan', harvest: 'production.harvest', sale: 'production.sale' };
const LABEL: Record<RecordKind, string> = { plan: 'Plan', harvest: 'Harvest', sale: 'Sale' };
const TABLE = { plan: 'Plan', harvest: 'Harvest', sale: 'Sale' } as const;

/** "own": only the actor's own records; "all": any producer of the cooperative. */
type Reach = 'own' | 'all';

/** Whose records the role reaches: everyone's with "all" (or staff with "yes"), else its own. */
const reachOf = (actor: Actor): Reach =>
  actor.level === 'all' || (actor.level === 'yes' && actor.group === 'Cooperative staff') ? 'all' : 'own';

const kg = (value: number) => `${value.toLocaleString('en-US')} kg`;

/**
 * Production records: the cooperative's products, members' production
 * plans, harvests and sales. Members act on their own records unless their
 * role covers everyone's, validated records are final, nobody validates
 * their own record, and a producer cannot sell more than their validated harvest.
 */
@Injectable()
export class RecordsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly seasons: SeasonsService,
    private readonly chains: CoopChainsService,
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

  planDto(row: Plan, harvested = 0) {
    return {
      ...meta(row),
      member: row.member,
      season: row.season,
      productId: row.productId,
      product: row.product,
      valueChain: row.valueChain,
      area: row.area,
      planned: row.planned,
      harvested,
      status: row.status as 'Pending validation' | 'Validated' | 'Returned' | 'Cancelled',
      reviewedBy: row.reviewedBy,
      reason: row.reason,
    };
  }

  harvestDto(row: Harvest) {
    return {
      ...meta(row),
      member: row.member,
      planId: row.planId,
      productId: row.productId,
      product: row.product,
      date: day(row.date),
      batch: row.batch,
      grade: row.grade,
      quantity: row.quantity,
      loss: row.loss,
      net: row.net,
      status: row.status as 'In progress' | 'Pending validation' | 'Validated' | 'Returned' | 'Cancelled',
      reviewedBy: row.reviewedBy,
      reason: row.reason,
    };
  }

  saleDto(row: Sale) {
    return {
      ...meta(row),
      member: row.member,
      productId: row.productId,
      product: row.product,
      date: day(row.date),
      buyer: row.buyer,
      quantity: row.quantity,
      price: num(row.price),
      amount: num(row.amount),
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
    const harvested = await this.db.harvest.groupBy({
      by: ['planId'],
      where: { planId: { in: rows.map((row) => row.id) }, status: 'Validated' },
      _sum: { net: true },
    });
    const byPlan = new Map(harvested.map((row) => [row.planId, row._sum.net ?? 0]));
    return rows.map((row) => this.planDto(row, byPlan.get(row.id) ?? 0));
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

  /** A producer's stock: validated net harvest minus sales not cancelled (kg). */
  async stockOf(db: Db, cooperativeId: string, member: string, productId: string, except = '') {
    const [harvested, sold] = await Promise.all([
      db.harvest.aggregate({ where: { cooperativeId, member, productId, status: 'Validated' }, _sum: { net: true } }),
      db.sale.aggregate({
        where: { cooperativeId, member, productId, status: { not: 'Cancelled' }, ...(except ? { id: { not: except } } : {}) },
        _sum: { quantity: true },
      }),
    ]);
    return round2((harvested._sum.net ?? 0) - (sold._sum.quantity ?? 0));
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

  async savePlan(id: string | null, input: SavePlanDto) {
    const actor = await this.actors.authorize(id ? 'production.plan.update' : 'production.plan.create');
    if (!actor.cooperativeId) throw RuleException.forbidden('Plans belong to a cooperative.');
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: input.productId, cooperativeId: actor.cooperativeId, status: 'Active' } });
      if (!product) throw new RuleException('Choose an active product.', { productId: 'Required.' });
      if (!(await this.seasons.openNames(tx)).includes(input.season)) {
        throw new RuleException('Choose an open season.', { season: 'Closed.' });
      }
      const fields = {
        season: input.season,
        productId: product.id,
        product: product.name,
        valueChain: product.valueChain,
        area: input.area,
        planned: input.planned,
      };
      if (id) {
        const item = await this.findRecord(tx, actor, reach, 'plan', id);
        if (item.status === 'Validated' || item.status === 'Cancelled') {
          throw new RuleException(`A ${item.status.toLowerCase()} plan cannot be changed.`);
        }
        const row = await tx.plan.update({
          where: { id },
          data: { ...fields, status: 'Pending validation', reason: '', ...touched(actor) },
        });
        await this.log(tx, actor, row, `Updated production plan ${row.id}`, `${row.member} · ${row.product} · ${row.season} · ${kg(row.planned)}`);
        return { message: 'Plan updated. It waits for validation again.', plan: this.planDto(row) };
      }
      const member = reach === 'own' || !input.member ? actor.name : input.member;
      await lockKey(tx, `plan:${actor.cooperativeId}:${member}:${input.season}:${product.id}`);
      if (await tx.plan.findFirst({ where: { cooperativeId: actor.cooperativeId, member, season: input.season, productId: product.id, status: { not: 'Cancelled' } } })) {
        throw RuleException.conflict(`${member} already has a plan for ${product.name} in ${input.season}.`);
      }
      const row = await tx.plan.create({
        data: { ...created(actor, await nextRef(tx, 'PP')), member, ...fields, status: 'Pending validation' },
      });
      await this.log(tx, actor, row, `Recorded production plan ${row.id}`, `${row.member} · ${row.product} · ${row.season} · ${kg(row.planned)}`);
      return { message: 'Plan recorded. The Chairperson validates it.', plan: this.planDto(row) };
    });
  }

  // ── Harvests ─────────────────────────────────────────────────────────

  async saveHarvest(id: string | null, input: SaveHarvestDto) {
    const actor = await this.actors.authorize(id ? 'production.harvest.update' : 'production.harvest.record');
    if (input.complete) await this.actors.authorize('production.harvest.complete');
    if (!actor.cooperativeId) throw RuleException.forbidden('Harvests belong to a cooperative.');
    if (input.date > today()) throw new RuleException('A harvest cannot be in the future.', { date: 'Future date.' });
    const reach = reachOf(actor);
    return this.db.$transaction(async (tx) => {
      const plan = await tx.plan.findFirst({ where: { id: input.planId, cooperativeId: actor.cooperativeId } });
      if (!plan || plan.status !== 'Validated') {
        throw new RuleException('Choose a validated production plan.', { planId: 'Required.' });
      }
      const fields = {
        planId: plan.id,
        productId: plan.productId,
        product: plan.product,
        date: toDay(input.date),
        batch: input.batch,
        grade: input.grade,
        quantity: input.quantity,
        loss: input.loss,
        net: round2(input.quantity - input.loss),
        status: input.complete ? 'Pending validation' : 'In progress',
        reason: '',
      };
      if (id) {
        const item = await this.findRecord(tx, actor, reach, 'harvest', id);
        if (['Validated', 'Cancelled', 'Pending validation'].includes(item.status)) {
          throw new RuleException(`A harvest that is ${item.status.toLowerCase()} cannot be changed.`);
        }
        if (plan.member !== item.member) throw new RuleException('Choose a plan of the same producer.', { planId: 'Another producer.' });
        const row = await tx.harvest.update({ where: { id }, data: { ...fields, ...touched(actor) } });
        await this.log(tx, actor, row, `Updated harvest ${row.id}${input.complete ? ' and marked it complete' : ''}`, `${row.member} · ${row.product} · batch ${row.batch} · net ${kg(row.net)}`);
        return { message: input.complete ? 'Harvest complete. It waits for validation.' : 'Harvest updated.', harvest: this.harvestDto(row) };
      }
      const member = reach === 'own' || !input.member ? actor.name : input.member;
      if (plan.member !== member) {
        throw new RuleException(`The plan belongs to ${plan.member}.`, { planId: "Another producer's plan." });
      }
      const row = await tx.harvest.create({ data: { ...created(actor, await nextRef(tx, 'HV')), member, ...fields } });
      await this.log(tx, actor, row, `Recorded harvest ${row.id}${input.complete ? ' (complete)' : ' (batch in progress)'}`, `${row.member} · ${row.product} · batch ${row.batch} · net ${kg(row.net)}`);
      return { message: input.complete ? 'Harvest recorded and sent for validation.' : 'Harvest batch recorded.', harvest: this.harvestDto(row) };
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
      const existing = id ? await this.findRecord(tx, actor, reach, 'sale', id) : null;
      if (existing && existing.status !== 'Pending validation' && existing.status !== 'Returned') {
        throw new RuleException(`A ${existing.status.toLowerCase()} sale cannot be changed.`);
      }
      const member = existing?.member ?? (reach === 'own' || !input.member ? actor.name : input.member);
      // One producer's stock at a time, so two sales cannot both spend it.
      await lockKey(tx, `stock:${actor.cooperativeId}:${member}:${product.id}`);
      const stock = await this.stockOf(tx, actor.cooperativeId, member, product.id, existing?.id);
      if (input.quantity > stock) {
        throw new RuleException(`${member} has ${kg(stock)} of validated ${product.name} in stock: a sale cannot be larger.`, {
          quantity: `At most ${kg(stock)}.`,
        });
      }
      const fields = {
        productId: product.id,
        product: product.name,
        date: toDay(input.date),
        buyer: input.buyer,
        quantity: input.quantity,
        price: input.price,
        amount: Math.round(input.quantity * input.price),
        payment: input.payment,
        status: 'Pending validation',
        reason: '',
      };
      if (existing) {
        const row = await tx.sale.update({ where: { id: existing.id }, data: { ...fields, ...touched(actor) } });
        await this.log(tx, actor, row, `Updated sale ${row.id}`, `${row.member} · ${kg(row.quantity)} ${row.product} to ${row.buyer} · ${rwf(num(row.amount))}`);
        return { message: 'Sale updated. It waits for validation.', sale: this.saleDto(row) };
      }
      const row = await tx.sale.create({ data: { ...created(actor, await nextRef(tx, 'SL')), member, ...fields } });
      await this.log(tx, actor, row, `Recorded sale ${row.id}`, `${row.member} · ${kg(row.quantity)} ${row.product} to ${row.buyer} · ${rwf(num(row.amount))}`);
      return { message: 'Sale recorded. It waits for validation.', sale: this.saleDto(row) };
    });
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

  private dto(kind: RecordKind, row: Plan | Harvest | Sale) {
    return kind === 'plan' ? this.planDto(row as Plan) : kind === 'harvest' ? this.harvestDto(row as Harvest) : this.saleDto(row as Sale);
  }

  private async seesAll(kind: 'harvest' | 'sale', actor: Actor) {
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
