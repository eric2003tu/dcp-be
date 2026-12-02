import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { RuleException } from '../../common/rule.exception.js';
import { demoCmisRows } from './cmis.demo-data.js';
import { parseCmisRow, type CmisCooperative, type CmisRow } from './cmis.parser.js';

/**
 * Reads CMIS. With `CMIS_API_URL` set, calls
 * `GET {CMIS_API_URL}/cooperatives?search={query}` (bearer token from
 * `CMIS_API_KEY`), which must return rows keyed by the export column labels,
 * as an array or as `{ data: [...] }`. Without it, answers from the built-in
 * sample records.
 */
@Injectable()
export class CmisClient {
  constructor(private readonly config: ConfigService<Env, true>) {}

  isDemo(): boolean {
    return !this.config.get('CMIS_API_URL', { infer: true });
  }

  /** Application Ref. Nos. of the sample records, shown as hints when CMIS is not connected. */
  demoReferences(): string[] {
    return demoCmisRows.map((row) => String(row['Application Ref. No.']));
  }

  /** The CMIS cooperative whose Application Ref. No. or TIN equals `query`, or `null`. */
  async find(query: string): Promise<CmisCooperative | null> {
    const wanted = query.trim().toUpperCase().replace(/\s+/g, '');
    if (!wanted) return null;
    const matches = (record: CmisCooperative) =>
      record.applicationRefNo?.toUpperCase().replace(/\s+/g, '') === wanted ||
      record.tinNo?.replace(/\s+/g, '') === wanted;

    if (this.isDemo()) return demoCmisRows.map(parseCmisRow).find(matches) ?? null;

    const base = this.config.get('CMIS_API_URL', { infer: true })!.replace(/\/$/, '');
    const key = this.config.get('CMIS_API_KEY', { infer: true });
    let response: Response;
    try {
      response = await fetch(`${base}/cooperatives?search=${encodeURIComponent(query.trim())}`, {
        headers: { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new RuleException('CMIS did not respond. Try again in a few minutes.', undefined, HttpStatus.BAD_GATEWAY);
    }
    if (!response.ok) {
      throw new RuleException(`CMIS answered with an error (${response.status}).`, undefined, HttpStatus.BAD_GATEWAY);
    }
    const body = (await response.json()) as CmisRow[] | { data?: CmisRow[] };
    const rows = Array.isArray(body) ? body : (body.data ?? []);
    return rows.map(parseCmisRow).find(matches) ?? null;
  }
}
