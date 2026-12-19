import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SignedIn } from '../access/permission.decorator.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { AuthService } from './auth.service.js';
import { Client, type ClientInfo } from './client-info.js';
import { SessionsService } from './sessions.service.js';
import { CodeSentDto, SignInCodeDto } from '../security/dto/security.dto.js';
import type { AuthUser } from './auth-user.js';
import {
  DeviceSessionDto,
  ForgotPasswordDto,
  OwnSignInDto,
  OwnSignInsQuery,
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
    private readonly sessions: SessionsService,
  ) {}

  @Post('sign-in')
  @Public()
  @HttpCode(200)
  @Throttle(SIGN_IN_LIMIT)
  @ApiOperation({
    summary: 'Sign in with a username or email and a password',
    description:
      'There is no public sign-up: accounts are opened by the role above in the access chain. Returns a short-lived access token (send it as `Authorization: Bearer …`) and a refresh token that keeps the session for up to 7 days without activity, with a 30-day absolute lifetime. For the roles the System Administrator chose (Security settings), a right password answers `mfaRequired: true` instead and emails a 6-digit code: finish with `POST /auth/sign-in/verify`. Posting the password again sends a new code (3 per 10 minutes).',
  })
  @ApiResult(z.union([SignInResultDto, CodeSentDto]), { description: 'Signed in, or (`mfaRequired`) a code was emailed' })
  signIn(@Body({ schema: SignInDto }) body: SignInDto, @Client() client: ClientInfo) {
    return this.auth.signIn(body, client);
  }

  @Post('sign-in/verify')
  @Public()
  @HttpCode(200)
  @Throttle(SIGN_IN_LIMIT)
  @ApiOperation({
    summary: 'Finish signing in with the emailed code',
    description:
      'The code works once, for 5 minutes; 5 wrong codes end it. The account and its role are checked again. Answers like `POST /auth/sign-in`.',
  })
  @ApiResult(SignInResultDto)
  verifySignIn(@Body({ schema: SignInCodeDto }) body: SignInCodeDto, @Client() client: ClientInfo) {
    return this.auth.verifyCode(body, client);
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

  @Get('me/sign-ins')
  @SignedIn()
  @ApiOperation({ summary: 'Your own sign-ins of the last 90 days, failed attempts included, newest first' })
  @ApiResult(OwnSignInDto, { isArray: true })
  signIns(@Query({ schema: OwnSignInsQuery }) query: OwnSignInsQuery) {
    return this.sessions.mySignIns(query.limit);
  }

  @Get('me/sessions')
  @SignedIn()
  @ApiOperation({ summary: 'The devices where you are signed in now' })
  @ApiResult(DeviceSessionDto, { isArray: true })
  devices() {
    return this.sessions.mySessions();
  }

  @Delete('me/sessions/:id')
  @SignedIn()
  @ApiOperation({ summary: 'Sign one of your other devices out, at once (not the one you are using)' })
  @ApiResult(messageSchema)
  endSession(@Param('id', { schema: idParam }) id: string) {
    return this.sessions.endSession(id);
  }
}
