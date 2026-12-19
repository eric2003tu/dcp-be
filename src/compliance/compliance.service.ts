import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AccessService } from '../access/access.service.js';
import type { RoleId } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { FilesService } from '../files/files.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { day, today, toDay } from '../common/dates.js';
import type { ComplianceCase, CorrectiveAction, ExternalReview, GaItem, Prisma } from '../generated/prisma/client.js';
import {
  GA_STAGE,
  KIND_LABEL,
  KIND_PREFIX,
  NOT_ASSESSED,
  REPORT_SIGNATURES,
  REVIEW_LAST,
  REVIEW_STAGES,
  STAGES,
  STAGE_STATUS,
  type AddActionDto,
  type AdvanceReviewDto,
  type AssignDisputeDto,
  type CaseKind,
  type CaseReportDto,
  type ChecklistItemDto,
  type ComplianceCaseDto,
  type DecideRequestDto,
  type EditRequestDto,
  type FindingInputDto,
  type GaDecisionDto,
  type PlanCaseDto,
  type ProgressDto,
  type ProvideRecordDto,
  type RequestReviewDto,
  type ReviewReportDto,
  type SaveReportDto,
  type SubmitGaDto,
  type SubmitRequestDto,
  type VerifyActionDto,
} from './dto/compliance.dto.js';

const MODULE = 'Compliance';
type Case = Omit<ComplianceCaseDto, 'stageName' | 'blocker'>;
type Finding = NonNullable<Case['findings']>[number];

const json = <T>(value: unknown): T | undefined => (value === null || value === undefined ? undefined : (value as T));
const clean = (value: string | null) => value ?? undefined;
const isClosed = (item: Pick<Case, 'status'>) => item.status === 'Closed';

/**
 * Audits, inspections and arbitration cases, external RCA reviews, General
 * Assembly decisions and corrective actions. Every rule that decides whether
 * a step is allowed lives here.
 */
@Injectable()
export class ComplianceService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly accounts: AccountsService,
    private readonly notifier: Notifier,
  ) {}

  // ── Mapping ──────────────────────────────────────────────────────────

  private toCase(row: ComplianceCase): Case {
    const item: Case = {
      ref: row.ref,
      kind: row.kind as CaseKind,
      title: row.title,
      cooperativeId: row.cooperativeId,
      cooperative: row.cooperative,
      origin: row.origin,
      requester: row.requester,
      requesterRole: row.requesterRole,
      urgency: row.urgency === 'Urgent' ? 'Urgent' : 'Normal',
      requestedOn: day(row.requestedOn),
      description: row.description,
      stage: row.stage,
      status: row.status,
    };
    const optional = {
      category: clean(row.category),
      scope: clean(row.scope),
      period: clean(row.period),
      lead: clean(row.lead),
      team: clean(row.team),
      schedule: clean(row.schedule),
      location: clean(row.location),
      conflictCheck: clean(row.conflictCheck),
      records: json<Case['records']>(row.records),
      checklist: json<Case['checklist']>(row.checklist),
      findings: json<Case['findings']>(row.findings),
      report: json<CaseReportDto>(row.report),
      responses: json<Case['responses']>(row.responses),
      closedReason: clean(row.closedReason),
      decision: clean(row.decision),
      dispute: json<Case['dispute']>(row.dispute),
    };
    for (const [key, value] of Object.entries(optional)) if (value !== undefined) (item as Record<string, unknown>)[key] = value;
    return item;
  }

  private toData(item: Case): Prisma.ComplianceCaseUpdateInput {
    const value = (v: unknown) => (v === undefined ? null : (v as Prisma.InputJsonValue));
    return {
      title: item.title,
      description: item.description,
      urgency: item.urgency,
      stage: item.stage,
      status: item.status,
      category: item.category ?? null,
      scope: item.scope ?? null,
      period: item.period ?? null,
      lead: item.lead ?? null,
      team: item.team ?? null,
      schedule: item.schedule ?? null,
      location: item.location ?? null,
      conflictCheck: item.conflictCheck ?? null,
      records: value(item.records) as never,
      checklist: value(item.checklist) as never,
      findings: value(item.findings) as never,
      report: value(item.report) as never,
      responses: value(item.responses) as never,
      closedReason: item.closedReason ?? null,
      decision: item.decision ?? null,
      dispute: value(item.dispute) as never,
    };
  }

  private toDto(item: Case, openActions: number): ComplianceCaseDto {
    return { ...item, stageName: STAGES[item.kind][item.stage] ?? '', blocker: this.advanceBlocker(item, openActions) };
  }

  private reviewDto(row: ExternalReview) {
    return {
      ref: row.ref,
      caseRef: row.caseRef,
      finding: row.finding,
      requestedBy: row.requestedBy,
      requestedOn: day(row.requestedOn),
      reason: row.reason,
      files: row.files,
      stage: row.stage,
      stageName: REVIEW_STAGES[row.stage] ?? '',
      ...(row.officer ? { officer: row.officer } : {}),
      ...(row.reportSummary ? { reportSummary: row.reportSummary } : {}),
      documents: FilesService.refs(row.documents),
      reportFiles: FilesService.refs(row.reportFiles),
    };
  }

  private gaDto(row: GaItem) {
    return {
      caseRef: row.caseRef,
      agendaItem: row.agendaItem,
      meetingDate: day(row.meetingDate),
      resolution: row.resolution,
      decision: row.decision as 'Pending' | 'Validated' | 'Returned for clarification',
      papers: row.papers,
      ...(row.quorum ? { quorum: row.quorum } : {}),
      ...(row.recordedBy ? { recordedBy: row.recordedBy } : {}),
      ...(row.note ? { note: row.note } : {}),
    };
  }

  private actionDto(row: CorrectiveAction) {
    return {
      ref: row.ref,
      caseRef: row.caseRef,
      action: row.action,
      owner: row.owner,
      ownerRole: row.ownerRole,
      due: day(row.due),
      evidence: row.evidence,
      verification: row.verification as 'Pending' | 'Submitted' | 'Checked' | 'Verified',
      status: row.status as 'Open' | 'Planned' | 'Awaiting verification' | 'Closed',
      ...(row.progressNote ? { progressNote: row.progressNote } : {}),
      ...(row.returnReason ? { returnReason: row.returnReason } : {}),
      ...(row.verifiedBy ? { verifiedBy: row.verifiedBy } : {}),
      overdue: row.status !== 'Closed' && day(row.due) < today(),
    };
  }

  // ── Rules ────────────────────────────────────────────────────────────

  /** What still stops the report from going to the GA, or `null` once it is signed. */
  private reportBlocker(item: Case): string | null {
    const report = item.report;
    if (!report) return 'The SC Secretary prepares the report in DCS and sends it for review.';
    switch (report.status) {
      case 'Draft':
        return 'The SC Secretary finishes the report and sends it for review.';
      case 'Changes requested':
        return 'The reviewer asked for changes: the SC Secretary updates the report and sends it again.';
      case 'In review':
        return 'Waiting for a committee member to review the report.';
      case 'Accepted':
        return `Waiting for committee signatures (${report.signatures.length} of ${REPORT_SIGNATURES}).`;
      default:
        return null;
    }
  }

  /** Why the case cannot move to its next stage yet, or `null` when it can. */
  private advanceBlocker(item: Case, openActions: number): string | null {
    if (isClosed(item)) return 'The case is closed.';
    const stage = STAGES[item.kind][item.stage] ?? '';
    const last = item.stage === STAGES[item.kind].length - 1;
    if (item.kind !== 'arbitration' && item.stage === GA_STAGE[item.kind]) return 'Waiting for the General Assembly decision.';
    if (item.kind !== 'arbitration' && item.stage === GA_STAGE[item.kind] - 1) {
      return this.reportBlocker(item) ?? 'Submit the report to the General Assembly.';
    }
    if ((stage === 'Plan & assign' || stage === 'Plan & checklist') && (!item.lead || !item.schedule)) {
      return 'Record the plan: lead and schedule.';
    }
    if (stage === 'Prepare records') {
      if (!item.records?.length) return 'Request the records the audit needs.';
      const missing = item.records.filter((record) => !record.received).length;
      if (missing) return `${missing} requested record${missing > 1 ? 's' : ''} not received yet.`;
    }
    if (stage === 'Inspect & assess') {
      if (!item.checklist?.length) return 'Assess at least one checklist requirement.';
      const waiting = item.checklist.filter((check) => check.result === NOT_ASSESSED).length;
      if (waiting) return `${waiting} requirement${waiting > 1 ? 's are' : ' is'} not assessed yet.`;
    }
    if (stage === 'Findings' && !item.findings?.length) return 'Record at least one finding.';
    if (stage === 'Jurisdiction check' && !item.dispute?.arbitrator) return 'Appoint the arbitrator before setting up the panel.';
    if (stage === 'Independent panel' && !item.dispute?.hearing) return 'Set the hearing date and place.';
    if (stage === 'Decision / award' && !item.decision) return 'Record the decision or award.';
    if (last && openActions) return `${openActions} corrective action${openActions > 1 ? 's are' : ' is'} still open.`;
    return null;
  }

  // ── Reading ──────────────────────────────────────────────────────────

  /** All cases with "all" access (in scope), only the person's own requests with "own". */
  async cases(): Promise<ComplianceCaseDto[]> {
    const actor = await this.actors.authorize('compliance.case.view', 'compliance.request.create', 'compliance.arbitration.decide');
    const level = this.actors.levelOf('compliance.case.view');
    const own = level !== 'all' && !(await this.actors.can('compliance.arbitration.decide'));
    const rows = await this.db.complianceCase.findMany({
      where: { ...scopeWhere(actor.scope), ...(own ? { requester: actor.name } : {}) },
      orderBy: { requestedOn: 'desc' },
    });
    const open = await this.openActions(this.db, rows.map((row) => row.ref));
    return rows.map((row) => this.toDto(this.toCase(row), open.get(row.ref) ?? 0));
  }

  async getCase(ref: string) {
    const item = (await this.cases()).find((entry) => entry.ref === ref);
    if (!item) throw RuleException.notFound('Case not found.');
    return item;
  }

  async reviews() {
    const actor = await this.actors.authorize('compliance.case.view', 'compliance.external-review.request', 'compliance.external-review.handle');
    const rows = await this.db.externalReview.findMany({ where: scopeWhere(actor.scope), orderBy: { requestedOn: 'desc' } });
    return rows.map((row) => this.reviewDto(row));
  }

  async gaItems() {
    const actor = await this.actors.authorize('compliance.case.view', 'compliance.ga.record');
    const rows = await this.db.gaItem.findMany({ where: scopeWhere(actor.scope), orderBy: { meetingDate: 'desc' } });
    return rows.map((row) => this.gaDto(row));
  }

  /** Corrective actions; with "own" access, those the person is responsible for. */
  async actions() {
    const actor = await this.actors.authorize('compliance.action.view', 'compliance.action.update');
    const own = this.actors.levelOf('compliance.action.view') === 'own' || !(await this.actors.can('compliance.action.view'));
    const rows = await this.db.correctiveAction.findMany({
      where: { ...scopeWhere(actor.scope), ...(own ? { owner: actor.name } : {}) },
      orderBy: { due: 'asc' },
    });
    return rows.map((row) => this.actionDto(row));
  }

  // ── Requests ─────────────────────────────────────────────────────────

  async submit(input: SubmitRequestDto) {
    const actor = await this.actors.authorize('compliance.request.create');
    if (!actor.cooperativeId) throw RuleException.forbidden('Requests come from the people of a cooperative.');
    return this.db.$transaction(async (tx) => {
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
      const ref = await nextRef(tx, KIND_PREFIX[input.kind], { year: Number(input.date.slice(0, 4)) });
      const row = await tx.complianceCase.create({
        data: {
          ref,
          kind: input.kind,
          title: input.title,
          cooperativeId: coop.id,
          cooperative: coop.name,
          origin:
            actor.group === 'Supervisory Committee'
              ? 'Planned by Supervisory Committee'
              : `Requested by ${actor.role === 'member' ? 'a member' : actor.roleShortName}`,
          requester: actor.name,
          requesterId: actor.id,
          requesterRole: actor.roleShortName,
          urgency: input.urgency,
          requestedOn: toDay(input.date),
          description: input.description,
          stage: 0,
          status: 'Submitted',
          ...(input.kind === 'audit' ? { records: [], findings: [] } : {}),
          ...(input.kind === 'inspection' ? { checklist: [], findings: [] } : {}),
        },
      });
      await this.log(tx, actor, row.ref, `Submitted ${KIND_LABEL[input.kind].toLowerCase()} request ${row.ref}: ${row.title}`, '', row.cooperativeId);
      return { message: `Request ${row.ref} submitted.`, case: this.toDto(this.toCase(row), 0) };
    });
  }

  /** The requester corrects their request until it is accepted. */
  async editRequest(ref: string, input: EditRequestDto) {
    const actor = await this.actors.authorize('compliance.request.create');
    return this.step(ref, actor, async (item, tx) => {
      await this.requireRequester(tx, actor, item, 'Only the requester can edit a request.');
      if (item.stage !== 0) throw RuleException.conflict('The request has been accepted; it can no longer be edited.');
      const changed = (['title', 'description', 'urgency'] as const).filter((key) => item[key] !== input[key]);
      Object.assign(item, input);
      return { action: `Edited request ${ref}`, detail: changed.length ? `Changed: ${changed.join(', ')}` : '', message: 'Request updated.' };
    });
  }

  /** Accept (to planning) or reject a new request, by the Supervisory Committee Chair or RCA. */
  async decideRequest(ref: string, input: DecideRequestDto) {
    const actor = await this.actors.authorize('compliance.request.decide');
    const accepted = input.decision === 'accept';
    const result = await this.step(ref, actor, async (item, tx) => {
      // RCA is the independent channel: disputes are theirs, audits and inspections the committee's.
      const rca = actor.group !== 'Supervisory Committee';
      if (rca !== (item.kind === 'arbitration')) {
        throw RuleException.forbidden(rca ? "The cooperative's Supervisory Committee decides on this request." : 'RCA decides on disputes.');
      }
      if (item.stage !== 0) throw RuleException.conflict('The request was already accepted.');
      if (await this.isRequester(tx, actor, item)) throw RuleException.forbidden('You made this request: another person must decide on it.');
      if (!accepted) {
        item.status = 'Closed';
        item.closedReason = `Declined: ${input.reason}`;
        await this.tellRequester(tx, item, { title: `Request ${ref} declined`, detail: `"${item.title}" was declined. Reason: ${input.reason}` });
        return { action: `Declined request ${ref}`, detail: `Reason: ${input.reason}`, message: 'Request declined. The requester is notified with the reason.' };
      }
      item.stage = 1;
      item.status = STAGE_STATUS[item.kind][1] ?? item.status;
      const to = STAGES[item.kind][1] ?? '';
      await this.tellRequester(tx, item, { title: `Request ${ref} accepted`, detail: `"${item.title}" was accepted and is now being handled.` });
      return { action: `Accepted request ${ref}`, detail: input.reason, message: `Request accepted and moved to "${to}". The requester is notified.` };
    });
    this.emailRequester(result.case, accepted ? 'accepted' : 'declined', accepted ? {} : { reason: input.reason });
    return result;
  }

  // ── Workflow steps ───────────────────────────────────────────────────

  /** Case steps are run by the Supervisory Committee, or by RCA for arbitration. */
  private async caseActor(ref: string, ...extra: string[]) {
    const row = await this.db.complianceCase.findUnique({ where: { ref }, select: { kind: true } });
    if (!row) throw RuleException.notFound('Case not found.');
    return this.actors.authorize(row.kind === 'arbitration' ? 'compliance.arbitration.decide' : 'compliance.case.manage', ...extra);
  }

  /** Locks the case, runs the step on it, saves it and logs the step: all or nothing. */
  private async step<T>(
    ref: string,
    actor: Actor,
    change: (item: Case, tx: Tx) => Promise<{ action: string; detail?: string; message: string; extra?: T }> | { action: string; detail?: string; message: string; extra?: T },
  ) {
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ComplianceCase', ref);
      const row = await tx.complianceCase.findUnique({ where: { ref } });
      if (!row || !actsOn(actor, row.cooperativeId)) throw RuleException.notFound('Case not found.');
      const item = this.toCase(row);
      if (isClosed(item)) throw new RuleException('The case is closed.');
      const result = await change(item, tx);
      const saved = await tx.complianceCase.update({ where: { ref }, data: this.toData(item) });
      await this.log(tx, actor, ref, result.action, `${result.detail ?? ''}${capacity(actor)}`, row.cooperativeId);
      const open = (await this.openActions(tx, [ref])).get(ref) ?? 0;
      return { message: result.message, case: this.toDto(this.toCase(saved), open), ...result.extra } as {
        message: string;
        case: ComplianceCaseDto;
      } & T;
    });
  }

  async advance(ref: string) {
    const actor = await this.caseActor(ref);
    let accepted = false;
    const result = await this.step(ref, actor, async (item, tx) => {
      const blocker = this.advanceBlocker(item, (await this.openActions(tx, [ref])).get(ref) ?? 0);
      if (blocker) throw new RuleException(blocker);
      const from = STAGES[item.kind][item.stage] ?? '';
      // Leaving the first step means the request was accepted: tell the requester.
      if (item.stage === 0 && STAGES[item.kind].length > 1) {
        accepted = true;
        await this.tellRequester(tx, item, {
          title: `Request ${ref} accepted`,
          detail: `"${item.title}" was accepted and is now being handled.`,
        });
      }
      if (item.stage === STAGES[item.kind].length - 1) {
        item.status = 'Closed';
        item.closedReason = 'All steps completed.';
        return { action: `Closed case ${ref}`, detail: `From "${from}"`, message: 'Case closed.' };
      }
      item.stage += 1;
      item.status = STAGE_STATUS[item.kind][item.stage] ?? item.status;
      const to = STAGES[item.kind][item.stage] ?? '';
      return {
        action: `Moved case ${ref} to "${to}"`,
        detail: `From "${from}"`,
        message: accepted ? `Request accepted and moved to "${to}". The requester is notified.` : `Moved to "${to}".`,
      };
    });
    if (accepted) this.emailRequester(result.case, 'accepted');
    return result;
  }

  /** The committee (or RCA for arbitration) declines a request at intake. */
  async reject(ref: string, reason: string) {
    const actor = await this.caseActor(ref);
    const result = await this.step(ref, actor, async (item, tx) => {
      if (item.stage !== 0) throw new RuleException('Only a new request can be declined.');
      item.status = 'Closed';
      item.closedReason = `Declined: ${reason}`;
      await this.tellRequester(tx, item, { title: `Request ${ref} declined`, detail: `"${item.title}" was declined. Reason: ${reason}` });
      return { action: `Declined request ${ref}`, detail: `Reason: ${reason}`, message: 'Request declined. The requester is notified with the reason.' };
    });
    this.emailRequester(result.case, 'declined', { reason });
    return result;
  }

  /** The requester withdraws a request not taken up yet. */
  async withdraw(ref: string, reason: string) {
    const actor = await this.actors.authorize('compliance.request.create');
    return this.step(ref, actor, (item) => {
      if (item.requester !== actor.name) throw RuleException.forbidden('Only the requester can withdraw a request.');
      if (item.stage !== 0) throw new RuleException('The request has been accepted; it can no longer be withdrawn.');
      item.status = 'Closed';
      item.closedReason = `Withdrawn by the requester: ${reason}`;
      return { action: `Withdrew request ${ref}`, detail: `Reason: ${reason}`, message: 'Request withdrawn.' };
    });
  }

  /** RCA records the parties, the arbitrator and the hearing of a dispute. */
  async assignDispute(ref: string, input: AssignDisputeDto) {
    const actor = await this.actors.authorize('compliance.arbitration.decide');
    return this.step(ref, actor, (item) => {
      if (item.kind !== 'arbitration') throw new RuleException('Only disputes have an arbitrator.');
      item.dispute = { ...input, progress: item.dispute?.progress ?? [] };
      item.lead = input.arbitrator;
      return {
        action: `Assigned arbitrator ${input.arbitrator} to ${ref}`,
        detail: `${input.complainant} v. ${input.respondent}${input.hearing ? `; hearing ${input.hearing}` : ''}`,
        message: 'Parties, arbitrator and hearing saved.',
      };
    });
  }

  async plan(ref: string, input: PlanCaseDto) {
    const actor = await this.caseActor(ref);
    const summary = `Lead ${input.lead}${input.team ? `, team ${input.team}` : ''}; ${input.schedule}${input.location ? ` at ${input.location}` : ''}`;
    const result = await this.step(ref, actor, async (item, tx) => {
      if (item.kind !== 'arbitration' && item.stage >= GA_STAGE[item.kind]) {
        throw new RuleException('The plan cannot change once the report is with the General Assembly.');
      }
      Object.assign(item, input);
      await this.tellRequester(tx, item, { title: `Request ${ref} planned`, detail: `"${item.title}": ${summary}.` });
      return { action: `Recorded the plan of ${ref}`, detail: summary, message: 'Plan saved. The requester is notified.' };
    });
    this.emailRequester(result.case, 'planned', { plan: `When and who: ${summary}.` });
    return result;
  }

  async requestRecord(ref: string, record: string) {
    const actor = await this.caseActor(ref);
    return this.step(ref, actor, (item) => {
      item.records ??= [];
      if (item.records.some((entry) => entry.item.toLowerCase() === record.toLowerCase())) {
        throw RuleException.conflict('This record is already requested.');
      }
      item.records.push({ item: record, received: false });
      return { action: `Requested record "${record}" for ${ref}`, message: 'Record requested from the cooperative.' };
    });
  }

  async setRecordReceived(ref: string, record: string, received: boolean) {
    const actor = await this.caseActor(ref, 'compliance.case.respond');
    return this.step(ref, actor, (item) => {
      const entry = item.records?.find((row) => row.item === record);
      if (!entry) throw RuleException.notFound('Record not found.');
      entry.received = received;
      return {
        action: `${received ? 'Received' : 'Reopened'} record "${record}" for ${ref}`,
        message: received ? 'Marked as received.' : 'Marked as not received.',
      };
    });
  }

  /** Management hands a requested record over, with its document. */
  async provideRecord(ref: string, input: ProvideRecordDto) {
    const actor = await this.actors.authorize('compliance.case.respond', 'compliance.case.manage');
    return this.step(ref, actor, async (item, tx) => {
      const entry = item.records?.find((row) => row.item === input.record);
      if (!entry) throw RuleException.notFound('This record is not on the list of the case.');
      if (item.kind !== 'arbitration' && item.stage >= GA_STAGE[item.kind]) {
        throw RuleException.conflict('Records are closed once the report is with the General Assembly.');
      }
      const files = await this.files.attach(tx, actor, input.files, entry.files ?? []);
      if (!files.length) throw new RuleException('Attach the document of the record.', { files: 'Attach at least one document.' });
      Object.assign(entry, { received: true, providedBy: actor.name, providedAt: new Date().toISOString(), note: input.note, files });
      return {
        action: `Provided record "${input.record}" for ${ref}`,
        detail: files.map((file) => file.name).join(', '),
        message: 'Record provided. The committee can open the document.',
      };
    });
  }

  /** The committee takes back a record it asked for by mistake. */
  async removeRecord(ref: string, record: string) {
    const actor = await this.caseActor(ref);
    return this.step(ref, actor, (item) => {
      this.beforeSignature(item, 'The list of records');
      const entry = item.records?.find((row) => row.item === record);
      if (!entry) throw RuleException.notFound('Record not found.');
      if (entry.files?.length) throw RuleException.conflict('This record was already provided. Mark it as not received instead, with the reason.');
      item.records = item.records!.filter((row) => row !== entry);
      return { action: `Removed record "${record}" from ${ref}`, message: 'Record removed from the list.' };
    });
  }

  async removeRequirement(ref: string, name: string) {
    const actor = await this.caseActor(ref);
    return this.step(ref, actor, (item) => {
      this.beforeSignature(item, 'The checklist');
      const entry = item.checklist?.find((check) => check.item === name);
      if (!entry) throw RuleException.notFound('Requirement not found.');
      item.checklist = item.checklist!.filter((check) => check !== entry);
      return { action: `Removed requirement "${name}" from ${ref}`, detail: `It was ${entry.result}`, message: 'Requirement removed from the checklist.' };
    });
  }

  async saveChecklistItem(ref: string, input: ChecklistItemDto) {
    const actor = await this.caseActor(ref);
    return this.step(ref, actor, (item) => {
      item.checklist ??= [];
      const row = { item: input.item, evidence: input.evidence, result: input.result, note: input.note };
      if (input.original) {
        const entry = item.checklist.find((check) => check.item === input.original);
        if (!entry) throw RuleException.notFound('Requirement not found.');
        if (item.checklist.some((check) => check !== entry && check.item === input.item)) {
          throw RuleException.conflict('This requirement is already on the checklist.');
        }
        Object.assign(entry, row);
      } else {
        if (item.checklist.some((check) => check.item === input.item)) {
          throw RuleException.conflict('This requirement is already on the checklist.');
        }
        item.checklist.push(row);
      }
      return input.result === NOT_ASSESSED
        ? { action: `Added requirement "${input.item}" to ${ref}, to assess`, message: 'Requirement added. Assess it during the visit.' }
        : { action: `Assessed "${input.item}" in ${ref}: ${input.result}`, detail: input.note, message: 'Checklist updated.' };
    });
  }

  async addFinding(ref: string, input: FindingInputDto) {
    const actor = await this.caseActor(ref);
    return this.step(ref, actor, (item) => {
      if (item.kind !== 'arbitration' && item.stage >= GA_STAGE[item.kind]) {
        throw new RuleException('Findings are final once the report is with the General Assembly.');
      }
      item.findings ??= [];
      const finding: Finding = {
        // After the highest number used, so a deleted finding's number is not given twice.
        id: `${KIND_PREFIX[item.kind]}-F${String(Math.max(0, ...item.findings.map((entry) => Number(/(\d+)$/.exec(entry.id)?.[1] ?? 0))) + 1).padStart(2, '0')}`,
        ...input,
      };
      item.findings.push(finding);
      return { action: `Recorded finding ${finding.id} in ${ref}: ${input.title}`, detail: `Severity ${input.severity}`, message: `Finding ${finding.id} recorded.` };
    });
  }

  async editFinding(ref: string, id: string, input: FindingInputDto) {
    const actor = await this.actors.authorize('compliance.case.manage');
    return this.step(ref, actor, (item) => {
      this.beforeSignature(item, 'Findings');
      const finding = item.findings?.find((entry) => entry.id === id);
      if (!finding) throw RuleException.notFound('Finding not found.');
      const detail = (['title', 'severity', 'recommendation'] as const)
        .filter((key) => finding[key] !== input[key])
        .map((key) => `${key}: "${finding[key]}" → "${input[key]}"`)
        .join('; ');
      Object.assign(finding, input);
      return { action: `Edited finding ${id} of ${ref}`, detail, message: `Finding ${id} updated.` };
    });
  }

  /** Deletes a finding recorded by mistake; the audit log keeps it with the reason. */
  async deleteFinding(ref: string, id: string, reason: string) {
    const actor = await this.actors.authorize('compliance.case.manage');
    return this.step(ref, actor, async (item, tx) => {
      this.beforeSignature(item, 'Findings');
      const finding = item.findings?.find((entry) => entry.id === id);
      if (!finding) throw RuleException.notFound('Finding not found.');
      if (item.responses?.length) throw RuleException.conflict('The cooperative has already responded to the findings: edit the finding instead.');
      // A review names its finding by id, alone or followed by the title.
      if (await tx.externalReview.count({ where: { caseRef: ref, finding: { startsWith: id } } })) {
        throw RuleException.conflict('RCA is reviewing this finding: it cannot be deleted.');
      }
      item.findings = item.findings!.filter((entry) => entry !== finding);
      return {
        action: `Deleted finding ${id} of ${ref}: ${finding.title}`,
        detail: `Reason: ${reason}. Severity ${finding.severity}. Recommendation: ${finding.recommendation}`,
        message: `Finding ${id} deleted.`,
      };
    });
  }

  /** The Board and staff respond to findings; they cannot edit the committee's findings. */
  async respond(ref: string, text: string) {
    const actor = await this.actors.authorize('compliance.case.respond');
    return this.step(ref, actor, (item) => {
      if (!item.findings?.length) throw new RuleException('There are no findings to respond to yet.');
      item.responses ??= [];
      item.responses.push({ by: actor.name, role: actor.roleShortName, text, at: new Date().toISOString() });
      return { action: `Responded to the findings of ${ref}`, message: 'Response recorded. It goes to the General Assembly with the report.' };
    });
  }

  async recordDecision(ref: string, decision: string) {
    const actor = await this.actors.authorize('compliance.arbitration.decide');
    return this.step(ref, actor, (item) => {
      if (item.kind !== 'arbitration') throw new RuleException('Only arbitration cases have a decision.');
      if (STAGES.arbitration[item.stage] !== 'Decision / award') {
        throw new RuleException('Record the decision at the Decision / award step.');
      }
      item.decision = decision;
      return { action: `Recorded the arbitration decision on ${ref}`, message: 'Decision recorded.' };
    });
  }

  // ── The committee's report ───────────────────────────────────────────

  private editableReport(item: Case) {
    if (item.kind === 'arbitration') throw new RuleException('Arbitration has no committee report.');
    if (item.stage !== GA_STAGE[item.kind] - 1) {
      throw new RuleException(`The report is prepared at the “${STAGES[item.kind][GA_STAGE[item.kind] - 1]}” step.`);
    }
  }

  async saveReport(ref: string, input: SaveReportDto) {
    const actor = await this.actors.authorize('compliance.report.prepare');
    return this.step(ref, actor, (item) => {
      this.editableReport(item);
      const current = item.report;
      if (current && ['In review', 'Accepted', 'Signed'].includes(current.status)) {
        throw new RuleException(
          current.status === 'In review'
            ? "The report is being reviewed. Wait for the reviewer's decision."
            : 'The report is accepted and can no longer be changed.',
        );
      }
      if (input.submit) {
        const short = (['summary', 'conclusion'] as const).filter((key) => input[key].length < 20);
        if (short.length) {
          throw new RuleException(
            'Write the summary and the conclusion (20 characters or more) before sending.',
            Object.fromEntries(short.map((key) => [key, 'Too short to send for review.'])),
          );
        }
      }
      const now = new Date().toISOString();
      item.report = {
        status: input.submit ? 'In review' : 'Draft',
        // Version 1 until a reviewer asks for changes; each resubmission after that is a new version.
        version: !current ? 1 : input.submit && current.status === 'Changes requested' ? current.version + 1 : current.version,
        summary: input.summary,
        scopeAndMethod: input.scopeAndMethod,
        conclusion: input.conclusion,
        preparedBy: actor.name,
        preparedAt: now,
        submittedAt: input.submit ? now : (current?.submittedAt ?? ''),
        reviews: current?.reviews ?? [],
        signatures: [],
      };
      return {
        action: input.submit ? `Sent report v${item.report.version} of ${ref} for review` : `Saved draft report of ${ref}`,
        message: input.submit ? 'Report sent to the committee for review.' : 'Draft saved. Send it for review when it is complete.',
      };
    });
  }

  async reviewReport(ref: string, input: ReviewReportDto) {
    const actor = await this.actors.authorize('compliance.report.review');
    const decision = input.decision === 'accept' ? 'Accepted' : 'Changes requested';
    return this.step(ref, actor, (item) => {
      const report = item.report;
      if (!report || report.status !== 'In review') throw new RuleException('There is no report waiting for review.');
      if (report.preparedBy === actor.name) {
        throw RuleException.forbidden('You prepared this report: another committee member must review it.');
      }
      if (decision === 'Changes requested' && input.comment.length < 5) {
        throw new RuleException('Say what must change.', { comment: 'Required.' });
      }
      report.reviews.push({ by: actor.name, decision, comment: input.comment, version: report.version, at: new Date().toISOString() });
      report.status = decision;
      return {
        action: decision === 'Accepted' ? `Accepted report v${report.version} of ${ref}` : `Requested changes to report v${report.version} of ${ref}`,
        detail: input.comment,
        message: decision === 'Accepted' ? 'Report accepted. The committee can now sign it.' : 'Changes requested. The SC Secretary sees your comment.',
      };
    });
  }

  async signReport(ref: string) {
    const actor = await this.actors.authorize('compliance.report.sign');
    return this.step(ref, actor, (item) => {
      const report = item.report;
      if (!report || report.status !== 'Accepted') throw new RuleException('Only a report the reviewer accepted can be signed.');
      if (report.signatures.some((signature) => signature.by === actor.name)) {
        throw RuleException.conflict('You have already signed this report.');
      }
      report.signatures.push({ by: actor.name, role: actor.roleShortName, at: new Date().toISOString() });
      if (report.signatures.length >= REPORT_SIGNATURES) report.status = 'Signed';
      return {
        action: `Signed report v${report.version} of ${ref}`,
        detail: `${report.signatures.length} of ${REPORT_SIGNATURES} signatures`,
        message:
          report.status === 'Signed'
            ? 'Report signed by the committee. It can now go to the General Assembly.'
            : `Signed. ${REPORT_SIGNATURES - report.signatures.length} more signature needed.`,
      };
    });
  }

  // ── General Assembly ─────────────────────────────────────────────────

  async submitToGa(ref: string, input: SubmitGaDto) {
    const actor = await this.caseActor(ref);
    return this.step(ref, actor, async (item, tx) => {
      if (item.kind === 'arbitration') throw new RuleException('Arbitration does not go to the GA.');
      if (item.stage !== GA_STAGE[item.kind] - 1) throw new RuleException('Only a finished draft report can go to the General Assembly.');
      const blocked = this.reportBlocker(item);
      if (blocked) throw new RuleException(blocked);
      if (!item.findings?.length && item.kind === 'audit') throw new RuleException('The report has no findings.');
      if (await tx.gaItem.count({ where: { caseRef: ref, decision: 'Pending' } })) {
        throw RuleException.conflict('This report is already on a General Assembly agenda.');
      }
      await tx.gaItem.deleteMany({ where: { caseRef: ref } });
      await tx.gaItem.create({
        data: {
          caseRef: ref,
          cooperativeId: item.cooperativeId,
          agendaItem: input.agendaItem,
          meetingDate: toDay(input.meetingDate),
          decision: 'Pending',
          papers: input.papers.length ? input.papers : ['Final report'],
        },
      });
      item.stage = GA_STAGE[item.kind];
      item.status = 'Awaiting GA';
      return {
        action: `Submitted the report of ${ref} to the General Assembly`,
        detail: `${input.agendaItem}, ${input.meetingDate}`,
        message: 'Report put on the General Assembly agenda.',
      };
    });
  }

  /**
   * Records the General Assembly decision. When validated, every finding's
   * recommendation becomes a corrective action with an owner and a due date,
   * and the case moves to follow-up. When returned, the report goes back to
   * the committee.
   */
  async recordGaDecision(ref: string, input: GaDecisionDto) {
    const actor = await this.actors.authorize('compliance.ga.record');
    return this.step(ref, actor, async (item, tx) => {
      const ga = await tx.gaItem.findFirst({ where: { caseRef: ref, decision: 'Pending' } });
      if (!ga) throw new RuleException('No pending General Assembly item for this report.');
      const created: string[] = [];
      if (input.decision === 'Validated') {
        const missing = (item.findings ?? []).filter((f) => !input.assignments.some((a) => a.findingId === f.id));
        if (missing.length) {
          throw new RuleException('Give every recommendation a responsible person and a due date.', {
            assignments: `Missing for ${missing.map((f) => f.id).join(', ')}.`,
          });
        }
        for (const assignment of input.assignments) {
          const finding = item.findings?.find((entry) => entry.id === assignment.findingId);
          if (!finding) continue;
          const actionRef = await nextRef(tx, 'ACT');
          await tx.correctiveAction.create({
            data: {
              ref: actionRef,
              caseRef: ref,
              cooperativeId: item.cooperativeId,
              action: finding.recommendation,
              owner: assignment.owner,
              ownerRole: await this.roleOf(tx, item.cooperativeId, assignment.owner),
              due: toDay(assignment.due),
              verification: 'Pending',
              status: 'Open',
            },
          });
          await this.log(tx, actor, actionRef, `Created corrective action ${actionRef}: ${finding.recommendation}`, `${assignment.owner}, due ${assignment.due} (from ${ref})`, item.cooperativeId);
          created.push(actionRef);
        }
        item.stage = GA_STAGE[item.kind] + 1;
        item.status = 'Follow-up';
      } else {
        item.stage = GA_STAGE[item.kind] - 1;
        item.status = 'Returned';
      }
      await tx.gaItem.update({
        where: { id: ga.id },
        data: { decision: input.decision, resolution: input.resolution, quorum: input.quorum, note: input.note, recordedBy: actor.name },
      });
      return {
        action: `Recorded GA decision on ${ref}: ${input.decision}`,
        detail: `Resolution ${input.resolution}, attendance ${input.quorum}${created.length ? `; ${created.length} corrective actions created` : ''}`,
        message:
          input.decision === 'Validated'
            ? `Report validated. ${created.length} corrective action${created.length === 1 ? '' : 's'} created.`
            : 'Report returned to the committee for clarification.',
        extra: { created },
      };
    });
  }

  // ── External RCA review ──────────────────────────────────────────────

  async requestReview(input: RequestReviewDto) {
    const actor = await this.actors.authorize('compliance.external-review.request');
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ComplianceCase', input.caseRef);
      const row = await tx.complianceCase.findUnique({ where: { ref: input.caseRef } });
      if (!row || !actsOn(actor, row.cooperativeId)) throw RuleException.notFound('Case not found.');
      const item = this.toCase(row);
      if (actor.level === 'conditional' && item.requester !== actor.name) {
        throw RuleException.forbidden('Members can request a review only of a case they requested.');
      }
      if (!item.findings?.some((finding) => finding.id === input.finding)) {
        throw new RuleException('Choose a finding of this report.', { finding: 'Not a finding of this report.' });
      }
      if (await tx.externalReview.count({ where: { caseRef: input.caseRef, finding: input.finding, stage: { lt: REVIEW_LAST } } })) {
        throw RuleException.conflict('A review of this finding is already in progress.');
      }
      const documents = await this.files.attach(tx, actor, input.documents);
      const ref = await nextRef(tx, 'RCA-REF');
      const review = await tx.externalReview.create({
        data: {
          ref,
          caseRef: input.caseRef,
          finding: input.finding,
          reason: input.reason,
          files: documents.length || input.files,
          documents,
          cooperativeId: row.cooperativeId,
          requestedBy: actor.name,
          requestedOn: toDay(today()),
          stage: 0,
        },
      });
      await this.log(tx, actor, input.caseRef, `Requested RCA review ${ref} of ${input.caseRef}, finding ${input.finding}`, input.reason, row.cooperativeId);
      return { message: `Review ${ref} sent to RCA.`, review: this.reviewDto(review) };
    });
  }

  /** RCA moves a review to its next step; issuing the report needs its conclusion. */
  async advanceReview(ref: string, input: AdvanceReviewDto) {
    const actor = await this.actors.authorize('compliance.external-review.handle');
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ExternalReview', ref);
      const review = await tx.externalReview.findUnique({ where: { ref } });
      if (!review || !actsOn(actor, review.cooperativeId)) throw RuleException.notFound('Review not found.');
      if (review.stage >= REVIEW_LAST) throw new RuleException('The RCA report is already issued.');
      const next = review.stage + 1;
      const data: Prisma.ExternalReviewUpdateInput = { stage: next };
      if (next === 2) {
        if (!input.officer) throw new RuleException('Name the RCA officer.', { officer: 'Required.' });
        data.officer = input.officer;
      }
      if (next === REVIEW_LAST) {
        if (input.reportSummary.length < 20) {
          throw new RuleException('Write the conclusion of the RCA report (20 characters or more).', { reportSummary: 'Required.' });
        }
        data.reportSummary = input.reportSummary;
        data.reportFiles = await this.files.attach(tx, actor, input.reportFiles, FilesService.refs(review.reportFiles));
      }
      const row = await tx.externalReview.update({ where: { ref }, data });
      const issued = row.stage === REVIEW_LAST;
      await this.log(
        tx,
        actor,
        row.caseRef,
        issued ? `Issued RCA report ${row.ref} on ${row.caseRef}` : `Moved RCA review ${row.ref} to "${REVIEW_STAGES[row.stage]}"`,
        issued ? (row.reportSummary ?? '') : (row.officer ?? ''),
        row.cooperativeId,
      );
      return { message: issued ? 'RCA report issued.' : 'Review moved forward.', review: this.reviewDto(row) };
    });
  }

  // ── Corrective actions ───────────────────────────────────────────────

  async addAction(input: AddActionDto) {
    const actor = await this.actors.authorize('compliance.case.manage');
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ComplianceCase', input.caseRef);
      const row = await tx.complianceCase.findUnique({ where: { ref: input.caseRef } });
      if (!row || !actsOn(actor, row.cooperativeId)) throw RuleException.notFound('Case not found.');
      const item = this.toCase(row);
      if (isClosed(item)) throw new RuleException('The case is closed.');
      if (item.kind !== 'arbitration' && item.stage < GA_STAGE[item.kind]) {
        throw new RuleException('Corrective actions start after the General Assembly decision.');
      }
      const ref = await nextRef(tx, 'ACT');
      const action = await tx.correctiveAction.create({
        data: {
          ref,
          caseRef: input.caseRef,
          cooperativeId: row.cooperativeId,
          action: input.action,
          owner: input.owner,
          ownerRole: await this.roleOf(tx, row.cooperativeId, input.owner),
          due: toDay(input.due),
          verification: 'Pending',
          status: 'Open',
        },
      });
      await this.log(tx, actor, ref, `Created corrective action ${ref}: ${input.action}`, `${input.owner}, due ${input.due} (case ${input.caseRef})${capacity(actor)}`, row.cooperativeId);
      return { message: `Corrective action ${ref} created.`, action: this.actionDto(action) };
    });
  }

  /** The person responsible (or the Board) reports what was done, with the evidence. */
  async reportProgress(ref: string, input: ProgressDto) {
    const actor = await this.actors.authorize('compliance.action.update');
    return this.db.$transaction(async (tx) => {
      const action = await this.lockAction(tx, actor, ref);
      if (action.status === 'Closed') throw new RuleException('The action is already closed.');
      if (action.status === 'Awaiting verification') throw new RuleException('The action is already waiting for verification.');
      if (action.owner !== actor.name && actor.group !== 'Board of Directors') {
        throw RuleException.forbidden('Only the person responsible, or the board, can report on this action.');
      }
      const row = await tx.correctiveAction.update({
        where: { ref },
        data: { evidence: input.evidence, progressNote: input.note, verification: 'Submitted', status: 'Awaiting verification', returnReason: null },
      });
      await this.log(tx, actor, ref, `Submitted evidence for ${ref}: ${input.evidence}`, input.note, row.cooperativeId);
      return { message: 'Sent to the Supervisory Committee for verification.', action: this.actionDto(row) };
    });
  }

  async verifyAction(ref: string, input: VerifyActionDto) {
    const actor = await this.actors.authorize('compliance.action.verify');
    if (input.decision === 'return' && input.reason.length < 5) {
      throw new RuleException('Say what is missing.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const action = await this.lockAction(tx, actor, ref);
      if (action.status !== 'Awaiting verification') {
        throw new RuleException('Only actions waiting for verification can be verified or returned.');
      }
      if (action.owner === actor.name) throw RuleException.forbidden('You cannot verify an action you are responsible for.');
      const row = await tx.correctiveAction.update({
        where: { ref },
        data:
          input.decision === 'verify'
            ? { verification: 'Verified', status: 'Closed', verifiedBy: actor.name }
            : { verification: 'Pending', status: 'Open', returnReason: input.reason },
      });
      await this.log(
        tx,
        actor,
        ref,
        `${input.decision === 'verify' ? 'Verified and closed' : 'Returned'} corrective action ${ref}`,
        `${input.decision === 'return' ? `Reason: ${input.reason}` : `Evidence: ${row.evidence}`}${capacity(actor)}`,
        row.cooperativeId,
      );
      return { message: input.decision === 'verify' ? 'Action verified and closed.' : 'Action returned to its owner.', action: this.actionDto(row) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** Records, requirements and findings are fixed once the committee has signed the report on them. */
  private beforeSignature(item: Case, what: string) {
    if (item.report?.status === 'Signed' || (item.kind !== 'arbitration' && item.stage >= GA_STAGE[item.kind])) {
      throw RuleException.conflict(`${what} can no longer change: the report is signed.`);
    }
  }

  private async isRequester(tx: Tx, actor: Actor, item: Case) {
    const row = await tx.complianceCase.findUnique({ where: { ref: item.ref }, select: { requesterId: true } });
    return row?.requesterId ? row.requesterId === actor.id : item.requester === actor.name && item.cooperativeId === actor.cooperativeId;
  }

  private async requireRequester(tx: Tx, actor: Actor, item: Case, message: string) {
    if (!(await this.isRequester(tx, actor, item))) throw RuleException.forbidden(message);
  }

  private async lockAction(tx: Tx, actor: Actor, ref: string) {
    await lockRow(tx, 'CorrectiveAction', ref);
    const action = await tx.correctiveAction.findUnique({ where: { ref } });
    if (!action || !actsOn(actor, action.cooperativeId)) throw RuleException.notFound('Corrective action not found.');
    return action;
  }

  private async openActions(db: Tx | PrismaService, refs: string[]) {
    if (!refs.length) return new Map<string, number>();
    const rows = await db.correctiveAction.groupBy({ by: ['caseRef'], where: { caseRef: { in: refs }, status: { not: 'Closed' } }, _count: { _all: true } });
    return new Map(rows.map((row) => [row.caseRef, row._count._all]));
  }

  /** Role label of a person, for corrective-action owners. */
  private async roleOf(tx: Tx, cooperativeId: string, name: string) {
    const account = await tx.account.findFirst({ where: { cooperativeId, name }, select: { role: true } });
    return account ? (this.access.role(account.role as RoleId)?.shortName ?? account.role) : 'Member';
  }

  /** In-app notice to whoever made the request (their account, if it is still active). */
  private async tellRequester(tx: Tx, item: Case, notice: { title: string; detail: string }) {
    const row = await tx.complianceCase.findUnique({ where: { ref: item.ref }, select: { requesterId: true } });
    const account = await tx.account.findFirst({
      where: row?.requesterId ? { id: row.requesterId, status: 'Active' } : { cooperativeId: item.cooperativeId, name: item.requester, status: 'Active' },
      select: { id: true },
    });
    if (account) await this.accounts.pushNotice(tx, account.id, { kind: 'compliance', ...notice });
  }

  /** Email to the requester once the step is saved (never fails the request). */
  private emailRequester(item: ComplianceCaseDto, change: 'accepted' | 'declined' | 'planned', extra: { reason?: string; plan?: string } = {}) {
    void this.notifier
      .complianceRequest(item.cooperativeId, item.requester, { ref: item.ref, title: item.title, change, ...extra })
      .catch(() => undefined);
  }

  private log(tx: Tx, actor: Actor, recordId: string, action: string, detail: string, cooperativeId: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId, cooperativeId, detail }, tx);
  }
}
