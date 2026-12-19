import { Injectable } from '@nestjs/common';
import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Refresh tokens in PostgreSQL, so sessions survive restarts and work across
 * instances. Tokens are stored as SHA-256 hashes (TokenService hashes them).
 */
@Injectable()
export class PrismaRefreshTokenStore implements RefreshTokenStore {
  constructor(
    private readonly db: PrismaService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const row = await this.db.refreshToken.findUnique({ where: { id } });
    if (!row) return undefined;
    return {
      id: row.id,
      familyId: row.familyId,
      userId: row.userId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      familyExpiresAt: row.familyExpiresAt,
      ...(row.usedAt ? { usedAt: row.usedAt } : {}),
      ...(row.claims ? { claims: row.claims as Record<string, unknown> } : {}),
    };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    const sid = record.claims?.['sid'];
    await this.db.$transaction([
      // Each renewal is activity on the person's device.
      ...(typeof sid === 'string'
        ? [
            this.db.accountSession.updateMany({
              where: { id: sid, accountId: record.userId, endedAt: null },
              data: { familyId: record.familyId, lastActiveAt: record.createdAt, expiresAt: record.expiresAt },
            }),
          ]
        : []),
      // Sessions that ran out long ago are of no use to anyone.
      this.db.accountSession.deleteMany({ where: { expiresAt: { lt: new Date(record.createdAt.getTime() - 30 * 86_400_000) } } }),
      // Keep the table bounded: families past their absolute lifetime are dead.
      this.db.refreshToken.deleteMany({ where: { familyExpiresAt: { lt: record.createdAt } } }),
      this.db.refreshToken.create({
        data: {
          id: record.id,
          familyId: record.familyId,
          userId: record.userId,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          familyExpiresAt: record.familyExpiresAt,
          usedAt: record.usedAt ?? null,
          claims: (record.claims ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      }),
    ]);
  }

  /** One conditional write: of concurrent calls, exactly one gets `true`. */
  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const { count } = await this.db.refreshToken.updateMany({
      where: { id, usedAt: null },
      data: { usedAt: at },
    });
    return count === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db.$transaction([
      this.db.revokedTokenFamily.upsert({ where: { familyId }, create: { familyId }, update: {} }),
      this.db.accountSession.updateMany({ where: { familyId, endedAt: null }, data: { endedAt: new Date() } }),
    ]);
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    return (await this.db.revokedTokenFamily.count({ where: { familyId } })) > 0;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.db.accountSession.updateMany({ where: { accountId: userId, endedAt: null }, data: { endedAt: new Date() } });
    const families = await this.db.refreshToken.findMany({
      where: { userId },
      distinct: ['familyId'],
      select: { familyId: true },
    });
    if (!families.length) return;
    await this.db.revokedTokenFamily.createMany({
      data: families.map(({ familyId }) => ({ familyId })),
      skipDuplicates: true,
    });
  }
}
