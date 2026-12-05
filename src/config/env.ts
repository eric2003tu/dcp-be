import { z } from 'zod';

/**
 * The deployed web app. Built in so the deployed API knows its frontend with
 * no environment variable: it is always an allowed origin, and email links
 * point to it unless APP_URL or FRONTEND_ORIGIN says otherwise.
 */
export const DEPLOYED_FRONTEND = 'https://dcp-kappa.vercel.app';

/**
 * Environment variables, validated at startup: a missing or malformed value
 * stops the app at boot rather than at the first request that needs it.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  /** Neon (or any PostgreSQL) connection string; the pooled URL is fine. */
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** HS256 secret for access tokens: at least 32 bytes (`openssl rand -base64 32`). */
  JWT_SECRET: z
    .string()
    .refine((value) => Buffer.byteLength(value) >= 32, 'JWT_SECRET needs at least 32 bytes'),
  /** Access tokens are short-lived; the refresh token keeps the session. */
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  /**
   * The matrix signs people out after 3 hours without activity: a refresh
   * token unused for this long expires.
   */
  SESSION_IDLE_TTL: z.string().default('3h'),
  /** A session can never last longer than this, however active. */
  SESSION_ABSOLUTE_TTL: z.string().default('12h'),
  /**
   * Browser origins allowed to call the API (comma-separated), on top of
   * DEPLOYED_FRONTEND, which is always allowed.
   */
  FRONTEND_ORIGIN: z.string().default(`${DEPLOYED_FRONTEND},http://localhost:3000`),
  /** CMIS API; without it, DCS answers from the built-in sample records. */
  CMIS_API_URL: z.url().optional(),
  CMIS_API_KEY: z.string().optional(),
  /** NIDA API; without it, members are registered as "Pending NIDA". */
  NIDA_API_URL: z.url().optional(),
  NIDA_API_KEY: z.string().optional(),

  /** SMTP server for notification emails; without it, emails are only logged. */
  MAIL_HOST: z.string().optional(),
  MAIL_PORT: z.coerce.number().int().positive().default(587),
  MAIL_USER: z.string().optional(),
  MAIL_PASS: z.string().optional(),
  /** Sender, e.g. `DCS <no-reply@rca.gov.rw>`. */
  MAIL_FROM: z.string().optional(),
  /** Where replies go and the address shown in the email footer. */
  CONTACT_EMAIL: z.string().optional(),
  /**
   * Development and testing: send every email to this address instead of the
   * real recipient (the intended recipient is shown in the subject).
   */
  MAIL_REDIRECT_TO: z.string().optional(),
  /** The web app's address, for links in emails. Defaults to the first FRONTEND_ORIGIN. */
  APP_URL: z.url().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment: ${problems}`);
  }
  return parsed.data;
}
