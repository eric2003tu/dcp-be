import { Injectable } from '@nestjs/common';
import { AuthenticationRegistry, JwtBearerProvider, type JwtClaims } from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import { AccessService } from '../access/access.service.js';
import { AUTH_USER_SELECT, toAuthUser, type AuthUser } from './auth-user.js';

/**
 * Bearer access tokens. The account is loaded on every request: a
 * deactivated account, a deactivated role, an ended session or a deleted user is signed out at
 * once, whatever the token still says.
 */
@Injectable()
export class JwtAuth extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    registry: AuthenticationRegistry,
  ) {
    super({ realm: 'dcs' });
    registry.registerProvider(this);
  }

  protected async validate({ sub, sid }: JwtClaims): Promise<AuthUser | null> {
    if (!sub) return null;
    const sessionId = typeof sid === 'string' ? sid : '';
    const [row, session] = await Promise.all([
      this.db.account.findUnique({ where: { id: sub }, select: AUTH_USER_SELECT }),
      sessionId ? this.db.accountSession.findUnique({ where: { id: sessionId }, select: { endedAt: true } }) : null,
    ]);
    if (!row || row.status !== 'Active') return null;
    // Signed out (here or from another device): the access token stops working too.
    if (sessionId && (!session || session.endedAt)) return null;
    const user: AuthUser = { ...toAuthUser(row), ...(sessionId ? { sessionId } : {}) };
    await this.access.ensureFresh();
    if (this.access.role(user.role)?.active === false) return null;
    return user;
  }
}
