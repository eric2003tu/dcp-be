import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

/**
 * NIDA (National Identification Agency) lookup. DCS calls the NIDA API only
 * when NIDA_API_URL and NIDA_API_KEY are set; otherwise every lookup answers
 * "unavailable" and members are registered as "Pending NIDA". It never
 * invents a result.
 *
 * Expected API (to confirm with NIDA): GET {NIDA_API_URL}/citizens/{nationalId}
 * with "Authorization: Bearer {NIDA_API_KEY}", answering
 * { "surnames": "...", "foreNames": "...", "sex": "M" | "F", "dateOfBirth": "YYYY-MM-DD" }.
 */
export type NidaResult =
  | { status: 'verified'; name: string; gender: 'Male' | 'Female'; birthYear: number }
  | { status: 'not-found' }
  | { status: 'unavailable'; reason: string };

/** Rwandan National ID: 16 digits. */
export const isNationalId = (value: string) => /^\d{16}$/.test(value.replace(/\s+/g, ''));

@Injectable()
export class NidaClient {
  constructor(private readonly config: ConfigService<Env, true>) {}

  async lookup(nationalId: string): Promise<NidaResult> {
    const url = this.config.get('NIDA_API_URL', { infer: true });
    const key = this.config.get('NIDA_API_KEY', { infer: true });
    if (!url || !key) return { status: 'unavailable', reason: 'NIDA is not connected to DCS yet.' };
    try {
      const response = await fetch(`${url.replace(/\/$/, '')}/citizens/${encodeURIComponent(nationalId)}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 404) return { status: 'not-found' };
      if (!response.ok) return { status: 'unavailable', reason: `NIDA answered ${response.status}.` };
      const data = (await response.json()) as { surnames?: string; foreNames?: string; sex?: string; dateOfBirth?: string };
      const name = [data.foreNames, data.surnames].filter(Boolean).join(' ').trim();
      if (!name) return { status: 'unavailable', reason: "NIDA's answer had no name." };
      return {
        status: 'verified',
        name,
        gender: data.sex?.toUpperCase().startsWith('F') ? 'Female' : 'Male',
        birthYear: Number(data.dateOfBirth?.slice(0, 4)) || 0,
      };
    } catch {
      return { status: 'unavailable', reason: 'NIDA could not be reached.' };
    }
  }
}
