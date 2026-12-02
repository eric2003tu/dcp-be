import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

/**
 * Rate limits. Imported after AuthenticationModule, so the guard runs after
 * sign-in and counts per user (per IP for anonymous calls). Counts are kept
 * in memory: with several instances, give the throttler a shared storage.
 */
@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 300 }],
      getTracker: (request: { user?: { id: string } | null; ip?: string }) =>
        request.user ? `user:${request.user.id}` : `ip:${request.ip ?? 'unknown'}`,
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class RateLimitModule {}
