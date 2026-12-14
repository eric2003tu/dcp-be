import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { UsersService } from '../users/users.service.js';
import {
  AssignRoleDto,
  CreatedRoleDto,
  CreateRoleDto,
  RoleStatusDto,
  RoleViewDto,
  UpdateRoleDto,
} from './dto/admin.dto.js';
import { RolesService } from './roles.service.js';

const ROLE_ADMIN = [
  'users.role.create',
  'users.role.update',
  'users.role.activate',
  'users.role.deactivate',
  'users.role.assign',
  'users.privilege.assign',
];

@ApiTags('Administration · Roles')
@ApiErrors()
@Controller('roles')
export class RolesController {
  constructor(
    private readonly roles: RolesService,
    private readonly users: UsersService,
  ) {}

  @Get()
  @Permission(...ROLE_ADMIN)
  @ApiOperation({
    summary: 'Every role as it applies now: the 18 of the published matrix, then those created in DCS',
  })
  @ApiResult(RoleViewDto, { isArray: true })
  list() {
    return this.roles.list();
  }

  @Post()
  @Permission('users.role.create')
  @ApiOperation({
    summary: 'Create a role and choose its privileges',
    description:
      'The role is added to the user matrix with the group and data scope chosen. Giving it privileges also needs "users.privilege.assign". It can then be given to accounts like any role (System Administrator).',
  })
  @ApiResult(CreatedRoleDto, { status: 201 })
  create(@Body({ schema: CreateRoleDto }) body: CreateRoleDto) {
    return this.roles.create(body);
  }

  @Patch(':id')
  @Permission('users.role.update')
  @ApiOperation({ summary: "Change a role's name, short name or description" })
  @ApiResult(messageSchema)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: UpdateRoleDto }) body: UpdateRoleDto) {
    return this.roles.update(id, body);
  }

  @Post(':id/status')
  @HttpCode(200)
  @Permission('users.role.activate', 'users.role.deactivate')
  @ApiOperation({
    summary: 'Activate or deactivate a role',
    description: 'A deactivated role holds no privilege; its users are signed out and see the reason. The System Administrator role cannot be deactivated.',
  })
  @ApiResult(messageSchema)
  setActive(@Param('id', { schema: idParam }) id: string, @Body({ schema: RoleStatusDto }) body: RoleStatusDto) {
    return this.roles.setActive(id, body);
  }

  @Post('assign')
  @HttpCode(200)
  @Permission('users.role.assign')
  @ApiOperation({ summary: 'Give an account another role of the same placement (cooperative, area or national)' })
  @ApiResult(messageSchema)
  assign(@Body({ schema: AssignRoleDto }) body: AssignRoleDto) {
    return this.users.assignRole(body.accountId, body.role);
  }
}
