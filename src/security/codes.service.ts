import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import type { Env } from '../config/env.js';

export type CodePurpose = 'sign-in' | 'step-up';

/** A code works this long, once. */
export const CODE_MINUTES = 5;
/** Wrong codes before a challenge is dead. */
export const MAX_ATTEMPTS = 5;
/** Codes one account may ask for, per purpose, in `SEND_WINDOW_MS`. */
export const MAX_SENDS = 3;
export const SEND_WINDOW_MS = 10 * 60_000;
/** An approval token works this long after the code was entered, once. */
export const TOKEN_MINUTES = 5;

const MODULE = 'User management';

export type CodeAccount = {
  id: string;
  name: string;
  email: string;
  cooperativeId: string | null;
  /** The role's short name, for the audit log. */
  roleShortName?: string;
};

export type SentCode = { challenge: string; sentTo: string; expiresAt: string };

/** "peter@gmail.com" → "p•••@gmail.com". */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  if (!domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

/** The 403 a decision gets without a valid approval code. */
export class StepUpRequired extends HttpException {
  constructor(message = 'Enter the code sent to you.') {
    super({ statusCode: 403, error: 'Forbidden', message, errorCode: 'STEP_UP_REQUIRED' }, HttpStatus.FORBIDDEN);
  }
}

/**
 * One-time codes sent by email, for the second step of signing in and for
 * approval codes (step-up). Only a keyed hash of each code is kept, bound to
 * its challenge; a code works once, for 5 minutes, and 5 wrong tries end it.
 * An account may ask for 3 codes of a kind in 10 minutes; a new code ends
 * the earlier ones. Every send, wrong code and success is in the system log.
 */
@Injectable()
export class CodesService {
  private readonly key: Buffer;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
    config: ConfigService<Env, true>,
  ) {
    // A key of its own, derived from the server secret: the hashes are
    // worthless without it, and differ from anything the tokens use.
    this.key = createHash('sha256').update(`dcs-one-time-codes:${config.get('JWT_SECRET', { infer: true })}`).digest();
  }

  private hash(value: string) {
    return createHmac('sha256', this.key).update(value).digest('base64url');
  }

  private same(a: string, b: string) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }

  /** Creates a code, emails it and returns the challenge to send back with it. */
  async send(account: CodeAccount, purpose: CodePurpose, action = ''): Promise<SentCode> {
    const what = purpose === 'sign-in' ? 'sign-in code' : 'approval code';
    const a = purpose === 'sign-in' ? 'a' : 'an';
    const problem = this.notifier.undeliverable(account.email);
    if (problem) {
      await this.log(account, `Could not send ${a} ${what}`, 'Failed', problem);
      throw new RuleException(
        `DCS cannot email ${a} ${what} to this account: ${problem} Ask the System Administrator.`,
        undefined,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const now = new Date();
    const recent = await this.db.securityCode.count({
      where: { accountId: account.id, purpose, createdAt: { gt: new Date(now.getTime() - SEND_WINDOW_MS) } },
    });
    if (recent >= MAX_SENDS) {
      await this.log(account, `Asked for too many ${what}s`, 'Failed');
      throw new RuleException(
        `You asked for ${MAX_SENDS} codes in ${SEND_WINDOW_MS / 60_000} minutes. Wait a few minutes, then ask again.`,
        undefined,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const id = randomBytes(24).toString('base64url');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(now.getTime() + CODE_MINUTES * 60_000);
    const sentTo = maskEmail(account.email);
    await this.db.$transaction([
      // A new code ends the earlier ones of the same kind.
      this.db.securityCode.updateMany({
        where: { accountId: account.id, purpose, verifiedAt: null, expiresAt: { gt: now } },
        data: { expiresAt: now },
      }),
      this.db.securityCode.create({
        data: { id, accountId: account.id, purpose, action: action.slice(0, 120), sentTo, codeHash: this.hash(`${id}:${code}`), expiresAt },
      }),
    ]);
    try {
      await this.notifier.code(
        { name: account.name, email: account.email },
        { purpose, code, minutes: CODE_MINUTES, ...(action ? { action } : {}) },
      );
    } catch (error) {
      await this.db.securityCode.update({ where: { id }, data: { expiresAt: now } });
      await this.log(account, `Could not send ${a} ${what}`, 'Failed', error instanceof Error ? error.message : String(error));
      throw new RuleException(
        `The ${what} could not be emailed right now. Try again in a moment.`,
        undefined,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    await this.log(account, `Sent ${a} ${what}`, 'Completed', `To ${sentTo}${action ? `, to confirm "${action}"` : ''}`);
    return { challenge: id, sentTo, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Checks a code. Returns the challenge's account id once the right code is
   * entered (only once); `accountId`, when given, must own the challenge.
   */
  async verify(challenge: string, code: string, purpose: CodePurpose, accountId?: string): Promise<string> {
    const what = purpose === 'sign-in' ? 'sign-in code' : 'approval code';
    const row = await this.db.securityCode.findUnique({
      where: { id: challenge },
      include: { account: { select: { id: true, name: true, email: true, cooperativeId: true } } },
    });
    if (!row || row.purpose !== purpose || (accountId && row.accountId !== accountId)) {
      throw new RuleException('This code request is not valid. Ask for a new code.', { code: 'Ask for a new code.' });
    }
    const now = new Date();
    if (row.verifiedAt) throw new RuleException('This code was already used. Ask for a new code.', { code: 'Ask for a new code.' });
    if (row.attempts >= MAX_ATTEMPTS) {
      throw new RuleException('Too many wrong codes. Ask for a new code.', { code: 'Ask for a new code.' });
    }
    if (row.expiresAt <= now) throw new RuleException('This code has expired. Ask for a new code.', { code: 'Ask for a new code.' });

    if (!this.same(this.hash(`${row.id}:${code}`), row.codeHash)) {
      await this.db.securityCode.updateMany({
        where: { id: row.id, attempts: { lt: MAX_ATTEMPTS } },
        data: { attempts: { increment: 1 } },
      });
      const left = MAX_ATTEMPTS - row.attempts - 1;
      await this.log(row.account, `Entered a wrong ${what}`, 'Failed', `${left} tries left`);
      const message = left > 0 ? `The code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask for a new code.';
      throw new RuleException(message, { code: message });
    }

    // Claimed once, even when two requests bring the same code at once.
    const { count } = await this.db.securityCode.updateMany({
      where: { id: row.id, verifiedAt: null, attempts: { lt: MAX_ATTEMPTS }, expiresAt: { gt: now } },
      data: { verifiedAt: now },
    });
    if (!count) throw new RuleException('This code was already used. Ask for a new code.', { code: 'Ask for a new code.' });
    await this.log(row.account, `Entered the right ${what}`, 'Completed', row.action ? `To confirm "${row.action}"` : undefined);
    return row.accountId;
  }

  /** After the right approval code: a token for one decision, valid 5 minutes. */
  async issueToken(challenge: string): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + TOKEN_MINUTES * 60_000);
    await this.db.securityCode.update({
      where: { id: challenge },
      data: { tokenHash: this.hash(`token:${token}`), tokenExpiresAt: expiresAt },
    });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Takes an approval token for one decision of `accountId`. Returns the
   * challenge id, to give the token back with `release` when the decision
   * was refused (so a typo in the form does not cost a new code).
   */
  async claim(accountId: string, token: string): Promise<string> {
    const row = await this.db.securityCode.findUnique({ where: { tokenHash: this.hash(`token:${token}`) } });
    if (!row || row.accountId !== accountId || row.purpose !== 'step-up') {
      throw new StepUpRequired('This approval code is not valid. Ask for a new code.');
    }
    if (row.usedAt) throw new StepUpRequired('This approval code was already used. Ask for a new code for this decision.');
    const now = new Date();
    if (!row.tokenExpiresAt || row.tokenExpiresAt <= now) {
      throw new StepUpRequired('This approval code has expired. Ask for a new code.');
    }
    const { count } = await this.db.securityCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
    if (!count) throw new StepUpRequired('This approval code was already used. Ask for a new code for this decision.');
    return row.id;
  }

  /** Gives back a token whose decision was refused, while it is still valid. */
  async release(challenge: string) {
    await this.db.securityCode.updateMany({ where: { id: challenge, tokenExpiresAt: { gt: new Date() } }, data: { usedAt: null } });
  }

  private log(
    account: Pick<CodeAccount, 'id' | 'name' | 'cooperativeId' | 'roleShortName'>,
    action: string,
    result: 'Completed' | 'Failed',
    detail?: string,
  ) {
    return this.audit.record({
      actor: account.name,
      actorId: account.id,
      role: account.roleShortName ?? null,
      action,
      module: MODULE,
      result,
      recordId: account.id,
      cooperativeId: account.cooperativeId,
      detail: detail ?? null,
    });
  }
}
