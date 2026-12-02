import { Policy } from '@nestjs/authorization';
import type { AuthUser } from '../auth/auth-user.js';
import { AccessService } from './access.service.js';

/**
 * The user matrix as an authorization policy: a route declares the
 * permissions it needs with `@Permission(...)`, and the guard lets the call
 * through when the signed-in role holds at least one of them.
 */
@Policy()
export class PermissionPolicy {
  constructor(private readonly access: AccessService) {}

  async holds(user: AuthUser | null, keys: readonly string[]): Promise<boolean> {
    if (!user) return false;
    await this.access.ensureFresh();
    return keys.some((key) => this.access.can(user.role, key));
  }
}
