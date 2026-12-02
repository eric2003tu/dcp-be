import { ArgumentsHost, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { HttpExceptionFilter } from './http-exception.filter.js';

function answer(exception: unknown) {
  const response = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn() };
  response.status.mockReturnValue(response);
  const host = { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost;
  new HttpExceptionFilter().catch(exception, host);
  const headers = Object.fromEntries(response.setHeader.mock.calls as [string, string][]);
  return { status: response.status.mock.calls[0]?.[0], body: response.json.mock.calls[0]?.[0], headers };
}

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("Can't reach database server", { code, clientVersion: '7.10.1' });

describe('HttpExceptionFilter', () => {
  it('answers 503 with Retry-After when the database cannot be reached', () => {
    const { status, body, headers } = answer(prismaError('P1001'));
    expect(status).toBe(503);
    expect(body).toEqual({
      statusCode: 503,
      error: 'Service unavailable',
      message: expect.stringContaining('Try again'),
    });
    expect(headers['Retry-After']).toBe('5');
  });

  it('keeps 409 for duplicates and 404 for missing rows', () => {
    expect(answer(prismaError('P2002')).status).toBe(409);
    expect(answer(prismaError('P2025')).status).toBe(404);
  });

  it('answers a generic 500 for anything unexpected, without internals', () => {
    const { status, body } = answer(new TypeError('cannot read x of undefined'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('undefined');
  });

  it('keeps the shape of HTTP exceptions', () => {
    const { status, body } = answer(new NotFoundException('Meeting not found.'));
    expect(status).toBe(404);
    expect(body).toEqual({ statusCode: 404, error: 'Not Found', message: 'Meeting not found.' });
  });
});
