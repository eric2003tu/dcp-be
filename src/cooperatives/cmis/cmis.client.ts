import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { RuleException } from '../../common/rule.exception.js';
import { parseCmisRow, type CmisCooperative, type CmisRow } from './cmis.parser.js';
import { PrismaService } from '../../database/prisma.service.js';

export type CmisRegistryItem = {
  cooperative: CmisCooperative;
  people: {
    nationalId: string; firstName: string; lastName: string; gender: string; birthYear: number;
    phone: string; email: string | null; role: string; isMember: boolean; shares: number;
    joinedDate: string | null; disability: boolean;
  }[];
};

/**
 * Reads CMIS. With `CMIS_API_URL` set, calls
 * `GET {CMIS_API_URL}/cooperatives?search={query}` (bearer token from
 * `CMIS_API_KEY`), which must return rows keyed by the export column labels,
 * as an array or as `{ data: [...] }`. Without it, reads the database-backed
 * development sandbox seeded by `npm run db:seed:cmis`.
 */
@Injectable()
export class CmisClient {
  constructor(private readonly config: ConfigService<Env, true>, private readonly db: PrismaService) {}

  isDemo(): boolean {
    return !this.config.get('CMIS_API_URL', { infer: true });
  }

  /** Application Ref. Nos. of the sample records, shown as hints when CMIS is not connected. */
  async demoReferences(): Promise<string[]> {
    if (!this.isDemo()) return [];
    return (await this.db.cmisCooperative.findMany({ orderBy: { appRefNo: 'asc' }, select: { appRefNo: true } })).map((row) => row.appRefNo);
  }

  /** Development registry loaded from the seeded CMIS database tables. */
  async registry(): Promise<CmisRegistryItem[]> {
    if (!this.isDemo()) {
      throw new RuleException('Bulk CMIS registry access is not configured for the live adapter.', undefined, HttpStatus.NOT_IMPLEMENTED);
    }
    const rows = await this.db.cmisCooperative.findMany({
      include: { people: true },
      orderBy: [{ name: 'asc' }, { appRefNo: 'asc' }],
    });
    return rows.map(({ people, ...row }) => ({
      cooperative: parseCmisRow({
        'Name of the Cooperative': row.name,
        'Application Ref. No.': row.appRefNo,
        'Tin No.': row.tinNo,
        Province: row.province, District: row.district, Sector: row.sector, Cell: row.cell, Village: row.village,
        Cluster: row.cluster, 'Value Chain': row.valueChain, 'Registration Type': row.registrationType,
        'Cooperative Type': row.cooperativeType, 'Special Group': row.specialGroup,
        'Applied Date': row.appliedDate?.toISOString().slice(0, 10),
        'Approved Date': row.approvedDate?.toISOString().slice(0, 10),
        Male: row.male, Female: row.female, 'Total Members': row.totalMembers,
        'Working With Disability': row.workingWithDisability, Diaspora: row.diaspora,
        Adults: row.adults, Youth: row.youth, 'Share Value': Number(row.shareValue),
        'Number of Shares': row.numberOfShares, 'Total Share Capital': Number(row.totalShareCapital),
      }),
      people: people.map((person) => ({
        nationalId: person.nationalId, firstName: person.firstName, lastName: person.lastName,
        gender: person.gender, birthYear: person.birthYear, phone: person.phone, email: person.email,
        role: person.role, isMember: person.isMember, shares: person.shares,
        joinedDate: person.joinedDate?.toISOString().slice(0, 10) ?? null, disability: person.disability,
      })),
    }));
  }

  /** The CMIS cooperative whose Application Ref. No. or TIN equals `query`, or `null`. */
  async find(query: string): Promise<CmisCooperative | null> {
    const wanted = query.trim().toUpperCase().replace(/\s+/g, '');
    if (!wanted) return null;
    const matches = (record: CmisCooperative) =>
      record.applicationRefNo?.toUpperCase().replace(/\s+/g, '') === wanted ||
      record.tinNo?.replace(/\s+/g, '') === wanted;

    if (this.isDemo()) return (await this.registry()).map((row) => row.cooperative).find(matches) ?? null;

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
