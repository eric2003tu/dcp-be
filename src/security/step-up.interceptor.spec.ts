import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { AuthenticationContext } from '@nestjs/authentication';
import { firstValueFrom, of, throwError } from 'rxjs';
import type { AccessService } from '../access/access.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { StepUpRequired, type CodesService } from './codes.service.js';
import type { SecuritySettingsService } from './security-settings.service.js';
import { StepUpInterceptor } from './step-up.interceptor.js';

function setup({ on = true, keys = ['finance.transfer.approve'], method = 'POST', header = 'token-1' as string | null } = {}) {
  const response = { setHeader: vi.fn() };
  const request = { method, url: '/api/finance/transfers/T-1/decision', originalUrl: '/api/finance/transfers/T-1/decision', headers: header ? { 'x-step-up': header } : {} };
  const context = {
    getType: () => 'http',
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ExecutionContext;
  const reflector = { getAllAndOverride: vi.fn(() => keys) } as unknown as Reflector;
  const auth = { user: { id: 'acc-1', name: 'Grace', role: 'manager', cooperativeId: 'coop' } } as unknown as AuthenticationContext;
  const settings = { get: vi.fn().mockResolvedValue({ approvalCodes: on, signInCodeRoles: [] }) };
  const codes = {
    claim: vi.fn().mockResolvedValue('challenge-1'),
    release: vi.fn().mockResolvedValue(undefined),
  };
  const access = { hasRole: () => true, role: () => ({ shortName: 'Manager' }) } as unknown as AccessService;
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const interceptor = new StepUpInterceptor(
    reflector,
    auth,
    settings as unknown as SecuritySettingsService,
    codes as unknown as CodesService,
    access,
    audit as unknown as AuditService,
  );
  return { interceptor, context, codes, response, audit };
}

const ok: CallHandler = { handle: () => of({ message: 'Approved.' }) };

describe('StepUpInterceptor', () => {
  it('lets decisions through without a code while approval codes are off', async () => {
    const { interceptor, context, codes } = setup({ on: false, header: null });
    await expect(firstValueFrom(interceptor.intercept(context, ok))).resolves.toEqual({ message: 'Approved.' });
    expect(codes.claim).not.toHaveBeenCalled();
  });

  it('asks for a code for a decision when they are on', async () => {
    const { interceptor, context } = setup({ header: null });
    await expect(firstValueFrom(interceptor.intercept(context, ok))).rejects.toBeInstanceOf(StepUpRequired);
  });

  it('never asks for one on a read or an ordinary change', async () => {
    for (const options of [{ method: 'GET' }, { keys: ['production.plan.create'] }]) {
      const { interceptor, context, codes } = setup({ ...options, header: null });
      await expect(firstValueFrom(interceptor.intercept(context, ok))).resolves.toBeDefined();
      expect(codes.claim).not.toHaveBeenCalled();
    }
  });

  it('spends the token on a decision that went through, and says so', async () => {
    const { interceptor, context, codes, response, audit } = setup();
    await firstValueFrom(interceptor.intercept(context, ok));

    expect(codes.claim).toHaveBeenCalledWith('acc-1', 'token-1');
    expect(codes.release).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith('X-Step-Up-Used', '1');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'Confirmed a decision with an approval code' }));
  });

  it('gives the token back when the decision was refused', async () => {
    const { interceptor, context, codes } = setup();
    const refused: CallHandler = { handle: () => throwError(() => new Error('Check the highlighted fields.')) };

    await expect(firstValueFrom(interceptor.intercept(context, refused))).rejects.toThrow('Check the highlighted fields.');
    expect(codes.release).toHaveBeenCalledWith('challenge-1');
  });
});
