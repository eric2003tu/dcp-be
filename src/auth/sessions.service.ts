import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TokenService } from '@nestjs/authentication';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { iso } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import type { ClientInfo } from './client-info.js';

const DAY_MS = 86_400_000;
/** How long sign-ins are kept for the account holder. */
const SIGN_IN_HISTORY_DAYS = 90;

/**
 * A person's own sign-ins and the devices where they are signed in. Every
 * token pair carries its session id (`sid`), so a session ended here stops
 * working at once, not only when its access token expires.
 */
@Injectable()
export class SessionsService {
  constructor(
    private readonly db: PrismaService,
    private readonly tokens: TokenService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  /** Opens a session on a device and issues its tokens. */
  async open(accountId: string, client: ClientInfo, method: string) {
    const id = randomUUID();
    await this.db.accountSession.create({ data: { id, accountId, device: client.device, place: client.place } });
    return this.tokens.issue(accountId, { method, claims: { sid: id } });
  }

  async recordSignIn(accountId: string, success: boolean, client: ClientInfo) {
    await this.db.$transaction([
      this.db.signIn.deleteMany({ where: { accountId, at: { lt: new Date(Date.now() - SIGN_IN_HISTORY_DAYS * DAY_MS) } } }),
      this.db.signIn.create({ data: { accountId, success, ...client } }),
    ]);
  }

  /** The signed-in person's own sign-ins, failed attempts included, newest first. */
  async mySignIns(limit: number) {
    const rows = await this.db.signIn.findMany({ where: { accountId: this.actors.user().id }, orderBy: { at: 'desc' }, take: limit });
    return rows.map((row) => ({
      at: iso(row.at),
      result: row.success ? ('Success' as const) : ('Failed' as const),
      device: row.device,
      ip: row.ip,
      place: row.place,
    }));
  }

  /** The devices where the person is signed in now, the one in use first. */
  async mySessions() {
    const { id: accountId, sessionId } = this.actors.user();
    const rows = await this.db.accountSession.findMany({
      where: { accountId, endedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastActiveAt: 'desc' },
    });
    return rows
      .map((row) => ({
        id: row.id,
        device: row.device,
        place: row.place,
        signedInAt: iso(row.signedInAt),
        lastActiveAt: iso(row.lastActiveAt),
        current: row.id === sessionId,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }

  /** Signs one of the person's other devices out. */
  async endSession(id: string) {
    const actor = await this.actors.current();
    if (id === this.actors.user().sessionId) {
      throw RuleException.conflict('This is the device you are using. Use “Sign out” to leave it.');
    }
    return this.db.$transaction(async (tx) => {
      const row = await tx.accountSession.findFirst({ where: { id, accountId: actor.id } });
      if (!row || row.endedAt) throw RuleException.notFound('This device is no longer signed in.');
      await tx.accountSession.update({ where: { id }, data: { endedAt: new Date() } });
      if (row.familyId) {
        await tx.revokedTokenFamily.upsert({ where: { familyId: row.familyId }, create: { familyId: row.familyId }, update: {} });
      }
      await this.audit.log(
        actor,
        { action: 'Signed out another device', module: 'User management', recordId: actor.id, detail: [row.device, row.place].filter(Boolean).join(', ') },
        tx,
      );
      return { message: `${row.device} was signed out.` };
    });
  }
}
