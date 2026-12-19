import type { RoleId } from '../access/roles.js';

/**
 * The signed-in account, loaded from the database on every request, so a
 * deactivated account, a changed role or a deleted user takes effect at once.
 * Never contains the password hash.
 */
export type AuthUser = {
  id: string;
  username: string;
  name: string;
  email: string;
  phone: string;
  role: RoleId;
  /** '' for RCA, district and sector staff. */
  cooperativeId: string;
  unit: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  createdById: string | null;
  /** The session of this request (the token's `sid`); none on tokens issued before sessions were kept. */
  sessionId?: string;
};

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}

/** Columns that make an AuthUser (no password hash). */
export const AUTH_USER_SELECT = {
  id: true,
  username: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  cooperativeId: true,
  unit: true,
  status: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
  createdById: true,
} as const;

export function toAuthUser(row: {
  id: string;
  username: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  cooperativeId: string | null;
  unit: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  createdById: string | null;
}): AuthUser {
  return { ...row, role: row.role as RoleId, cooperativeId: row.cooperativeId ?? '' };
}
