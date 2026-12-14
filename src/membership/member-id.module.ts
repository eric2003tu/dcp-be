import { Module } from '@nestjs/common';
import { MemberIdController } from './member-id.controller.js';
import { MemberIdService } from './member-id.service.js';

/**
 * Member ID confirmation (`POST /membership/verify-id`), kept apart from the
 * rest of membership so governance (meetings, voting) can require it.
 */
@Module({
  controllers: [MemberIdController],
  providers: [MemberIdService],
  exports: [MemberIdService],
})
export class MemberIdModule {}
