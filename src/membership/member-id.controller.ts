import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { MemberIdService } from './member-id.service.js';
import { MemberIdCheckDto, VerifyMemberIdDto } from './dto/member-id.dto.js';

@ApiTags('Membership')
@ApiErrors()
@Controller('membership')
export class MemberIdController {
  constructor(private readonly memberIds: MemberIdService) {}

  @Post('verify-id')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Permission('governance.invitation.accept', 'governance.invitation.decline', 'governance.vote.cast')
  @ApiOperation({
    summary: 'Confirm your member ID before answering an invitation',
    description:
      'The number must be your own entry in the member register, and active. A right number answers `verified: true`, your name partly hidden and a token valid 15 minutes (send it as `verificationToken` with your answer; the response history records the confirmation); a wrong one answers `verified: false`. Five wrong numbers in a row lock the check for 15 minutes (429).',
  })
  @ApiResult(MemberIdCheckDto)
  verify(@Body({ schema: VerifyMemberIdDto }) body: VerifyMemberIdDto) {
    return this.memberIds.verify(body);
  }
}
