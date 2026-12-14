import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import type { Actor } from '../common/actor.js';
import type { Env } from '../config/env.js';
import type { MemberIdCheckDto, VerifyMemberIdDto } from './dto/member-id.dto.js';

const MODULE = 'Membership';
/** Wrong member IDs in a row before the check locks. */
export const MAX_FAILURES = 5;
/** How long the check stays locked after too many wrong member IDs. */
export const LOCK_MINUTES = 15;
/** How long a confirmation proves the person to later steps (respond, check in, vote). */
export const TOKEN_MINUTES = 15;

const MINUTE = 60_000;
/** Who may confirm their member ID: those who answer invitations or vote. */
export const MEMBER_ID_PERMISSIONS = ['governance.invitation.accept', 'governance.invitation.decline', 'governance.vote.cast'];

/** "Jeanne Uwase" → "J***** U****": enough to recognise, not to read. */
export const maskName = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${word[0]}${'*'.repeat(Math.max(2, word.length - 1))}`)
    .join(' ');

const encode = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/**
 * Member ID confirmation (meeting spec rule 4, FR-04): before answering an
 * invitation or checking in, a person in the member register types the
 * member number on their card. A right number gives a short-lived token,
 * signed with the server secret, which later steps check. Five wrong numbers
 * in a row lock the check for 15 minutes. Error messages never show a member
 * number, and the audit log never keeps the typed value.
 */
@Injectable()
export class MemberIdService {
  private readonly secret: Buffer;

  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = createHash('sha256')
      .update(`dcs-member-id:${config.get('JWT_SECRET', { infer: true })}`)
      .digest();
  }

  async verify({ memberId }: VerifyMemberIdDto): Promise<MemberIdCheckDto> {
    const actor = await this.actors.authorize(...MEMBER_ID_PERMISSIONS);
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative have a member ID.');
    const now = new Date();
    const check = await this.db.memberIdCheck.findUnique({ where: { accountId: actor.id } });
    if (check?.lockedUntil && check.lockedUntil > now) throw this.locked(check.lockedUntil, now);

    const own = await this.registered(actor);
    if (!own.length) {
      throw new RuleException('You are not in the member register of your cooperative, so there is no member ID to confirm.');
    }
    const wanted = memberId.trim().toUpperCase();
    const match = own.find((member) => member.id.toUpperCase() === wanted);
    if (!match) return this.failed(actor, check, now);
    if (match.status !== 'Active') {
      throw new RuleException('Your membership is not active, so it cannot be confirmed. Contact your cooperative.');
    }
    if (check) await this.db.memberIdCheck.delete({ where: { accountId: actor.id } });
    await this.audit.log(actor, { action: 'Confirmed their member ID', module: MODULE, recordId: match.id, cooperativeId: actor.cooperativeId });
    return { verified: true, maskedName: maskName(match.name), token: this.sign(actor.id, match.id, now), attemptsLeft: MAX_FAILURES };
  }

  /**
   * Whether the person must confirm their member ID before answering or
   * checking in: everyone with an active entry in the member register.
   * People invited through their account only (not in the register) have no
   * number to confirm.
   */
  async required(actor: Pick<Actor, 'cooperativeId' | 'name'>): Promise<boolean> {
    return (await this.registered(actor)).some((member) => member.status === 'Active');
  }

  /** Refuses (403, errorCode MEMBER_ID_REQUIRED) unless the token confirms this person's member ID. */
  async assertConfirmed(actor: Pick<Actor, 'id' | 'cooperativeId' | 'name'>, token: string | undefined) {
    const own = (await this.registered(actor)).filter((member) => member.status === 'Active');
    if (!own.length) return;
    if (!token) throw this.needed('Confirm your member ID first.');
    const proof = this.read(token);
    if (!proof || proof.accountId !== actor.id || !own.some((member) => member.id === proof.memberId)) {
      throw this.needed('Your member ID confirmation is no longer valid. Confirm it again.');
    }
  }

  private registered(actor: Pick<Actor, 'cooperativeId' | 'name'>) {
    if (!actor.cooperativeId) return Promise.resolve([]);
    return this.db.member.findMany({
      where: { cooperativeId: actor.cooperativeId, name: actor.name },
      select: { id: true, name: true, status: true },
    });
  }

  /** Counts a wrong number; the fifth in a row locks the check. */
  private async failed(actor: Actor, check: { failures: number; updatedAt: Date } | null, now: Date): Promise<MemberIdCheckDto> {
    // Failures older than the lock period no longer count.
    const stale = !check || now.getTime() - check.updatedAt.getTime() > LOCK_MINUTES * MINUTE;
    const row = await this.db.memberIdCheck.upsert({
      where: { accountId: actor.id },
      create: { accountId: actor.id, failures: 1 },
      update: { failures: stale ? 1 : { increment: 1 }, lockedUntil: null },
    });
    const locked = row.failures >= MAX_FAILURES;
    if (locked) {
      await this.db.memberIdCheck.update({
        where: { accountId: actor.id },
        data: { failures: 0, lockedUntil: new Date(now.getTime() + LOCK_MINUTES * MINUTE) },
      });
    }
    await this.audit.log(actor, {
      action: locked ? 'Member ID confirmation locked after wrong numbers' : 'Typed a member ID that is not theirs',
      module: MODULE,
      result: 'Failed',
      cooperativeId: actor.cooperativeId,
      detail: locked ? `${MAX_FAILURES} wrong numbers in a row: locked for ${LOCK_MINUTES} minutes` : `Attempt ${row.failures} of ${MAX_FAILURES}`,
    });
    if (locked) throw this.locked(new Date(now.getTime() + LOCK_MINUTES * MINUTE), now);
    return { verified: false, maskedName: '', token: '', attemptsLeft: MAX_FAILURES - row.failures };
  }

  private locked(until: Date, now: Date) {
    const minutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / MINUTE));
    return new RuleException(
      `Too many wrong member IDs. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      undefined,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private needed(message: string) {
    return new HttpException(
      { statusCode: HttpStatus.FORBIDDEN, error: 'Forbidden', message, errorCode: 'MEMBER_ID_REQUIRED' },
      HttpStatus.FORBIDDEN,
    );
  }

  private sign(accountId: string, memberId: string, now: Date) {
    const payload = encode(JSON.stringify({ a: accountId, m: memberId, x: now.getTime() + TOKEN_MINUTES * MINUTE }));
    return `${payload}.${encode(createHmac('sha256', this.secret).update(payload).digest())}`;
  }

  /** The account and member a token proves, or null when it is forged or expired. */
  read(token: string): { accountId: string; memberId: string } | null {
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra !== undefined) return null;
    const expected = createHmac('sha256', this.secret).update(payload).digest();
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { a?: unknown; m?: unknown; x?: unknown };
      if (typeof data.a !== 'string' || typeof data.m !== 'string' || typeof data.x !== 'number' || data.x < Date.now()) return null;
      return { accountId: data.a, memberId: data.m };
    } catch {
      return null;
    }
  }
}
