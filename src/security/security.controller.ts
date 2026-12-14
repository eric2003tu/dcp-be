import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import {
  SecurityDto,
  SecurityUpdatedDto,
  StepUpDto,
  StepUpSentDto,
  StepUpTokenDto,
  StepUpVerifyDto,
  UpdateSecurityDto,
} from './dto/security.dto.js';
import { SecuritySettingsService } from './security-settings.service.js';
import { StepUpService } from './step-up.service.js';

const CODE_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Security')
@ApiErrors()
@Controller()
export class SecurityController {
  constructor(
    private readonly settings: SecuritySettingsService,
    private readonly stepUp: StepUpService,
  ) {}

  @Get('admin/security')
  @Permission('users.security.set')
  @ApiOperation({
    summary: 'Sign-in codes and approval codes: the settings, and who cannot receive codes',
    description:
      'Codes are emailed. `unreachable` lists the active accounts the settings apply to whose address cannot be emailed (demonstration addresses, or no mail server).',
  })
  @ApiResult(SecurityDto)
  view() {
    return this.settings.view();
  }

  @Patch('admin/security')
  @Permission('users.security.set')
  @ApiOperation({
    summary: 'Choose which roles sign in with a code, and whether decisions need an approval code',
    description:
      'Refused (409) while DCS has no mail server, or when the codes would apply to your own account and it cannot receive them.',
  })
  @ApiResult(SecurityUpdatedDto)
  update(@Body({ schema: UpdateSecurityDto }) body: UpdateSecurityDto) {
    return this.settings.update(body);
  }

  @Post('auth/step-up')
  @SignedIn()
  @HttpCode(200)
  @Throttle(CODE_LIMIT)
  @ApiOperation({
    summary: 'Email an approval code before a decision',
    description:
      'A 6-digit code, valid 5 minutes, once; 3 codes per 10 minutes. Only email: SMS needs a gateway DCS does not have.',
  })
  @ApiResult(StepUpSentDto)
  send(@Body({ schema: StepUpDto }) body: StepUpDto) {
    return this.stepUp.send(body);
  }

  @Post('auth/step-up/verify')
  @SignedIn()
  @HttpCode(200)
  @Throttle(CODE_LIMIT)
  @ApiOperation({
    summary: 'Exchange the approval code for a token that confirms one decision',
    description:
      'Send the token as the `X-Step-Up` header with the decision, within 5 minutes. It works once; a refused decision does not spend it. 5 wrong codes end the challenge.',
  })
  @ApiResult(StepUpTokenDto)
  verify(@Body({ schema: StepUpVerifyDto }) body: StepUpVerifyDto) {
    return this.stepUp.verify(body);
  }
}
