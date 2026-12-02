import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { iso } from '../common/dates.js';
import type { SaveCategoryDto, SaveClusterDto, SaveCropDto, SaveValueChainDto } from './dto/catalogue.dto.js';

const MODULE = 'Production';
const insensitive = (value: string) => ({ equals: value.trim(), mode: 'insensitive' as const });

/**
 * The national production catalogue: clusters → value chains → crop
 * categories → crops. Starts from RCA's list of 11 clusters and 181 value
 * chains with their ISIC codes; the System Administrator keeps clusters and
 * value chains, cooperatives' leaders and staff register categories and crops.
 */
@Injectable()
export class CatalogueService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  async read() {
    const [clusters, valueChains, categories, crops] = await Promise.all([
      this.db.catalogueCluster.findMany({ orderBy: { id: 'asc' } }),
      this.db.catalogueValueChain.findMany({ orderBy: { id: 'asc' } }),
      this.db.cropCategory.findMany({ orderBy: { name: 'asc' } }),
      this.db.crop.findMany({ orderBy: { name: 'asc' } }),
    ]);
    const stamp = (row: { updatedBy: string; updatedAt: Date }) => ({ updatedBy: row.updatedBy, updatedAt: iso(row.updatedAt) });
    return {
      clusters: clusters.map((row) => ({ id: row.id, name: row.name, english: row.english, ...stamp(row) })),
      valueChains: valueChains.map((row) => ({ id: row.id, name: row.name, clusterId: row.clusterId, isic: row.isic, ...stamp(row) })),
      categories: categories.map((row) => ({ id: row.id, valueChainId: row.valueChainId, name: row.name, ...stamp(row) })),
      crops: crops.map((row) => ({ id: row.id, categoryId: row.categoryId, name: row.name, variety: row.variety, unit: row.unit, ...stamp(row) })),
    };
  }

  async saveCluster(id: number | null, input: SaveClusterDto) {
    const actor = await this.actors.authorize(id === null ? 'production.cluster.set' : 'production.cluster.update');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, 'catalogue');
      if (await tx.catalogueCluster.findFirst({ where: { name: insensitive(input.name), ...(id !== null ? { id: { not: id } } : {}) } })) {
        throw RuleException.conflict('Check the highlighted fields.', { name: 'This cluster exists.' });
      }
      const data = { ...input, updatedBy: actor.name, updatedAt: new Date() };
      if (id !== null) {
        const before = await tx.catalogueCluster.findUnique({ where: { id } });
        if (!before) throw RuleException.notFound('This cluster no longer exists.');
        await tx.catalogueCluster.update({ where: { id }, data });
        await this.audit.log(actor, { action: `Updated cluster ${input.name}`, module: MODULE, recordId: `cluster:${id}`, detail: `was ${before.name}` }, tx);
        return { id, message: 'Cluster updated.' };
      }
      const max = await tx.catalogueCluster.aggregate({ _max: { id: true } });
      const created = await tx.catalogueCluster.create({ data: { id: (max._max.id ?? 0) + 1, ...data } });
      await this.audit.log(actor, { action: `Set cluster ${created.name}`, module: MODULE, recordId: `cluster:${created.id}` }, tx);
      return { id: created.id, message: 'Cluster added.' };
    });
  }

  async saveValueChain(id: number | null, input: SaveValueChainDto) {
    const actor = await this.actors.authorize(id === null ? 'production.value-chain.set' : 'production.value-chain.update');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, 'catalogue');
      if (!(await tx.catalogueCluster.findUnique({ where: { id: input.clusterId } }))) {
        throw new RuleException('Check the highlighted fields.', { clusterId: 'Choose the cluster.' });
      }
      if (await tx.catalogueValueChain.findFirst({ where: { name: insensitive(input.name), ...(id !== null ? { id: { not: id } } : {}) } })) {
        throw RuleException.conflict('Check the highlighted fields.', { name: 'This value chain exists.' });
      }
      const data = { ...input, updatedBy: actor.name, updatedAt: new Date() };
      if (id !== null) {
        const before = await tx.catalogueValueChain.findUnique({ where: { id } });
        if (!before) throw RuleException.notFound('This value chain no longer exists.');
        await tx.catalogueValueChain.update({ where: { id }, data });
        await this.audit.log(
          actor,
          { action: `Updated value chain ${input.name}`, module: MODULE, recordId: `value-chain:${id}`, detail: `was ${before.name} (${before.isic})` },
          tx,
        );
        return { id, message: 'Value chain updated.' };
      }
      const max = await tx.catalogueValueChain.aggregate({ _max: { id: true } });
      const created = await tx.catalogueValueChain.create({ data: { id: (max._max.id ?? 0) + 1, ...data } });
      await this.audit.log(actor, { action: `Set value chain ${created.name}`, module: MODULE, recordId: `value-chain:${created.id}`, detail: `ISIC ${created.isic}` }, tx);
      return { id: created.id, message: 'Value chain added.' };
    });
  }

  async saveCategory(id: string | null, input: SaveCategoryDto) {
    const actor = await this.actors.authorize(id ? 'production.crop-category.update' : 'production.crop-category.create');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, 'catalogue');
      if (!(await tx.catalogueValueChain.findUnique({ where: { id: input.valueChainId } }))) {
        throw new RuleException('Check the highlighted fields.', { valueChainId: 'Choose the value chain.' });
      }
      if (
        await tx.cropCategory.findFirst({
          where: { valueChainId: input.valueChainId, name: insensitive(input.name), ...(id ? { id: { not: id } } : {}) },
        })
      ) {
        throw RuleException.conflict('Check the highlighted fields.', { name: 'This category exists in that value chain.' });
      }
      const data = { ...input, updatedBy: actor.name, updatedAt: new Date() };
      if (id) {
        if (!(await tx.cropCategory.findUnique({ where: { id } }))) throw RuleException.notFound('This category no longer exists.');
        await tx.cropCategory.update({ where: { id }, data });
        await this.audit.log(actor, { action: `Updated crop category ${input.name}`, module: MODULE, recordId: id }, tx);
        return { id, message: 'Crop category updated.' };
      }
      const created = await tx.cropCategory.create({ data });
      await this.audit.log(actor, { action: `Registered crop category ${created.name}`, module: MODULE, recordId: created.id }, tx);
      return { id: created.id, message: 'Crop category registered.' };
    });
  }

  async saveCrop(id: string | null, input: SaveCropDto) {
    const actor = await this.actors.authorize(id ? 'production.crop.update' : 'production.crop.create');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, 'catalogue');
      if (!(await tx.cropCategory.findUnique({ where: { id: input.categoryId } }))) {
        throw new RuleException('Check the highlighted fields.', { categoryId: 'Choose the crop category.' });
      }
      if (
        await tx.crop.findFirst({
          where: {
            categoryId: input.categoryId,
            name: insensitive(input.name),
            variety: insensitive(input.variety),
            ...(id ? { id: { not: id } } : {}),
          },
        })
      ) {
        throw RuleException.conflict('Check the highlighted fields.', { name: 'This crop exists in that category.' });
      }
      const data = { ...input, updatedBy: actor.name, updatedAt: new Date() };
      if (id) {
        if (!(await tx.crop.findUnique({ where: { id } }))) throw RuleException.notFound('This crop no longer exists.');
        await tx.crop.update({ where: { id }, data });
        await this.audit.log(actor, { action: `Updated crop ${input.name}`, module: MODULE, recordId: id }, tx);
        return { id, message: 'Crop updated.' };
      }
      const created = await tx.crop.create({ data });
      await this.audit.log(actor, { action: `Registered crop ${created.name}${created.variety ? ` (${created.variety})` : ''}`, module: MODULE, recordId: created.id }, tx);
      return { id: created.id, message: 'Crop registered.' };
    });
  }
}
