import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import { AccessService } from '../access/access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { toAuthUser } from './auth-user.js';
import type { ForgotPasswordDto, SignInDto } from './dto/auth.dto.js';

const MODULE = 'User management';
const WRONG = 'The username, email or password is incorrect.';

@Injectable()
export class AuthService {
  constructor(
    private readonly db: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly accounts: AccountsService,
    private readonly notifier: Notifier,
  ) {}

  /**
   * Signs in with a username or email. An unknown login takes as long as a
   * wrong password (the hasher checks a dummy hash), and both get the same
   * answer, so the response never tells which accounts exist.
   */
  async signIn({ login, password }: SignInDto) {
    const wanted = login.trim().toLowerCase();
    const found = await this.db.account.findFirst({
      where: { OR: [{ username: wanted }, { email: wanted }] },
    });
    const valid = await this.hasher.verify(password, found?.passwordHash);
    if (!valid || !found) {
      await this.audit.record({
        actor: login || 'unknown',
        action: 'Sign-in attempt',
        module: MODULE,
        result: 'Failed',
      });
      throw new UnauthorizedException(WRONG);
    }
    if (found.status !== 'Active') {
      throw new UnauthorizedException(
        `This account is deactivated${found.statusReason ? `: ${found.statusReason}` : ''}. Contact the person who gave you access.`,
      );
    }
    await this.access.ensureFresh();
    const role = this.access.role(found.role as never);
    if (!role) throw new UnauthorizedException(WRONG);
    if (role.active === false) {
      throw new UnauthorizedException(
        `The role ${role.name} is deactivated${role.inactiveReason ? `: ${role.inactiveReason}` : ''}. Contact the System Administrator.`,
      );
    }

    const lastLoginAt = new Date();
    await this.db.account.update({
      where: { id: found.id },
      data: {
        lastLoginAt,
        ...(this.hasher.needsRehash(found.passwordHash)
          ? { passwordHash: await this.hasher.hash(password) }
          : {}),
      },
    });
    await this.audit.record({
      actor: found.name,
      actorId: found.id,
      role: role.shortName,
      action: 'Signed in',
      module: MODULE,
      recordId: found.id,
      cooperativeId: found.cooperativeId,
    });
    const tokens = await this.tokens.issue(found.id, { method: 'password' });
    const session = await this.accounts.session(toAuthUser({ ...found, lastLoginAt }));
    return { ...tokens, session };
  }

  refresh(refreshToken: string) {
    return this.tokens.refresh(refreshToken);
  }

  /** Signs out this device: its refresh token stops working. */
  async signOut(refreshToken: string) {
    await this.tokens.revoke(refreshToken);
  }

  /**
   * "Forgot password": there is no email service, so the request goes to
   * whoever opened the account (the access chain), or to a System
   * Administrator, who resets it and hands over a temporary password. The
   * answer is the same whether or not the account exists.
   */
  async forgotPassword({ login }: ForgotPasswordDto) {
    const wanted = login.trim().toLowerCase();
    const account = await this.db.account.findFirst({
      where: { OR: [{ username: wanted }, { email: wanted }] },
    });
    const opener = await this.db.$transaction(async (tx) => {
      await this.audit.record(
        {
          actor: account?.name ?? login,
          actorId: account?.id ?? null,
          action: 'Asked to reset a forgotten password',
          module: MODULE,
          result: account ? 'Completed' : 'Failed',
          recordId: account?.id ?? null,
          cooperativeId: account?.cooperativeId ?? null,
        },
        tx,
      );
      if (!account || account.status !== 'Active') return null;
      const opener =
        (account.createdById &&
          (await tx.account.findFirst({ where: { id: account.createdById, status: 'Active' } }))) ||
        (await tx.account.findFirst({ where: { role: 'system-admin', status: 'Active' } }));
      if (!opener) return null;
      // One open request per account: replace an earlier one.
      await tx.accountNotice.deleteMany({
        where: { accountId: opener.id, kind: 'reset-request', about: account.id },
      });
      await this.accounts.pushNotice(tx, opener.id, {
        kind: 'reset-request',
        title: `${account.name} forgot their password`,
        detail: `Reset the password of @${account.username} (${this.access.role(account.role as never)?.shortName ?? account.role}) and give them the temporary password.`,
        about: account.id,
      });
      return opener;
    });
    if (opener && account) {
      this.notifier.resetRequested(
        { name: opener.name, email: opener.email },
        { name: account.name, username: account.username, role: this.access.role(account.role as never)?.shortName ?? account.role },
      );
    }
    return {
      message:
        'If this account exists, the person who gave you access has been asked to reset your password. They will give you a temporary password; sign in with it and choose a new one.',
    };
  }
}
