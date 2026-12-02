import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, nextValue, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { addMonths, day, iso, today, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { Asset, Depreciation, Liability, LoanInstallment, Prisma } from '../generated/prisma/client.js';
import type { GeneratePlanDto, PayInstallmentDto, SaveAssetDto, SaveLiabilityDto } from './dto/assets.dto.js';

const MODULE = 'Assets and liabilities';
type AssetRow = Asset & { depreciation: Depreciation[] };
type LiabilityRow = Liability & { installments: LoanInstallment[] };

const bookValue = (row: AssetRow) => round2(num(row.cost) - row.depreciation.reduce((sum, d) => sum + num(d.charge), 0));

/**
 * The asset register with yearly depreciation, and liabilities in both
 * directions (owed by the cooperative, owed to it) with loan payment plans.
 */
@Injectable()
export class AssetsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  // ── Mapping ──────────────────────────────────────────────────────────

  assetDto(row: AssetRow) {
    return {
      ...meta(row),
      tag: row.id,
      asset: row.name,
      category: row.category,
      acquired: day(row.acquired),
      custodian: row.custodian,
      cost: num(row.cost),
      method: row.method,
      rate: row.rate,
      bookValue: bookValue(row),
      status: row.status as 'Active' | 'Inactive' | 'Disposed',
      statusReason: row.statusReason,
    };
  }

  liabilityDto(row: LiabilityRow) {
    const now = today();
    const paidPrincipal = row.installments.filter((i) => i.status === 'Paid').reduce((sum, i) => sum + num(i.principal), 0);
    return {
      ...meta(row),
      reference: row.id,
      party: row.party,
      direction: row.direction as 'Owed by the cooperative' | 'Owed to the cooperative',
      kind: row.kind,
      description: row.description,
      principal: num(row.principal),
      rate: row.rate,
      startDate: day(row.startDate),
      maturity: day(row.maturity),
      outstanding: Math.max(0, round2(num(row.principal) - paidPrincipal)),
      status: row.status as 'Active' | 'Settled',
      installments: [...row.installments]
        .sort((a, b) => a.number - b.number)
        .map((i) => ({
          number: i.number,
          of: i.of,
          installment: `${i.number} of ${i.of}`,
          due: day(i.due),
          amount: num(i.amount),
          principal: num(i.principal),
          interest: num(i.interest),
          status: i.status as 'Due' | 'Paid',
          paidOn: day(i.paidOn),
          proof: (i.proof as never) ?? null,
          markedBy: i.markedBy,
          overdue: i.status !== 'Paid' && day(i.due) < now,
        })),
    };
  }

  // ── Assets ───────────────────────────────────────────────────────────

  async assets() {
    const actor = await this.actors.authorize('assets.asset.view', 'assets.asset.record');
    const rows = await this.db.asset.findMany({ where: scopeWhere(actor.scope), include: { depreciation: true }, orderBy: { id: 'asc' } });
    return rows.map((row) => this.assetDto(row));
  }

  async saveAsset(id: string | null, input: SaveAssetDto) {
    const actor = await this.actors.authorize(id ? 'assets.asset.update' : 'assets.asset.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Assets belong to a cooperative.');
    if (input.acquired > today()) throw new RuleException('An asset cannot be acquired in the future.', { acquired: 'Future date.' });
    const data = { ...input, acquired: toDay(input.acquired) };
    return this.db.$transaction(async (tx) => {
      if (id) {
        const before = await this.asset(tx, actor, id);
        if (before.depreciation.length && num(before.cost) !== input.cost) {
          throw new RuleException('The cost cannot change once depreciation is recorded.', { cost: 'Locked.' });
        }
        const row = await tx.asset.update({ where: { id }, data: { ...data, ...touched(actor) }, include: { depreciation: true } });
        const changes = [
          before.custodian !== row.custodian && `custodian: ${before.custodian} → ${row.custodian}`,
          before.status !== row.status && `status: ${before.status} → ${row.status}${row.statusReason ? ` (${row.statusReason})` : ''}`,
        ].filter(Boolean);
        await this.audit.log(actor, { action: `Updated asset ${row.id}: ${row.name}`, module: MODULE, recordId: row.id, detail: changes.join('; ') }, tx);
        return { message: 'Asset updated.', asset: this.assetDto(row) };
      }
      const tag = `AS-${String(await nextValue(tx, 'AS')).padStart(3, '0')}`;
      const row = await tx.asset.create({ data: { ...created(actor, tag), ...data }, include: { depreciation: true } });
      await this.audit.log(
        actor,
        { action: `Recorded asset ${row.id}: ${row.name}`, module: MODULE, recordId: row.id, detail: `${row.category} · ${rwf(num(row.cost))} · ${row.method} ${row.rate}%` },
        tx,
      );
      return { message: `Asset ${row.id} recorded.`, asset: this.assetDto(row) };
    });
  }

  async depreciation() {
    const actor = await this.actors.authorize('assets.depreciation.view', 'assets.depreciation.record');
    const rows = await this.db.depreciation.findMany({
      where: scopeWhere(actor.scope),
      include: { asset: { select: { name: true } } },
      orderBy: [{ year: 'desc' }, { assetId: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      assetId: row.assetId,
      asset: row.asset.name,
      year: row.year,
      method: row.method,
      rate: row.rate,
      charge: num(row.charge),
      bookValue: num(row.bookValue),
      recordedBy: row.recordedBy,
      recordedAt: iso(row.recordedAt),
    }));
  }

  /** The year's charge for one asset, or for every active asset of the cooperative when `id` is null. */
  async depreciate(id: string | null, year: number) {
    const actor = await this.actors.authorize('assets.depreciation.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Assets belong to a cooperative.');
    if (year > new Date().getUTCFullYear()) throw new RuleException('Depreciate a year that has started.', { year: 'Future year.' });
    return this.db.$transaction(async (tx) => {
      const targets = id
        ? [await this.asset(tx, actor, id)]
        : await tx.asset.findMany({ where: { cooperativeId: actor.cooperativeId, status: 'Active' }, include: { depreciation: true } });
      const done: string[] = [];
      for (const asset of targets) {
        if (!id) await lockRow(tx, 'Asset', asset.id);
        if (asset.depreciation.some((d) => d.year === year)) {
          if (id) throw RuleException.conflict(`${asset.name} is already depreciated for ${year}.`);
          continue;
        }
        if (asset.acquired.getUTCFullYear() > year) {
          if (id) throw new RuleException(`${asset.name} was acquired after ${year}.`);
          continue;
        }
        const value = bookValue(asset);
        const base = asset.method === 'Reducing balance' ? value : num(asset.cost);
        const charge = Math.min(value, round2((base * asset.rate) / 100));
        if (charge <= 0) {
          if (id) throw new RuleException(`${asset.name} has no value left to depreciate.`);
          continue;
        }
        await tx.depreciation.create({
          data: {
            cooperativeId: asset.cooperativeId,
            assetId: asset.id,
            year,
            method: asset.method,
            rate: asset.rate,
            charge,
            bookValue: round2(value - charge),
            recordedBy: actor.name,
          },
        });
        await this.audit.log(
          actor,
          { action: `Depreciated asset ${asset.id} for ${year}`, module: MODULE, recordId: asset.id, detail: `${asset.method} ${asset.rate}%: ${rwf(charge)}; book value ${rwf(round2(value - charge))}` },
          tx,
        );
        done.push(asset.id);
      }
      return { message: done.length ? `Depreciation recorded for ${done.length} asset${done.length === 1 ? '' : 's'} (${year}).` : 'Nothing to depreciate.', assets: done };
    });
  }

  // ── Liabilities ──────────────────────────────────────────────────────

  async liabilities() {
    const actor = await this.actors.authorize('assets.liability.view', 'assets.liability.record-owed', 'assets.liability.record-receivable');
    const rows = await this.db.liability.findMany({ where: scopeWhere(actor.scope), include: { installments: true }, orderBy: { startDate: 'desc' } });
    return rows.map((row) => this.liabilityDto(row));
  }

  async saveLiability(id: string | null, input: SaveLiabilityDto) {
    const actor = await this.actors.authorize(
      input.direction === 'Owed by the cooperative' ? 'assets.liability.record-owed' : 'assets.liability.record-receivable',
    );
    if (!actor.cooperativeId) throw RuleException.forbidden('Liabilities belong to a cooperative.');
    const data = { ...input, startDate: toDay(input.startDate), maturity: toDay(input.maturity) };
    return this.db.$transaction(async (tx) => {
      if (id) {
        const before = await this.liability(tx, actor, id);
        if (before.installments.some((i) => i.status === 'Paid') && num(before.principal) !== input.principal) {
          throw new RuleException('The principal cannot change once installments are paid.', { principal: 'Locked.' });
        }
        const row = await tx.liability.update({ where: { id }, data: { ...data, ...touched(actor) }, include: { installments: true } });
        await this.audit.log(actor, { action: `Updated liability ${row.id}: ${row.party}`, module: MODULE, recordId: row.id }, tx);
        return { message: 'Liability updated.', liability: this.liabilityDto(row) };
      }
      const reference = await nextRef(tx, input.kind === 'Loan' ? 'LN' : 'LB');
      const row = await tx.liability.create({ data: { ...created(actor, reference), ...data, status: 'Active' }, include: { installments: true } });
      await this.audit.log(
        actor,
        { action: `Recorded liability ${row.id}: ${row.party}`, module: MODULE, recordId: row.id, detail: `${row.direction} · ${row.kind} · ${rwf(num(row.principal))} at ${row.rate}%` },
        tx,
      );
      return { message: `Liability ${row.id} recorded.`, liability: this.liabilityDto(row) };
    });
  }

  /**
   * Monthly installments: equal principal, interest on what is still owed.
   * Regenerating replaces the installments not yet paid.
   */
  async generatePlan(id: string, input: GeneratePlanDto) {
    const actor = await this.actors.authorize('assets.loan-plan.manage');
    return this.db.$transaction(async (tx) => {
      const item = await this.liability(tx, actor, id);
      if (item.status === 'Settled') throw new RuleException('This liability is settled.');
      const paid = item.installments.filter((i) => i.status === 'Paid');
      const remaining = round2(num(item.principal) - paid.reduce((sum, i) => sum + num(i.principal), 0));
      if (remaining <= 0) throw new RuleException('Nothing is left to pay.');
      await tx.loanInstallment.deleteMany({ where: { liabilityId: id, status: { not: 'Paid' } } });
      const start = paid.length;
      const total = start + input.installments;
      const share = round2(remaining / input.installments);
      let owed = remaining;
      const rows: Prisma.LoanInstallmentCreateManyInput[] = [];
      for (let n = 0; n < input.installments; n++) {
        const principal = n === input.installments - 1 ? round2(owed) : share;
        const interest = round2((owed * item.rate) / 100 / 12);
        rows.push({
          liabilityId: id,
          number: start + n + 1,
          of: total,
          due: toDay(addMonths(input.firstDue, n)),
          amount: round2(principal + interest),
          principal,
          interest,
          status: 'Due',
        });
        owed = round2(owed - principal);
      }
      await tx.loanInstallment.createMany({ data: rows });
      // Earlier paid installments now count out of the new total.
      if (paid.length) await tx.loanInstallment.updateMany({ where: { liabilityId: id, status: 'Paid' }, data: { of: total } });
      const row = await tx.liability.update({ where: { id }, data: touched(actor), include: { installments: true } });
      await this.audit.log(
        actor,
        { action: `Generated the payment plan of ${row.id}`, module: MODULE, recordId: row.id, detail: `${input.installments} monthly installments from ${input.firstDue}; ${rwf(remaining)} principal` },
        tx,
      );
      return { message: `Payment plan of ${input.installments} installments generated.`, liability: this.liabilityDto(row) };
    });
  }

  async payInstallment(id: string, number: number, input: PayInstallmentDto) {
    const actor = await this.actors.authorize('assets.loan-plan.manage');
    if (input.paidOn > today()) throw new RuleException('A payment cannot be in the future.', { paidOn: 'Future date.' });
    return this.db.$transaction(async (tx) => {
      const item = await this.liability(tx, actor, id);
      const installment = item.installments.find((i) => i.number === number);
      if (!installment) throw RuleException.notFound('Installment not found.');
      if (installment.status === 'Paid') throw new RuleException('This installment is already paid.');
      const proof = input.fileId
        ? (await this.files.attach(tx, actor, { keep: [], added: [input.fileId] }))[0]!
        : input.reference;
      await tx.loanInstallment.update({
        where: { id: installment.id },
        data: { status: 'Paid', paidOn: toDay(input.paidOn), proof: proof as Prisma.InputJsonValue, markedBy: actor.name },
      });
      const unpaid = item.installments.filter((i) => i.status !== 'Paid' && i.id !== installment.id).length;
      const row = await tx.liability.update({
        where: { id },
        data: { ...(unpaid === 0 ? { status: 'Settled' } : {}), ...touched(actor) },
        include: { installments: true },
      });
      await this.audit.log(
        actor,
        {
          action: `Marked installment ${number} of ${installment.of} of ${row.id} paid`,
          module: MODULE,
          recordId: row.id,
          detail: `${rwf(num(installment.amount))} on ${input.paidOn} · proof: ${typeof proof === 'string' ? proof : proof.name}`,
        },
        tx,
      );
      return { message: unpaid === 0 ? 'Last installment paid: the liability is settled.' : 'Installment marked paid.', liability: this.liabilityDto(row) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async asset(tx: Tx, actor: Actor, id: string): Promise<AssetRow> {
    await lockRow(tx, 'Asset', id);
    const item = await tx.asset.findUnique({ where: { id }, include: { depreciation: true } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Asset not found.');
    return item;
  }

  private async liability(tx: Tx, actor: Actor, id: string): Promise<LiabilityRow> {
    await lockRow(tx, 'Liability', id);
    const item = await tx.liability.findUnique({ where: { id }, include: { installments: true } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Liability not found.');
    return item;
  }
}
