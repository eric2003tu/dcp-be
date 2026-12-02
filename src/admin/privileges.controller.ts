import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ROLE_IDS } from '../access/roles.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { messageSchema } from '../common/schemas.js';
import {
  AssignCellsDto,
  AssignPrivilegeDto,
  AssignRolePrivilegesDto,
  AvailabilityDto,
  CreatePrivilegeDto,
  PrivilegeRowDto,
  PrivilegesStatusDto,
  PrivilegeStatusDto,
  UpdatePrivilegeDto,
} from './dto/admin.dto.js';
import { PrivilegesService } from './privileges.service.js';

const keyParam = z.string().trim().min(3).max(160);
const PRIVILEGE_ADMIN = [
  'users.privilege.create',
  'users.privilege.update',
  'users.privilege.activate',
  'users.privilege.deactivate',
  'users.privilege.assign',
];

@ApiTags('Administration · Privileges')
@ApiErrors()
@Controller('privileges')
export class PrivilegesController {
  constructor(private readonly privileges: PrivilegesService) {}

  @Get()
  @Permission(...PRIVILEGE_ADMIN)
  @ApiOperation({ summary: 'The user matrix as it applies now: every privilege, who holds it and how' })
  @ApiResult(PrivilegeRowDto, { isArray: true })
  list() {
    return this.privileges.list();
  }

  @Post()
  @Permission('users.privilege.create')
  @ApiOperation({ summary: 'Create a privilege (no role holds it until assigned)' })
  @ApiResult(z.object({ key: z.string(), message: z.string() }), { status: 201 })
  create(@Body({ schema: CreatePrivilegeDto }) body: CreatePrivilegeDto) {
    return this.privileges.create(body);
  }

  @Post('status')
  @HttpCode(200)
  @Permission('users.privilege.activate', 'users.privilege.deactivate')
  @ApiOperation({ summary: 'Activate or deactivate several privileges (protected ones are skipped)' })
  @ApiResult(messageSchema)
  setManyActive(@Body({ schema: PrivilegesStatusDto }) body: PrivilegesStatusDto) {
    return this.privileges.setManyActive(body);
  }

  @Put('cells')
  @Permission('users.privilege.assign')
  @ApiOperation({ summary: 'Save changed cells of the matrix (privilege × role → level, or "" to remove)' })
  @ApiResult(messageSchema)
  assignCells(@Body({ schema: AssignCellsDto }) body: AssignCellsDto) {
    return this.privileges.assignCells(body);
  }

  @Put('roles/:role')
  @Permission('users.privilege.assign')
  @ApiOperation({ summary: "Save one role's privileges in one go" })
  @ApiResult(messageSchema)
  assignRole(
    @Param('role', { schema: z.enum(ROLE_IDS) }) role: (typeof ROLE_IDS)[number],
    @Body({ schema: AssignRolePrivilegesDto }) body: AssignRolePrivilegesDto,
  ) {
    return this.privileges.assignRole(role, body.changes);
  }

  @Patch(':key')
  @Permission('users.privilege.update')
  @ApiOperation({ summary: "Change a privilege's name or description" })
  @ApiResult(messageSchema)
  update(@Param('key', { schema: keyParam }) key: string, @Body({ schema: UpdatePrivilegeDto }) body: UpdatePrivilegeDto) {
    return this.privileges.update(key, body);
  }

  @Post(':key/status')
  @HttpCode(200)
  @Permission('users.privilege.activate', 'users.privilege.deactivate')
  @ApiOperation({ summary: 'Activate or deactivate a privilege for every role (the assignment is kept)' })
  @ApiResult(messageSchema)
  setActive(@Param('key', { schema: keyParam }) key: string, @Body({ schema: PrivilegeStatusDto }) body: PrivilegeStatusDto) {
    return this.privileges.setActive([key], body.active);
  }

  @Put(':key/access')
  @Permission('users.privilege.assign')
  @ApiOperation({ summary: 'Who holds one privilege and how (roles left out lose it)' })
  @ApiResult(messageSchema)
  assign(@Param('key', { schema: keyParam }) key: string, @Body({ schema: AssignPrivilegeDto }) body: AssignPrivilegeDto) {
    return this.privileges.assign(key, body.access);
  }

  @Post(':key/availability')
  @HttpCode(200)
  @Permission('users.privilege.activate', 'users.privilege.deactivate')
  @ApiOperation({ summary: 'Set a privilege live, under development or offline (with a note for its roles)' })
  @ApiResult(messageSchema)
  setAvailability(@Param('key', { schema: keyParam }) key: string, @Body({ schema: AvailabilityDto }) body: AvailabilityDto) {
    return this.privileges.setAvailability(key, body);
  }

  @Post(':key/reset')
  @HttpCode(200)
  @Permission('users.privilege.update', 'users.privilege.assign')
  @ApiOperation({ summary: 'Reset a privilege to the published matrix' })
  @ApiResult(messageSchema)
  reset(@Param('key', { schema: keyParam }) key: string) {
    return this.privileges.reset(key);
  }

  @Delete(':key')
  @HttpCode(204)
  @Permission('users.privilege.deactivate')
  @ApiOperation({ summary: 'Delete a privilege created in DCS (published ones can only be deactivated)' })
  async remove(@Param('key', { schema: keyParam }) key: string) {
    await this.privileges.remove(key);
  }
}
