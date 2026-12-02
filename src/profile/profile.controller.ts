import { Body, Controller, Delete, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { AccountDto, TokensDto } from '../auth/dto/auth.dto.js';
import { ChangePasswordDto, UpdateProfileDto } from './dto/profile.dto.js';
import { ProfileService } from './profile.service.js';

@ApiTags('Profile')
@ApiErrors()
@Controller('profile')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Patch()
  @Permission('users.profile.update')
  @ApiOperation({ summary: 'Update your own name, email and phone (never the username)' })
  @ApiResult(z.object({ message: z.string(), account: AccountDto }))
  update(@Body({ schema: UpdateProfileDto }) body: UpdateProfileDto) {
    return this.profile.update(body);
  }

  @Post('password')
  @HttpCode(200)
  @Permission('users.credentials.change')
  @ApiOperation({
    summary: 'Change your own password',
    description: 'Signs out every other device and returns a new token pair for this one.',
  })
  @ApiResult(TokensDto.extend({ message: z.string() }))
  changePassword(@Body({ schema: ChangePasswordDto }) body: ChangePasswordDto) {
    return this.profile.changePassword(body);
  }

  @Delete('notices/:id')
  @HttpCode(204)
  @SignedIn()
  @ApiOperation({ summary: 'Dismiss one of your notifications' })
  async dismiss(@Param('id', { schema: idParam }) id: string) {
    await this.profile.dismissNotice(id);
  }
}
