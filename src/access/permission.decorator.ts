import { applyDecorators } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiExtension } from '@nestjs/swagger';
import { PermissionPolicy } from './permission.policy.js';
import { BASELINE } from './permissions.js';

const KNOWN = new Set(BASELINE.map((item) => item.key));

/**
 * Requires the signed-in role to hold at least one of `keys` in the user
 * matrix. The keys are listed in the OpenAPI document as `x-permissions`.
 * A misspelt key stops the app at startup.
 */
export function Permission(...keys: string[]) {
  for (const key of keys) {
    if (!KNOWN.has(key)) throw new Error(`@Permission: unknown matrix activity "${key}"`);
  }
  return applyDecorators(
    Can(PermissionPolicy, 'holds', () => [keys]),
    ApiBearerAuth(),
    ApiExtension('x-permissions', keys),
  );
}

/** Any signed-in user; the service decides what each one sees. */
export const SignedIn = () => applyDecorators(Can.Anyone(), ApiBearerAuth());
