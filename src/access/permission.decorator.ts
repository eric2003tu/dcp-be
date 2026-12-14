import { applyDecorators, SetMetadata } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiExtension } from '@nestjs/swagger';
import { PermissionPolicy } from './permission.policy.js';
import { BASELINE } from './permissions.js';

const KNOWN = new Set(BASELINE.map((item) => item.key));

/** Metadata key holding a route's matrix activities (read by the approval-code check). */
export const PERMISSION_KEYS = 'dcs:permission-keys';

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
    SetMetadata(PERMISSION_KEYS, keys),
    Can(PermissionPolicy, 'holds', () => [keys]),
    ApiBearerAuth(),
    ApiExtension('x-permissions', keys),
  );
}

/** Any signed-in user; the service decides what each one sees. */
export const SignedIn = () => applyDecorators(Can.Anyone(), ApiBearerAuth());
