import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { PrivilegesController } from './privileges.controller.js';
import { PrivilegesService } from './privileges.service.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';

/** Roles and privileges: the System Administrator's changes to the user matrix. */
@Module({
  imports: [UsersModule],
  controllers: [RolesController, PrivilegesController],
  providers: [RolesService, PrivilegesService],
})
export class AdminModule {}
