import { Body, Controller, Delete, HttpCode, Param, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { AccountDto, TokensDto } from '../auth/dto/auth.dto.js';
import type { UploadedFile as Upload } from '../files/files.service.js';
import { ChangePasswordDto, MAX_PHOTO_BYTES, ProfilePhotoResultDto, UpdateProfileDto } from './dto/profile.dto.js';
import { Client, type ClientInfo } from '../auth/client-info.js';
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

  @Post('photo')
  @HttpCode(200)
  @Permission('users.profile.update')
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: MAX_PHOTO_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['photo'], properties: { photo: { type: 'string', format: 'binary' } } },
  })
  @ApiOperation({
    summary: 'Set your profile photo (JPG, PNG or WebP, up to 2 MB)',
    description:
      'Replaces the earlier photo. `account.photoFileId` names it; open it with `GET /files/{id}` (people of your cooperative can see it).',
  })
  @ApiResult(ProfilePhotoResultDto)
  setPhoto(@UploadedFile() photo: Upload | undefined) {
    return this.profile.setPhoto(photo);
  }

  @Delete('photo')
  @Permission('users.profile.update')
  @ApiOperation({ summary: 'Remove your profile photo' })
  @ApiResult(ProfilePhotoResultDto)
  removePhoto() {
    return this.profile.removePhoto();
  }

  @Post('password')
  @HttpCode(200)
  @Permission('users.credentials.change')
  @ApiOperation({
    summary: 'Change your own password',
    description: 'Signs out every other device and returns a new token pair for this one.',
  })
  @ApiResult(TokensDto.extend({ message: z.string() }))
  changePassword(@Body({ schema: ChangePasswordDto }) body: ChangePasswordDto, @Client() client: ClientInfo) {
    return this.profile.changePassword(body, client);
  }

  @Delete('notices/:id')
  @HttpCode(204)
  @SignedIn()
  @ApiOperation({ summary: 'Dismiss one of your notifications' })
  async dismiss(@Param('id', { schema: idParam }) id: string) {
    await this.profile.dismissNotice(id);
  }
}
