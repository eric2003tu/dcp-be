import { applyDecorators } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { RuleException } from './rule.exception.js';

export const IDEMPOTENCY_HEADER = 'idempotency-key';

/**
 * The `Idempotency-Key` of a request, or `null`. It is saved with the record
 * the request makes, so a retry or a double tap gets the first answer instead
 * of a second record.
 */
export function requestKey(value: string | undefined): string | null {
  const key = value?.trim() ?? '';
  if (key.length > 200) throw new RuleException('The Idempotency-Key header is too long (at most 200 characters).');
  return key || null;
}

/** Documents the header on a route that takes one. */
export const ApiIdempotencyKey = () =>
  applyDecorators(ApiHeader({ name: 'Idempotency-Key', required: false, description: 'One per attempt: a repeat with the same key gets the first answer.' }));
