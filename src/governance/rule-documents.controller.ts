import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { idParam } from '../common/schemas.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { RuleDocumentDto, RuleDocumentsQueryDto, RuleDocumentStatusDto, SaveRuleDocumentDto } from './dto/rule-document.dto.js';
import { RuleDocumentsService } from './rule-documents.service.js';

const Result = z.object({ message: z.string(), document: RuleDocumentDto });

@ApiTags('Governance · Rules and regulations')
@ApiErrors()
@Controller('governance/rule-documents')
export class RuleDocumentsController {
  constructor(private readonly documents: RuleDocumentsService) {}

  @Get()
  @Permission('governance.rules.view', 'governance.rules.national', 'governance.rules.cooperative')
  @ApiOperation({
    summary: 'The rules and regulations you may read: national texts and cooperatives’ own',
    description:
      'People of a cooperative always get the national texts and their own cooperative’s. Drafts are shown only to whoever manages that scope; archived texts stay listed. 403 for a cooperative outside your area.',
  })
  @ApiResult(RuleDocumentDto, { isArray: true })
  list(@Query({ schema: RuleDocumentsQueryDto }) query: RuleDocumentsQueryDto) {
    return this.documents.list(query);
  }

  @Post()
  @Permission('governance.rules.national', 'governance.rules.cooperative')
  @ApiOperation({
    summary: 'Add a document, or a new version of one (`replaces`)',
    description:
      'National texts need `governance.rules.national`, a cooperative’s own `governance.rules.cooperative`. Upload the files first with `POST /files`. Put in force, it archives the text it replaces and the cooperative’s other text of the same category.',
  })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveRuleDocumentDto }) body: SaveRuleDocumentDto) {
    return this.documents.create(body);
  }

  @Patch(':id')
  @Permission('governance.rules.national', 'governance.rules.cooperative')
  @ApiOperation({ summary: 'Change the details or files of a document (409 once archived)' })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveRuleDocumentDto }) body: SaveRuleDocumentDto) {
    return this.documents.update(id, body);
  }

  @Post(':id/status')
  @HttpCode(200)
  @Permission('governance.rules.national', 'governance.rules.cooperative')
  @ApiOperation({ summary: 'Put a document in force, or archive it with the reason' })
  @ApiResult(Result)
  setStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: RuleDocumentStatusDto }) body: RuleDocumentStatusDto) {
    return this.documents.setStatus(id, body);
  }
}
