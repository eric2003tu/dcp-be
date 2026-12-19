import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** A random token: the challenge of a code, or a session's bearer token. */
export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** A new 6-digit code. */
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** "peter@gmail.com" → "p•••@gmail.com". */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  if (!domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

/**
 * Keyed hashes of one-time codes and tokens, so the database never holds
 * one. The key is derived from the server secret and its `purpose`: the
 * hashes are worthless without it and differ from anything else signed with
 * the secret. A code's hash is bound to its challenge.
 */
export class CodeHasher {
  private readonly key: Buffer;

  constructor(secret: string, purpose: string) {
    this.key = createHash('sha256').update(`${purpose}:${secret}`).digest();
  }

  hash(value: string) {
    return createHmac('sha256', this.key).update(value).digest('base64url');
  }

  matches(value: string, hash: string) {
    const left = Buffer.from(this.hash(value));
    const right = Buffer.from(hash);
    return left.length === right.length && timingSafeEqual(left, right);
  }
}
