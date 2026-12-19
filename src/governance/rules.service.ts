import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { iso } from '../common/dates.js';
import { DEFAULT_MAX_SHARES, sharesText } from './share-limit.js';
import type { SaveCriterionDto, ShareLimitDto, TermLimitDto } from './dto/rules.dto.js';

const MODULE = 'Governance';

/**
 * National governance rules set by the System Administrator (matrix rows
 * "Set vote term limit" and "Set criteria for leaders to be voted"). They
 * apply to every cooperative's elections.
 */
@Injectable()
export class RulesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  async get() {
    const [rules, criteria] = await Promise.all([
      this.db.governanceRules.findUnique({ where: { id: 1 } }),
      this.db.leaderCriterion.findMany({ orderBy: { updatedAt: 'asc' } }),
    ]);
    return {
      termYears: rules?.termYears ?? 5,
      maxConsecutiveTerms: rules?.maxConsecutiveTerms ?? 2,
      termUpdatedBy: rules?.termUpdatedBy ?? '',
      termUpdatedAt: iso(rules?.termUpdatedAt),
      criteria: criteria.map((item) => ({
        id: item.id,
        text: item.text,
        required: item.required,
        appliesTo: item.appliesTo as 'both' | 'board' | 'committee',
        updatedBy: item.updatedBy,
        updatedAt: iso(item.updatedAt),
      })),
      maxSharesPerMember: rules?.maxSharesPerMember ?? DEFAULT_MAX_SHARES,
      sharesUpdatedBy: rules?.sharesUpdatedBy ?? '',
      sharesUpdatedAt: iso(rules?.sharesUpdatedAt),
    };
  }

  /**
   * RCA sets how many shares one member may hold (R18). Lowering it takes no
   * shares away: members above the limit simply cannot buy more.
   */
  async setShareLimit({ maxSharesPerMember }: ShareLimitDto) {
    const actor = await this.actors.authorize('governance.rules.national');
    const before = await this.get();
    if (before.maxSharesPerMember === maxSharesPerMember) return { message: 'Nothing changed.' };
    await this.db.$transaction(async (tx) => {
      const data = { maxSharesPerMember, sharesUpdatedBy: actor.name, sharesUpdatedAt: new Date() };
      await tx.governanceRules.upsert({
        where: { id: 1 },
        create: {
          id: 1,
          termYears: before.termYears,
          maxConsecutiveTerms: before.maxConsecutiveTerms,
          termUpdatedBy: before.termUpdatedBy,
          termUpdatedAt: new Date(),
          ...data,
        },
        update: data,
      });
      await this.audit.log(
        actor,
        { action: 'Set the share limit per member', module: MODULE, recordId: 'governance-rules', detail: `${before.maxSharesPerMember} → ${maxSharesPerMember}` },
        tx,
      );
    });
    return { message: `A member may now hold at most ${sharesText(maxSharesPerMember)}. It applies to every cooperative.` };
  }

  async setTermLimit(input: TermLimitDto) {
    const actor = await this.actors.authorize('governance.term-limit.set');
    const before = await this.get();
    const changes = [
      before.termYears !== input.termYears && `term: ${before.termYears} → ${input.termYears} years`,
      before.maxConsecutiveTerms !== input.maxConsecutiveTerms &&
        `consecutive terms: ${before.maxConsecutiveTerms} → ${input.maxConsecutiveTerms}`,
    ].filter(Boolean);
    if (!changes.length) return { message: 'Nothing changed.' };
    await this.db.$transaction(async (tx) => {
      const data = { ...input, termUpdatedBy: actor.name, termUpdatedAt: new Date() };
      await tx.governanceRules.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      await this.audit.log(actor, { action: 'Set the vote term limit', module: MODULE, recordId: 'governance-rules', detail: changes.join('; ') }, tx);
    });
    return { message: 'Term limit saved. It applies to every cooperative.' };
  }

  async saveCriterion(id: string | null, input: SaveCriterionDto) {
    const actor = await this.actors.authorize('governance.leader-criteria.set');
    const duplicate = await this.db.leaderCriterion.findFirst({
      where: { text: { equals: input.text, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) },
    });
    if (duplicate) throw RuleException.conflict('This criterion already exists.', { text: 'Write a different criterion.' });
    return this.db.$transaction(async (tx) => {
      const data = { ...input, updatedBy: actor.name, updatedAt: new Date() };
      if (id) {
        const before = await tx.leaderCriterion.findUnique({ where: { id } });
        if (!before) throw RuleException.notFound('This criterion no longer exists.');
        await tx.leaderCriterion.update({ where: { id }, data });
        await this.audit.log(
          actor,
          { action: `Updated leader criterion "${input.text}"`, module: MODULE, recordId: id, detail: `was "${before.text}" (${before.required ? 'required' : 'recommended'}, ${before.appliesTo})` },
          tx,
        );
        return { id, message: 'Criterion updated.' };
      }
      const row = await tx.leaderCriterion.create({ data });
      await this.audit.log(
        actor,
        { action: `Added leader criterion "${input.text}"`, module: MODULE, recordId: row.id, detail: `${input.required ? 'Required' : 'Recommended'} · ${input.appliesTo}` },
        tx,
      );
      return { id: row.id, message: 'Criterion added.' };
    });
  }

  async removeCriterion(id: string) {
    const actor = await this.actors.authorize('governance.leader-criteria.set');
    await this.db.$transaction(async (tx) => {
      const item = await tx.leaderCriterion.findUnique({ where: { id } });
      if (!item) throw RuleException.notFound('This criterion no longer exists.');
      await tx.leaderCriterion.delete({ where: { id } });
      await this.audit.log(actor, { action: `Removed leader criterion "${item.text}"`, module: MODULE, recordId: id }, tx);
    });
  }
}
