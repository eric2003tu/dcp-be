import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, nextRef, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { scopeWhere } from '../common/actor.js';
import type { Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, today, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import { shareStandings } from './standing.js';
import type { MemberDocument } from '../generated/prisma/client.js';
import {
  DOCUMENT_LABEL,
  type IssueDocumentDto,
  type MemberDocumentDto,
  type MemberDocumentKind,
  type MemberStandingDto,
} from './dto/member-document.dto.js';

const MODULE = 'Membership';
const PERMISSION: Record<MemberDocumentKind, string> = {
  card: 'membership.card.issue',
  share: 'membership.certificate.issue',
  recognition: 'membership.recognition.issue',
};
const PREFIX: Record<MemberDocumentKind, string> = { card: 'CARD', share: 'CERT', recognition: 'REC' };

/** Why a card or certificate waits: what is left to pay on the shares. */
const notPaid = (member: string, standing: Pick<MemberStandingDto, 'shares' | 'due' | 'paid'>, document: string) =>
  standing.shares === 0
    ? `${member} holds no shares yet. ${document} is issued once shares are bought and fully paid.`
    : `${member} has ${rwf(Math.max(0, round2(standing.due - standing.paid)))} left to pay (${rwf(standing.paid)} of ${rwf(standing.due)} verified). ${document} is issued once the share capital is fully paid.`;

/** Columns that depend on the kind of document. */
type Extra = { shares?: number; value?: number; title?: string; period?: string; reason?: string; validUntil?: Date };
/** A membership card is valid until the end of the second year after it was issued. */
const cardUntil = (now: string) => toDay(`${Number(now.slice(0, 4)) + 2}-12-31`);

/** Membership cards, shareholder certificates and recognition certificates, issued by the BOD Chairperson or Secretary. */
@Injectable()
export class MemberDocumentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  toDto(row: MemberDocument): MemberDocumentDto {
    return {
      ...meta(row),
      kind: row.kind as MemberDocumentKind,
      number: row.id,
      member: row.member,
      memberNumber: row.memberNumber,
      cooperative: row.cooperative,
      shares: row.shares,
      value: num(row.value),
      title: row.title,
      period: row.period,
      reason: row.reason,
      validUntil: day(row.validUntil),
      issuedBy: row.issuedBy,
      issuedByRole: row.issuedByRole,
      issuedOn: day(row.issuedOn),
      chairperson: row.chairperson,
      secretary: row.secretary,
      status: row.status as 'Issued' | 'Replaced',
    };
  }

  /** Issuers and roles with "all" access see every document; others their own. */
  async list() {
    const actor = await this.actors.authorize(
      'membership.certificate.view',
      'membership.id.view',
      'membership.card.issue',
      'membership.certificate.issue',
    );
    const seesAll =
      this.actors.levelOf('membership.certificate.view') === 'all' ||
      (await this.actors.can('membership.card.issue')) ||
      (await this.actors.can('membership.certificate.issue'));
    const rows = await this.db.memberDocument.findMany({
      where: { ...scopeWhere(actor.scope), ...(seesAll ? {} : { member: actor.name }) },
      orderBy: [{ issuedOn: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  /** Each member's standing: status, shares, share capital due and paid. */
  async standings(db: Db = this.db, cooperativeId?: string): Promise<MemberStandingDto[]> {
    if (!cooperativeId) {
      const actor = await this.actors.authorize('membership.card.issue', 'membership.certificate.issue', 'membership.recognition.issue');
      cooperativeId = actor.cooperativeId;
    }
    if (!cooperativeId) return [];
    return shareStandings(db, cooperativeId);
  }

  async issue(input: IssueDocumentDto) {
    const actor = await this.actors.authorize(PERMISSION[input.kind]);
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's Board issues these documents.");
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `documents:${actor.cooperativeId}:${input.member}`);
      const standing = (await this.standings(tx, actor.cooperativeId)).find((entry) => entry.name === input.member);
      if (!standing) throw new RuleException('Choose a member of the cooperative.', { member: 'Not a member.' });
      const owned = await tx.memberDocument.findMany({ where: { cooperativeId: actor.cooperativeId, member: input.member, status: 'Issued' } });
      let extra: Extra = {};
      switch (input.kind) {
        case 'card':
          if (standing.status !== 'Active') {
            throw new RuleException(`${input.member} is not an active member, so no card can be issued.`);
          }
          // Member features plan, M6: no membership ID card before the shares are fully paid.
          if (!standing.fullyPaid) throw RuleException.conflict(notPaid(input.member, standing, 'The membership card'));
          extra = { validUntil: cardUntil(today()) };
          break;
        case 'share':
          if (!standing.fullyPaid) throw RuleException.conflict(notPaid(input.member, standing, 'The shareholder certificate'));
          if (owned.some((doc) => doc.kind === 'share' && doc.shares === standing.shares)) {
            throw RuleException.conflict(`${input.member} already has a certificate for ${standing.shares} shares.`);
          }
          extra = { shares: standing.shares, value: standing.due };
          break;
        case 'recognition': {
          const fields: Record<string, string> = {};
          if (!input.title) fields['title'] = 'Choose the recognition.';
          if (!input.period) fields['period'] = 'Enter the period, e.g. 2026.';
          if (input.reason.length < 10) fields['reason'] = 'Write why the member is recognised (10 characters or more).';
          if (Object.keys(fields).length) throw new RuleException('Check the highlighted fields.', fields);
          extra = { title: input.title, period: input.period, reason: input.reason };
          break;
        }
      }
      const row = await this.save(tx, actor, input.kind, standing, extra);
      return { message: `${DOCUMENT_LABEL[input.kind]} ${row.id} issued to ${row.member}.`, document: this.toDto(row) };
    });
  }

  /**
   * Once a member's shares are fully paid (the Chair just approved the last
   * payment), DCS issues the membership card, unless they hold a valid one,
   * and the share certificate for the shares they now hold.
   */
  async issueWhenPaid(tx: Tx, actor: Actor, member: string): Promise<string[]> {
    const standing = (await this.standings(tx, actor.cooperativeId)).find((entry) => entry.name === member);
    if (!standing?.fullyPaid || standing.status !== 'Active') return [];
    const owned = await tx.memberDocument.findMany({ where: { cooperativeId: actor.cooperativeId, member, status: 'Issued' } });
    const issued: string[] = [];
    if (!owned.some((doc) => doc.kind === 'card' && (!doc.validUntil || day(doc.validUntil) >= today()))) {
      issued.push((await this.save(tx, actor, 'card', standing, { validUntil: cardUntil(today()) })).id);
    }
    if (!owned.some((doc) => doc.kind === 'share' && doc.shares === standing.shares)) {
      issued.push((await this.save(tx, actor, 'share', standing, { shares: standing.shares, value: standing.due })).id);
    }
    return issued;
  }

  /** Saves a document under its next number; a card or certificate replaces the one before. */
  private async save(tx: Tx, actor: Actor, kind: MemberDocumentKind, standing: MemberStandingDto, extra: Extra) {
    const [coop, leaders] = await Promise.all([
      tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } }),
      tx.account.findMany({
        where: { cooperativeId: actor.cooperativeId, status: 'Active', role: { in: ['bod-chairperson', 'bod-secretary'] } },
        select: { role: true, name: true },
      }),
    ]);
    if (kind !== 'recognition') {
      await tx.memberDocument.updateMany({
        where: { cooperativeId: actor.cooperativeId, member: standing.name, kind, status: 'Issued' },
        data: { status: 'Replaced', ...touched(actor) },
      });
    }
    const number = await nextRef(tx, PREFIX[kind]);
    const row = await tx.memberDocument.create({
      data: {
        ...created(actor, number),
        kind,
        member: standing.name,
        memberNumber: standing.number,
        cooperative: coop.name,
        issuedBy: actor.name,
        issuedByRole: actor.roleShortName,
        issuedOn: toDay(today()),
        chairperson: leaders.find((leader) => leader.role === 'bod-chairperson')?.name ?? '',
        secretary: leaders.find((leader) => leader.role === 'bod-secretary')?.name ?? '',
        status: 'Issued',
        ...extra,
      },
    });
    await this.audit.log(
      actor,
      {
        action: `Issued ${DOCUMENT_LABEL[kind].toLowerCase()} ${row.id} to ${row.member}`,
        module: MODULE,
        recordId: row.id,
        detail:
          kind === 'share'
            ? `${row.shares} shares, ${rwf(num(row.value))}`
            : kind === 'recognition'
              ? `${row.title} · ${row.period}: ${row.reason}`
              : `Valid until ${day(row.validUntil)}`,
      },
      tx,
    );
    return row;
  }
}
