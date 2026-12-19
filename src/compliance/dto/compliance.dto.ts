import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay } from '../../common/schemas.js';

export const CASE_KINDS = ['audit', 'inspection', 'arbitration'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export const KIND_LABEL: Record<CaseKind, string> = { audit: 'Audit', inspection: 'Inspection', arbitration: 'Arbitration' };
export const KIND_PREFIX: Record<CaseKind, string> = { audit: 'AUD', inspection: 'INS', arbitration: 'ARB' };

/** The steps of each process. */
export const STAGES: Record<CaseKind, string[]> = {
  audit: ['Request', 'Plan & assign', 'Prepare records', 'Execute & test', 'Findings', 'Draft report', 'GA validation', 'Follow-up'],
  inspection: ['Request', 'Plan & checklist', 'Assign team', 'Inspect & assess', 'Findings & report', 'GA validation', 'Correct & reinspect'],
  arbitration: ['Dispute intake', 'Jurisdiction check', 'Independent panel', 'Notice & hearing', 'Decision / award', 'Communicate', 'Implement & close'],
};

/** The status shown for each stage of each process. */
export const STAGE_STATUS: Record<CaseKind, string[]> = {
  audit: ['Submitted', 'Planned', 'Records requested', 'In progress', 'Findings', 'Draft report', 'Awaiting GA', 'Follow-up'],
  inspection: ['Submitted', 'Planned', 'Team assigned', 'On site', 'Draft report', 'Awaiting GA', 'Follow-up'],
  arbitration: ['Submitted', 'Jurisdiction check', 'Panel set', 'Hearing set', 'Decision issued', 'Communicated', 'Implementing'],
};

/** Index of the stage where the report goes to the General Assembly (none for arbitration). */
export const GA_STAGE: Record<CaseKind, number> = { audit: 6, inspection: 5, arbitration: -1 };
export const REVIEW_STAGES = ['Received', 'Screening', 'Officer assigned', 'External review', 'Report issued'];
export const REVIEW_LAST = 4;
export const REPORT_SIGNATURES = 2;

export const NOT_ASSESSED = 'Not assessed';
/** `Not assessed`: a requirement of the standard list, waiting for the visit. */
export const CHECKLIST_RESULTS = ['Compliant', 'Partially compliant', 'Non-compliant', 'Not applicable', NOT_ASSESSED] as const;
export const SEVERITIES = ['High', 'Medium', 'Low'] as const;

const required = (message: string, max = 2000) => z.string().trim().min(1, message).max(max);

// ── Requests ───────────────────────────────────────────────────────────

export const SubmitRequestDto = z
  .object({
    kind: z.enum(CASE_KINDS, 'Choose the request type.'),
    title: z.string().trim().min(5, 'Give the request a short title.').max(200),
    description: z.string().trim().min(20, 'Describe the concern in a few sentences (20 characters or more).').max(10_000),
    urgency: z.enum(['Normal', 'Urgent']).default('Normal'),
    date: isoDay,
    /** The requester confirms the information is accurate to their knowledge. */
    declaration: z.literal(true, 'Confirm that the information is accurate to your knowledge.'),
  })
  .meta({ id: 'SubmitComplianceRequest' });
export type SubmitRequestDto = z.infer<typeof SubmitRequestDto>;

/** What the requester may still correct before the request is accepted: same rules as when submitting. */
export const EditRequestDto = SubmitRequestDto.pick({ title: true, description: true })
  .extend({ urgency: z.enum(['Normal', 'Urgent']) })
  .meta({ id: 'EditComplianceRequest' });
export type EditRequestDto = z.infer<typeof EditRequestDto>;

export const DecideRequestDto = z
  .object({
    decision: z.enum(['accept', 'reject']),
    /** Required to reject (5 characters or more). */
    reason: z.string().trim().max(2000).default(''),
  })
  .refine((value) => value.decision === 'accept' || value.reason.length >= 5, {
    path: ['reason'],
    message: 'Give the reason (5 characters or more).',
  })
  .meta({ id: 'DecideComplianceRequest' });
export type DecideRequestDto = z.infer<typeof DecideRequestDto>;

export const CaseReasonDto = z.object({ reason: required('Give the reason.') }).meta({ id: 'CaseReason' });
export type CaseReasonDto = z.infer<typeof CaseReasonDto>;

export const AssignDisputeDto = z
  .object({
    complainant: required('Name the complainant.', 200),
    respondent: required('Name the respondent.', 200),
    arbitrator: required('Name the arbitrator.', 200),
    hearing: z.string().trim().max(300).default(''),
  })
  .meta({ id: 'AssignDispute' });
export type AssignDisputeDto = z.infer<typeof AssignDisputeDto>;

export const PlanCaseDto = z
  .object({
    category: z.string().trim().max(120).default(''),
    scope: z.string().trim().max(2000).default(''),
    period: z.string().trim().max(120).default(''),
    lead: required('Name the lead.', 200),
    team: z.string().trim().max(1000).default(''),
    schedule: required('Enter the schedule.', 200),
    location: z.string().trim().max(300).default(''),
    conflictCheck: required('Record the conflict-of-interest declaration.', 1000),
  })
  .meta({ id: 'PlanCase' });
export type PlanCaseDto = z.infer<typeof PlanCaseDto>;

export const RequestRecordDto = z.object({ record: required('Name the record.', 200) }).meta({ id: 'RequestRecord' });
export type RequestRecordDto = z.infer<typeof RequestRecordDto>;

export const RecordReceivedDto = z
  .object({ record: required('Name the record.', 200), received: z.boolean() })
  .meta({ id: 'RecordReceived' });
export type RecordReceivedDto = z.infer<typeof RecordReceivedDto>;

export const ProvideRecordDto = z
  .object({
    record: required('Name the record.', 200),
    note: z.string().trim().max(2000).default(''),
    /** The document: ids uploaded first with POST /files. */
    files: filesInput,
  })
  .meta({ id: 'ProvideRecord' });
export type ProvideRecordDto = z.infer<typeof ProvideRecordDto>;

export const RemoveRequirementDto = z.object({ item: required('Name the requirement.', 300) }).meta({ id: 'RemoveRequirement' });
export type RemoveRequirementDto = z.infer<typeof RemoveRequirementDto>;

export const ChecklistItemDto = z
  .object({
    item: required('Name the requirement.', 300),
    evidence: z.string().trim().max(1000).default(''),
    result: z.enum(CHECKLIST_RESULTS, 'Choose the result.'),
    note: z.string().trim().max(2000).default(''),
    /** The requirement being edited, when changing an existing row. */
    original: z.string().trim().max(300).default(''),
  })
  .meta({ id: 'ChecklistItem' });
export type ChecklistItemDto = z.infer<typeof ChecklistItemDto>;

export const FindingInputDto = z
  .object({
    title: required('Describe the finding.', 500),
    severity: z.enum(SEVERITIES, 'Choose the severity.'),
    recommendation: required('Write the recommendation.', 2000),
  })
  .meta({ id: 'FindingInput' });
export type FindingInputDto = z.infer<typeof FindingInputDto>;

export const DeleteFindingDto = z
  .object({ reason: z.string().trim().min(5, 'Give the reason (5 characters or more).').max(2000) })
  .meta({ id: 'DeleteFinding' });
export type DeleteFindingDto = z.infer<typeof DeleteFindingDto>;

export const RespondDto = z
  .object({ response: z.string().trim().min(10, 'Write the response (10 characters or more).').max(10_000) })
  .meta({ id: 'RespondToFindings' });
export type RespondDto = z.infer<typeof RespondDto>;

export const ArbitrationDecisionDto = z
  .object({ decision: z.string().trim().min(20, 'Write the decision (20 characters or more).').max(20_000) })
  .meta({ id: 'ArbitrationDecision' });
export type ArbitrationDecisionDto = z.infer<typeof ArbitrationDecisionDto>;

export const SubmitGaDto = z
  .object({
    agendaItem: required('Enter the agenda item.', 200),
    meetingDate: isoDay,
    papers: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
  })
  .meta({ id: 'SubmitToGa' });
export type SubmitGaDto = z.infer<typeof SubmitGaDto>;

export const GaDecisionDto = z
  .object({
    decision: z.enum(['Validated', 'Returned for clarification']),
    resolution: required('Enter the resolution number.', 120),
    /** Attendance, e.g. "286 of 412". */
    quorum: required('Enter the attendance.', 120),
    note: z.string().trim().max(2000).default(''),
    /** When validated: who is responsible for each finding's recommendation, and by when. */
    assignments: z
      .array(z.object({ findingId: z.string().min(1), owner: z.string().trim().min(1), due: isoDay }))
      .max(200)
      .default([]),
  })
  .meta({ id: 'GaDecision' });
export type GaDecisionDto = z.infer<typeof GaDecisionDto>;

export const SaveReportDto = z
  .object({
    summary: z.string().trim().max(20_000).default(''),
    scopeAndMethod: z.string().trim().max(20_000).default(''),
    conclusion: z.string().trim().max(20_000).default(''),
    /** Send for review (summary and conclusion need 20 characters or more) instead of saving a draft. */
    submit: z.boolean().default(false),
  })
  .meta({ id: 'SaveCaseReport' });
export type SaveReportDto = z.infer<typeof SaveReportDto>;

export const ReviewReportDto = z
  .object({
    decision: z.enum(['accept', 'changes']),
    /** Required when asking for changes. */
    comment: z.string().trim().max(5000).default(''),
  })
  .meta({ id: 'ReviewCaseReport' });
export type ReviewReportDto = z.infer<typeof ReviewReportDto>;

export const RequestReviewDto = z
  .object({
    caseRef: z.string().trim().min(1),
    finding: z.string().trim().min(1, 'Choose the finding.'),
    reason: z.string().trim().min(20, 'Explain why you disagree (20 characters or more).').max(10_000),
    /** Number of documents, kept for older clients; the documents themselves are in `documents`. */
    files: z.number().int().min(0).max(100).default(0),
    /** Supporting documents: ids uploaded first with POST /files. */
    documents: filesInput,
  })
  .meta({ id: 'RequestExternalReview' });
export type RequestReviewDto = z.infer<typeof RequestReviewDto>;

export const AdvanceReviewDto = z
  .object({
    officer: z.string().trim().max(200).default(''),
    reportSummary: z.string().trim().max(20_000).default(''),
    /** Documents of the RCA report (when issuing it): ids uploaded first with POST /files. */
    reportFiles: filesInput,
  })
  .meta({ id: 'AdvanceExternalReview' });
export type AdvanceReviewDto = z.infer<typeof AdvanceReviewDto>;

export const AddActionDto = z
  .object({
    caseRef: z.string().trim().min(1, 'Choose the case.'),
    action: required('Describe the action.', 1000),
    owner: required('Choose who is responsible.', 200),
    due: isoDay,
  })
  .meta({ id: 'AddCorrectiveAction' });
export type AddActionDto = z.infer<typeof AddActionDto>;

export const ProgressDto = z
  .object({ evidence: required('Name the evidence.', 1000), note: z.string().trim().max(5000).default('') })
  .meta({ id: 'ActionProgress' });
export type ProgressDto = z.infer<typeof ProgressDto>;

export const VerifyActionDto = z
  .object({ decision: z.enum(['verify', 'return']), reason: z.string().trim().max(2000).default('') })
  .meta({ id: 'VerifyCorrectiveAction' });
export type VerifyActionDto = z.infer<typeof VerifyActionDto>;

// ── Responses ──────────────────────────────────────────────────────────

export const FindingDto = z.object({
  id: z.string(),
  title: z.string(),
  severity: z.enum(SEVERITIES),
  recommendation: z.string(),
});

export const CaseReportDto = z.object({
  status: z.enum(['Draft', 'In review', 'Changes requested', 'Accepted', 'Signed']),
  version: z.number(),
  summary: z.string(),
  scopeAndMethod: z.string(),
  conclusion: z.string(),
  preparedBy: z.string(),
  preparedAt: z.string(),
  submittedAt: z.string(),
  reviews: z.array(
    z.object({ by: z.string(), decision: z.enum(['Accepted', 'Changes requested']), comment: z.string(), version: z.number(), at: z.string() }),
  ),
  signatures: z.array(z.object({ by: z.string(), role: z.string(), at: z.string() })),
});
export type CaseReportDto = z.infer<typeof CaseReportDto>;

export const ComplianceCaseDto = z
  .object({
    ref: z.string(),
    kind: z.enum(CASE_KINDS),
    title: z.string(),
    cooperativeId: z.string(),
    cooperative: z.string(),
    origin: z.string(),
    requester: z.string(),
    requesterRole: z.string(),
    urgency: z.enum(['Normal', 'Urgent']),
    requestedOn: z.string(),
    description: z.string(),
    stage: z.number(),
    /** Name of the current step. */
    stageName: z.string(),
    status: z.string(),
    category: z.string().optional(),
    scope: z.string().optional(),
    period: z.string().optional(),
    lead: z.string().optional(),
    team: z.string().optional(),
    schedule: z.string().optional(),
    location: z.string().optional(),
    conflictCheck: z.string().optional(),
    records: z
      .array(
        z.object({
          item: z.string(),
          received: z.boolean(),
          /** Who handed the document over in DCS, when, with which note and files. */
          providedBy: z.string().optional(),
          providedAt: z.string().optional(),
          note: z.string().optional(),
          files: z.array(fileRefSchema).optional(),
        }),
      )
      .optional(),
    checklist: z
      .array(z.object({ item: z.string(), evidence: z.string(), result: z.enum(CHECKLIST_RESULTS), note: z.string() }))
      .optional(),
    findings: z.array(FindingDto).optional(),
    report: CaseReportDto.optional(),
    responses: z.array(z.object({ by: z.string(), role: z.string(), text: z.string(), at: z.string() })).optional(),
    closedReason: z.string().optional(),
    decision: z.string().optional(),
    dispute: z
      .object({
        complainant: z.string(),
        respondent: z.string(),
        arbitrator: z.string(),
        hearing: z.string(),
        progress: z.array(z.object({ step: z.string(), state: z.string() })),
      })
      .optional(),
    /** Why the case cannot move to its next step yet, or null. */
    blocker: z.string().nullable(),
  })
  .meta({ id: 'ComplianceCase' });
export type ComplianceCaseDto = z.infer<typeof ComplianceCaseDto>;

export const ExternalReviewDto = z
  .object({
    ref: z.string(),
    caseRef: z.string(),
    finding: z.string(),
    requestedBy: z.string(),
    requestedOn: z.string(),
    reason: z.string(),
    files: z.number(),
    stage: z.number(),
    stageName: z.string(),
    officer: z.string().optional(),
    reportSummary: z.string().optional(),
    /** Supporting documents the requester attached. */
    documents: z.array(fileRefSchema),
    /** Documents of the RCA report. */
    reportFiles: z.array(fileRefSchema),
  })
  .meta({ id: 'ExternalReview' });

export const GaItemDto = z
  .object({
    caseRef: z.string(),
    agendaItem: z.string(),
    meetingDate: z.string(),
    resolution: z.string(),
    decision: z.enum(['Pending', 'Validated', 'Returned for clarification']),
    papers: z.array(z.string()),
    quorum: z.string().optional(),
    recordedBy: z.string().optional(),
    note: z.string().optional(),
  })
  .meta({ id: 'GaItem' });

export const CorrectiveActionDto = z
  .object({
    ref: z.string(),
    caseRef: z.string(),
    action: z.string(),
    owner: z.string(),
    ownerRole: z.string(),
    due: z.string(),
    evidence: z.string(),
    verification: z.enum(['Pending', 'Submitted', 'Checked', 'Verified']),
    status: z.enum(['Open', 'Planned', 'Awaiting verification', 'Closed']),
    progressNote: z.string().optional(),
    returnReason: z.string().optional(),
    verifiedBy: z.string().optional(),
    overdue: z.boolean(),
  })
  .meta({ id: 'CorrectiveAction' });
