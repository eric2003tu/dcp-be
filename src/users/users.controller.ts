import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { USERS_PAGE_PERMISSIONS, UsersService } from './users.service.js';
import {
  AccountStatusDto,
  GrantAccessDto,
  GrantableRolesDto,
  GrantResultDto,
  RecentLoginDto,
  RecentLoginsQueryDto,
  ResetResultDto,
  UpdateAccountDto,
  UserAccountDto,
  UsersSummaryDto,
} from './dto/users.dto.js';

@ApiTags('Users & access')
@ApiErrors()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Permission(...USERS_PAGE_PERMISSIONS)
  @ApiOperation({
    summary: 'Accounts you manage',
    description:
      'The System Administrator sees every account; RCA staff the oversight and board accounts; the Board the accounts of its cooperative.',
  })
  @ApiResult(UserAccountDto, { isArray: true })
  list() {
    return this.users.list();
  }

  @Get('grantable-roles')
  @Permission(...USERS_PAGE_PERMISSIONS)
  @ApiOperation({ summary: 'Roles you may give access to, grouped along the access chain' })
  @ApiResult(GrantableRolesDto)
  grantableRoles() {
    return this.users.grantableRoles();
  }

  @Get('summary')
  @Permission('users.dashboard.view', 'users.account.create')
  @ApiOperation({ summary: 'User dashboard: total, active, inactive users and recent sign-ins' })
  @ApiResult(UsersSummaryDto)
  summary() {
    return this.users.summary();
  }

  @Get('recent-logins')
  @Permission('users.recent-logins.view')
  @ApiOperation({ summary: 'Recent sign-ins in your scope' })
  @ApiResult(RecentLoginDto, { isArray: true })
  recentLogins(@Query({ schema: RecentLoginsQueryDto }) query: RecentLoginsQueryDto) {
    return this.users.recentLogins(query.limit);
  }

  @Post()
  @Permission(...USERS_PAGE_PERMISSIONS)
  @ApiOperation({
    summary: 'Give someone access (open an account)',
    description: 'Returns a temporary password, shown once. The person must choose their own at first sign-in.',
  })
  @ApiResult(GrantResultDto, { status: 201, description: 'Account opened' })
  grant(@Body({ schema: GrantAccessDto }) body: GrantAccessDto) {
    return this.users.grant(body);
  }

  @Patch(':id')
  @Permission(...USERS_PAGE_PERMISSIONS)
  @ApiOperation({ summary: "Edit an account's details, role or placement (never the username)" })
  @ApiResult(z.object({ message: z.string(), account: UserAccountDto }))
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: UpdateAccountDto }) body: UpdateAccountDto) {
    return this.users.update(id, body);
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  @Permission(...USERS_PAGE_PERMISSIONS, 'users.account.reset-password')
  @ApiOperation({ summary: 'Issue a temporary password (signs the person out everywhere)' })
  @ApiResult(ResetResultDto)
  resetPassword(@Param('id', { schema: idParam }) id: string) {
    return this.users.resetPassword(id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @Permission(...USERS_PAGE_PERMISSIONS, 'users.account.activate')
  @ApiOperation({ summary: 'Activate or deactivate an account (deactivating needs a reason)' })
  @ApiResult(messageSchema)
  setStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: AccountStatusDto }) body: AccountStatusDto) {
    return this.users.setStatus(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Permission('users.account.delete')
  @ApiOperation({ summary: 'Delete an account (past records keep the name; the deletion is logged)' })
  async remove(@Param('id', { schema: idParam }) id: string) {
    await this.users.remove(id);
  }
}
