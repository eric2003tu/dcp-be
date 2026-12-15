/**
 * Seeds the CMIS sandbox: the stand-in for RCA's CMIS that DCS uses in
 * development (`/api/cmis-sandbox`). Fictitious cooperatives and the people
 * of each, with their roles, from `seed-data/cmis-sandbox.json`. Addresses
 * use the reserved `.test` domain, so nobody real is ever emailed.
 *
 * Safe to run again: each cooperative is replaced by its sample record.
 *
 *   npm run db:seed:cmis
 *
 * `npm run db:seed` runs it too.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createPool } from '../src/database/prisma.service.js';

type Person = {
  nationalId: string;
  firstName: string;
  lastName: string;
  gender: 'Male' | 'Female';
  birthYear: number;
  phone: string;
  email: string | null;
  role: string;
  isMember: boolean;
  shares: number;
  joinedDate: string | null;
  disability: boolean;
};

type SandboxCooperative = {
  appRefNo: string;
  name: string;
  tinNo: string | null;
  province: string;
  district: string;
  sector: string;
  cell: string;
  village: string;
  cluster: string;
  valueChain: string;
  registrationType: string;
  cooperativeType: string;
  specialGroup: string | null;
  appliedDate: string | null;
  approvedDate: string | null;
  shareValue: number;
  email: string | null;
  phone: string | null;
  people: Person[];
};

/** Members are young up to 35 (Rwanda's youth policy). */
const YOUTH_AGE = 35;
const date = (value: string | null) => (value ? new Date(`${value}T00:00:00.000Z`) : null);

/** The registry figures CMIS shows, worked out from the people so they always agree. */
export function cmisFigures(coop: Pick<SandboxCooperative, 'shareValue' | 'people'>, year = new Date().getUTCFullYear()) {
  const members = coop.people.filter((person) => person.isMember);
  const youth = members.filter((person) => year - person.birthYear <= YOUTH_AGE).length;
  const numberOfShares = members.reduce((sum, person) => sum + person.shares, 0);
  return {
    male: members.filter((person) => person.gender === 'Male').length,
    female: members.filter((person) => person.gender === 'Female').length,
    totalMembers: members.length,
    workingWithDisability: members.filter((person) => person.disability).length,
    diaspora: 0,
    adults: members.length - youth,
    youth,
    numberOfShares,
    totalShareCapital: numberOfShares * coop.shareValue,
  };
}

export function cmisSandboxData(): SandboxCooperative[] {
  const file = path.join(import.meta.dirname, 'seed-data', 'cmis-sandbox.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { cooperatives: SandboxCooperative[] }).cooperatives;
}

/** Writes the sample CMIS registry. Returns the number of cooperatives and people. */
export async function seedCmisSandbox(db: PrismaClient) {
  const cooperatives = cmisSandboxData();
  let people = 0;
  for (const { people: list, ...coop } of cooperatives) {
    const record = {
      ...coop,
      appliedDate: date(coop.appliedDate),
      approvedDate: date(coop.approvedDate),
      ...cmisFigures({ shareValue: coop.shareValue, people: list }),
    };
    await db.$transaction(async (tx) => {
      const saved = await tx.cmisCooperative.upsert({
        where: { appRefNo: coop.appRefNo },
        create: record,
        update: record,
        select: { regId: true },
      });
      await tx.cmisMember.deleteMany({ where: { regId: saved.regId } });
      await tx.cmisMember.createMany({
        data: list.map((person) => ({ ...person, regId: saved.regId, joinedDate: date(person.joinedDate) })),
      });
    });
    people += list.length;
  }
  return { cooperatives: cooperatives.length, people };
}

// Run on its own: `npm run db:seed:cmis`.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const pool = createPool(process.env.DATABASE_URL!);
  const db = new PrismaClient({
    adapter: new PrismaPg(pool),
    // Neon may need several seconds to wake before a transaction can start.
    transactionOptions: { maxWait: 15_000, timeout: 30_000 },
  });
  seedCmisSandbox(db)
    .then(({ cooperatives, people }) => console.log(`Seeded the CMIS sandbox: ${cooperatives} cooperatives, ${people} people.`))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await db.$disconnect();
      await pool.end();
    });
}
