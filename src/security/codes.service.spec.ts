import type { ConfigService } from '@nestjs/config';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import type { Env } from '../config/env.js';
import { CodesService, MAX_ATTEMPTS, StepUpRequired } from './codes.service.js';
import { maskEmail } from './one-time-code.js';

type Row = {
  id: string;
  accountId: string;
  purpose: string;
  action: string;
  sentTo: string;
  codeHash: string;
  attempts: number;
  createdAt: Date;
  expiresAt: Date;
  verifiedAt: Date | null;
  tokenHash: string | null;
  tokenExpiresAt: Date | null;
  usedAt: Date | null;
};

/** Enough of Prisma's `where` for the service: equality, null, `gt`, `lt`. */
function matches(row: Row, where: Record<string, unknown>) {
  return Object.entries(where).every(([key, wanted]) => {
    const value = row[key as keyof Row];
    if (wanted && typeof wanted === 'object' && !(wanted instanceof Date)) {
      const { gt, lt } = wanted as { gt?: Date | number; lt?: number };
      if (gt !== undefined && !(value !== null && value > gt)) return false;
      if (lt !== undefined && !(typeof value === 'number' && value < lt)) return false;
      return true;
    }
    return value === wanted;
  });
}

function setup({ undeliverable = null as string | null } = {}) {
  const rows: Row[] = [];
  const apply = (row: Row, data: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(data)) {
      const increment = (value as { increment?: number } | null)?.increment;
      (row as Record<string, unknown>)[key] = increment ? (row[key as keyof Row] as number) + increment : value;
    }
  };
  const securityCode = {
    count: vi.fn(({ where }: { where: Record<string, unknown> }) => Promise.resolve(rows.filter((r) => matches(r, where)).length)),
    create: vi.fn(({ data }: { data: Partial<Row> }) => {
      const row = { attempts: 0, createdAt: new Date(), verifiedAt: null, tokenHash: null, tokenExpiresAt: null, usedAt: null, ...data } as Row;
      rows.push(row);
      return Promise.resolve(row);
    }),
    updateMany: vi.fn(({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((row) => apply(row, data));
      return Promise.resolve({ count: hit.length });
    }),
    update: vi.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = rows.find((r) => r.id === where.id)!;
      apply(row, data);
      return Promise.resolve(row);
    }),
    findUnique: vi.fn(({ where }: { where: { id?: string; tokenHash?: string } }) => {
      const row = rows.find((r) => (where.id ? r.id === where.id : r.tokenHash === where.tokenHash));
      return Promise.resolve(row ? { ...row, account: { id: row.accountId, name: 'Grace', email: 'g@rca.gov.rw', cooperativeId: null } } : null);
    }),
  };
  const db = {
    securityCode,
    $transaction: vi.fn((work: Promise<unknown>[]) => Promise.all(work)),
  } as unknown as PrismaService;
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const sent: string[] = [];
  const notifier = {
    undeliverable: vi.fn(() => undeliverable),
    code: vi.fn((_to: unknown, input: { code: string }) => {
      sent.push(input.code);
      return Promise.resolve();
    }),
  };
  const config = { get: () => 'a-test-secret-of-at-least-32-bytes!!' } as unknown as ConfigService<Env, true>;
  const service = new CodesService(db, audit as unknown as AuditService, notifier as unknown as Notifier, config);
  const account = { id: 'acc-1', name: 'Grace', email: 'grace@rca.gov.rw', cooperativeId: null };
  return { service, rows, sent, audit, notifier, account };
}

const actions = (audit: { record: ReturnType<typeof vi.fn> }) =>
  audit.record.mock.calls.map(([event]) => `${(event as { action: string }).action}:${(event as { result: string }).result}`);

describe('CodesService', () => {
  it('masks the address the code went to', () => {
    expect(maskEmail('peter@gmail.com')).toBe('p•••@gmail.com');
  });

  it('emails a 6-digit code and keeps only its hash', async () => {
    const { service, rows, sent, account } = setup();
    const result = await service.send(account, 'sign-in');

    expect(sent[0]).toMatch(/^\d{6}$/);
    expect(result).toMatchObject({ sentTo: 'g•••@rca.gov.rw' });
    expect(result.challenge.length).toBeGreaterThanOrEqual(32);
    expect(rows[0]!.codeHash).not.toContain(sent[0]);
    expect(Date.parse(result.expiresAt) - Date.now()).toBeGreaterThan(4 * 60_000);
  });

  it('accepts the right code once', async () => {
    const { service, sent, account, audit } = setup();
    const { challenge } = await service.send(account, 'sign-in');

    await expect(service.verify(challenge, sent[0]!, 'sign-in')).resolves.toBe('acc-1');
    await expect(service.verify(challenge, sent[0]!, 'sign-in')).rejects.toThrow('already used');
    expect(actions(audit)).toContain('Entered the right sign-in code:Completed');
  });

  it('counts wrong codes and ends the challenge after 5', async () => {
    const { service, sent, account, audit } = setup();
    const { challenge } = await service.send(account, 'sign-in');
    const wrong = sent[0] === '000000' ? '111111' : '000000';

    await expect(service.verify(challenge, wrong, 'sign-in')).rejects.toThrow('4 tries left');
    for (let i = 1; i < MAX_ATTEMPTS; i++) await service.verify(challenge, wrong, 'sign-in').catch(() => undefined);
    await expect(service.verify(challenge, sent[0]!, 'sign-in')).rejects.toThrow('Too many wrong codes');
    expect(actions(audit).filter((a) => a === 'Entered a wrong sign-in code:Failed')).toHaveLength(MAX_ATTEMPTS);
  });

  it('refuses an expired code, and a code of another kind or account', async () => {
    const { service, rows, sent, account } = setup();
    const { challenge } = await service.send(account, 'step-up', 'Approve');

    await expect(service.verify(challenge, sent[0]!, 'sign-in')).rejects.toThrow('not valid');
    await expect(service.verify(challenge, sent[0]!, 'step-up', 'someone-else')).rejects.toThrow('not valid');
    rows[0]!.expiresAt = new Date(Date.now() - 1);
    await expect(service.verify(challenge, sent[0]!, 'step-up', 'acc-1')).rejects.toThrow('expired');
  });

  it('ends the earlier code when a new one is sent, and allows 3 per 10 minutes', async () => {
    const { service, sent, account } = setup();
    const first = await service.send(account, 'sign-in');
    await service.send(account, 'sign-in');
    await service.send(account, 'sign-in');

    await expect(service.verify(first.challenge, sent[0]!, 'sign-in')).rejects.toThrow('expired');
    await expect(service.send(account, 'sign-in')).rejects.toMatchObject({ status: 429 });
  });

  it('refuses to send to an address that cannot be emailed, and says why', async () => {
    const { service, account, audit } = setup({ undeliverable: 'x@demo.dcs.test is a demonstration address, which is never emailed.' });

    await expect(service.send(account, 'step-up')).rejects.toMatchObject({ status: 503 });
    expect(actions(audit)).toEqual(['Could not send an approval code:Failed']);
  });

  it('gives a token for one decision; a refused decision gives it back', async () => {
    const { service, sent, account } = setup();
    const { challenge } = await service.send(account, 'step-up', 'Approve');
    await service.verify(challenge, sent[0]!, 'step-up', 'acc-1');
    const { token } = await service.issueToken(challenge);

    await expect(service.claim('someone-else', token)).rejects.toBeInstanceOf(StepUpRequired);
    const claimed = await service.claim('acc-1', token);
    await expect(service.claim('acc-1', token)).rejects.toThrow('already used');

    await service.release(claimed);
    await expect(service.claim('acc-1', token)).resolves.toBe(challenge);
  });

  it('answers STEP_UP_REQUIRED for a missing or unknown token', async () => {
    const { service } = setup();
    const error = await service.claim('acc-1', 'not-a-token').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StepUpRequired);
    expect((error as StepUpRequired).getResponse()).toMatchObject({ errorCode: 'STEP_UP_REQUIRED', statusCode: 403 });
  });
});
