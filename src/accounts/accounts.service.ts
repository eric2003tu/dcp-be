import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import { AccessService } from '../access/access.service.js';
import { ActorService } from '../access/actor.service.js';
import { SESSION_IDLE_TIMEOUT_MS } from '../access/permissions.js';
import type { AuthUser } from '../auth/auth-user.js';
import { iso } from '../common/dates.js';
import { num } from '../common/money.js';
import { SecuritySettingsService } from '../security/security-settings.service.js';
import type { AccountDto, AccountNoticeDto, SessionDto } from '../auth/dto/auth.dto.js';

type AccountRow = {
  id: string;
  username: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  cooperativeId: string | null;
  unit: string;
  status: string;
  statusReason: string;
  createdById: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  mustChangePassword: boolean;
  photoFileId?: string | null;
};

export type NoticeInput = {
  kind: AccountNoticeDto['kind'];
  title: string;
  detail: string;
  about?: string;
  /** Page of DCS the notice is about, e.g. /membership/members. */
  href?: string;
};

const MAX_NOTICES = 50;

/** Account helpers shared by sign-in, the profile and Users & access. */
@Injectable()
export class AccountsService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly actors: ActorService,
    private readonly security: SecuritySettingsService,
  ) {}

  /** Username from an email address: the part before "@". */
  static usernameFor(email: string) {
    return (email.split('@')[0] ?? email).toLowerCase();
  }

  /** A temporary password, shown once to whoever opened or reset the account. */
  static temporaryPassword() {
    return `Dcs-${randomBytes(6).toString('hex')}`;
  }

  toDto(row: AccountRow): AccountDto {
    return {
      id: row.id,
      username: row.username,
      name: row.name,
      email: row.email,
      phone: row.phone,
      role: row.role as AccountDto['role'],
      cooperativeId: row.cooperativeId ?? '',
      unit: row.unit,
      status: row.status === 'Active' ? 'Active' : 'Inactive',
      statusReason: row.statusReason,
      createdBy: row.createdById ?? '',
      createdAt: iso(row.createdAt),
      lastLoginAt: iso(row.lastLoginAt),
      mustChangePassword: row.mustChangePassword,
      photoFileId: row.photoFileId ?? '',
    };
  }

  /** Adds a message to the account holder's notifications, newest first, keeping the last 50. */
  async pushNotice(db: Db, accountId: string, notice: NoticeInput) {
    await db.accountNotice.create({ data: { accountId, ...notice } });
    const stale = await db.accountNotice.findMany({
      where: { accountId },
      orderBy: { at: 'desc' },
      skip: MAX_NOTICES,
      select: { id: true },
    });
    if (stale.length) await db.accountNotice.deleteMany({ where: { id: { in: stale.map((n) => n.id) } } });
  }

  async notices(accountId: string): Promise<AccountNoticeDto[]> {
    const rows = await this.db.accountNotice.findMany({
      where: { accountId },
      orderBy: { at: 'desc' },
      take: MAX_NOTICES,
    });
    return rows.map((row) => ({
      id: row.id,
      at: iso(row.at),
      kind: row.kind as AccountNoticeDto['kind'],
      title: row.title,
      detail: row.detail,
      ...(row.about ? { about: row.about } : {}),
      ...(row.href ? { href: row.href } : {}),
    }));
  }

  /** Everything the frontend needs about the signed-in person. */
  async session(user: AuthUser): Promise<SessionDto> {
    await this.access.ensureFresh();
    const [row, cooperative, notices, scope, security] = await Promise.all([
      this.db.account.findUniqueOrThrow({ where: { id: user.id } }),
      user.cooperativeId
        ? this.db.cooperative.findUnique({ where: { id: user.cooperativeId }, select: { id: true, name: true, expenseLimit: true } })
        : Promise.resolve(null),
      this.notices(user.id),
      this.actors.scopeOf(user),
      this.security.get(),
    ]);
    return {
      account: this.toDto(row),
      role: this.access.role(user.role),
      roles: this.access.roles(),
      cooperative: cooperative && { id: cooperative.id, name: cooperative.name },
      // The Chairperson authorises expenses above the cooperative's own limit: the condition says the amount.
      permissions: this.access.granted(user.role).map((item) =>
        item.key === 'finance.expense.authorise' && item.level === 'conditional' && cooperative
          ? { ...item, condition: `Above ${num(cooperative.expenseLimit).toLocaleString('en-US')} RWF` }
          : item,
      ),
      scope,
      notices,
      privilegeNotices: this.access.privilegeNoticesFor(user.role),
      idleTimeoutMs: SESSION_IDLE_TIMEOUT_MS,
      security: {
        approvalCodes: security.approvalCodes,
        signInCode: security.signInCodeRoles.includes(user.role),
      },
    };
  }
}
