import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Env } from '../config/env.js';

/**
 * `sslmode=require` (what Neon's console gives) is treated by the pg driver
 * as verify-full, with a deprecation notice. Saying verify-full keeps the same
 * behaviour, certificate checked, without the notice.
 */
export function connectionString(url: string) {
  return url.replace(/([?&])sslmode=(require|prefer|verify-ca)\b/, '$1sslmode=verify-full');
}

/** Network errors while opening a connection, worth a second try (DNS hiccup, reset during the handshake). */
const TRANSIENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE']);

export function isTransientConnectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return (
    (typeof code === 'string' && TRANSIENT_CODES.has(code)) ||
    /connection terminated unexpectedly/i.test(error.message)
  );
}

export const CONNECT_ATTEMPTS = 3;

type ConnectCallback = Parameters<pg.Pool['connect']>[0] & {};

/**
 * A pool that tries again, twice, when opening a connection fails on the
 * network. Only opening is retried: no query has been sent at that point, so
 * a retry cannot run anything twice. Queries and transactions both get their
 * connection through `connect()` (`pool.query()` calls it too).
 */
export class RetryingPool extends pg.Pool {
  /** Called before each new attempt, with the error of the one that failed. */
  onRetry?: (error: Error, attempt: number) => void;

  override connect(): Promise<pg.PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<pg.PoolClient> | void {
    const open = async (): Promise<pg.PoolClient> => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await super.connect();
        } catch (error) {
          if (attempt >= CONNECT_ATTEMPTS || this.ending || !isTransientConnectError(error)) throw error;
          this.onRetry?.(error as Error, attempt);
          await new Promise((resolve) => setTimeout(resolve, 250 * 3 ** (attempt - 1)));
        }
      }
    };
    if (!callback) return open();
    open().then(
      (client) => callback(undefined, client, (release?: Error | boolean) => client.release(release)),
      (error: Error) => callback(error, undefined, () => undefined),
    );
  }
}

/**
 * A pg pool suited to Neon: idle connections are closed after a minute, well
 * before Neon suspends an idle compute (5 minutes) and drops its connections,
 * so the pool does not hand out dead connections after a quiet period. A
 * connection dropped by the server is logged and replaced, never fatal, and a
 * connection that fails to open is retried.
 */
export function createPool(url: string, logger?: Logger) {
  const pool = new RetryingPool({
    connectionString: connectionString(url),
    max: 10,
    idleTimeoutMillis: 60_000,
    // A suspended Neon compute takes a few seconds to wake.
    connectionTimeoutMillis: 20_000,
    keepAlive: true,
  });
  pool.on('error', (error) => logger?.warn(`Database connection dropped: ${error.message}`));
  pool.onRetry = (error, attempt) =>
    logger?.warn(`Could not open a database connection (${error.message}); attempt ${attempt + 1} of ${CONNECT_ATTEMPTS}`);
  return pool;
}

/**
 * The Prisma client, connected to PostgreSQL (Neon) through the `pg` driver
 * adapter. Prisma 7 needs a driver adapter: there is no Rust engine.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: pg.Pool;

  constructor(config: ConfigService<Env, true>) {
    const logger = new Logger(PrismaService.name);
    const pool = createPool(config.get('DATABASE_URL', { infer: true }), logger);
    super({
      adapter: new PrismaPg(pool),
      // Workflow steps lock a row and do a few reads and writes: allow for
      // Neon's network round trips (and a cold start) before giving up.
      transactionOptions: { maxWait: 15_000, timeout: 30_000 },
    });
    this.pool = pool;
  }

  async onModuleInit() {
    // Wake the database at startup, so the first request is not the slow one.
    await this.$queryRaw`SELECT 1`;
    this.logger.log('Connected to the database');
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end().catch(() => undefined);
  }
}
