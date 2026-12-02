import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SignedIn } from '../access/permission.decorator.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { messageSchema } from '../common/schemas.js';
import { AuthService } from './auth.service.js';
import type { AuthUser } from './auth-user.js';
import {
  ForgotPasswordDto,
  RefreshTokenDto,
  SessionDto,
  SignInDto,
  SignInResultDto,
  TokensDto,
} from './dto/auth.dto.js';

/** Sign-in attempts per minute and IP. */
const SIGN_IN_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Auth')
@ApiErrors()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly accounts: AccountsService,
  ) {}

  @Post('sign-in')
  @Public()
  @HttpCode(200)
  @Throttle(SIGN_IN_LIMIT)
  @ApiOperation({
    summary: 'Sign in with a username or email and a password',
    description:
      'There is no public sign-up: accounts are opened by the role above in the access chain. Returns a short-lived access token (send it as `Authorization: Bearer …`) and a refresh token that keeps the session for up to 3 hours without activity.',
  })
  @ApiResult(SignInResultDto)
  signIn(@Body({ schema: SignInDto }) body: SignInDto) {
    return this.auth.signIn(body);
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  @Throttle(SIGN_IN_LIMIT)
  @ApiOperation({
    summary: 'Exchange a refresh token for a new token pair',
    description:
      'Each refresh token works once. Reusing a spent one signs out every device of that sign-in (theft detection).',
  })
  @ApiResult(TokensDto)
  refresh(@Body({ schema: RefreshTokenDto }) body: RefreshTokenDto) {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('sign-out')
  @Public()
  @HttpCode(204)
  @ApiOperation({ summary: 'Sign out this device (revokes its refresh token)' })
  async signOut(@Body({ schema: RefreshTokenDto }) body: RefreshTokenDto) {
    await this.auth.signOut(body.refreshToken);
  }

  @Post('forgot-password')
  @Public()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Ask for a forgotten password to be reset',
    description:
      'The person who opened the account (or a System Administrator) is notified and gives a temporary password. The answer is the same whether or not the account exists.',
  })
  @ApiResult(messageSchema)
  forgotPassword(@Body({ schema: ForgotPasswordDto }) body: ForgotPasswordDto) {
    return this.auth.forgotPassword(body);
  }

  @Get('me')
  @SignedIn()
  @ApiOperation({
    summary: 'The signed-in person: account, role, permissions, scope and notifications',
  })
  @ApiResult(SessionDto)
  me(@CurrentUser() user: AuthUser) {
    return this.accounts.session(user);
  }
}
