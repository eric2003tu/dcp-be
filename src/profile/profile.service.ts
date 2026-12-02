import { Injectable } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { toAuthUser } from '../auth/auth-user.js';
import type { ChangePasswordDto, UpdateProfileDto } from './dto/profile.dto.js';

const MODULE = 'User management';

@Injectable()
export class ProfileService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly accounts: AccountsService,
    private readonly notifier: Notifier,
  ) {}

  /**
   * The person's own details (matrix: "Change/update/edit user profile", own,
   * not the username). A member's names come from the member register, so
   * only the Board changes them; their phone is kept in step with the register.
   */
  async update(input: UpdateProfileDto) {
    const actor = await this.actors.authorize('users.profile.update');
    const before = await this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
    const member = actor.cooperativeId
      ? await this.db.member.findFirst({ where: { cooperativeId: actor.cooperativeId, name: before.name } })
      : null;
    const name = member ? before.name : input.name;
    const taken = await this.db.account.findFirst({
      where: { id: { not: actor.id }, email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) {
      throw RuleException.conflict('Another account already uses this email.', {
        email: 'Another account already uses this email.',
      });
    }

    return this.db.$transaction(async (tx) => {
      const after = await tx.account.update({
        where: { id: actor.id },
        data: { name, email: input.email, phone: input.phone },
      });
      const changes = (['name', 'email', 'phone'] as const)
        .filter((key) => before[key] !== after[key])
        .map((key) => `${key}: ${before[key] || '—'} → ${after[key] || '—'}`);
      if (member && member.phone !== input.phone && (await this.actors.can('membership.member.update'))) {
        await tx.member.update({
          where: { id: member.id },
          data: { phone: input.phone, updatedBy: name },
        });
        if (!changes.some((change) => change.startsWith('phone'))) {
          changes.push(`member register phone: ${member.phone || '—'} → ${input.phone || '—'}`);
        }
      }
      if (changes.length) {
        await this.audit.log(
          actor,
          { action: 'Updated own profile', module: MODULE, recordId: actor.id, detail: changes.join('; ') },
          tx,
        );
      }
      return {
        message: changes.length ? 'Your profile was saved.' : 'Nothing changed.',
        account: this.accounts.toDto(after),
      };
    });
  }

  /**
   * Changes the person's own password (matrix: "Change credentials", password
   * only). Every other device is signed out; this one gets a new token pair.
   */
  async changePassword(input: ChangePasswordDto) {
    const actor = await this.actors.authorize('users.credentials.change');
    const account = await this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
    if (!(await this.hasher.verify(input.current, account.passwordHash))) {
      throw new RuleException('Your current password is not correct.', {
        current: 'Your current password is not correct.',
      });
    }
    if (await this.hasher.verify(input.next, account.passwordHash)) {
      throw new RuleException('Choose a password different from the current one.', {
        next: 'Choose a password different from the current one.',
      });
    }
    const passwordHash = await this.hasher.hash(input.next);
    await this.db.$transaction(async (tx) => {
      await tx.account.update({
        where: { id: actor.id },
        data: { passwordHash, mustChangePassword: false },
      });
      await this.accounts.pushNotice(tx, actor.id, {
        kind: 'password',
        title: 'Your password was changed',
        detail:
          'You changed your password. If this was not you, ask the person who gave you access to reset it.',
      });
      await this.audit.log(
        actor,
        { action: 'Changed own password', module: MODULE, recordId: actor.id },
        tx,
      );
    });
    await this.tokens.revokeAll(actor.id);
    this.notifier.passwordChanged({ name: account.name, email: account.email });
    const tokens = await this.tokens.issue(actor.id, { method: 'password' });
    return { message: 'Your password was changed.', ...tokens };
  }

  async dismissNotice(id: string) {
    const user = this.actors.user();
    const { count } = await this.db.accountNotice.deleteMany({ where: { id, accountId: user.id } });
    if (!count) throw RuleException.notFound('Notification not found.');
  }

  async session() {
    const user = this.actors.user();
    const row = await this.db.account.findUniqueOrThrow({ where: { id: user.id } });
    return this.accounts.session(toAuthUser(row));
  }
}
