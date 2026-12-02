import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECT_ATTEMPTS, RetryingPool, isTransientConnectError } from './prisma.service.js';

const networkError = (code: string) => Object.assign(new Error(`getaddrinfo ${code} db.example`), { code });
const fakeClient = () => ({ release: vi.fn() }) as unknown as pg.PoolClient;

describe('RetryingPool', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens the connection on a later attempt after a network error', async () => {
    const client = fakeClient();
    const open = vi
      .spyOn(pg.Pool.prototype, 'connect')
      .mockRejectedValueOnce(networkError('ENOTFOUND') as never)
      .mockResolvedValueOnce(client as never);
    const pool = new RetryingPool();
    const retries = vi.fn();
    pool.onRetry = retries;

    await expect(pool.connect()).resolves.toBe(client);
    expect(open).toHaveBeenCalledTimes(2);
    expect(retries).toHaveBeenCalledWith(expect.objectContaining({ code: 'ENOTFOUND' }), 1);
  });

  it('serves the callback form that pool.query() uses', async () => {
    const client = fakeClient();
    vi.spyOn(pg.Pool.prototype, 'connect')
      .mockRejectedValueOnce(networkError('ECONNRESET') as never)
      .mockResolvedValueOnce(client as never);
    const pool = new RetryingPool();

    const result = await new Promise<pg.PoolClient | undefined>((resolve, reject) =>
      pool.connect((error, opened) => (error ? reject(error) : resolve(opened))),
    );
    expect(result).toBe(client);
  });

  it(`gives up after ${CONNECT_ATTEMPTS} attempts`, async () => {
    const open = vi.spyOn(pg.Pool.prototype, 'connect').mockRejectedValue(networkError('ECONNREFUSED') as never);
    await expect(new RetryingPool().connect()).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(open).toHaveBeenCalledTimes(CONNECT_ATTEMPTS);
  });

  it('does not retry errors a retry cannot fix (wrong password)', async () => {
    const denied = Object.assign(new Error('password authentication failed'), { code: '28P01' });
    const open = vi.spyOn(pg.Pool.prototype, 'connect').mockRejectedValue(denied as never);
    await expect(new RetryingPool().connect()).rejects.toBe(denied);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('isTransientConnectError', () => {
  it('recognises network failures and dropped handshakes only', () => {
    expect(isTransientConnectError(networkError('EAI_AGAIN'))).toBe(true);
    expect(isTransientConnectError(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isTransientConnectError(new Error('relation "member" does not exist'))).toBe(false);
    expect(isTransientConnectError('ENOTFOUND')).toBe(false);
  });
});
