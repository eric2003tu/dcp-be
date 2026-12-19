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

/** A member as DCS sends them to CMIS. */
export type CmisMemberUpdate = {
  nationalId: string;
  firstName: string;
  lastName: string;
  gender: string;
  birthYear: number;
  phone: string;
  email: string | null;
  /** Used only for people CMIS does not know yet. */
  role: string;
  shares: number;
  joinedDate: Date;
  disability: boolean;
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

  /**
   * Sends members and their shares to the cooperative's CMIS record: updates
   * those CMIS knows (by National ID) and adds the others, then its totals.
   * Only the development sandbox takes them: RCA has not documented a way to
   * write members to CMIS, so with the live registry this says so (502).
   */
  async sendMembers(appRefNo: string, members: CmisMemberUpdate[]): Promise<number> {
    if (!this.isDemo()) {
      throw new RuleException(
        'CMIS does not accept member updates from DCS yet: RCA has to open this service. Nothing was sent.',
        undefined,
        HttpStatus.BAD_GATEWAY,
      );
    }
    return this.db.$transaction(
      async (tx) => {
        const record = await tx.cmisCooperative.findUnique({ where: { appRefNo }, include: { people: { select: { id: true, nationalId: true } } } });
        if (!record) throw new RuleException(`CMIS does not know the cooperative ${appRefNo}. Nothing was sent.`, undefined, HttpStatus.BAD_GATEWAY);
        const known = new Map(record.people.map((person) => [person.nationalId, person.id]));
        const fresh = members.filter((member) => !known.has(member.nationalId));
        for (const { role: _role, ...member } of members) {
          const id = known.get(member.nationalId);
          // Their role in CMIS stays: DCS only sends who they are and what they hold.
          if (id !== undefined) await tx.cmisMember.update({ where: { id }, data: { ...member, isMember: true } });
        }
        if (fresh.length) await tx.cmisMember.createMany({ data: fresh.map((member) => ({ ...member, regId: record.regId, isMember: true })) });
        const people = await tx.cmisMember.findMany({ where: { regId: record.regId, isMember: true } });
        const youngFrom = new Date().getUTCFullYear() - 35;
        const shares = people.reduce((sum, person) => sum + person.shares, 0);
        const youth = people.filter((person) => person.birthYear >= youngFrom).length;
        await tx.cmisCooperative.update({
          where: { regId: record.regId },
          data: {
            male: people.filter((person) => person.gender === 'Male').length,
            female: people.filter((person) => person.gender === 'Female').length,
            totalMembers: people.length,
            workingWithDisability: people.filter((person) => person.disability).length,
            youth,
            adults: people.length - youth,
            numberOfShares: shares,
            totalShareCapital: shares * Number(record.shareValue),
          },
        });
        return members.length;
      },
      { maxWait: 15_000, timeout: 60_000 },
    );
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
