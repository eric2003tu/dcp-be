import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, nextValue } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { num } from '../common/money.js';
import type { SaleTaxType } from '../generated/prisma/client.js';
import type { TaxBasis } from './consolidation.js';
import type { SaveSaleTaxTypeDto } from './dto/flow.dto.js';

/**
 * The types of tax on sales, national and set by the System Administrator.
 * A change counts for the sales approved from then on: what a sale already
 * owes is kept on the sale.
 */
@Injectable()
export class TaxesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  toDto(row: SaleTaxType) {
    return { id: row.id, name: row.name, basis: row.basis as TaxBasis, rate: num(row.rate), status: row.status as 'Active' | 'Inactive' };
  }

  async list() {
    const rows = await this.db.saleTaxType.findMany({ orderBy: { name: 'asc' } });
    return rows.map((row) => this.toDto(row));
  }

  async save(id: string | null, input: SaveSaleTaxTypeDto) {
    const actor = await this.actors.authorize('production.tax.set');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, 'sale-taxes');
      const before = id ? await tx.saleTaxType.findUnique({ where: { id } }) : null;
      if (id && !before) throw RuleException.notFound('This tax no longer exists.');
      const duplicate = await tx.saleTaxType.findFirst({
        where: { name: { equals: input.name, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) },
        select: { id: true },
      });
      if (duplicate) throw RuleException.conflict('Check the highlighted fields.', { name: 'A tax with this name exists.' });
      const data = { ...input, updatedBy: actor.name };
      const row = before
        ? await tx.saleTaxType.update({ where: { id: before.id }, data })
        : await tx.saleTaxType.create({ data: { id: `TAX-${String(await nextValue(tx, 'TAX')).padStart(3, '0')}`, ...data } });
      const unit = (tax: Pick<SaveSaleTaxTypeDto, 'basis'> & { rate: number }) => (tax.basis === 'Per unit sold' ? `${tax.rate} RWF per unit` : `${tax.rate}%`);
      const now = `${unit(input)} · ${input.status}`;
      await this.audit.log(
        actor,
        {
          action: `${before ? 'Updated' : 'Added'} tax ${row.name}`,
          module: 'Production',
          recordId: row.id,
          detail: before ? `${unit(this.toDto(before))} · ${before.status} → ${now}` : now,
        },
        tx,
      );
      return { message: before ? 'Tax updated. Sales already approved keep theirs.' : 'Tax added.', tax: this.toDto(row) };
    });
  }
}
