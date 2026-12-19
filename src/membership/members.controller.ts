import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MembersService } from './members.service.js';
import { MemberStepsService } from './member-steps.service.js';
import { MemberCmisService } from './member-cmis.service.js';
import {
  CmisSyncDto,
  DeactivationRequestDto,
  DeleteMemberDto,
  DisableOverdueDto,
  ImportMembersDto,
  MemberDto,
  MemberStatusDto,
  MemberStepsDto,
  NidaResultDto,
  RegisterMemberDto,
  UpdateMemberDto,
} from './dto/member.dto.js';

const Result = z.object({ message: z.string(), member: MemberDto });
const ListResult = z.object({ message: z.string(), members: z.array(MemberDto) });

@ApiTags('Membership · Members')
@ApiErrors()
@Controller('membership/members')
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly chain: MemberStepsService,
    private readonly cmis: MemberCmisService,
  ) {}

  @Get()
  @Permission('membership.member.list', 'membership.member.create', 'membership.member.submit')
  @ApiOperation({
    summary: 'The member register of the cooperatives in your scope',
    description: 'National IDs are masked for roles that do not register or verify members.',
  })
  @ApiResult(MemberDto, { isArray: true })
  list() {
    return this.members.list();
  }

  @Get('nida/:nationalId')
  @Permission('membership.member.verify', 'membership.member.create', 'membership.member.submit')
  @ApiOperation({ summary: 'Look a National ID up with NIDA (when DCS is connected to it)' })
  @ApiResult(NidaResultDto)
  nida(@Param('nationalId', { schema: z.string().max(40) }) nationalId: string) {
    return this.members.checkNida(nationalId);
  }

  @Post()
  @Permission('membership.member.submit', 'membership.member.create')
  @ApiOperation({
    summary: 'Register a new member (checked with NIDA on the server)',
    description:
      'The member is Pending until the Supervisory Committee verifies and the Board Chair approves the registration (see POST /membership/members/steps). Without NIDA, names and birth year come from the form.',
  })
  @ApiResult(Result, { status: 201 })
  register(@Body({ schema: RegisterMemberDto }) body: RegisterMemberDto) {
    return this.members.register(body);
  }

  @Post('import')
  @Permission('membership.member.submit', 'membership.member.create')
  @ApiOperation({
    summary: 'Register up to 500 members from a file',
    description: 'All of them are registered, or none. Each row is checked with NIDA again; errors are keyed by row, e.g. `rows[3].nationalId`.',
  })
  @ApiResult(ListResult, { status: 201 })
  import(@Body({ schema: ImportMembersDto }) body: ImportMembersDto) {
    return this.members.import(body);
  }

  @Post('steps')
  @HttpCode(200)
  @Permission('membership.member.submit', 'membership.member.sc-verify', 'membership.member.approve')
  @ApiOperation({
    summary: 'Move new members along the registration chain (one or a whole list)',
    description:
      'submit (Secretary) → verify (Supervisory Committee, with the GA resolution) → approve, return or reject (Board Chair, with a reason). All or nothing: 409 names the members at another step. Nobody approves a member they registered.',
  })
  @ApiResult(ListResult)
  steps(@Body({ schema: MemberStepsDto }) body: MemberStepsDto) {
    return this.chain.move(body);
  }

  @Post('cmis-sync')
  @HttpCode(200)
  @Permission('membership.member.cmis-update')
  @ApiOperation({ summary: 'Send approved members and their shares to CMIS (502 when CMIS refuses)' })
  @ApiResult(z.object({ message: z.string(), sent: z.number() }))
  cmisSync(@Body({ schema: CmisSyncDto }) body: CmisSyncDto) {
    return this.cmis.sync(body.numbers);
  }

  @Post(':id/verify')
  @HttpCode(200)
  @Permission('membership.member.verify')
  @ApiOperation({ summary: 'Verify a "Pending NIDA" member with NIDA' })
  @ApiResult(Result)
  verify(@Param('id', { schema: idParam }) id: string) {
    return this.members.verifyWithNida(id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @Permission('membership.member.activate', 'membership.member.deactivate')
  @ApiOperation({ summary: 'Activate or deactivate a member (deactivating needs a reason)' })
  @ApiResult(Result)
  setStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: MemberStatusDto }) body: MemberStatusDto) {
    return this.members.setStatus(id, body);
  }

  @Post(':id/deactivation-request')
  @HttpCode(200)
  @Permission('membership.member.submit', 'membership.member.deactivate')
  @ApiOperation({ summary: 'Ask the Board Chair to deactivate a member (the Chair decides with POST /:id/status)' })
  @ApiResult(Result)
  requestDeactivation(@Param('id', { schema: idParam }) id: string, @Body({ schema: DeactivationRequestDto }) body: DeactivationRequestDto) {
    return this.members.requestDeactivation(id, body.reason);
  }

  @Post(':id/disable-overdue')
  @HttpCode(200)
  @Permission('membership.member.disable-overdue')
  @ApiOperation({ summary: 'Deactivate a member with overdue shares, or undo it' })
  @ApiResult(Result)
  disableOverdue(@Param('id', { schema: idParam }) id: string, @Body({ schema: DisableOverdueDto }) body: DisableOverdueDto) {
    return this.members.disableOverdue(id, body);
  }

  @Patch(':id')
  @Permission('membership.member.update')
  @ApiOperation({ summary: "Edit a member's contact details (never the National ID or names)" })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: UpdateMemberDto }) body: UpdateMemberDto) {
    return this.members.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Permission('membership.member.deactivate')
  @ApiOperation({ summary: 'Delete a member registered by mistake (never activated, no contributions or documents)' })
  async remove(@Param('id', { schema: idParam }) id: string, @Body({ schema: DeleteMemberDto }) body: DeleteMemberDto) {
    await this.members.remove(id, body.reason);
  }
}
