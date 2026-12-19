import type { PasswordHasher, TokenService } from '@nestjs/authentication';
import { AccessService } from '../access/access.service.js';
import type { AccountsService } from '../accounts/accounts.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import type { CodesService } from '../security/codes.service.js';
import type { SecuritySettingsService } from '../security/security-settings.service.js';
import { AuthService } from './auth.service.js';
import type { SessionsService } from './sessions.service.js';

const account = {
  id: 'acc-1',
  username: 'g.mutesi',
  name: 'Grace Mutesi',
  email: 'grace@rca.gov.rw',
  phone: '',
  role: 'rca-staff',
  cooperativeId: null,
  unit: 'Rwanda Cooperative Agency',
  status: 'Active',
  statusReason: '',
  createdById: null,
  createdAt: new Date('2026-01-01'),
  lastLoginAt: null,
  passwordHash: 'hash',
  mustChangePassword: false,
  photoFileId: null,
};

const client = { device: 'Chrome on Windows', ip: '41.186.x.x', place: 'Kigali, Rwanda' };

async function setup({ codeRoles = [] as string[], status = 'Active' } = {}) {
  const row = { ...account, status };
  const db = {
    roleSetting: { findMany: vi.fn().mockResolvedValue([]) },
    privilegeChange: { findMany: vi.fn().mockResolvedValue([]) },
    customPrivilege: { findMany: vi.fn().mockResolvedValue([]) },
    customRole: { findMany: vi.fn().mockResolvedValue([]) },
    account: {
      findFirst: vi.fn().mockResolvedValue(row),
      findUnique: vi.fn().mockResolvedValue(row),
      update: vi.fn().mockResolvedValue(row),
    },
  } as unknown as PrismaService;
  const access = new AccessService(db);
  await access.reload();
  const hasher = { verify: vi.fn().mockResolvedValue(true), needsRehash: () => false, hash: vi.fn() };
  const sessions = { open: vi.fn().mockResolvedValue({ accessToken: 'a', expiresIn: 900, refreshToken: 'r' }), recordSignIn: vi.fn() };
  const audit = { record: vi.fn() };
  const accounts = { session: vi.fn().mockResolvedValue({ account: {} }) };
  const codes = {
    send: vi.fn().mockResolvedValue({ challenge: 'challenge-1', sentTo: 'g•••@rca.gov.rw', expiresAt: '2026-12-14T10:05:00.000Z' }),
    verify: vi.fn().mockResolvedValue('acc-1'),
  };
  const security = { signInCodeFor: vi.fn((role: string) => Promise.resolve(codeRoles.includes(role))) };
  const service = new AuthService(
    db,
    hasher as unknown as PasswordHasher,
    {} as TokenService,
    access,
    audit as unknown as AuditService,
    accounts as unknown as AccountsService,
    {} as Notifier,
    codes as unknown as CodesService,
    security as unknown as SecuritySettingsService,
    sessions as unknown as SessionsService,
  );
  return { service, sessions, codes, audit, db };
}

describe('AuthService sign-in codes', () => {
  it('signs in with the password alone when the role has no sign-in code', async () => {
    const { service, sessions, codes } = await setup();
    const result = await service.signIn({ login: 'g.mutesi', password: 'secret' }, client);

    expect(result).toMatchObject({ accessToken: 'a', refreshToken: 'r' });
    expect(codes.send).not.toHaveBeenCalled();
    expect(sessions.open).toHaveBeenCalledWith('acc-1', client, 'password');
    expect(sessions.recordSignIn).toHaveBeenCalledWith('acc-1', true, client);
  });

  it('emails a code instead of tokens for the roles chosen by the administrator', async () => {
    const { service, sessions, codes } = await setup({ codeRoles: ['rca-staff'] });
    const result = await service.signIn({ login: 'g.mutesi', password: 'secret' }, client);

    expect(result).toEqual({
      mfaRequired: true,
      challenge: 'challenge-1',
      channel: 'email',
      sentTo: 'g•••@rca.gov.rw',
      expiresAt: '2026-12-14T10:05:00.000Z',
    });
    expect(codes.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'acc-1', roleShortName: 'RCA Staff' }), 'sign-in');
    expect(sessions.open).not.toHaveBeenCalled();
  });

  it('finishes with the right code and logs how the person signed in', async () => {
    const { service, sessions, codes, audit } = await setup({ codeRoles: ['rca-staff'] });
    const result = await service.verifyCode({ challenge: 'challenge-1', code: '123456' }, client);

    expect(codes.verify).toHaveBeenCalledWith('challenge-1', '123456', 'sign-in');
    expect(result).toMatchObject({ accessToken: 'a' });
    expect(sessions.open).toHaveBeenCalledWith('acc-1', client, 'password+email-code');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'Signed in', detail: 'With the password and an emailed code' }),
    );
  });

  it('checks the account again at the code step', async () => {
    const { service, sessions } = await setup({ codeRoles: ['rca-staff'], status: 'Inactive' });
    await expect(service.verifyCode({ challenge: 'challenge-1', code: '123456' }, client)).rejects.toThrow('deactivated');
    expect(sessions.open).not.toHaveBeenCalled();
  });

  it('sends no code for a wrong password', async () => {
    const { service, sessions, codes } = await setup({ codeRoles: ['rca-staff'] });
    (service as unknown as { hasher: { verify: ReturnType<typeof vi.fn> } }).hasher.verify.mockResolvedValue(false);
    await expect(service.signIn({ login: 'g.mutesi', password: 'wrong' }, client)).rejects.toThrow('incorrect');
    expect(codes.send).not.toHaveBeenCalled();
    expect(sessions.recordSignIn).toHaveBeenCalledWith('acc-1', false, client);
  });
});
