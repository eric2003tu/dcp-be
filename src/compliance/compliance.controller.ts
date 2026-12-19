import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ComplianceService } from './compliance.service.js';
import {
  AddActionDto,
  AdvanceReviewDto,
  ArbitrationDecisionDto,
  AssignDisputeDto,
  CaseReasonDto,
  ChecklistItemDto,
  ComplianceCaseDto,
  CorrectiveActionDto,
  DecideRequestDto,
  DeleteFindingDto,
  EditRequestDto,
  ExternalReviewDto,
  FindingInputDto,
  GaDecisionDto,
  GaItemDto,
  PlanCaseDto,
  ProgressDto,
  ProvideRecordDto,
  RecordReceivedDto,
  RemoveRequirementDto,
  RequestRecordDto,
  RequestReviewDto,
  RespondDto,
  ReviewReportDto,
  SaveReportDto,
  SubmitGaDto,
  SubmitRequestDto,
  VerifyActionDto,
} from './dto/compliance.dto.js';

const CaseResult = z.object({ message: z.string(), case: ComplianceCaseDto });
const ActionResult = z.object({ message: z.string(), action: CorrectiveActionDto });
const ReviewResult = z.object({ message: z.string(), review: ExternalReviewDto });
const MANAGE = ['compliance.case.manage', 'compliance.arbitration.decide'];

@ApiTags('Compliance · Audit, inspection, arbitration')
@ApiErrors()
@Controller('compliance')
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  // ── Cases ──

  @Get('cases')
  @Permission('compliance.case.view', 'compliance.request.create', 'compliance.arbitration.decide')
  @ApiOperation({ summary: 'Audit, inspection and arbitration cases (your own requests, or all in scope)' })
  @ApiResult(ComplianceCaseDto, { isArray: true })
  cases() {
    return this.compliance.cases();
  }

  @Get('cases/:ref')
  @Permission('compliance.case.view', 'compliance.request.create', 'compliance.arbitration.decide')
  @ApiOperation({ summary: 'One case, with why it cannot move on yet (`blocker`)' })
  @ApiResult(ComplianceCaseDto)
  getCase(@Param('ref', { schema: idParam }) ref: string) {
    return this.compliance.getCase(ref);
  }

  @Post('cases')
  @Permission('compliance.request.create')
  @ApiOperation({ summary: 'Submit an audit or inspection request, or a dispute' })
  @ApiResult(CaseResult, { status: 201 })
  submit(@Body({ schema: SubmitRequestDto }) body: SubmitRequestDto) {
    return this.compliance.submit(body);
  }

  @Patch('cases/:ref')
  @Permission('compliance.request.create')
  @ApiOperation({ summary: 'Correct your request before it is accepted' })
  @ApiResult(CaseResult)
  editRequest(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: EditRequestDto }) body: EditRequestDto) {
    return this.compliance.editRequest(ref, body);
  }

  @Post('cases/:ref/decision')
  @HttpCode(200)
  @Permission('compliance.request.decide')
  @ApiOperation({ summary: 'Accept or reject a new request (the requester is told; reject needs a reason)' })
  @ApiResult(CaseResult)
  decideRequest(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: DecideRequestDto }) body: DecideRequestDto) {
    return this.compliance.decideRequest(ref, body);
  }

  @Post('cases/:ref/advance')
  @HttpCode(200)
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Move the case to its next step (refused with the reason while something is missing)' })
  @ApiResult(CaseResult)
  advance(@Param('ref', { schema: idParam }) ref: string) {
    return this.compliance.advance(ref);
  }

  @Post('cases/:ref/reject')
  @HttpCode(200)
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Decline a new request (the requester sees the reason)' })
  @ApiResult(CaseResult)
  reject(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: CaseReasonDto }) body: CaseReasonDto) {
    return this.compliance.reject(ref, body.reason);
  }

  @Post('cases/:ref/withdraw')
  @HttpCode(200)
  @Permission('compliance.request.create')
  @ApiOperation({ summary: 'Withdraw your request before it is taken up' })
  @ApiResult(CaseResult)
  withdraw(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: CaseReasonDto }) body: CaseReasonDto) {
    return this.compliance.withdraw(ref, body.reason);
  }

  @Put('cases/:ref/dispute')
  @Permission('compliance.arbitration.decide')
  @ApiOperation({ summary: 'RCA: record the parties, the arbitrator and the hearing' })
  @ApiResult(CaseResult)
  dispute(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: AssignDisputeDto }) body: AssignDisputeDto) {
    return this.compliance.assignDispute(ref, body);
  }

  @Put('cases/:ref/plan')
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Plan and assign: lead, team, schedule, conflict-of-interest declaration' })
  @ApiResult(CaseResult)
  plan(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: PlanCaseDto }) body: PlanCaseDto) {
    return this.compliance.plan(ref, body);
  }

  @Post('cases/:ref/records')
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Request a record from the cooperative' })
  @ApiResult(CaseResult, { status: 201 })
  requestRecord(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: RequestRecordDto }) body: RequestRecordDto) {
    return this.compliance.requestRecord(ref, body.record);
  }

  @Post('cases/:ref/records/received')
  @HttpCode(200)
  @Permission(...MANAGE, 'compliance.case.respond')
  @ApiOperation({ summary: 'Mark a requested record received (or not)' })
  @ApiResult(CaseResult)
  recordReceived(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: RecordReceivedDto }) body: RecordReceivedDto) {
    return this.compliance.setRecordReceived(ref, body.record, body.received);
  }

  @Post('cases/:ref/records/submit')
  @HttpCode(200)
  @Permission('compliance.case.respond', 'compliance.case.manage')
  @ApiOperation({ summary: 'Management: hand over a requested record with its document (marks it received)' })
  @ApiResult(CaseResult)
  provideRecord(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: ProvideRecordDto }) body: ProvideRecordDto) {
    return this.compliance.provideRecord(ref, body);
  }

  @Delete('cases/:ref/records')
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Remove a record from the list (refused once its document was provided)' })
  @ApiResult(CaseResult)
  removeRecord(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: RequestRecordDto }) body: RequestRecordDto) {
    return this.compliance.removeRecord(ref, body.record);
  }

  @Delete('cases/:ref/checklist')
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Remove a requirement that does not apply' })
  @ApiResult(CaseResult)
  removeRequirement(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: RemoveRequirementDto }) body: RemoveRequirementDto) {
    return this.compliance.removeRequirement(ref, body.item);
  }

  @Put('cases/:ref/checklist')
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Assess a checklist requirement (add, or edit with `original`)' })
  @ApiResult(CaseResult)
  checklist(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: ChecklistItemDto }) body: ChecklistItemDto) {
    return this.compliance.saveChecklistItem(ref, body);
  }

  @Post('cases/:ref/findings')
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Record a finding with its severity and recommendation' })
  @ApiResult(CaseResult, { status: 201 })
  finding(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: FindingInputDto }) body: FindingInputDto) {
    return this.compliance.addFinding(ref, body);
  }

  @Patch('cases/:ref/findings/:id')
  @Permission('compliance.case.manage')
  @ApiOperation({ summary: 'Correct a finding before the report is signed' })
  @ApiResult(CaseResult)
  editFinding(@Param('ref', { schema: idParam }) ref: string, @Param('id', { schema: idParam }) id: string, @Body({ schema: FindingInputDto }) body: FindingInputDto) {
    return this.compliance.editFinding(ref, id, body);
  }

  @Delete('cases/:ref/findings/:id')
  @Permission('compliance.case.manage')
  @ApiOperation({ summary: 'Delete a finding recorded by mistake (kept in the audit log with the reason)' })
  @ApiResult(CaseResult)
  deleteFinding(@Param('ref', { schema: idParam }) ref: string, @Param('id', { schema: idParam }) id: string, @Body({ schema: DeleteFindingDto }) body: DeleteFindingDto) {
    return this.compliance.deleteFinding(ref, id, body.reason);
  }

  @Post('cases/:ref/responses')
  @Permission('compliance.case.respond')
  @ApiOperation({ summary: 'Board or staff: respond to the findings (they go to the GA with the report)' })
  @ApiResult(CaseResult, { status: 201 })
  respond(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: RespondDto }) body: RespondDto) {
    return this.compliance.respond(ref, body.response);
  }

  @Put('cases/:ref/decision')
  @Permission('compliance.arbitration.decide')
  @ApiOperation({ summary: 'RCA: record the arbitration decision or award' })
  @ApiResult(CaseResult)
  decision(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: ArbitrationDecisionDto }) body: ArbitrationDecisionDto) {
    return this.compliance.recordDecision(ref, body.decision);
  }

  // ── Report ──

  @Put('cases/:ref/report')
  @Permission('compliance.report.prepare')
  @ApiOperation({ summary: 'SC Secretary: write the report (draft, or send for review)' })
  @ApiResult(CaseResult)
  saveReport(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: SaveReportDto }) body: SaveReportDto) {
    return this.compliance.saveReport(ref, body);
  }

  @Post('cases/:ref/report/review')
  @HttpCode(200)
  @Permission('compliance.report.review')
  @ApiOperation({ summary: 'Another committee member accepts the report or asks for changes' })
  @ApiResult(CaseResult)
  reviewReport(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: ReviewReportDto }) body: ReviewReportDto) {
    return this.compliance.reviewReport(ref, body);
  }

  @Post('cases/:ref/report/sign')
  @HttpCode(200)
  @Permission('compliance.report.sign')
  @ApiOperation({ summary: 'Sign the accepted report (two signatures before the GA)' })
  @ApiResult(CaseResult)
  signReport(@Param('ref', { schema: idParam }) ref: string) {
    return this.compliance.signReport(ref);
  }

  // ── General Assembly ──

  @Get('ga-items')
  @Permission('compliance.case.view', 'compliance.ga.record')
  @ApiOperation({ summary: 'Reports on General Assembly agendas and their decisions' })
  @ApiResult(GaItemDto, { isArray: true })
  gaItems() {
    return this.compliance.gaItems();
  }

  @Post('cases/:ref/ga-submission')
  @HttpCode(200)
  @Permission(...MANAGE)
  @ApiOperation({ summary: 'Put the signed report on the General Assembly agenda' })
  @ApiResult(CaseResult)
  submitGa(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: SubmitGaDto }) body: SubmitGaDto) {
    return this.compliance.submitToGa(ref, body);
  }

  @Post('cases/:ref/ga-decision')
  @HttpCode(200)
  @Permission('compliance.ga.record')
  @ApiOperation({
    summary: 'Record the General Assembly decision',
    description: 'Validated: each recommendation becomes a corrective action. Returned: the report goes back to the committee.',
  })
  @ApiResult(CaseResult.extend({ created: z.array(z.string()) }))
  gaDecision(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: GaDecisionDto }) body: GaDecisionDto) {
    return this.compliance.recordGaDecision(ref, body);
  }

  // ── External RCA reviews ──

  @Get('reviews')
  @Permission('compliance.case.view', 'compliance.external-review.request', 'compliance.external-review.handle')
  @ApiOperation({ summary: 'External RCA reviews of reports' })
  @ApiResult(ExternalReviewDto, { isArray: true })
  reviews() {
    return this.compliance.reviews();
  }

  @Post('reviews')
  @Permission('compliance.external-review.request')
  @ApiOperation({ summary: 'Request an external RCA review of a finding (the original report is kept)' })
  @ApiResult(ReviewResult, { status: 201 })
  requestReview(@Body({ schema: RequestReviewDto }) body: RequestReviewDto) {
    return this.compliance.requestReview(body);
  }

  @Post('reviews/:ref/advance')
  @HttpCode(200)
  @Permission('compliance.external-review.handle')
  @ApiOperation({ summary: 'RCA: screening → officer assigned → review → report issued' })
  @ApiResult(ReviewResult)
  advanceReview(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: AdvanceReviewDto }) body: AdvanceReviewDto) {
    return this.compliance.advanceReview(ref, body);
  }

  // ── Corrective actions ──

  @Get('actions')
  @Permission('compliance.action.view', 'compliance.action.update')
  @ApiOperation({ summary: 'Corrective actions (yours, or all in scope)' })
  @ApiResult(CorrectiveActionDto, { isArray: true })
  actions() {
    return this.compliance.actions();
  }

  @Post('actions')
  @Permission('compliance.case.manage')
  @ApiOperation({ summary: 'Add a corrective action to a case after the GA decision' })
  @ApiResult(ActionResult, { status: 201 })
  addAction(@Body({ schema: AddActionDto }) body: AddActionDto) {
    return this.compliance.addAction(body);
  }

  @Post('actions/:ref/progress')
  @HttpCode(200)
  @Permission('compliance.action.update')
  @ApiOperation({ summary: 'Report progress with the evidence, for verification' })
  @ApiResult(ActionResult)
  progress(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: ProgressDto }) body: ProgressDto) {
    return this.compliance.reportProgress(ref, body);
  }

  @Post('actions/:ref/verify')
  @HttpCode(200)
  @Permission('compliance.action.verify')
  @ApiOperation({ summary: 'Supervisory Committee: verify and close an action, or return it' })
  @ApiResult(ActionResult)
  verify(@Param('ref', { schema: idParam }) ref: string, @Body({ schema: VerifyActionDto }) body: VerifyActionDto) {
    return this.compliance.verifyAction(ref, body);
  }
}
