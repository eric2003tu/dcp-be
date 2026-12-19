import type { TokenService } from '@nestjs/authentication';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { clientInfo, deviceOf, maskIp } from './client-info.js';
import { SessionsService } from './sessions.service.js';

const phone = { id: 's-phone', accountId: 'acc-1', familyId: 'fam-2', device: 'Chrome on Android', place: 'Huye, Rwanda', endedAt: null };

function setup(row: object | null = phone) {
  const tx = {
    accountSession: { findFirst: vi.fn().mockResolvedValue(row), update: vi.fn() },
    revokedTokenFamily: { upsert: vi.fn() },
  };
  const db = { $transaction: (work: (client: typeof tx) => unknown) => work(tx), accountSession: { create: vi.fn() } };
  const tokens = { issue: vi.fn().mockResolvedValue({ accessToken: 'a' }) };
  const audit = { log: vi.fn() };
  const actors = { current: vi.fn().mockResolvedValue({ id: 'acc-1', name: 'Grace' }), user: () => ({ id: 'acc-1', sessionId: 's-laptop' }) };
  const service = new SessionsService(
    db as unknown as PrismaService,
    tokens as unknown as TokenService,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
  );
  return { service, tx, db, tokens, audit };
}

describe('SessionsService', () => {
  it('puts the session id in the tokens it issues', async () => {
    const { service, db, tokens } = setup();
    await service.open('acc-1', { device: 'Edge on Windows', ip: '', place: '' }, 'password');
    const { id } = (db.accountSession.create.mock.calls[0]![0] as { data: { id: string } }).data;
    expect(tokens.issue).toHaveBeenCalledWith('acc-1', { method: 'password', claims: { sid: id } });
  });

  it('ends another device: its session and its refresh tokens', async () => {
    const { service, tx, audit } = setup();
    await expect(service.endSession('s-phone')).resolves.toEqual({ message: 'Chrome on Android was signed out.' });
    expect(tx.accountSession.update).toHaveBeenCalledWith({ where: { id: 's-phone' }, data: { endedAt: expect.any(Date) as Date } });
    expect(tx.revokedTokenFamily.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { familyId: 'fam-2' } }));
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('refuses the device in use, and one that is not theirs or already ended', async () => {
    await expect(setup().service.endSession('s-laptop')).rejects.toMatchObject({ status: 409 });
    await expect(setup(null).service.endSession('s-other')).rejects.toMatchObject({ status: 404 });
    await expect(setup({ ...phone, endedAt: new Date() }).service.endSession('s-phone')).rejects.toMatchObject({ status: 404 });
  });
});

describe('client description', () => {
  it('names the browser and system', () => {
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0')).toBe('Edge on Windows');
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605 Version/18.1 Safari/604')).toBe('Safari on iOS');
    expect(deviceOf('')).toBe('Unknown device');
  });

  it('masks the address and prefers the one the web app passes on', () => {
    expect(maskIp('::ffff:41.186.10.7')).toBe('41.186.x.x');
    expect(maskIp('2c0f:eb68:1::1')).toBe('2c0f:eb68:x');
    expect(maskIp('not an address')).toBe('');
    const headers = { 'user-agent': 'Firefox/133 Linux', 'x-dcs-client-ip': '41.186.10.7', 'x-dcs-client-place': encodeURIComponent('Kigali, Rwanda<b>') };
    expect(clientInfo({ headers, ip: '10.0.0.1' })).toEqual({ device: 'Firefox on Linux', ip: '41.186.x.x', place: 'Kigali, Rwandab' });
  });
});
