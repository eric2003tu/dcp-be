import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { AuditService } from '../audit/audit.service.js';
import { capacity, inScope, type Actor } from '../common/actor.js';
import { day, kigaliToday, toDay } from '../common/dates.js';
import { assertFields, RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextValue, type Tx } from '../database/tx.js';
import { FilesService } from '../files/files.service.js';
import type { Prisma, RuleDocument } from '../generated/prisma/client.js';
import {
  RULE_CATEGORIES,
  type RuleDocumentDto,
  type RuleDocumentsQueryDto,
  type RuleDocumentStatusDto,
  type RuleScope,
  type SaveRuleDocumentDto,
} from './dto/rule-document.dto.js';

const WITH_COOP = { cooperative: { select: { name: true } } };
type DocumentRow = RuleDocument & { cooperative: { name: string } | null };

const MANAGE: Record<RuleScope, string> = { national: 'governance.rules.national', cooperative: 'governance.rules.cooperative' };
const PAGE = '/governance/rules';

/**
 * Rules and regulations: the national texts RCA publishes (law, regulations,
 * model bylaws) and each cooperative's own (bylaws, internal rules, charters,
 * policies). A cooperative has one text in force per category; the one it
 * replaces stays in the list, archived.
 */
@Injectable()
export class RuleDocumentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
  ) {}

  async list(query: RuleDocumentsQueryDto): Promise<RuleDocumentDto[]> {
    const actor = await this.actors.authorize('governance.rules.view', MANAGE.national, MANAGE.cooperative);
    const [national, cooperative] = await Promise.all([this.actors.can(MANAGE.national), this.actors.can(MANAGE.cooperative)]);
    // People of a cooperative always read their own, whatever they ask for.
    const asked = actor.cooperativeId || query.cooperativeId;
    if (asked && !inScope(actor.scope, asked)) throw RuleException.forbidden('This cooperative is outside your area.');
    const published = { not: 'Draft' };
    const own: Prisma.RuleDocumentWhereInput = {
      scope: 'cooperative',
      ...(asked ? { cooperativeId: asked } : actor.scope === 'all' ? {} : { cooperativeId: { in: actor.scope } }),
      ...(cooperative ? {} : { status: published }),
    };
    const rows = await this.db.ruleDocument.findMany({
      where: {
        AND: [
          { OR: [{ scope: 'national', ...(national ? {} : { status: published }) }, own] },
          query.scope ? { scope: query.scope } : {},
          query.status ? { status: query.status } : {},
        ],
      },
      include: WITH_COOP,
      orderBy: [{ scope: 'desc' }, { title: 'asc' }, { effectiveFrom: 'desc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  async create(input: SaveRuleDocumentDto) {
    const actor = await this.actors.authorize(MANAGE[input.scope]);
    return this.db.$transaction(async (tx) => {
      const cooperativeId = await this.owner(tx, actor, input);
      await this.check(tx, input, cooperativeId);
      const files = await this.files.attach(tx, actor, { keep: [], added: input.files.added });
      if (!files.length) throw new RuleException('Attach the document (PDF or Word).', { files: 'Attach at least one document.' });
      const id = `RD-${String(await nextValue(tx, 'RuleDocument')).padStart(4, '0')}`;
      await tx.ruleDocument.create({
        data: { ...this.content(input), id, cooperativeId, replaces: input.replaces, files: files as Prisma.InputJsonValue, status: 'Draft', uploadedBy: actor.name, updatedBy: actor.name },
      });
      await this.log(tx, actor, { id, cooperativeId }, `Uploaded the document ${id}: ${input.title}`, `${input.category} · version ${input.version}${capacity(actor)}`);
      const row = input.status === 'In force' ? await this.putInForce(tx, actor, id) : await this.find(tx, actor, id);
      return { message: input.status === 'In force' ? 'Document saved and in force.' : 'Document saved as a draft.', document: this.toDto(row) };
    });
  }

  async update(id: string, input: SaveRuleDocumentDto) {
    const reader = await this.actors.authorize(MANAGE.national, MANAGE.cooperative);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, reader, id);
      const actor = await this.manager(item);
      if (item.status === 'Archived') throw RuleException.conflict('An archived document cannot be changed.');
      if (item.scope !== input.scope) throw new RuleException('A national text and a cooperative’s own text are different documents.', { scope: 'Cannot be changed.' });
      if (item.status === 'In force' && input.status === 'Draft') {
        throw RuleException.conflict('A document in force does not go back to a draft. Archive it, or put a new version in force.');
      }
      const cooperativeId = item.cooperativeId;
      await this.check(tx, input, cooperativeId, id);
      const files = await this.files.attach(tx, actor, input.files, FilesService.refs(item.files));
      if (!files.length) throw new RuleException('Keep or attach at least one document.', { files: 'Attach at least one document.' });
      await tx.ruleDocument.update({
        where: { id },
        data: { ...this.content(input), replaces: input.replaces, files: files as Prisma.InputJsonValue, updatedBy: actor.name },
      });
      await this.log(tx, actor, item, `Updated the document ${id}: ${input.title}`, `${input.category} · version ${input.version}${capacity(actor)}`);
      const row = input.status === 'In force' ? await this.putInForce(tx, actor, id) : await this.find(tx, actor, id);
      return { message: 'Document saved.', document: this.toDto(row) };
    });
  }

  async setStatus(id: string, input: RuleDocumentStatusDto) {
    const reader = await this.actors.authorize(MANAGE.national, MANAGE.cooperative);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, reader, id);
      const actor = await this.manager(item);
      if (item.status === input.status) throw RuleException.conflict(`This document is already ${input.status.toLowerCase()}.`);
      if (item.status === 'Archived') throw RuleException.conflict('An archived document stays archived. Upload a new version.');
      if (input.status === 'In force') {
        const row = await this.putInForce(tx, actor, id);
        return { message: 'The document is in force.', document: this.toDto(row) };
      }
      const row = await this.archive(tx, actor, item, input.reason);
      return { message: 'Document archived.', document: this.toDto(row) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private toDto(row: DocumentRow): RuleDocumentDto {
    return {
      id: row.id,
      scope: row.scope as RuleScope,
      cooperativeId: row.cooperativeId ?? '',
      cooperativeName: row.cooperative?.name ?? '',
      title: row.title,
      category: row.category as RuleDocumentDto['category'],
      version: row.version,
      effectiveFrom: day(row.effectiveFrom),
      adoptedOn: day(row.adoptedOn),
      summary: row.summary,
      status: row.status as RuleDocumentDto['status'],
      statusReason: row.statusReason,
      files: FilesService.refs(row.files),
      replaces: row.replaces,
      uploadedBy: row.uploadedBy,
      uploadedAt: row.uploadedAt.toISOString(),
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private content(input: SaveRuleDocumentDto) {
    return {
      scope: input.scope,
      title: input.title,
      category: input.category,
      version: input.version,
      effectiveFrom: toDay(input.effectiveFrom),
      adoptedOn: input.adoptedOn ? toDay(input.adoptedOn) : null,
      summary: input.summary,
    };
  }

  /** The cooperative a text belongs to: one's own for its leaders, the one chosen for RCA; none for a national text. */
  private async owner(tx: Tx, actor: Actor, input: SaveRuleDocumentDto): Promise<string | null> {
    if (input.scope === 'national') {
      assertFields(input.cooperativeId ? { cooperativeId: 'A national text belongs to no cooperative.' } : {});
      return null;
    }
    const id = actor.cooperativeId || input.cooperativeId;
    if (!id) assertFields({ cooperativeId: 'Choose the cooperative.' });
    if (!inScope(actor.scope, id)) throw RuleException.forbidden('This cooperative is outside your area.');
    if (!(await tx.cooperative.findUnique({ where: { id }, select: { id: true } }))) assertFields({ cooperativeId: 'This cooperative no longer exists.' });
    return id;
  }

  private async check(tx: Tx, input: SaveRuleDocumentDto, cooperativeId: string | null, id?: string) {
    const fields: Record<string, string> = {};
    if (!(RULE_CATEGORIES[input.scope] as readonly string[]).includes(input.category)) fields['category'] = 'Choose the kind of document.';
    if (input.adoptedOn && input.scope === 'national') fields['adoptedOn'] = 'Only a cooperative’s own text is adopted by its General Assembly.';
    else if (input.adoptedOn > kigaliToday()) fields['adoptedOn'] = 'The day it was adopted is still to come.';
    if (input.replaces) {
      const previous = await tx.ruleDocument.findUnique({ where: { id: input.replaces }, select: { scope: true, cooperativeId: true } });
      if (!previous || previous.scope !== input.scope || previous.cooperativeId !== cooperativeId || input.replaces === id) {
        fields['replaces'] = 'The document this version replaces was not found.';
      }
    }
    assertFields(fields);
  }

  /** The text now applies: the one it replaces, and a cooperative's other text of the same kind, are archived. */
  private async putInForce(tx: Tx, actor: Actor, id: string): Promise<DocumentRow> {
    const item = await this.find(tx, actor, id);
    if (item.status !== 'In force') {
      await lockKey(tx, `rule-document:${item.cooperativeId ?? 'national'}:${item.category}`);
      const previous = await tx.ruleDocument.findMany({
        where: {
          status: 'In force',
          id: { not: id },
          OR: [
            ...(item.replaces ? [{ id: item.replaces }] : []),
            ...(item.cooperativeId ? [{ cooperativeId: item.cooperativeId, category: item.category }] : []),
            // Never matches: a national text without `replaces` archives nothing.
            { id: '' },
          ],
        },
        include: WITH_COOP,
      });
      for (const old of previous) await this.archive(tx, actor, old, `Replaced by ${id}, version ${item.version}`);
    }
    const row = await tx.ruleDocument.update({ where: { id }, data: { status: 'In force', statusReason: '', updatedBy: actor.name }, include: WITH_COOP });
    if (item.status === 'In force') return row;
    await this.log(tx, actor, row, `Put the document in force ${id}: ${row.title}`, `From ${day(row.effectiveFrom)}${capacity(actor)}`);
    if (row.cooperativeId) {
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'governance.rules.view',
        { kind: 'update', title: `In force: ${row.title}`, detail: `${row.category}, version ${row.version}, from ${day(row.effectiveFrom)}.`, about: id, href: PAGE },
        { except: actor.name },
      );
    }
    return row;
  }

  private async archive(tx: Tx, actor: Actor, item: Pick<DocumentRow, 'id' | 'cooperativeId' | 'title'>, reason: string): Promise<DocumentRow> {
    const row = await tx.ruleDocument.update({ where: { id: item.id }, data: { status: 'Archived', statusReason: reason, updatedBy: actor.name }, include: WITH_COOP });
    await this.log(tx, actor, row, `Archived the document ${item.id}: ${item.title}`, `Reason: ${reason}${capacity(actor)}`);
    return row;
  }

  /** The person as the one who manages this kind of text; 403 when they manage only the other kind. */
  private manager(item: RuleDocument) {
    return this.actors.authorize(MANAGE[item.scope as RuleScope]);
  }

  private async find(tx: Tx, actor: Actor, id: string): Promise<DocumentRow> {
    await lockRow(tx, 'RuleDocument', id);
    const item = await tx.ruleDocument.findUnique({ where: { id }, include: WITH_COOP });
    if (!item) throw RuleException.notFound('Document not found.');
    if (item.cooperativeId && !inScope(actor.scope, item.cooperativeId)) throw RuleException.forbidden('This document belongs to another cooperative.');
    return item;
  }

  private log(tx: Tx, actor: Actor, item: { id: string; cooperativeId: string | null }, action: string, detail: string) {
    return this.audit.log(
      actor,
      { action, module: 'Governance', recordId: item.id, ...(item.cooperativeId ? { cooperativeId: item.cooperativeId } : {}), detail },
      tx,
    );
  }
}
