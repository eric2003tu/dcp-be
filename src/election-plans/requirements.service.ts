import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { scopeWhere } from '../common/actor.js';
import { iso } from '../common/dates.js';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, type Db } from '../database/tx.js';
import type { ElectionRequirementVersion } from '../generated/prisma/client.js';
import type { Requirement, RequirementKind, RequirementSet, RequirementVersionDto, SaveRequirementVersionDto } from './dto/election-plan.dto.js';
import { PUBLISHED_STATUSES, type PlanPosition } from './plan-rules.js';

export type AutomaticKind = 'verified-id' | 'share-capital-paid' | 'no-other-coop-role';
/** The document that proves each requirement; DCS checks the others itself. */
const DOCUMENT: Record<Exclude<RequirementKind, AutomaticKind>, NonNullable<Requirement['document']>> = {
  cv: 'cv',
  'higher-education': 'certificate',
  'discipline-record': 'discipline',
  'criminal-record': 'criminal',
  'passport-photo': 'photo',
};
export const isAutomatic = (kind: RequirementKind): kind is AutomaticKind => !(kind in DOCUMENT);

const requirement = (id: string, kind: RequirementKind, name: string, extra: Partial<Requirement> = {}): Requirement =>
  normal({ id, kind, name, enabled: true, mandatory: true, automatic: false, ...extra });

/** Whether a requirement is automatic, and its document, follow from its kind, whatever was sent. */
function normal({ document: _document, settings, ...item }: Requirement): Requirement {
  return {
    ...item,
    automatic: isAutomatic(item.kind),
    ...(isAutomatic(item.kind) ? {} : { document: DOCUMENT[item.kind] }),
    ...(settings && Object.keys(settings).length ? { settings } : {}),
  };
}

/** What DCS starts with: the requirements of the governance prompt, for each position of the two bodies. */
export const DEFAULT_SETS: RequirementSet[] = [
  'Chairperson of the Board',
  'Vice-Chairperson of the Board',
  'Secretary of the Board',
  'Supervisory Committee member',
].map((positionTitle) => ({
  positionTitle,
  requirements: [
    requirement('r-id', 'verified-id', 'Verified ID (NIDA)'),
    requirement('r-cv', 'cv', 'CV'),
    requirement('r-edu', 'higher-education', 'Certificate of higher education', { mandatory: false, settings: { minimumLevel: 'A1 (diploma)' } }),
    requirement('r-shares', 'share-capital-paid', 'Full share capital paid'),
    requirement('r-other', 'no-other-coop-role', 'No role in another cooperative'),
    requirement('r-disc', 'discipline-record', 'Discipline record'),
    requirement('r-crim', 'criminal-record', 'Criminal record', { settings: { maxAgeMonths: 6 } }),
    requirement('r-photo', 'passport-photo', 'Passport photo'),
  ],
}));
const INSTALLED = { version: 1, sets: DEFAULT_SETS, savedBy: 'Installation', savedAt: new Date('2026-12-09T00:00:00.000Z') };

/**
 * The requirements that apply to a position: those the plan ticked, as the
 * version defines them for a position of that name, or for any other.
 */
export function requirementsFor(sets: RequirementSet[], position: Pick<PlanPosition, 'title' | 'requirementIds'>): Requirement[] {
  const named = (title: string) => title.trim().toLowerCase();
  const own = sets.find((set) => named(set.positionTitle) === named(position.title));
  const known = new Map<string, Requirement>();
  for (const set of [...sets, ...(own ? [own] : [])]) {
    for (const item of set.requirements) if (item.enabled) known.set(item.id, item);
  }
  return [...known.values()].filter((item) => position.requirementIds.includes(item.id));
}

/** What candidates need for each position: saved as versions, never changed afterwards. */
@Injectable()
export class RequirementsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  /** Every version, newest first. */
  async versions(): Promise<RequirementVersionDto[]> {
    const actor = await this.actors.authorize('governance.requirements.save', 'governance.election.view', 'governance.vote.cast');
    const [rows, plans] = await Promise.all([
      this.db.electionRequirementVersion.findMany({ orderBy: { version: 'desc' } }),
      this.db.electionPlan.findMany({
        where: { ...scopeWhere(actor.scope), ...(actor.group === 'Members' ? { status: { in: [...PUBLISHED_STATUSES] } } : {}) },
        select: { id: true, title: true, requirementsVersion: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return (rows.length ? rows : [INSTALLED]).map((row) => this.toDto(row, plans));
  }

  async save(input: SaveRequirementVersionDto) {
    const actor = await this.actors.authorize('governance.requirements.save');
    const sets = input.sets.map((set) => ({ ...set, requirements: set.requirements.map(normal) }));
    const row = await this.db.$transaction(async (tx) => {
      await lockKey(tx, 'election-requirements');
      const last = await tx.electionRequirementVersion.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
      // Plans made so far use the version DCS came with: keep it as it was.
      if (!last) await tx.electionRequirementVersion.create({ data: INSTALLED });
      const saved = await tx.electionRequirementVersion.create({ data: { version: (last?.version ?? 1) + 1, sets, savedBy: actor.name } });
      await this.audit.log(
        actor,
        {
          action: `Saved election requirements, version ${saved.version}`,
          module: 'Governance',
          recordId: `requirements-${saved.version}`,
          detail: sets.map((set) => `${set.positionTitle}: ${set.requirements.filter((item) => item.enabled).length} requirements`).join('; '),
        },
        tx,
      );
      return saved;
    });
    return { message: 'Saved as a new version.', version: this.toDto(row, []) };
  }

  /** The sets of one version; `null` when there is no such version. */
  async sets(version: number, db: Db = this.db): Promise<RequirementSet[] | null> {
    const row = await db.electionRequirementVersion.findUnique({ where: { version }, select: { sets: true } });
    if (row) return row.sets as RequirementSet[];
    return version === INSTALLED.version ? INSTALLED.sets : null;
  }

  private toDto(
    row: Pick<ElectionRequirementVersion, 'version' | 'savedAt' | 'savedBy'> & { sets: unknown },
    plans: { id: string; title: string; requirementsVersion: number }[],
  ): RequirementVersionDto {
    return {
      version: row.version,
      savedAt: iso(row.savedAt),
      savedBy: row.savedBy,
      sets: row.sets as RequirementSet[],
      usedBy: plans.filter((plan) => plan.requirementsVersion === row.version).map((plan) => ({ planId: plan.id, title: plan.title })),
    };
  }
}
