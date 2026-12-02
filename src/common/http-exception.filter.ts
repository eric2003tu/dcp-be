import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';

type Body = {
  statusCode: number;
  error: string;
  message: string;
  fields?: Record<string, string>;
  errorCode?: string;
};

const ERROR_NAME: Record<number, string> = {
  400: 'Bad request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  413: 'Payload too large',
  429: 'Too many requests',
  500: 'Internal server error',
  503: 'Service unavailable',
};

/**
 * Prisma's codes for a database it cannot reach or that dropped the
 * connection: the request can simply be sent again.
 */
const UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);

function databaseUnavailable(exception: unknown): boolean {
  if (exception instanceof Prisma.PrismaClientInitializationError) return true;
  return exception instanceof Prisma.PrismaClientKnownRequestError && UNAVAILABLE_CODES.has(exception.code);
}

/**
 * One error shape for the whole API: `{ statusCode, error, message, fields? }`.
 *
 * - Validation failures (400 with `message: ["title: Too small…"]`) become a
 *   message plus one message per field, which forms show next to the field.
 * - The authorization guard's bare "Forbidden" gets a sentence.
 * - Unique-constraint violations are 409, missing rows 404, an unreachable
 *   database 503 with `Retry-After`.
 * - Anything else is logged and answered with a generic 500: nothing about
 *   the internals reaches the client.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const { body, headers } = this.toBody(exception);
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
    response.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): { body: Body; headers: Record<string, string> } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      const headers: Record<string, string> = {};
      const challenge = (exception as { headers?: Record<string, string> }).headers;
      if (challenge) Object.assign(headers, challenge);
      const data = (typeof raw === 'string' ? { message: raw } : raw) as Record<string, unknown>;
      const base = {
        statusCode: status,
        error: (data['error'] as string) ?? ERROR_NAME[status] ?? 'Error',
        ...(data['errorCode'] ? { errorCode: String(data['errorCode']) } : {}),
      };
      if (Array.isArray(data['message'])) {
        return { body: { ...base, ...this.fromValidation(data['message'] as string[]) }, headers };
      }
      let message = String(data['message'] ?? exception.message);
      if (status === HttpStatus.FORBIDDEN && /^forbidden(\s+resource)?$/i.test(message)) {
        message = 'Your role is not allowed to do this.';
      }
      if (status === HttpStatus.UNAUTHORIZED && /^unauthorized$/i.test(message)) {
        message = 'Your session has ended. Sign in again.';
      }
      const fields = data['fields'] as Record<string, string> | undefined;
      return { body: { ...base, message, ...(fields ? { fields } : {}) }, headers };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return {
          body: { statusCode: 409, error: 'Conflict', message: 'This record already exists.' },
          headers: {},
        };
      }
      if (exception.code === 'P2025') {
        return {
          body: { statusCode: 404, error: 'Not found', message: 'The record no longer exists.' },
          headers: {},
        };
      }
    }

    if (databaseUnavailable(exception)) {
      this.logger.warn(`Database unavailable: ${(exception as Error).message.trim().split('\n').pop()}`);
      return {
        body: {
          statusCode: 503,
          error: 'Service unavailable',
          message: 'The database cannot be reached right now. Nothing was saved. Try again in a moment.',
        },
        headers: { 'Retry-After': '5' },
      };
    }

    this.logger.error(
      exception instanceof Error ? exception.message : 'Unexpected error',
      exception instanceof Error ? exception.stack : undefined,
    );
    return {
      body: {
        statusCode: 500,
        error: 'Internal server error',
        message: 'Something went wrong. Nothing was saved. Try again.',
      },
      headers: {},
    };
  }

  /** `["title: Too small", "items.0.due: Invalid date"]` → a message and one entry per field. */
  private fromValidation(messages: string[]) {
    const fields: Record<string, string> = {};
    for (const line of messages) {
      const match = /^([\w.[\]-]+):\s*(.+)$/.exec(line);
      const key = match?.[1] ?? '_';
      if (!(key in fields)) fields[key] = match?.[2] ?? line;
    }
    return { message: 'Check the highlighted fields.', fields };
  }
}
