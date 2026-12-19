import { HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PasswordHasher } from '@nestjs/authentication';
import { AuditService } from '../audit/audit.service.js';
import { iso } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { type Db, lockKey } from '../database/tx.js';
import type { Buyer, Prisma } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import { CodeHasher, maskEmail, newCode, newToken } from '../security/one-time-code.js';
import type { BuyerCodeDto, BuyerDto, BuyerSignInDto, BuyerSignUpDto, BuyerTokensDto } from './dto/market.dto.js';

const MODULE = 'Market';
/** The emailed code works this long, once. */
const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
/** Codes an address may ask for in `CODE_MINUTES`. */
const MAX_SENDS = 3;
const SESSION_DAYS = 7;
const DAY_MS = 86_400_000;

type Details = Pick<Buyer, 'name' | 'phone' | 'kind' | 'organisation' | 'district'>;

export const toBuyer = (row: Buyer): BuyerDto => ({
  id: row.id,
  name: row.name,
  email: row.email,
  phone: row.phone,
  kind: row.kind as BuyerDto['kind'],
  organisation: row.organisation,
  district: row.district,
  createdAt: iso(row.createdAt),
});

/**
 * Buyer accounts: visitors who buy on the market. They are not DCS accounts
 * and hold no role. Their session is an opaque token, kept as a hash: it
 * opens the buyer routes only, and no DCS route accepts it.
 */
@Injectable()
export class BuyersService {
  private readonly codes: CodeHasher;

  constructor(
    private readonly db: PrismaService,
    private readonly passwords: PasswordHasher,
    private readonly notifier: Notifier,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.codes = new CodeHasher(config.get('JWT_SECRET', { infer: true }), 'dcs-market-buyers');
  }

  /** Emails a code; the account opens once `verify` gets it. Sending the form again sends a new code. */
  async signUp({ email, password, ...details }: BuyerSignUpDto) {
    await this.free(this.db, email);
    const problem = this.notifier.undeliverable(email);
    if (problem) {
      throw new RuleException(`The code cannot be emailed: ${problem}`, { email: 'Use another address.' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    const now = new Date();
    const asked = await this.db.buyerSignUp.count({ where: { email, createdAt: { gt: new Date(now.getTime() - CODE_MINUTES * 60_000) } } });
    if (asked >= MAX_SENDS) {
      throw new RuleException(
        `You asked for ${MAX_SENDS} codes in ${CODE_MINUTES} minutes. Wait a few minutes, then ask again.`,
        undefined,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const id = newToken(24);
    const code = newCode();
    const expiresAt = new Date(now.getTime() + CODE_MINUTES * 60_000);
    const passwordHash = await this.passwords.hash(password);
    await this.db.$transaction([
      // A new code ends the earlier ones; forms never finished are not kept.
      this.db.buyerSignUp.updateMany({ where: { email, usedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now } }),
      this.db.buyerSignUp.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - DAY_MS) } } }),
      this.db.buyerSignUp.create({ data: { id, email, details, passwordHash, codeHash: this.codes.hash(`${id}:${code}`), expiresAt } }),
    ]);
    try {
      await this.notifier.code({ name: details.name, email }, { purpose: 'buyer-sign-up', code, minutes: CODE_MINUTES });
    } catch {
      await this.db.buyerSignUp.update({ where: { id }, data: { expiresAt: now } });
      throw new RuleException('The code could not be emailed right now. Try again in a moment.', undefined, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { challenge: id, sentTo: maskEmail(email), expiresAt: expiresAt.toISOString() };
  }

  /** The right code opens the account and signs the buyer in. */
  async verify({ challenge, code }: BuyerCodeDto): Promise<BuyerTokensDto> {
    const row = await this.db.buyerSignUp.findUnique({ where: { id: challenge } });
    const again = { code: 'Send a new code.' };
    const now = new Date();
    if (!row || row.usedAt || row.expiresAt <= now) throw new RuleException('This code has expired. Send a new one.', again);
    if (row.attempts >= MAX_ATTEMPTS) throw new RuleException('Too many wrong codes. Send a new one.', again);
    if (!this.codes.matches(`${row.id}:${code}`, row.codeHash)) {
      await this.db.buyerSignUp.updateMany({ where: { id: row.id, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
      const left = MAX_ATTEMPTS - row.attempts - 1;
      const message = left > 0 ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Send a new one.';
      throw new RuleException(message, { code: message });
    }
    const { buyer, token } = await this.db.$transaction(async (tx) => {
      await lockKey(tx, `buyer:${row.email}`);
      await this.free(tx, row.email);
      const { count } = await tx.buyerSignUp.updateMany({
        where: { id: row.id, usedAt: null, attempts: { lt: MAX_ATTEMPTS }, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (!count) throw new RuleException('This code has expired. Send a new one.', again);
      const opened = await tx.buyer.create({
        data: { ...(row.details as Prisma.JsonObject as Details), email: row.email, passwordHash: row.passwordHash, lastLoginAt: now },
      });
      return { buyer: opened, token: await this.open(tx, opened.id) };
    });
    await this.log(buyer, 'Opened a buyer account');
    return this.tokens(token, buyer);
  }

  /** An unknown email takes as long as a wrong password, and both get the same answer. */
  async signIn({ email, password }: BuyerSignInDto): Promise<BuyerTokensDto> {
    const found = await this.db.buyer.findUnique({ where: { email } });
    const valid = await this.passwords.verify(password, found?.passwordHash);
    if (!found || !valid) {
      await this.audit.record({ actor: found?.name ?? 'Unknown buyer', role: 'Buyer', action: 'Sign-in attempt on the market', module: MODULE, result: 'Failed' });
      throw new UnauthorizedException('Wrong email or password.');
    }
    const buyer = await this.db.buyer.update({
      where: { id: found.id },
      data: {
        lastLoginAt: new Date(),
        ...(this.passwords.needsRehash(found.passwordHash) ? { passwordHash: await this.passwords.hash(password) } : {}),
      },
    });
    return this.tokens(await this.open(this.db, buyer.id), buyer);
  }

  /** The buyer a bearer token belongs to, or null when it is unknown or expired. */
  async buyerOf(token: string): Promise<Buyer | null> {
    const session = await this.db.buyerSession.findUnique({ where: { id: this.sessionId(token) }, include: { buyer: true } });
    return session && session.expiresAt > new Date() ? session.buyer : null;
  }

  async signOut(token: string) {
    await this.db.buyerSession.deleteMany({ where: { id: this.sessionId(token) } });
  }

  private async free(db: Db, email: string) {
    if (await db.buyer.count({ where: { email } })) {
      throw RuleException.conflict('A buyer account already uses this email. Sign in instead.', { email: 'Already used. Sign in instead.' });
    }
  }

  private sessionId(token: string) {
    return this.codes.hash(`session:${token}`);
  }

  private async open(db: Db, buyerId: string): Promise<string> {
    const token = newToken();
    await db.buyerSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await db.buyerSession.create({ data: { id: this.sessionId(token), buyerId, expiresAt: new Date(Date.now() + SESSION_DAYS * DAY_MS) } });
    return token;
  }

  private tokens(accessToken: string, buyer: Buyer): BuyerTokensDto {
    return { accessToken, expiresIn: (SESSION_DAYS * DAY_MS) / 1000, buyer: toBuyer(buyer) };
  }

  private log(buyer: Buyer, action: string) {
    return this.audit.record({ actor: buyer.name, role: 'Buyer', action, module: MODULE, recordId: buyer.id });
  }
}
