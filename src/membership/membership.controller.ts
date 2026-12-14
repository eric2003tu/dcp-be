import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { MemberDocumentsService } from './member-documents.service.js';
import { MembershipDashboardService } from './membership-dashboard.service.js';
import { IssueDocumentDto, MemberDocumentDto, MemberStandingDto } from './dto/member-document.dto.js';
import { MembershipDashboardDto, MyMembershipDto } from './dto/membership-dashboard.dto.js';

@ApiTags('Membership')
@ApiErrors()
@Controller('membership')
export class MembershipController {
  constructor(
    private readonly dashboard: MembershipDashboardService,
    private readonly documents: MemberDocumentsService,
  ) {}

  @Get('dashboard')
  @Permission('membership.dashboard.view')
  @ApiOperation({
    summary: 'Membership and shares dashboard',
    description: 'Total members, male and female, youth, total and individual share capital, and contributions per month, quarter and year.',
  })
  @ApiResult(MembershipDashboardDto)
  overview() {
    return this.dashboard.overview();
  }

  @Get('me')
  @SignedIn()
  @ApiOperation({ summary: 'Your own membership: register entry, balance, payments, card and certificates' })
  @ApiResult(MyMembershipDto)
  me() {
    return this.dashboard.me();
  }

  @Get('documents')
  @Permission('membership.certificate.view', 'membership.id.view', 'membership.card.issue', 'membership.certificate.issue')
  @ApiOperation({ summary: 'Membership cards and certificates (yours, or all for issuers)' })
  @ApiResult(MemberDocumentDto, { isArray: true })
  list() {
    return this.documents.list();
  }

  @Get('standings')
  @Permission('membership.card.issue', 'membership.certificate.issue', 'membership.recognition.issue')
  @ApiOperation({ summary: "Each member's status, shares, capital due and paid (who can get which document)" })
  @ApiResult(MemberStandingDto, { isArray: true })
  standings() {
    return this.documents.standings();
  }

  @Post('documents')
  @Permission('membership.card.issue', 'membership.certificate.issue', 'membership.recognition.issue')
  @ApiOperation({
    summary: 'Issue a membership card, a shareholder certificate or a recognition',
    description: 'Cards and shareholder certificates only once the member\'s share capital is fully paid (409 with the amount left); cards to active members.',
  })
  @ApiResult(z.object({ message: z.string(), document: MemberDocumentDto }), { status: 201 })
  issue(@Body({ schema: IssueDocumentDto }) body: IssueDocumentDto) {
    return this.documents.issue(body);
  }
}
