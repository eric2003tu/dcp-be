import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MembersService } from './members.service.js';
import {
  DeleteMemberDto,
  MemberDto,
  MemberStatusDto,
  NidaResultDto,
  RegisterMemberDto,
  UpdateMemberDto,
} from './dto/member.dto.js';

const Result = z.object({ message: z.string(), member: MemberDto });

@ApiTags('Membership · Members')
@ApiErrors()
@Controller('membership/members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @Permission('membership.member.list', 'membership.member.create')
  @ApiOperation({
    summary: 'The member register of the cooperatives in your scope',
    description: 'National IDs are masked for roles that do not register or verify members.',
  })
  @ApiResult(MemberDto, { isArray: true })
  list() {
    return this.members.list();
  }

  @Get('nida/:nationalId')
  @Permission('membership.member.verify', 'membership.member.create')
  @ApiOperation({ summary: 'Look a National ID up with NIDA (when DCS is connected to it)' })
  @ApiResult(NidaResultDto)
  nida(@Param('nationalId', { schema: z.string().max(40) }) nationalId: string) {
    return this.members.checkNida(nationalId);
  }

  @Post()
  @Permission('membership.member.create')
  @ApiOperation({
    summary: 'Register a new member (checked with NIDA on the server)',
    description: 'The member is Pending until the Board activates them. Without NIDA, names and birth year come from the form.',
  })
  @ApiResult(Result, { status: 201 })
  register(@Body({ schema: RegisterMemberDto }) body: RegisterMemberDto) {
    return this.members.register(body);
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
