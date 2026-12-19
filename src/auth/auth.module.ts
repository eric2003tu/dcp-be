import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { SecurityModule } from '../security/security.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuth } from './jwt-auth.provider.js';
import { PrismaRefreshTokenStore } from './refresh-token.store.js';
import { SessionsService } from './sessions.service.js';

/**
 * Sign-in, tokens and the session view. `AuthenticationModule.forRootAsync()`
 * (the global guard, TokenService, PasswordHasher) is configured once in
 * AppModule; the bearer provider and the token store register themselves here.
 */
@Module({
  imports: [AccountsModule, SecurityModule],
  controllers: [AuthController],
  providers: [AuthService, JwtAuth, PrismaRefreshTokenStore, SessionsService],
  exports: [SessionsService],
})
export class AuthModule {}
