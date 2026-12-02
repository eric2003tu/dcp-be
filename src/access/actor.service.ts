import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import type { Actor } from '../common/actor.js';
import type { AuthUser } from '../auth/auth-user.js';
import { AccessService } from './access.service.js';

/**
 * Turns the signed-in user and a permission into an `Actor`: the access level
 * the matrix gives (yes, own, all, deputy, conditional) and the cooperatives
 * the role's data scope covers.
 */
@Injectable()
export class ActorService {
  constructor(
    private readonly access: AccessService,
    private readonly context: AuthenticationContext,
    private readonly db: PrismaService,
  ) {}

  user(): AuthUser {
    return this.context.requireUser();
  }

  /**
   * The actor for the first of `keys` the user's role holds. Throws 403 with a
   * sentence when it holds none (the route guard has usually refused already;
   * this also covers permissions chosen from the request, e.g. harvest.complete).
   */
  async authorize(...keys: string[]): Promise<Actor> {
    const user = this.user();
    await this.access.ensureFresh();
    for (const key of keys) {
      const level = this.access.accessFor(user.role, key);
      if (level) return { ...(await this.base(user)), level };
    }
    throw new ForbiddenException(
      `Your role (${this.access.role(user.role).shortName}) is not allowed to do this.`,
    );
  }

  /** The actor without a permission check, for reads every signed-in user may make. */
  async current(): Promise<Actor> {
    const user = this.user();
    await this.access.ensureFresh();
    return { ...(await this.base(user)), level: 'yes' };
  }

  /** Whether the signed-in role holds a permission (no throw). */
  async can(key: string): Promise<boolean> {
    await this.access.ensureFresh();
    return this.access.can(this.user().role, key);
  }

  levelOf(key: string) {
    return this.access.accessFor(this.user().role, key);
  }

  private async base(user: AuthUser): Promise<Omit<Actor, 'level'>> {
    const role = this.access.role(user.role);
    return {
      id: user.id,
      name: user.name,
      role: user.role,
      roleName: role.name,
      roleShortName: role.shortName,
      group: role.group,
      cooperativeId: user.cooperativeId,
      unit: user.unit,
      scope: await this.scopeOf(user),
    };
  }

  /**
   * The cooperatives a user may see records of: their own cooperative, those
   * of their sector (BDE) or district (DCO), or every cooperative.
   */
  async scopeOf(user: AuthUser): Promise<'all' | string[]> {
    const { scope } = this.access.role(user.role);
    if (scope === 'national') return 'all';
    if (scope === 'cooperative') return user.cooperativeId ? [user.cooperativeId] : [];
    const unit = user.unit.toLowerCase();
    const cooperatives = await this.db.cooperative.findMany({
      select: { id: true, sector: true, district: true },
    });
    return cooperatives
      .filter((item) =>
        scope === 'district'
          ? item.district && unit.includes(item.district.toLowerCase())
          : item.sector && unit.includes(item.sector.toLowerCase()),
      )
      .map((item) => item.id);
  }
}
