import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AccessService } from '../access/access.service.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { iso } from '../common/dates.js';
import type { RoleId } from '../access/roles.js';
import { DECISION_VERBS, isDecisionKey } from './decisions.js';
import type { SecurityDto, UpdateSecurityDto } from './dto/security.dto.js';

export type SecuritySettings = {
  signInCodeRoles: string[];
  approvalCodes: boolean;
  updatedBy: string;
  updatedAt: Date | null;
};

/** The defaults, without a saved row: no codes, so nobody can be locked out by a missing mail server. */
export const DEFAULT_SECURITY: SecuritySettings = {
  signInCodeRoles: [],
  approvalCodes: false,
  updatedBy: '',
  updatedAt: null,
};

/** Settings are read on every sign-in and decision: kept this long between reads. */
const CACHE_MS = 5_000;
const LISTED = 50;
const MODULE = 'User management';

/**
 * The System Administrator's security choices: which roles sign in with an
 * emailed code, and whether decisions need an approval code. They live in
 * the database (one row), with safe defaults in code.
 */
@Injectable()
export class SecuritySettingsService {
  private cached?: { at: number; value: SecuritySettings };

  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
  ) {}

  async get(): Promise<SecuritySettings> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.value;
    const row = await this.db.securitySetting.findUnique({ where: { id: 1 } });
    const value = row
      ? { signInCodeRoles: row.signInCodeRoles, approvalCodes: row.approvalCodes, updatedBy: row.updatedBy, updatedAt: row.updatedAt }
      : DEFAULT_SECURITY;
    this.cached = { at: Date.now(), value };
    return value;
  }

  /** Whether accounts of `role` sign in with an emailed code. */
  async signInCodeFor(role: string): Promise<boolean> {
    return (await this.get()).signInCodeRoles.includes(role);
  }

  /** Roles whose accounts approval codes would apply to: those holding a decision. */
  private decidingRoles(): RoleId[] {
    return this.access.roleIds().filter((id) => this.access.granted(id).some((item) => isDecisionKey(item.key)));
  }

  async view(settings?: SecuritySettings): Promise<SecurityDto> {
    await this.actors.authorize('users.security.set');
    await this.access.ensureFresh();
    const value = settings ?? (await this.get());
    const roles = new Set<string>(value.signInCodeRoles);
    if (value.approvalCodes) for (const id of this.decidingRoles()) roles.add(id);
    const accounts = roles.size
      ? await this.db.account.findMany({
          where: { status: 'Active', role: { in: [...roles] } },
          select: { id: true, name: true, username: true, email: true, role: true },
          orderBy: { name: 'asc' },
        })
      : [];
    const unreachable = accounts.flatMap((account) => {
      const reason = this.notifier.undeliverable(account.email);
      if (!reason) return [];
      const role = this.access.hasRole(account.role) ? this.access.role(account.role).shortName : account.role;
      return [{ accountId: account.id, name: account.name, username: account.username, role, reason }];
    });
    const problem = this.notifier.undeliverable('check@dcs.rw') ?? '';
    return {
      signInCodeRoles: value.signInCodeRoles,
      approvalCodes: value.approvalCodes,
      updatedBy: value.updatedBy,
      updatedAt: iso(value.updatedAt),
      mail: { ready: !problem, problem },
      unreachable: { total: unreachable.length, accounts: unreachable.slice(0, LISTED) },
      decisionVerbs: [...DECISION_VERBS],
    };
  }

  /**
   * Saves the settings. Codes are refused while DCS cannot send email, and
   * when they would apply to the administrator making the change but their
   * own address cannot receive them: that would lock them out.
   */
  async update(input: UpdateSecurityDto) {
    const actor = await this.actors.authorize('users.security.set');
    await this.access.ensureFresh();
    const roles = [...new Set(input.signInCodeRoles)];
    const unknown = roles.filter((id) => !this.access.hasRole(id));
    if (unknown.length) {
      throw new RuleException(`These roles do not exist: ${unknown.join(', ')}.`, { signInCodeRoles: 'Choose existing roles.' });
    }
    const enabling = roles.length > 0 || input.approvalCodes;
    if (enabling) {
      const mail = this.notifier.undeliverable('check@dcs.rw');
      if (mail) {
        throw new RuleException(`Codes cannot be turned on: ${mail} Set up the mail server first.`, undefined, HttpStatus.CONFLICT);
      }
      const self = await this.db.account.findUniqueOrThrow({ where: { id: actor.id }, select: { email: true } });
      const own = this.notifier.undeliverable(self.email);
      const appliesToMe = roles.includes(actor.role) || (input.approvalCodes && this.decidingRoles().includes(actor.role));
      if (own && appliesToMe) {
        throw RuleException.conflict(
          `Codes would apply to your own account, but ${own} Change your email in My profile first, or you would be locked out.`,
          { [roles.includes(actor.role) ? 'signInCodeRoles' : 'approvalCodes']: 'Your own account cannot receive codes.' },
        );
      }
    }

    const before = await this.get();
    const order = this.access.roleIds();
    const sorted = roles.sort((a, b) => order.indexOf(a as RoleId) - order.indexOf(b as RoleId));
    const row = await this.db.$transaction(async (tx) => {
      const saved = await tx.securitySetting.upsert({
        where: { id: 1 },
        create: { id: 1, signInCodeRoles: sorted, approvalCodes: input.approvalCodes, updatedBy: actor.name },
        update: { signInCodeRoles: sorted, approvalCodes: input.approvalCodes, updatedBy: actor.name },
      });
      const name = (id: string) => (this.access.hasRole(id) ? this.access.role(id).shortName : id);
      const list = (ids: string[]) => (ids.length ? ids.map(name).join(', ') : 'none');
      const changes = [
        before.signInCodeRoles.join() !== sorted.join() ? `sign-in codes: ${list(before.signInCodeRoles)} → ${list(sorted)}` : '',
        before.approvalCodes !== input.approvalCodes ? `approval codes: ${before.approvalCodes ? 'on' : 'off'} → ${input.approvalCodes ? 'on' : 'off'}` : '',
      ].filter(Boolean);
      if (changes.length) {
        await this.audit.log(actor, { action: 'Changed the security settings', module: MODULE, detail: changes.join('; ') }, tx);
      }
      return saved;
    });
    const value: SecuritySettings = {
      signInCodeRoles: row.signInCodeRoles,
      approvalCodes: row.approvalCodes,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
    };
    this.cached = { at: Date.now(), value };
    const security = await this.view(value);
    const warning = security.unreachable.total
      ? ` ${security.unreachable.total} active account${security.unreachable.total === 1 ? '' : 's'} cannot receive codes: see the list.`
      : '';
    return { message: `The security settings were saved.${warning}`, security };
  }
}
