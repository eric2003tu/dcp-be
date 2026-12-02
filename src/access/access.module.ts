import { Global, Module } from '@nestjs/common';
import { AccessService } from './access.service.js';
import { ActorService } from './actor.service.js';
import { PermissionPolicy } from './permission.policy.js';

/**
 * The user matrix and the actor of each request. Global like the database:
 * every feature module checks permissions.
 */
@Global()
@Module({
  providers: [AccessService, ActorService, PermissionPolicy],
  exports: [AccessService, ActorService, PermissionPolicy],
})
export class AccessModule {}
